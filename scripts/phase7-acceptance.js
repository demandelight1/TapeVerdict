// Phase 7 acceptance over real HTTP. Read-only: GET requests (plus refused
// non-GET probes) and a read-only database connection for comparison.
//
// Needs the site running with `npm start` (set TAPEVERDICT_URL if it is not
// http://localhost:3000). For the request-limit checks it also starts two
// short-lived extra servers from the same build on ports 3198 and 3199 with a
// limit of 5 requests per minute, and stops them afterwards.
import "dotenv/config";
import { spawn } from "node:child_process";
import pg from "pg";

const BASE = (process.env.TAPEVERDICT_URL || "http://localhost:3000").replace(/\/$/, "");
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let politeWaits = 0;

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: "tapeverdict-phase7-accept", options: "-c default_transaction_read_only=on -c statement_timeout=60000" });
await db.connect();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
async function snapshot() {
  const out = {};
  for (const table of ["Site", "File", "Sign", "FileCheckRun", "Scan", "MistakeReport"]) {
    out[table] = (await q(`SELECT count(*)::int n, encode(sha256(convert_to(coalesce(string_agg(row_to_json(t)::text, E'\\n' ORDER BY t.id), ''), 'UTF8')), 'hex') s FROM "${table}" t`))[0];
  }
  return out;
}
const before = await snapshot();

/** GET that behaves like a polite client: on 429 it waits Retry-After and tries again. */
async function get(base, path, { headers = {}, polite = true } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const started = performance.now();
    const response = await fetch(`${base}${path}`, { headers, redirect: "manual" });
    const text = await response.text();
    if (response.status === 429 && polite) {
      politeWaits += 1;
      await sleep((Number(response.headers.get("retry-after")) || 5) * 1000 + 250);
      continue;
    }
    return { status: response.status, headers: response.headers, text, ms: Math.round(performance.now() - started), json: () => JSON.parse(text) };
  }
  throw new Error(`still limited: ${path}`);
}

const sites = await q(`SELECT id, address, colour::text AS colour, "autoColour"::text AS auto, "overrideColour"::text AS ov, ("reportFacts" IS NOT NULL) AS has_facts,
  coalesce("reportFacts"#>>'{facts,usesWallet,status}', 'UNKNOWN') AS wallet, coalesce("reportFacts"#>>'{facts,fullyOnChain,status}', 'UNKNOWN') AS onchain,
  ("reportFacts"#>>'{inspection,complete}') AS complete, name, active, "lastChecked"::text AS last_checked FROM "Site" ORDER BY chain, id`);
const expected = (s) => (s.auto == null && !s.has_facts && s.ov == null ? "NOT_CHECKED" : s.colour);
const KEYS = ["GREEN", "YELLOW", "RED", "GREY", "NOT_CHECKED"];
const dbCounts = Object.fromEntries(KEYS.map((k) => [k, sites.filter((s) => expected(s) === k).length]));
const currentSigns = new Map((await q(`SELECT g."siteId" id, count(*)::int n FROM "Sign" g JOIN "File" f ON f.id = g."fileId"
  WHERE f."changeStatus" <> 'REMOVED' AND f."downloadStatus" IN ('DOWNLOADED_VERIFIED','UNCHANGED_VERIFIED') AND f."integrityStatus" = 'VERIFIED'
    AND f.fingerprint IS NOT NULL AND f."contentSha256" IS NOT NULL AND lower(g."contentSha256") = lower(f."contentSha256") GROUP BY 1`)).map((r) => [r.id, r.n]));
