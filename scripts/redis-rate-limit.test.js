// Shared (Redis) request limiting for the public links. Deterministic: a mocked
// Redis with a fake clock, plus real ioredis clients that never reach a server
// (lazy, or a closed loopback port). No network, no secrets.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Redis from "ioredis";
import { createGracefulShutdown } from "../lib/server-shutdown.js";
import { CLIENT_HEADER, clientAddress, clientKeyFromHeaders, PublicRateLimiter } from "../lib/web/rate-limit.js";
import {
  createPublicLimiter, hashedCallerKey, MESSAGES, RATE_COMMAND, RATE_KEY_PREFIX, RATE_SCRIPT, rateKeys,
  RedisConfigError, redisOptionsFromUrl, RedisRateLimiter, ResilientRateLimiter, sharedRedisClient,
} from "../lib/web/redis-rate-limit.js";
import { disconnectSharedClients, REDIS_CLIENT_KEY, SHARED_CLIENT_KEYS } from "../lib/web/shared-clients.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SECRET_PASSWORD = "Sup3r-S3cret-Pa55word";
const SECRET_HOST = "secret-host-1234.example.invalid";
const SECRET_URL = `rediss://default:${SECRET_PASSWORD}@${SECRET_HOST}:6379`;
const LIMITS = { perClient: 120, global: 3000, windowSeconds: 60 };

// ------------------------------------------------------------------ mock Redis

/** One Redis keyspace with expiry on an injectable clock (shared by clients). */
class FakeRedisServer {
  constructor(now = () => 0) {
    this.now = now;
    this.data = new Map(); // key -> { value, expiresAt|null }
    this.scriptCalls = 0;
  }
  live(key) {
    const entry = this.data.get(key);
    if (entry && entry.expiresAt !== null && entry.expiresAt <= this.now()) this.data.delete(key);
    return this.data.get(key);
  }
  incr(key) {
    const entry = this.live(key) ?? { value: 0, expiresAt: null };
    entry.value += 1;
    this.data.set(key, entry);
    return entry.value;
  }
  pttl(key) {
    const entry = this.live(key);
    if (!entry) return -2;
    return entry.expiresAt === null ? -1 : entry.expiresAt - this.now();
  }
  pexpire(key, ms) {
    const entry = this.live(key);
    if (entry) entry.expiresAt = this.now() + ms;
  }
  // Line-for-line translation of RATE_SCRIPT; runs synchronously, i.e.
  // atomically, as Redis runs a Lua script.
  runRateScript([clientKey, globalKey], [windowArg, clientLimitArg, globalLimitArg]) {
    this.scriptCalls++;
    const window = Number(windowArg);
    const hit = (key) => {
      const count = this.incr(key);
      let ttl = this.pttl(key);
      if (count === 1 || ttl < 0) {
        this.pexpire(key, window);
        ttl = window;
      }
      return [count, ttl];
    };
    const [c, cttl] = hit(clientKey);
    if (c > Number(clientLimitArg)) return [0, c, cttl];
    const [g, gttl] = hit(globalKey);
    if (g > Number(globalLimitArg)) return [1, g, gttl];
    return [2, c, cttl];
  }
}

/** Enough of an ioredis client for the limiter, the registry and shutdown. */
class FakeRedisClient extends EventEmitter {
  constructor(server, { status = "ready" } = {}) {
    super();
    this.server = server;
    this.status = status;
    this.calls = { connect: 0, quit: 0, disconnect: 0, defineCommand: 0 };
    this.fail = null; // Error to throw from the next script calls
    this.quitHangs = false;
  }
  defineCommand(name, { numberOfKeys, lua }) {
    this.calls.defineCommand++;
    assert.equal(numberOfKeys, 2);
    assert.equal(lua, RATE_SCRIPT);
    this[name] = async (...args) => {
      await new Promise((resolve) => setImmediate(resolve)); // interleave callers
      if (this.status !== "ready") throw new Error("Stream isn't writeable and enableOfflineQueue options is false");
      if (this.fail) throw this.fail;
      return this.server.runRateScript(args.slice(0, numberOfKeys), args.slice(numberOfKeys));
    };
  }
  async connect() {
    this.calls.connect++;
    this.status = "ready";
    this.emit("ready");
  }
  async quit() {
    this.calls.quit++;
    if (this.quitHangs) return new Promise(() => {});
    this.status = "end";
    return "OK";
  }
  disconnect() {
    this.calls.disconnect++;
    this.status = "end";
  }
}

