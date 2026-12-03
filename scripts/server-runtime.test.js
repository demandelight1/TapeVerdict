// Hosting-readiness tests: the /api/health check and graceful server shutdown.
// Stand-in database clients and a loopback HTTP server only: no database, no
// network beyond 127.0.0.1, no scans.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createGracefulShutdown, installShutdownHandlers, SHUTDOWN_SIGNALS, SHUTDOWN_TIMEOUT_MS } from "../lib/server-shutdown.js";
import { databaseAnswers, HEALTH_TIMEOUT_MS, healthResponse } from "../lib/web/health.js";
import { disconnectSharedClients, MISTAKE_WRITER_KEY, READ_ONLY_DB_KEY, SHARED_CLIENT_KEYS } from "../lib/web/shared-clients.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");
const code = (rel) => read(rel).replace(/^\s*\/\/.*$/gm, "");

// A stand-in client that records every member used and every raw query.
function recordingDb(outcome = async () => [{ "?column?": 1 }]) {
  const calls = [];
  const db = new Proxy({}, {
    get(_, prop) {
      if (prop === "then") return undefined;
      return (...args) => {
        if (prop === "$queryRaw") {
          const [strings, ...values] = args;
          calls.push({ prop, sql: strings.join("?"), values });
          return outcome();
        }
        calls.push({ prop: String(prop) });
        throw new Error(`unexpected call ${String(prop)}`);
      };
    },
  });
  return { db, calls };
}

const SECRET_ERROR = Object.assign(new Error('connect ECONNREFUSED postgresql://admin:hunter2@db.internal:5432/tapeverdict SELECT 1 failed'), { code: "ECONNREFUSED" });
const LEAK = /hunter2|postgres|db\.internal|5432|ECONNREFUSED|SELECT|stack|Error|at /i;

// ------------------------------------------------------------------ health
test("health: healthy database answers 200 {status:ok}, no-store", async () => {
  const { db, calls } = recordingDb();
  const r = await healthResponse(() => db);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { status: "ok" });
  assert.equal(r.headers["Cache-Control"], "no-store");
  assert.deepEqual(calls, [{ prop: "$queryRaw", sql: "SELECT 1", values: [] }]);
});

test("health: database failure answers 503 {status:unavailable} with no detail", async () => {
  const { db } = recordingDb(async () => { throw SECRET_ERROR; });
  const r = await healthResponse(() => db);
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { status: "unavailable" });
  assert.equal(r.headers["Cache-Control"], "no-store");
  assert.doesNotMatch(JSON.stringify(r), LEAK);
});

test("health: missing configuration (client cannot be created) answers 503 with no detail", async () => {
  const r = await healthResponse(() => { throw new Error("The website database connection is not configured: DATABASE_URL=postgresql://admin:hunter2@db.internal:5432/x"); });
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { status: "unavailable" });
  assert.doesNotMatch(JSON.stringify(r), LEAK);
});

test("health: a hung database answers 503 within the time limit", async () => {
  const { db } = recordingDb(() => new Promise(() => {}));
  const started = Date.now();
  const r = await healthResponse(() => db, { timeoutMs: 30 });
  assert.equal(r.status, 503);
  assert.ok(Date.now() - started < 2000);
  assert.ok(HEALTH_TIMEOUT_MS > 0 && HEALTH_TIMEOUT_MS < 5000, "must answer inside the platform's 5 s check");
});

test("health: issues only SELECT 1 and nothing that could write", async () => {
  const { db, calls } = recordingDb();
  assert.equal(await databaseAnswers(db), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].prop, "$queryRaw");
  assert.equal(calls[0].sql, "SELECT 1");
  const source = code("lib/web/health.js");
  assert.equal((source.match(/\$queryRaw/g) ?? []).length, 1);
  assert.doesNotMatch(source, /\$executeRaw|\$transaction|\.(create|update|upsert|delete)\w*\s*\(|INSERT|UPDATE|DELETE|DROP|ALTER/i);
  assert.doesNotMatch(source, /new PrismaClient|PrismaPg|^import /m, "health.js must not create a client or import anything");
});