const FORBIDDEN = /"(id|siteId|fileId|containerAddress|reportFacts|autoColour|overrideColour|overrideNote|inventoryStatus|rulesetVersion|inventoryDigest|contentSha256|fingerprint|storagePath|downloadError|downloadStatus|integrityStatus)"|DATABASE_URL|postgres(ql)?:\/\/|\bat [\w.]+ \(|node_modules/;
console.log(`Database: ${sites.length} sites ${JSON.stringify(dbCounts)}`);

// ---------------------------------------------------------------- A. site list
const listed = [];
let firstPage;
let leaks = 0;
for (let page = 1; ; page++) {
  const response = await get(BASE, `/api/v1/sites?page=${page}&perPage=50`);
  if (FORBIDDEN.test(response.text)) leaks += 1;
  const body = response.json();
  if (page === 1) firstPage = { response, body };
  listed.push(...body.sites);
  if (page >= body.totalPages) break;
}
record("site list: 200 JSON with CORS and cache headers", firstPage.response.status === 200 && /application\/json/.test(firstPage.response.headers.get("content-type")) && firstPage.response.headers.get("access-control-allow-origin") === "*" && firstPage.response.headers.get("cache-control") === "public, max-age=60");
record("site list: pagination metadata", firstPage.body.total === sites.length && firstPage.body.perPage === 50 && firstPage.body.totalPages === Math.ceil(sites.length / 50) && listed.length === sites.length && new Set(listed.map((s) => s.address)).size === sites.length, `${listed.length} sites over ${firstPage.body.totalPages} pages`);
record("site list: counts match the database", JSON.stringify(firstPage.body.counts) === JSON.stringify({ all: sites.length, ...dbCounts }), JSON.stringify(firstPage.body.counts));
const PUBLIC_KEYS = "active,address,chain,chainName,checked,lastChecked,links,meaning,name,rating";
const wrongList = sites.filter((s) => {
  const item = listed.find((x) => x.address === s.address);
  return !item || item.rating !== expected(s) || item.checked !== (expected(s) !== "NOT_CHECKED") || Object.keys(item).sort().join(",") !== PUBLIC_KEYS ||
    item.active !== s.active || // Stored as UTC in timestamp without time zone; read as text to avoid local-time parsing.
    (s.last_checked ? Date.parse(`${s.last_checked.replace(" ", "T")}Z`) !== Date.parse(item.lastChecked) : item.lastChecked !== null);
});
record("site list: every site has the stored effective colour and only public fields", wrongList.length === 0, wrongList.slice(0, 3).map((s) => s.address).join(", "));
record("site list: not-checked sites are flagged, never coloured", listed.filter((s) => s.rating === "NOT_CHECKED").every((s) => s.checked === false && s.meaning === "Not yet checked."), `${listed.filter((s) => !s.checked).length} sites`);
record("site list: no private or internal fields", leaks === 0);
for (const [query, want] of [["rating=YELLOW", dbCounts.YELLOW], ["rating=not_checked", dbCounts.NOT_CHECKED], ["chain=196", sites.length], ["chain=56", 0]]) {
  const body = (await get(BASE, `/api/v1/sites?${query}&perPage=200`)).json();
  record(`site list filter ${query}`, body.total === want && body.sites.length === want, `${body.total}`);
}
const badList = await get(BASE, "/api/v1/sites?perPage=500");
record("site list: invalid parameter is 400 with the error shape", badList.status === 400 && badList.json().error?.code === "invalid_parameter");

// ---------------------------------------------------------------- B. reports
const reportProblems = [];
let slowest = 0;
for (const s of sites) {
  const response = await get(BASE, `/api/v1/sites/${s.address}`);
  slowest = Math.max(slowest, response.ms);
  const problems = [];
  if (response.status !== 200) { reportProblems.push(`${s.address}: HTTP ${response.status}`); continue; }
  if (FORBIDDEN.test(response.text)) problems.push("private field");
  const body = response.json();
  const key = expected(s);
  if (body.rating.value !== key) problems.push(`rating ${body.rating.value} != ${key}`);
  if (body.findingCount !== (key === "NOT_CHECKED" ? 0 : currentSigns.get(s.id) ?? 0) || body.findings.length !== body.findingCount) problems.push(`findings ${body.findingCount}`);
  if (body.facts.usesWallet.status !== s.wallet || body.facts.fullyOnChain.status !== s.onchain) problems.push("facts");
  const inspection = key === "NOT_CHECKED" ? "NOT_CHECKED" : s.complete === "true" ? "COMPLETE" : "INCOMPLETE";
  if (body.inspection.status !== inspection) problems.push(`inspection ${body.inspection.status} != ${inspection}`);
  if (body.rating.reviewedByHand !== Boolean(s.ov)) problems.push("override");
  if (body.findings.some((f) => !f.checkId || !f.level || !f.reason || !f.file)) problems.push("finding fields");
  if (problems.length) reportProblems.push(`${s.address}: ${problems.join("; ")}`);
}
record(`report: all ${sites.length} reports match the database (colour, findings, facts, inspection, override)`, reportProblems.length === 0, reportProblems.slice(0, 3).join(" | "));
record("report: each answers quickly", slowest < 5000, `slowest ${slowest} ms`);
const mostId = [...currentSigns.entries()].sort((a, b) => b[1] - a[1])[0];
const most = sites.find((s) => s.id === mostId[0]);
const mostBody = (await get(BASE, `/api/v1/sites/${most.address}`)).json();
record(`report: multiple findings (${most.address}) all returned`, mostBody.findingCount === mostId[1] && new Set(mostBody.findings.map((f) => f.checkId)).size >= 2, `${mostBody.findingCount} findings`);
const unknownBoth = sites.find((s) => s.has_facts && s.wallet === "UNKNOWN" && s.onchain === "UNKNOWN" && s.complete !== "true");
const ub = (await get(BASE, `/api/v1/sites/${unknownBoth.address}`)).json();
record(`report: UNKNOWN facts and incomplete inspection (${unknownBoth.address})`, ub.facts.usesWallet.status === "UNKNOWN" && ub.facts.fullyOnChain.status === "UNKNOWN" && ub.inspection.status === "INCOMPLETE" && ub.inspection.problemCount > 0);
const unknown = await get(BASE, "/api/v1/sites/1.2.999999.tape");
record("report: unknown site is 404 with the error shape", unknown.status === 404 && unknown.json().error.code === "not_found" && unknown.headers.get("cache-control") === "no-store");
const invalid = await get(BASE, "/api/v1/sites/not-an-address");
record("report: invalid address is 400 with the error shape", invalid.status === 400 && invalid.json().error.code === "invalid_address");
const gateway = await get(BASE, "/api/v1/sites/1-2-344.tapekit.org");
record("report: gateway form resolves to the canonical site", gateway.status === 200 && gateway.json().site.address === "1.2.344.tape");
record("report: override with real data", sites.some((s) => s.ov), "NOT TESTABLE with real data: no site has an override (covered by the isolated fixture test)");

// ---------------------------------------------------------------- C. badges
const LABEL = { GREEN: "No danger signs found", YELLOW: "Be careful", RED: "Dangerous", GREY: "Could not check", NOT_CHECKED: "Not checked yet" };
const badgeProblems = [];
for (const s of sites) {
  const response = await get(BASE, `/api/v1/badge/${s.address}.svg`);
  if (response.status !== 200 || !/^image\/svg\+xml/.test(response.headers.get("content-type")) || !response.text.includes(`>${LABEL[expected(s)]}</text>`) ||
    /<script|foreignObject|href=|javascript:/i.test(response.text)) badgeProblems.push(s.address);
}
record(`badge: all ${sites.length} badges show the stored colour as clean SVG`, badgeProblems.length === 0, badgeProblems.slice(0, 5).join(", "));
const badge = await get(BASE, "/api/v1/badge/1.2.223.tape.svg");
record("badge: SVG headers (content type, sandbox CSP, nosniff, cache)", /^image\/svg\+xml/.test(badge.headers.get("content-type")) && /default-src 'none'.*sandbox/.test(badge.headers.get("content-security-policy") ?? "") && badge.headers.get("x-content-type-options") === "nosniff" && badge.headers.get("cache-control") === "public, max-age=300", badge.headers.get("content-security-policy"));
const revalidate = await get(BASE, "/api/v1/badge/1.2.223.tape.svg", { headers: { "If-None-Match": badge.headers.get("etag") } });
record("badge: ETag revalidation answers 304 while unchanged", revalidate.status === 304);
const unknownBadge = await get(BASE, "/api/v1/badge/1.2.999999.tape.svg");
record("badge: unknown site is a 404 SVG", unknownBadge.status === 404 && unknownBadge.text.includes(">Unknown site</text>"));
const badBadge = await get(BASE, "/api/v1/badge/%3Cscript%3E.svg");
record("badge: invalid address is a 400 SVG with nothing reflected", badBadge.status === 400 && !badBadge.text.includes("<script"));

// ---------------------------------------------------------------- read-only
let refused = 0;
for (const path of ["/api/v1/sites", "/api/v1/sites/1.2.344.tape", "/api/v1/badge/1.2.344.tape.svg"]) {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const response = await fetch(`${BASE}${path}`, { method, body: method === "DELETE" ? undefined : "{}", headers: { "content-type": "application/json" } });
    await response.text();
    if (response.status === 405) refused += 1;
  }
}
record("public links refuse every non-GET method (405)", refused === 12, `${refused}/12`);
const demo = await get(BASE, "/api-demo.html");
record("separate test page is a static file served as-is", demo.status === 200 && demo.text.includes("/api-demo.js") && !demo.text.includes("__next"));