const quietLog = () => {
  const lines = [];
  return { lines, log: { info: (m) => lines.push(["info", m]), warn: (m) => lines.push(["warn", m]), error: (m) => lines.push(["error", m]), log: (m) => lines.push(["log", m]) } };
};

function redisLimiter({ server, perClient = 120, global = 3000, windowMs = 60_000, status = "ready" } = {}) {
  const client = new FakeRedisClient(server, { status });
  return { client, limiter: new RedisRateLimiter({ client, perClient, global, windowMs }) };
}

// ------------------------------------------------------------------ configuration

test("TLS: rediss:// URLs enable TLS with host-name verification and decoded credentials", () => {
  const options = redisOptionsFromUrl("rediss://user%40x:p%3Ass@cache.example.com:6380/2");
  assert.equal(options.host, "cache.example.com");
  assert.equal(options.port, 6380);
  assert.equal(options.username, "user@x");
  assert.equal(options.password, "p:ss");
  assert.equal(options.db, 2);
  assert.deepEqual(options.tls, { servername: "cache.example.com" }, "TLS on; Node verifies the certificate and host name by default");
  assert.equal(options.tls.rejectUnauthorized, undefined, "certificate verification is never disabled");
  assert.equal(redisOptionsFromUrl("rediss://h.example.com").port, 6379);
  // Fail fast while disconnected; reconnect in the background; one shared connection.
  assert.equal(options.lazyConnect, true);
  assert.equal(options.enableOfflineQueue, false);
  assert.equal(options.maxRetriesPerRequest, 0);
  assert.ok(options.commandTimeout > 0 && options.commandTimeout <= 1000);
  assert.ok(options.retryStrategy(1) > 0 && options.retryStrategy(1000) === 5000, "never gives up, capped backoff");
});

test("TLS: plain redis:// only for a loopback host; bad URLs fail without echoing the URL", () => {
  assert.equal(redisOptionsFromUrl("redis://localhost:6379").tls, undefined);
  assert.equal(redisOptionsFromUrl("redis://127.0.0.1").host, "127.0.0.1");
  for (const bad of [`redis://default:${SECRET_PASSWORD}@${SECRET_HOST}:6379`, "http://x.example.com", "not a url", "", `rediss://${SECRET_HOST}/notanumber`]) {
    assert.throws(() => redisOptionsFromUrl(bad), (error) => {
      assert.ok(error instanceof RedisConfigError);
      assert.doesNotMatch(error.message, new RegExp(`${SECRET_PASSWORD}|${SECRET_HOST}`));
      return true;
    });
  }
});

test("client: one lazy shared client per process, registered for shutdown; none without REDIS_URL", async () => {
  const scope = {};
  let constructed = 0;
  const server = new FakeRedisServer();
  class Counting extends FakeRedisClient { constructor(options) { super(server, { status: "wait" }); constructed++; this.options = options; } }
  assert.equal(sharedRedisClient({ url: undefined, RedisClass: Counting, scope }), null);
  assert.equal(constructed, 0, "no URL: no client");
  const a = sharedRedisClient({ url: SECRET_URL, RedisClass: Counting, scope });
  const b = sharedRedisClient({ url: SECRET_URL, RedisClass: Counting, scope });
  assert.equal(a, b);
  assert.equal(constructed, 1, "created once");
  assert.equal(scope[REDIS_CLIENT_KEY], a, "kept in the shared-client registry");
  assert.ok(SHARED_CLIENT_KEYS.includes(REDIS_CLIENT_KEY));
  assert.ok(a.listenerCount("error") >= 1, "errors are always handled (ioredis would print them otherwise)");
  assert.deepEqual(a.options.tls, { servername: SECRET_HOST });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(a.calls.connect, 1, "connects once, in the background");
  // Many limiter checks reuse the same connection.
  const limiter = createPublicLimiter({ limits: LIMITS, env: { REDIS_URL: SECRET_URL }, RedisClass: Counting, scope, log: quietLog().log });
  for (let i = 0; i < 25; i++) await limiter.check(`caller-${i}`);
  assert.equal(constructed, 1, "no connection per request");
  assert.equal(server.scriptCalls, 25);
});