test("health route: shared read-only client, Node.js runtime, dynamic, not rate-limited", () => {
  const route = code("app/api/health/route.js");
  assert.match(route, /export const runtime = "nodejs";/);
  assert.match(route, /export const dynamic = "force-dynamic";/);
  assert.match(route, /import \{ readOnlyDb \} from "\.\.\/\.\.\/\.\.\/lib\/web\/db\.js";/);
  assert.match(route, /healthResponse\(readOnlyDb\)/);
  assert.doesNotMatch(route, /public-http|publicJson|rate-limit|mistake-store|lib\/prisma\.js|new PrismaClient|PrismaPg|revalidate|use cache/);
  assert.match(route, /export async function GET\(\)/);
  assert.doesNotMatch(route, /export (async )?function (POST|PUT|PATCH|DELETE)/);
  // The shared client it uses opens read-only sessions.
  assert.match(code("lib/web/db.js"), /default_transaction_read_only=on/);
});

test("/lang/status still answers as before", async () => {
  const { GET } = await import("../app/lang/status/route.js");
  const response = GET();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { languages: ["en"] });
});

// ------------------------------------------------------- shared DB clients
test("shared clients: the database modules use the registry keys", () => {
  assert.equal(READ_ONLY_DB_KEY, Symbol.for("tapeverdict.webReadOnlyPrisma"));
  assert.equal(MISTAKE_WRITER_KEY, Symbol.for("tapeverdict.mistakeWriter"));
  assert.match(code("lib/web/db.js"), /import \{ READ_ONLY_DB_KEY \} from "\.\/shared-clients\.js";[\s\S]*globalThis\[globalKey\]/);
  assert.match(code("lib/web/mistake-store.js"), /import \{ MISTAKE_WRITER_KEY \} from "\.\/shared-clients\.js";[\s\S]*const KEY = MISTAKE_WRITER_KEY;/);
});

test("shared clients: disconnects each created client once, skips absent ones, survives a failure", async () => {
  const disconnects = { ro: 0, mw: 0 };
  const scope = {
    [READ_ONLY_DB_KEY]: { $disconnect: async () => { disconnects.ro++; } },
    [MISTAKE_WRITER_KEY]: { $disconnect: async () => { disconnects.mw++; throw SECRET_ERROR; } },
  };
  const result = await disconnectSharedClients(scope);
  assert.deepEqual(result, { disconnected: 1, failed: 1 });
  assert.deepEqual(disconnects, { ro: 1, mw: 1 });
  for (const key of SHARED_CLIENT_KEYS) assert.equal(scope[key], undefined, "removed from the registry");
  assert.deepEqual(await disconnectSharedClients(scope), { disconnected: 0, failed: 0 }, "second call does nothing");
  assert.deepEqual(await disconnectSharedClients({}), { disconnected: 0, failed: 0 }, "never-created clients are skipped");
});

// ----------------------------------------------------------------- shutdown
function fakeServer({ closes = true } = {}) {
  const s = { closeCalls: 0, idleCalls: 0, allCalls: 0 };
  s.close = (cb) => { s.closeCalls++; if (closes) setImmediate(() => cb()); };
  s.closeIdleConnections = () => { s.idleCalls++; };
  s.closeAllConnections = () => { s.allCalls++; };
  return s;
}
const quietLog = () => { const lines = { log: [], error: [] }; return { lines, log: { log: (m) => lines.log.push(m), error: (m) => lines.error.push(m) } }; };

test("shutdown: runs once; repeated signals reuse it; exits 0 after disconnecting", async () => {
  const server = fakeServer();
  const order = [];
  const exits = [];
  const { lines, log } = quietLog();
  const shutdown = createGracefulShutdown({
    server, log,
    closeApp: async () => { order.push("app"); },
    disconnect: async () => { order.push("db"); return { disconnected: 2, failed: 0 }; },
    exit: (c) => exits.push(c),
  });
  const first = shutdown("SIGTERM");
  const second = shutdown("SIGINT");
  assert.equal(first, second);
  await first;
  await shutdown("SIGTERM");
  assert.equal(server.closeCalls, 1);
  assert.deepEqual(order, ["app", "db"]);
  assert.deepEqual(exits, [0]);
  assert.equal(lines.error.length, 0);
  assert.equal(lines.log.filter((l) => /received/.test(l)).length, 1);
});