// ---------------------------------------------------------------- D. request limits (extra servers)
function startServer(port, env) {
  const child = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server on ${port} did not start`)), 30000);
    child.stdout.on("data", (chunk) => { if (String(chunk).includes("ready")) { clearTimeout(timer); resolve(child); } });
    child.on("exit", (code) => reject(new Error(`server on ${port} exited ${code}`)));
  });
}
const proxied = await startServer(3198, { TAPEVERDICT_RATE_LIMIT_PER_CLIENT: "5", TAPEVERDICT_TRUSTED_PROXY_HOPS: "1" });
const direct = await startServer(3199, { TAPEVERDICT_RATE_LIMIT_PER_CLIENT: "5", TAPEVERDICT_TRUSTED_PROXY_HOPS: "0" });
try {
  const P = "http://127.0.0.1:3198";
  const endpoints = [["site list", "/api/v1/sites?perPage=1"], ["report", "/api/v1/sites/1.2.344.tape"], ["badge", "/api/v1/badge/1.2.344.tape.svg"]];
  let caller = 10;
  for (const [name, path] of endpoints) {
    const headers = { "X-Forwarded-For": `198.51.100.${caller++}` };
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await get(P, path, { headers, polite: false })).status);
    const sixth = await get(P, path, { headers, polite: false });
    const retry = Number(sixth.headers.get("retry-after"));
    const reset = Number(sixth.headers.get("ratelimit-reset"));
    let shapeOk;
    if (name === "badge") shapeOk = /^image\/svg\+xml/.test(sixth.headers.get("content-type")) && sixth.text.includes(">Try again later</text>");
    else { const body = sixth.json(); shapeOk = body.error?.code === "rate_limited" && body.error.retryAfter === retry && /Please wait \d+ seconds?/.test(body.error.message); }
    record(`${name}: 5 requests succeed, the 6th is refused with 429`, statuses.every((s) => s === 200) && sixth.status === 429, statuses.join(","));
    record(`${name}: Retry-After is a whole number of seconds within the window and matches RateLimit-Reset`, Number.isInteger(retry) && retry >= 1 && retry <= 60 && retry === reset, `Retry-After ${retry}`);
    record(`${name}: polite refusal body, no internal details`, shapeOk && !FORBIDDEN.test(sixth.text) && sixth.headers.get("cache-control") === "no-store");
  }
  const exhausted = { "X-Forwarded-For": "198.51.100.10" };
  const fresh = { "X-Forwarded-For": "6.6.6.6, 203.0.113.50" };
  record("different callers are tracked independently", (await get(P, "/api/v1/sites?perPage=1", { headers: exhausted, polite: false })).status === 429 &&
    (await get(P, "/api/v1/sites?perPage=1", { headers: fresh, polite: false })).status === 200);
  // With no trusted proxy, made-up X-Forwarded-For values must not create new callers.
  const D = "http://127.0.0.1:3199";
  const spoofed = [];
  for (let i = 0; i < 7; i++) spoofed.push((await get(D, "/api/v1/sites?perPage=1", { headers: { "X-Forwarded-For": `192.0.2.${i}`, "X-Tapeverdict-Client": `forged 192.0.2.${i}` }, polite: false })).status);
  record("forged X-Forwarded-For or client headers do not bypass the limit", spoofed.slice(0, 5).every((s) => s === 200) && spoofed.slice(5).every((s) => s === 429), spoofed.join(","));
  const page = await get(D, "/");
  record("website pages are not limited", page.status === 200);
} finally {
  proxied.kill();
  direct.kill();
}

// ---------------------------------------------------------------- no writes
const after = await snapshot();
const changed = Object.keys(before).filter((table) => JSON.stringify(before[table]) !== JSON.stringify(after[table]));
record("no database table changed", changed.length === 0, changed.join(", ") || Object.entries(after).map(([t, v]) => `${t}=${v.n}`).join(" "));
const latest = (await q(`SELECT id, status FROM "Scan" ORDER BY id DESC LIMIT 1`))[0];
record("no scan was started", after.Scan.n === before.Scan.n, `latest Scan #${latest.id} ${latest.status}`);
await db.end();
console.log(`(the polite client waited out the main server's limit ${politeWaits} time(s))`);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exitCode = failed.length ? 1 : 0;