test("local development: without REDIS_URL the existing in-memory limiter is used and Redis is never touched", () => {
  const scope = {};
  class Forbidden { constructor() { throw new Error("must not construct a Redis client"); } }
  const limiter = createPublicLimiter({ limits: LIMITS, env: {}, RedisClass: Forbidden, scope });
  assert.ok(limiter instanceof PublicRateLimiter);
  assert.equal(scope[REDIS_CLIENT_KEY], undefined);
  const results = Array.from({ length: 121 }, () => limiter.check("a"));
  assert.equal(results.filter((r) => r.allowed).length, 120);
  assert.equal(results[120].retryAfter, 60);
});

test("misconfigured REDIS_URL (plain redis:// to a remote host): in-memory limits, one secret-free warning", () => {
  const { lines, log } = quietLog();
  const scope = {};
  const limiter = createPublicLimiter({ limits: LIMITS, env: { REDIS_URL: `redis://default:${SECRET_PASSWORD}@${SECRET_HOST}:6379` }, RedisClass: Redis, scope, log });
  assert.ok(limiter instanceof PublicRateLimiter);
  assert.equal(scope[REDIS_CLIENT_KEY], undefined, "no client created");
  assert.deepEqual(lines, [["warn", MESSAGES.misconfigured]]);
});

// ------------------------------------------------------------------ policy and semantics

test("caller identity: keys come from the server-attached caller address, hashed and namespaced", () => {
  const secret = "per-process-secret";
  const headersFor = (value) => new Headers(value === undefined ? {} : { [CLIENT_HEADER]: value });
  // Unchanged identification: TCP peer by default; Nth X-Forwarded-For entry from the right behind N trusted proxies.
  assert.equal(clientAddress("10.0.0.1", "198.51.100.7", 0), "10.0.0.1", "X-Forwarded-For ignored without trusted hops");
  assert.equal(clientAddress("10.0.0.1", "198.51.100.7", 1), "198.51.100.7");
  assert.equal(clientAddress("10.0.0.1", "203.0.113.5, 198.51.100.7", 2), "203.0.113.5");
  assert.equal(clientAddress("::ffff:192.0.2.4", undefined, 0), "192.0.2.4");
  assert.equal(clientKeyFromHeaders(headersFor(`${secret} 203.0.113.9`), secret), "203.0.113.9");
  assert.equal(clientKeyFromHeaders(headersFor("forged 203.0.113.9"), secret), "unidentified", "client-sent values are ignored");
  const [clientKey, globalKey] = rateKeys("203.0.113.9");
  assert.equal(globalKey, `${RATE_KEY_PREFIX}:{public}:g`);
  assert.equal(clientKey, `${RATE_KEY_PREFIX}:{public}:c:${hashedCallerKey("203.0.113.9")}`);
  assert.ok(clientKey.startsWith("tapeverdict:rate:v1:"));
  assert.doesNotMatch(clientKey, /203\.0\.113\.9/, "no raw address in Redis");
  assert.notEqual(rateKeys("203.0.113.9")[0], rateKeys("203.0.113.10")[0], "callers are separate");
  assert.equal(rateKeys("203.0.113.9")[0], rateKeys("203.0.113.9")[0], "stable across processes");
});