test("shutdown: a client that fails to disconnect exits 1 without leaking error text", async () => {
  const exits = [];
  const { lines, log } = quietLog();
  await createGracefulShutdown({ server: fakeServer(), log, disconnect: async () => { throw SECRET_ERROR; }, exit: (c) => exits.push(c) })("SIGTERM");
  assert.deepEqual(exits, [1]);
  assert.doesNotMatch(lines.error.join("\n"), /hunter2|postgres|db\.internal/);
});

test("shutdown: deadline closes remaining connections, logs once, exits 1, never hangs", async () => {
  const server = fakeServer({ closes: false });
  const exits = [];
  const { lines, log } = quietLog();
  createGracefulShutdown({ server, log, timeoutMs: 40, exit: (c) => exits.push(c) })("SIGTERM");
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(exits, [1]);
  assert.equal(server.allCalls, 1);
  assert.equal(lines.error.length, 1);
  assert.match(lines.error[0], /did not finish within/);
  assert.ok(SHUTDOWN_TIMEOUT_MS < 30_000, "must finish inside the platform's default 30 s shutdown delay");
});

test("shutdown: real server stops accepting, lets the open request finish, then disconnects", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const server = createServer(async (req, res) => {
    if (req.url === "/slow") await gate;
    res.end("done");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const get = (p) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: p, agent: false }, (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => resolve({ status: res.statusCode, body: b })); });
    req.on("error", reject);
    req.end();
  });
  const slow = get("/slow");
  await new Promise((r) => setTimeout(r, 50));

  const events = [];
  const exited = new Promise((resolve) => {
    createGracefulShutdown({
      server, log: quietLog().log, timeoutMs: 5000,
      disconnect: async () => { events.push("db"); return { disconnected: 1, failed: 0 }; },
      exit: (c) => { events.push(`exit ${c}`); resolve(); },
    })("SIGTERM");
  });

  await assert.rejects(get("/new"), /ECONNREFUSED|ECONNRESET/, "new connections are refused");
  assert.deepEqual(events, [], "nothing is disconnected while a request is open");
  release();
  assert.deepEqual(await slow, { status: 200, body: "done" }, "the open request finishes");
  await exited;
  assert.deepEqual(events, ["db", "exit 0"]);
  assert.equal(server.listening, false);
});

test("shutdown handlers: installed once per process for SIGTERM and SIGINT", async () => {
  const proc = new EventEmitter();
  const seen = [];
  const shutdown = (signal) => { seen.push(signal); };
  assert.equal(installShutdownHandlers(shutdown, proc), true);
  assert.equal(installShutdownHandlers(shutdown, proc), false);
  assert.deepEqual(SHUTDOWN_SIGNALS, ["SIGTERM", "SIGINT"]);
  assert.equal(proc.listenerCount("SIGTERM"), 1);
  assert.equal(proc.listenerCount("SIGINT"), 1);
  proc.emit("SIGTERM");
  proc.emit("SIGINT");
  assert.deepEqual(seen, ["SIGTERM", "SIGINT"]);
});

test("server.js wires shutdown to the shared clients; scanner signal handling untouched", () => {
  const server = code("server.js");
  assert.match(server, /installShutdownHandlers\(createGracefulShutdown\(\{/);
  assert.match(server, /closeApp: \(\) => app\.close\(\)/);
  assert.match(server, /disconnect: \(\) => disconnectSharedClients\(globalThis\)/);
  assert.doesNotMatch(server, /lib\/web\/db\.js|mistake-store|lib\/prisma\.js|new PrismaClient|PrismaPg/, "server.js opens no database client");
  assert.doesNotMatch(server, /process\.(on|once)\(/, "signals are registered only through installShutdownHandlers");
  const scanner = code("scripts/phase5-scan.js");
  assert.match(scanner, /process\.once\("SIGTERM"/);
  assert.match(scanner, /process\.once\("SIGINT"/);
  assert.doesNotMatch(scanner, /server-shutdown/);
});