test("policy: 120 requests per window per caller, then 429 data with Retry-After; others unaffected", async () => {
  let now = 1_000_000;
  const server = new FakeRedisServer(() => now);
  const { limiter } = redisLimiter({ server });
  const results = [];
  for (let i = 0; i < 121; i++) results.push(await limiter.check("203.0.113.9"));
  assert.equal(results.filter((r) => r.allowed).length, 120);
  assert.deepEqual(results[0], { allowed: true, limit: 120, remaining: 119, resetSeconds: 60, retryAfter: null, scope: "client" });
  assert.equal(results[119].remaining, 0);
  assert.deepEqual(results[120], { allowed: false, limit: 120, remaining: 0, resetSeconds: 60, retryAfter: 60, scope: "client" });
  now += 59_001;
  const late = await limiter.check("203.0.113.9");
  assert.equal(late.retryAfter, 1, "rounds up, never 0");
  assert.equal((await limiter.check("198.51.100.1")).allowed, true, "another caller has its own window");
});

test("parity: identical results to the in-memory limiter for the same request sequence", async () => {
  let now = 5_000;
  const memory = new PublicRateLimiter({ perClient: 3, global: 7, windowMs: 10_000, now: () => now });
  const { limiter } = redisLimiter({ server: new FakeRedisServer(() => now), perClient: 3, global: 7, windowMs: 10_000 });
  const sequence = ["a", "a", "a", "a", "b", "b", "c", "d", "e", "e", "f", "a", "+4500", "b", "g", "+5600", "a", "a", "h", "+20000", "a"];
  for (const step of sequence) {
    if (step.startsWith("+")) { now += Number(step.slice(1)); continue; }
    assert.deepEqual(await limiter.check(step), memory.check(step), `step ${step} at ${now}`);
  }
});

test("atomic: 400 concurrent requests from one caller allow exactly 120", async () => {
  const server = new FakeRedisServer(() => 0);
  const { limiter } = redisLimiter({ server });
  const results = await Promise.all(Array.from({ length: 400 }, () => limiter.check("203.0.113.9")));
  assert.equal(results.filter((r) => r.allowed).length, 120);
  assert.deepEqual([...new Set(results.filter((r) => r.allowed).map((r) => r.remaining))].length, 120, "every allowed request saw a distinct count");
});

test("expiry and reset: every key gets the window as its TTL; a new window starts after it ends", async () => {
  let now = 0;
  const server = new FakeRedisServer(() => now);
  const { limiter } = redisLimiter({ server });
  for (let i = 0; i < 121; i++) await limiter.check("a");
  for (const [key, entry] of server.data) assert.equal(entry.expiresAt, 60_000, `${key} expires`);
  assert.equal((await limiter.check("a")).allowed, false);
  now = 60_000;
  const fresh = await limiter.check("a");
  assert.deepEqual(fresh, { allowed: true, limit: 120, remaining: 119, resetSeconds: 60, retryAfter: null, scope: "client" });
  // A key left without a TTL (e.g. written by something else) gets one.
  server.data.set(rateKeys("b")[0], { value: 5, expiresAt: null });
  await limiter.check("b");
  assert.equal(server.data.get(rateKeys("b")[0]).expiresAt, 120_000);
});

test("global window: counted only after the caller window accepts; refusal reports the global window", async () => {
  const server = new FakeRedisServer(() => 0);
  const { limiter } = redisLimiter({ server, perClient: 2, global: 3 });
  assert.deepEqual(await Promise.all(["a", "a", "a"].map((k) => limiter.check(k))).then((r) => r.map((x) => x.allowed)), [true, true, false]);
  assert.equal(server.data.get(rateKeys("a")[1]).value, 2, "the refused request did not count globally");
  assert.equal((await limiter.check("b")).allowed, true);
  const refused = await limiter.check("c");
  assert.deepEqual(refused, { allowed: false, limit: 3, remaining: 0, resetSeconds: 60, retryAfter: 60, scope: "global" });
});

test("multiple application instances share the same Redis counters", async () => {
  const server = new FakeRedisServer(() => 0);
  const one = redisLimiter({ server }).limiter;
  const two = redisLimiter({ server }).limiter;
  const results = [];
  for (let i = 0; i < 60; i++) results.push(await one.check("203.0.113.9"), await two.check("203.0.113.9"));
  assert.equal(results.filter((r) => r.allowed).length, 120);
  assert.equal((await one.check("203.0.113.9")).allowed, false);
  assert.equal((await two.check("203.0.113.9")).allowed, false, "the limit is shared, not per instance");
});

// ------------------------------------------------------------------ failure and recovery

test("Redis unavailable: in-memory limits keep protecting (120), one warning; recovery restores shared limits", async () => {
  const server = new FakeRedisServer(() => 0);
  const client = new FakeRedisClient(server, { status: "ready" });
  const { lines, log } = quietLog();
  const memory = new PublicRateLimiter({ perClient: 120, global: 3000, windowMs: 60_000, now: () => 0 });
  const limiter = new ResilientRateLimiter({ client, redis: new RedisRateLimiter({ client, perClient: 120, global: 3000 }), memory, log, firstConnectWaitMs: 50 });
  assert.equal((await limiter.check("a")).allowed, true);
  assert.equal(lines.length, 0);

  client.status = "reconnecting"; // connection lost
  const during = [];
  for (let i = 0; i < 130; i++) during.push(await limiter.check("b"));
  assert.equal(during.filter((r) => r.allowed).length, 120, "still limited while Redis is down");
  assert.deepEqual(during[120], { allowed: false, limit: 120, remaining: 0, resetSeconds: 60, retryAfter: 60, scope: "client" });
  assert.deepEqual(lines, [["warn", MESSAGES.unavailable]], "exactly one warning for the outage");

  client.status = "ready"; // reconnected
  const after = await limiter.check("b");
  assert.equal(after.allowed, true, "Redis counts again (b never reached Redis during the outage)");
  assert.deepEqual(lines.at(-1), ["info", MESSAGES.restored]);
  assert.equal(lines.length, 2);

  client.fail = Object.assign(new Error(`Command timed out talking to ${SECRET_HOST}`), { code: "ETIMEDOUT" });
  assert.equal((await limiter.check("c")).allowed, true, "a failing command falls back too");
  assert.deepEqual(lines.at(-1), ["warn", MESSAGES.unavailable]);
  assert.match(MESSAGES.unavailable, /degraded/);
});

test("first connection: early requests wait briefly for Redis; if it never comes, fall back without hanging", async () => {
  const server = new FakeRedisServer(() => 0);
  const slow = new FakeRedisClient(server, { status: "connecting" });
  const { lines, log } = quietLog();
  const memory = new PublicRateLimiter({ perClient: 120, global: 3000 });
  const limiter = new ResilientRateLimiter({ client: slow, redis: new RedisRateLimiter({ client: slow, perClient: 120, global: 3000 }), memory, log, firstConnectWaitMs: 1000 });
  setTimeout(() => { slow.status = "ready"; slow.emit("ready"); }, 20);
  await Promise.all([limiter.check("a"), limiter.check("a")]);
  assert.equal(server.scriptCalls, 2, "both went to Redis once it was ready");
  assert.equal(lines.length, 0, "no warning for a normal start-up");

  const never = new FakeRedisClient(server, { status: "connecting" });
  const quiet = quietLog();
  const fallback = new ResilientRateLimiter({ client: never, redis: new RedisRateLimiter({ client: never, perClient: 120, global: 3000 }), memory: new PublicRateLimiter({ perClient: 120, global: 3000 }), log: quiet.log, firstConnectWaitMs: 30 });
  const started = Date.now();
  assert.equal((await fallback.check("a")).allowed, true);
  assert.ok(Date.now() - started < 1000);
  await fallback.check("a");
  assert.deepEqual(quiet.lines, [["warn", MESSAGES.unavailable]]);
});

test("real ioredis, Redis refusing connections: keeps reconnecting, prints nothing, shutdown stops reconnecting", async () => {
  // A loopback "Redis" that accepts and immediately drops every connection.
  let attempts = 0;
  const sockets = new Set();
  const fake = createServer((socket) => { attempts++; sockets.add(socket); socket.destroy(); });
  const port = await new Promise((resolve) => fake.listen(0, "127.0.0.1", () => resolve(fake.address().port)));
  const printed = [];
  const original = { error: console.error, warn: console.warn, log: console.log, info: console.info };
  for (const k of Object.keys(original)) console[k] = (...args) => printed.push(args.join(" "));
  const scope = {};
  try {
    const limiter = createPublicLimiter({ limits: LIMITS, env: { REDIS_URL: `redis://default:${SECRET_PASSWORD}@127.0.0.1:${port}` }, scope, log: quietLog().log });
    const client = scope[REDIS_CLIENT_KEY];
    assert.ok(client instanceof Redis);
    const result = await limiter.check("203.0.113.9");
    assert.equal(result.allowed, true, "the in-memory fallback answered");
    assert.ok(attempts >= 2, `ioredis kept reconnecting (${attempts} attempts)`);
    assert.notEqual(client.status, "ready");
    assert.deepEqual(await disconnectSharedClients(scope), { disconnected: 1, failed: 0 });
    assert.equal(scope[REDIS_CLIENT_KEY], undefined);
    const afterShutdown = attempts;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(attempts, afterShutdown, "no reconnection after shutdown");
  } finally {
    Object.assign(console, original);
    await new Promise((resolve) => fake.close(resolve));
  }
  assert.deepEqual(printed, [], "ioredis printed nothing (no host, port or password)");
});

test("real ioredis, rediss:// URL: TLS configured and nothing connects until asked", async () => {
  const client = new Redis(redisOptionsFromUrl(SECRET_URL));
  try {
    assert.equal(client.status, "wait", "lazy: no connection yet");
    assert.equal(client.options.tls.servername, SECRET_HOST);
    assert.equal(client.options.enableOfflineQueue, false);
  } finally {
    client.disconnect();
  }
  assert.equal(client.status, "end");
});

// ------------------------------------------------------------------ shutdown

test("shutdown: a connected Redis client QUITs once; a never-created one is not created", async () => {
  const client = new FakeRedisClient(new FakeRedisServer(), { status: "ready" });
  const scope = { [REDIS_CLIENT_KEY]: client };
  assert.deepEqual(await disconnectSharedClients(scope), { disconnected: 1, failed: 0 });
  assert.equal(client.calls.quit, 1);
  assert.equal(client.calls.disconnect, 0);
  assert.equal(scope[REDIS_CLIENT_KEY], undefined);
  assert.deepEqual(await disconnectSharedClients(scope), { disconnected: 0, failed: 0 }, "idempotent");
  assert.equal(client.calls.quit, 1);
  assert.deepEqual(await disconnectSharedClients({}), { disconnected: 0, failed: 0 }, "nothing to close, nothing created");
});

test("shutdown: a disconnected client is dropped without QUIT; a hanging QUIT is bounded", async () => {
  const offline = new FakeRedisClient(new FakeRedisServer(), { status: "reconnecting" });
  assert.deepEqual(await disconnectSharedClients({ [REDIS_CLIENT_KEY]: offline }), { disconnected: 1, failed: 0 });
  assert.deepEqual(offline.calls, { connect: 0, quit: 0, disconnect: 1, defineCommand: 0 }, "no reconnect just to close");
  const hanging = new FakeRedisClient(new FakeRedisServer(), { status: "ready" });
  hanging.quitHangs = true;
  const started = Date.now();
  assert.deepEqual(await disconnectSharedClients({ [REDIS_CLIENT_KEY]: hanging }, undefined, { redisQuitTimeoutMs: 50 }), { disconnected: 0, failed: 1 });
  assert.ok(Date.now() - started < 1000);
  assert.equal(hanging.calls.disconnect, 1, "dropped after the timeout");
});

test("shutdown: SIGTERM path closes Redis with the database clients, once, logging no secrets", async () => {
  const redis = new FakeRedisClient(new FakeRedisServer(), { status: "ready" });
  let prisma = 0;
  const scope = { [REDIS_CLIENT_KEY]: redis, [SHARED_CLIENT_KEYS[0]]: { $disconnect: async () => { prisma++; } } };
  const { lines, log } = quietLog();
  const exits = [];
  const server = { close: (cb) => cb(), closeIdleConnections() {}, closeAllConnections() {} };
  const shutdown = createGracefulShutdown({ server, disconnect: () => disconnectSharedClients(scope), log, exit: (code) => exits.push(code) });
  await Promise.all([shutdown("SIGTERM"), shutdown("SIGINT"), shutdown("SIGTERM")]);
  assert.deepEqual(exits, [0]);
  assert.equal(redis.calls.quit, 1);
  assert.equal(prisma, 1);
  assert.doesNotMatch(JSON.stringify(lines), new RegExp(`${SECRET_PASSWORD}|${SECRET_HOST}`));
});

// ------------------------------------------------------------------ leakage and wiring

test("no credential, host or caller address leaks into any log line", async () => {
  const { lines, log } = quietLog();
  const server = new FakeRedisServer(() => 0);
  class Failing extends FakeRedisClient { constructor() { super(server, { status: "wait" }); } async connect() { this.calls.connect++; this.status = "reconnecting"; this.emit("error", new Error(`connect ECONNREFUSED ${SECRET_HOST}:6379 ${SECRET_PASSWORD}`)); throw new Error(SECRET_URL); } }
  const scope = {};
  const limiter = createPublicLimiter({ limits: LIMITS, env: { REDIS_URL: SECRET_URL }, RedisClass: Failing, scope, log });
  limiter.firstConnectWaitMs = 20;
  for (let i = 0; i < 5; i++) await limiter.check("203.0.113.77");
  createPublicLimiter({ limits: LIMITS, env: { REDIS_URL: `redis://u:${SECRET_PASSWORD}@${SECRET_HOST}` }, scope: {}, log });
  const text = JSON.stringify(lines);
  assert.ok(lines.length >= 2);
  for (const secret of [SECRET_PASSWORD, SECRET_HOST, SECRET_URL, "203.0.113.77", "6379"]) assert.ok(!text.includes(secret), `log contains ${secret}`);
  await disconnectSharedClients(scope);
});

test("wiring: public links await the shared limiter; policy, headers and route coverage unchanged; scan lock stays in PostgreSQL", () => {
  const http = readFileSync(path.join(ROOT, "lib/web/public-http.js"), "utf8");
  assert.equal((http.match(/await publicLimiter\(\)\.limiter\.check\(clientKeyFromHeaders\(request\.headers\)\)/g) ?? []).length, 2);
  assert.match(http, /createPublicLimiter\(\{ limits \}\)/);
  assert.match(http, /"RateLimit-Limit": String\(result\.limit\), "RateLimit-Remaining": String\(result\.remaining\), "RateLimit-Reset": String\(result\.resetSeconds\)/);
  assert.match(http, /status: 429/);
  assert.match(http, /"Retry-After": String\(result\.retryAfter\)/);
  const rate = readFileSync(path.join(ROOT, "lib/web/rate-limit.js"), "utf8");
  assert.match(rate, /perClient: 120, global: 3000, windowSeconds: 60/);
  const lock = readFileSync(path.join(ROOT, "lib/phase5-lock.js"), "utf8");
  assert.doesNotMatch(lock, /redis/i, "the scan lock never uses Redis");
  const mistakes = readFileSync(path.join(ROOT, "lib/web/mistakes.js"), "utf8");
  assert.doesNotMatch(mistakes, /redis/i, "the mistake-report limiter is unchanged");
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.dependencies.ioredis, "6.0.0", "pinned exactly");
});
