// Phase 7 public links: unit tests with in-memory fixtures. No database, no
// network, no live records.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { badgeResponse, escapeXml, publicReport, renderBadge, siteListResponse, siteReportResponse } from "../lib/web/public-api.js";
import { badgeSnippet, configuredPublicUrl, requestOrigin } from "../lib/web/public-url.js";
import { clientAddress, clientKeyFromHeaders, FixedWindowLimiter, limitsFromEnv, PublicRateLimiter } from "../lib/web/rate-limit.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------- fixtures
const base = { chain: 196, name: null, description: null, active: true, overrideColour: null, overrideNote: null, lastChanged: null, lastChecked: null, containerAddress: "0xabc", inventoryStatus: "COMPLETE" };
const rated = (id, colour, extra = {}) => ({ ...base, id, address: `${id}.2.1.tape`, colour, autoColour: colour, reportFacts: { version: 2, rulesetVersion: "secret-ruleset", inventoryDigest: "secret-digest" }, lastChecked: new Date("2026-11-25T10:00:00Z"), ...extra });
const unrated = (id) => ({ ...base, id, address: `${id}.2.1.tape`, colour: "GREY", autoColour: null, reportFacts: null });
const SITES = [rated(1, "GREEN", { name: "Alpha" }), rated(2, "YELLOW"), rated(3, "RED"), rated(4, "GREY", { active: false }), unrated(5)];
const list = (query) => siteListResponse(new URLSearchParams(query), async () => SITES);

const PUBLIC_SITE_KEYS = ["active", "address", "chain", "chainName", "checked", "lastChecked", "links", "meaning", "name", "rating"];
const FORBIDDEN = /"(id|siteId|fileId|containerAddress|reportFacts|autoColour|overrideColour|overrideNote|inventoryStatus|rulesetVersion|inventoryDigest|contentSha256|fingerprint|storagePath|downloadError)"|secret-ruleset|secret-digest|DATABASE_URL|postgres/;

test("site list: public fields only, effective colours, not-checked handled honestly", async () => {
  const { status, body, headers } = await list("");
  assert.equal(status, 200);
  assert.equal(headers["Cache-Control"], "public, max-age=60");
  assert.deepEqual(Object.keys(body).sort(), ["counts", "filters", "page", "perPage", "sites", "total", "totalPages", "version"]);
  for (const site of body.sites) assert.deepEqual(Object.keys(site).sort(), PUBLIC_SITE_KEYS);
  assert.deepEqual(body.sites.map((s) => s.rating), ["GREEN", "YELLOW", "RED", "GREY", "NOT_CHECKED"]);
  const notChecked = body.sites[4];
  assert.equal(notChecked.checked, false);
  assert.equal(notChecked.meaning, "Not yet checked.");
  assert.equal(notChecked.lastChecked, null);
  assert.deepEqual(body.counts, { all: 5, GREEN: 1, YELLOW: 1, RED: 1, GREY: 1, NOT_CHECKED: 1 });
  assert.equal(body.sites[3].active, false);
  assert.equal(body.sites[0].name, "Alpha");
  assert.equal(body.sites[1].name, null);
  assert.deepEqual(body.sites[0].links, { report: "/api/v1/sites/1.2.1.tape", badge: "/api/v1/badge/1.2.1.tape.svg", page: "/site/1.2.1.tape" });
  assert.doesNotMatch(JSON.stringify(body), FORBIDDEN);
});

test("site list: pagination, totals and filters", async () => {
  const page1 = (await list("perPage=2")).body;
  assert.deepEqual([page1.total, page1.page, page1.perPage, page1.totalPages, page1.sites.length], [5, 1, 2, 3, 2]);
  const page3 = (await list("perPage=2&page=3")).body;
  assert.deepEqual(page3.sites.map((s) => s.address), ["5.2.1.tape"]);
  const beyond = (await list("perPage=2&page=9")).body;
  assert.deepEqual([beyond.sites.length, beyond.total], [0, 5]);
  const yellow = (await list("rating=yellow")).body;
  assert.deepEqual([yellow.total, yellow.sites[0].rating, yellow.counts.all], [1, "YELLOW", 5]);
  assert.equal((await list("rating=NOT_CHECKED")).body.sites[0].address, "5.2.1.tape");
  assert.equal((await list("chain=56")).body.total, 0);
  for (const bad of ["page=0", "page=x", "perPage=201", "perPage=-1", "rating=PURPLE", "chain=abc"]) {
    const response = await list(bad);
    assert.equal(response.status, 400, bad);
    assert.equal(response.body.error.code, "invalid_parameter");
    assert.equal(response.headers["Cache-Control"], "no-store");
  }
});

const file = (id, filePath, extra = {}) => ({ id, path: filePath, size: 1000, changeStatus: "UNCHANGED", downloadStatus: "UNCHANGED_VERIFIED", integrityStatus: "VERIFIED", fingerprint: "0xf", contentSha256: `0x${id}`, ...extra });
const sign = (id, fileId, checkId, level, hash = `0x${fileId}`) => ({ id, fileId, checkId, level, shortEvidence: `evidence ${id} <b>x</b>`, contentSha256: hash });
const facts = (overrides = {}) => ({
  version: 3, rulesetVersion: "secret-ruleset", inventoryDigest: "secret-digest", colourReason: "Be careful. 3 YELLOW danger signs found.", signCount: 3, historicalSignCount: 1,
  inspection: { status: "COMPLETE", complete: true, reasonCount: 0, incompleteReasons: [] },
  facts: { usesWallet: { status: "YES", evidence: [{ path: "app.js", line: 3, column: 9, fileId: 10, kind: "window.ethereum", detail: "window.ethereum" }] }, fullyOnChain: { status: "UNKNOWN", note: "Some external URLs could not be classified statically", evidence: [], runtime: { status: "UNAVAILABLE" } }, files: { total: 3, checked: 2, binarySkipped: 1, mediaSkipped: 1, otherBinarySkipped: 0, notInspected: { executable: 0, archive: 0, compressed: 0 }, notChecked: 0, checkedBytes: 2000 } },
  evidence: { walletEvidence: [{ fileId: 10 }] },
  ...overrides,
});
const REPORT = {
  site: rated(7, "YELLOW", { name: "Multi ‮findings", reportFacts: facts(), lastChanged: new Date("2026-11-18T22:42:08Z") }),
  files: [file(10, "app.js"), file(11, "index.html"), file(12, "logo.png", { downloadStatus: "SKIPPED_BINARY", integrityStatus: "NOT_CHECKED", contentSha256: null }), file(13, "old.js", { changeStatus: "REMOVED" })],
  signs: [sign(1, 10, "Y3", "YELLOW"), sign(2, 10, "Y1", "YELLOW"), sign(3, 11, "Y6", "YELLOW"), sign(4, 11, "Y3", "YELLOW", "0xold"), sign(5, 13, "R1", "RED")],
};

test("report: known site with several current findings", async () => {
  const { status, body } = await siteReportResponse("7.2.1.tape", async (chain, address) => (chain === 196 && address === "7.2.1.tape" ? REPORT : null));
  assert.equal(status, 200);
  // Version 1 fields are never removed; Phase 9 S5 added derivedContent and payloadGraph.
  assert.deepEqual(Object.keys(body).sort(), ["derivedContent", "facts", "findingCount", "findings", "inspection", "lastChanged", "lastChecked", "olderFindingCount", "payloadGraph", "rating", "site", "version"]);
  assert.equal(body.rating.value, "YELLOW");
  assert.equal(body.rating.meaning, "Be careful.");
  assert.equal(body.findingCount, 3, "stale and removed-file signs are not current");
  assert.deepEqual(body.findings.map((f) => `${f.checkId}@${f.file}`), ["Y1@app.js", "Y3@app.js", "Y6@index.html"]);
  assert.match(body.findings[0].reason, /unlimited tokens/);
  assert.equal(body.findings[0].level, "YELLOW");
  assert.equal(body.findings[0].evidence, "evidence 2 <b>x</b>", "evidence is plain text for the caller to escape");
  assert.equal(body.site.name, "Multi findings", "bidi override removed");
  assert.equal(body.olderFindingCount, 1);
  assert.deepEqual(body.facts.files, { listed: 3, listedBytes: 3000, checked: 2, checkedBytes: 2000, mediaSkipped: 1, otherBinarySkipped: 0, binarySkipped: 1, notInspected: { executable: 0, archive: 0, compressed: 0 }, notChecked: 0, byStatus: { SKIPPED_MEDIA: 1, VERIFIED: 2 } });
  assert.deepEqual(body.facts.usesWallet.evidence, [{ file: "app.js", line: 3, kind: "window.ethereum", detail: "window.ethereum" }]);
  assert.deepEqual(body.inspection, { status: "COMPLETE", complete: true, problemCount: 0, problems: [] });
  assert.equal(body.lastChanged, "2026-11-18T22:42:08.000Z");
  assert.doesNotMatch(JSON.stringify(body), FORBIDDEN);
});

test("report: unknown site is 404 and invalid input is 400", async () => {
  const unknown = await siteReportResponse("1.2.999999.tape", async () => null);
  assert.equal(unknown.status, 404);
  assert.deepEqual(unknown.body, { error: { code: "not_found", message: "TapeVerdict has no record of 1.2.999999.tape on X Layer.", address: "1.2.999999.tape" } });
  let loads = 0;
  for (const bad of ["garbage", "1.9.1.tape", "0.2.1.tape", "", `0x${"a".repeat(40)}`, "%E0%A4%A"]) {
    const response = await siteReportResponse(bad, async () => { loads += 1; return null; });
    assert.equal(response.status, 400, bad);
    assert.equal(response.body.error.code, "invalid_address");
  }
  assert.equal(loads, 0, "invalid input never reaches the database");
  const gateway = await siteReportResponse("7-2-1.tapekit.org", async (chain, address) => (address === "7.2.1.tape" ? REPORT : null));
  assert.equal(gateway.body.site.address, "7.2.1.tape", "other address forms resolve to the canonical name");
});

test("report: UNKNOWN facts and incomplete inspection are preserved", () => {
  const grey = publicReport({
    site: rated(8, "GREY", { reportFacts: facts({ colourReason: "Could not check.", inspection: { status: "INCOMPLETE", complete: false, reasonCount: 9, incompleteReasons: [{ code: "FILE_TOO_LARGE", message: "big.js exceeds the size limit and was not inspected", path: "big.js" }] }, facts: { usesWallet: { status: "UNKNOWN", note: "Inspection was incomplete, so wallet use could not be ruled out", evidence: [] }, fullyOnChain: { status: "UNKNOWN", evidence: [] } } }) }),
    files: [], signs: [],
  });
  assert.equal(grey.rating.value, "GREY");
  assert.equal(grey.facts.usesWallet.status, "UNKNOWN");
  assert.equal(grey.facts.fullyOnChain.status, "UNKNOWN");
  assert.deepEqual(grey.inspection, { status: "INCOMPLETE", complete: false, problemCount: 9, problems: [{ code: "FILE_TOO_LARGE", message: "big.js exceeds the size limit and was not inspected" }] });
  assert.equal(grey.facts.files.checked, null, "missing counts stay null, never 0");

  const never = publicReport({ site: unrated(9), files: [], signs: [] });
  assert.deepEqual([never.rating.value, never.rating.checked, never.rating.meaning, never.rating.reason], ["NOT_CHECKED", false, "Not yet checked.", null]);
  assert.deepEqual([never.facts.usesWallet.status, never.facts.fullyOnChain.status], ["UNKNOWN", "UNKNOWN"]);
  assert.equal(never.inspection.status, "NOT_CHECKED");
  assert.equal(never.findingCount, 0);
});

test("report: manual override shape (isolated fixture)", () => {
  const reviewed = publicReport({ site: rated(10, "YELLOW", { autoColour: "RED", overrideColour: "YELLOW", overrideNote: "Reviewed: the phrase box is a documented test page.", reportFacts: facts() }), files: [], signs: [] });
  assert.deepEqual(reviewed.rating.override, { colour: "YELLOW", note: "Reviewed: the phrase box is a documented test page." });
  assert.equal(reviewed.rating.value, "YELLOW", "the stored effective colour");
  assert.equal(reviewed.rating.automatic, "RED");
  assert.equal(reviewed.rating.reviewedByHand, true);
  const plain = publicReport({ site: rated(11, "GREEN", { reportFacts: facts() }), files: [], signs: [] });
  assert.deepEqual([plain.rating.reviewedByHand, plain.rating.override], [false, null]);
});

// ---------------------------------------------------------------- badge
const NO_ACTIVE = /<script|foreignObject|href|xlink|javascript:|on[a-z]+=|url\(|<image|<use|<!ENTITY|<style/i;

test("badge: valid SVG for every colour, nothing executable", async () => {
  const expected = { GREEN: ["#1a7f37", "No danger signs found"], YELLOW: ["#f2c200", "Be careful"], RED: ["#c62828", "Dangerous"], GREY: ["#5f6b66", "Could not check"] };
  for (const [colour, [fill, text]] of Object.entries(expected)) {
    const response = await badgeResponse("1.2.1.tape.svg", async () => rated(1, colour));
    assert.equal(response.status, 200);
    assert.equal(response.headers["Cache-Control"], "public, max-age=300");
    assert.match(response.body, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"[^>]* role="img" aria-label="TapeVerdict for 1\.2\.1\.tape: /);
    assert.ok(response.body.includes(`fill="${fill}"`), colour);
    assert.ok(response.body.includes(`>${text}</text>`), colour);
    assert.ok(response.body.includes(">TapeVerdict</text>"));
    assert.match(response.body, /<title>TapeVerdict for 1\.2\.1\.tape: /);
    assert.doesNotMatch(response.body, NO_ACTIVE);
    assert.doesNotMatch(response.body, /\bsafe\b/i);
  }
  assert.match((await badgeResponse("5.2.1.tape", async () => unrated(5))).body, />Not checked yet</);
});

test("badge: dynamic text is escaped", () => {
  assert.equal(escapeXml(`<script>"a" & 'b'</script>\u0001`), "&lt;script&gt;&quot;a&quot; &amp; &apos;b&apos;&lt;/script&gt;");
  const svg = renderBadge({ state: "GREEN", address: `"><script>alert(1)</script><x a="` });
  assert.doesNotMatch(svg, /<script|<x /);
  assert.match(svg, /&quot;&gt;&lt;script&gt;/);
});

test("badge: unknown and invalid sites", async () => {
  const unknown = await badgeResponse("1.2.999999.tape.svg", async () => null);
  assert.deepEqual([unknown.status, unknown.headers["Cache-Control"]], [404, "no-store"]);
  assert.match(unknown.body, />Unknown site</);
  const invalid = await badgeResponse("nonsense.svg", async () => { throw new Error("must not load"); });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body, />Invalid address</);
});

test("badge: reflects a change in the stored rating (isolated fixture)", async () => {
  const stored = [rated(1, "GREEN"), rated(1, "RED")]; // two consecutive reads of the same site
  const loader = async () => stored.shift();
  const first = await badgeResponse("1.2.1.tape.svg", loader);
  const second = await badgeResponse("1.2.1.tape.svg", loader);
  assert.deepEqual([first.rating, second.rating], ["GREEN", "RED"]);
  assert.match(first.body, /No danger signs found/);
  assert.match(second.body, /Dangerous/);
  assert.notEqual(first.body, second.body, "different bytes, so a different ETag");
});

// ---------------------------------------------------------------- rate limiting
test("rate limit: below the limit succeeds, above is refused with Retry-After", () => {
  let now = 1_000_000;
  const limiter = new FixedWindowLimiter({ limit: 3, windowMs: 60_000, now: () => now });
  assert.deepEqual([1, 2, 3].map(() => limiter.hit("a").allowed), [true, true, true]);
  now += 20_000;
  const refused = limiter.hit("a");
  assert.deepEqual([refused.allowed, refused.retryAfter, refused.remaining], [false, 40, 0]);
  now += 39_500;
  assert.equal(limiter.hit("a").retryAfter, 1, "Retry-After rounds up and is never 0");
  now += 1_000;
  assert.equal(limiter.hit("a").allowed, true, "a new window starts after the old one ends");
});

test("rate limit: callers are tracked independently and the global cap applies", () => {
  let now = 0;
  const limiter = new PublicRateLimiter({ perClient: 2, global: 5, windowMs: 60_000, now: () => now });
  assert.deepEqual(["a", "a", "a"].map((k) => limiter.check(k).allowed), [true, true, false]);
  assert.deepEqual(["b", "b"].map((k) => limiter.check(k).allowed), [true, true], "another caller is unaffected");
  assert.equal(limiter.check("c").allowed, true);
  const global = limiter.check("d");
  assert.deepEqual([global.allowed, global.scope], [false, "global"], "total load is capped even for new callers");
});

test("rate limit: memory stays bounded", () => {
  let now = 0;
  const limiter = new FixedWindowLimiter({ limit: 5, windowMs: 60_000, maxKeys: 1000, now: () => now });
  for (let i = 0; i < 50_000; i++) limiter.hit(`caller-${i}`);
  assert.ok(limiter.size <= 1000, `size ${limiter.size}`);
  now += 61_000;
  limiter.hit("late");
  limiter.prune();
  assert.equal(limiter.size, 1, "expired windows are removed");
});

test("rate limit: caller identity cannot be forged", () => {
  assert.equal(clientAddress("::ffff:203.0.113.9", "1.1.1.1", 0), "203.0.113.9", "no trusted proxy: X-Forwarded-For is ignored");
  assert.equal(clientAddress("10.0.0.2", "6.6.6.6, 198.51.100.7", 1), "198.51.100.7", "one trusted proxy: rightmost entry");
  assert.equal(clientAddress("10.0.0.2", "198.51.100.7", 2), "10.0.0.2", "fewer entries than hops: the peer address");
  assert.equal(clientAddress("10.0.0.2", "<script>", 1), "unknown");
  const headers = (value) => new Headers(value ? { "x-tapeverdict-client": value } : {});
  assert.equal(clientKeyFromHeaders(headers("s3cret 203.0.113.9"), "s3cret"), "203.0.113.9");
  assert.equal(clientKeyFromHeaders(headers("guess 203.0.113.9"), "s3cret"), "unidentified", "a client-made header is ignored");
  assert.equal(clientKeyFromHeaders(headers("x 1.2.3.4"), undefined), "unidentified", "without server.js every caller shares one key");
  assert.deepEqual(limitsFromEnv({}), { perClient: 120, global: 3000, windowSeconds: 60 });
  assert.deepEqual(limitsFromEnv({ TAPEVERDICT_RATE_LIMIT_PER_CLIENT: "5", TAPEVERDICT_RATE_LIMIT_GLOBAL: "x" }), { perClient: 5, global: 3000, windowSeconds: 60 });
});

function routeFiles(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? routeFiles(full) : entry === "route.js" ? [full] : [];
  });
}

test("every public link is GET-only and rate limited", () => {
  const all = routeFiles(path.join(ROOT, "app", "api"));
  // app/api holds the three public links (v1) and the hosting health check, nothing else.
  const health = path.join(ROOT, "app", "api", "health", "route.js");
  assert.equal(all.length, 4);
  assert.ok(all.includes(health));
  const files = all.filter((file) => file !== health);
  assert.ok(files.every((file) => file.startsWith(path.join(ROOT, "app", "api", "v1") + path.sep)));
  // The health check is GET-only and deliberately outside the limiter (it reads no site data).
  const healthSource = readFileSync(health, "utf8");
  assert.deepEqual([...healthSource.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1]), ["GET"]);
  assert.doesNotMatch(healthSource, /publicJson|publicSvg|public-http/);
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.deepEqual([...source.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1]), ["GET"], file);
    assert.match(source, /return publicJson\(request|return publicSvg\(request/, `${file} must go through the limiter`);
  }
});

// ---------------------------------------------------------------- badge page helpers
test("badge snippet and public address", () => {
  assert.equal(badgeSnippet("https://tv.example", "1.2.344.tape"), '<a href="https://tv.example/site/1.2.344.tape" target="_blank" rel="noopener"><img src="https://tv.example/api/v1/badge/1.2.344.tape.svg" alt="TapeVerdict result for 1.2.344.tape" height="20"></a>');
  assert.throws(() => badgeSnippet("https://tv.example", '"><script>'));
  assert.equal(configuredPublicUrl({ TAPEVERDICT_PUBLIC_URL: "https://tv.example/" }), "https://tv.example");
  assert.equal(configuredPublicUrl({ TAPEVERDICT_PUBLIC_URL: "javascript:alert(1)" }), null);
  assert.equal(configuredPublicUrl({}), null);
  assert.equal(requestOrigin(new Headers({ host: "localhost:3000" })), "http://localhost:3000");
  assert.equal(requestOrigin(new Headers({ host: "evil.example/\"><script>" })), null);
});

test("report: older reports never describe their binary skips as image or media", async () => {
  const legacyFacts = facts({ version: 2, facts: { ...facts().facts, files: { total: 3, checked: 2, binarySkipped: 1, notChecked: 0, checkedBytes: 2000 } } });
  const legacy = {
    ...REPORT,
    site: { ...REPORT.site, reportFacts: legacyFacts },
    // An untyped file skipped as binary before content checks existed.
    files: [file(10, "app.js"), file(11, "index.html"), file(12, "deploy.sh", { type: "application/octet-stream", downloadStatus: "SKIPPED_BINARY", integrityStatus: "NOT_CHECKED", contentSha256: null })],
  };
  const { body } = await siteReportResponse("7.2.1.tape", async () => legacy);
  assert.equal(body.facts.files.mediaSkipped, null, "an old report cannot say the skipped files were media");
  assert.equal(body.facts.files.binarySkipped, 1);
  assert.deepEqual(body.facts.files.byStatus, { NOT_CONTENT_CHECKED: 1, VERIFIED: 2 });
  assert.doesNotMatch(JSON.stringify(body.facts.files), /SKIPPED_MEDIA/);
});

test("report: untyped files are labelled by their verified content classification", async () => {
  const octet = { type: "application/octet-stream", integrityStatus: "VERIFIED" };
  const statuses = ["SKIPPED_BINARY_VERIFIED", "SKIPPED_EXECUTABLE", "SKIPPED_EXECUTABLE_USED", "SKIPPED_ARCHIVE", "SKIPPED_ARCHIVE_USED",
    "SKIPPED_COMPRESSED", "SKIPPED_COMPRESSED_USED", "SKIPPED_UNSUPPORTED_TEXT", "SKIPPED_AMBIGUOUS"];
  const report = { ...REPORT, files: statuses.map((downloadStatus, index) => file(100 + index, `f${index}.bin`, { ...octet, downloadStatus })) };
  const { body } = await siteReportResponse("7.2.1.tape", async () => report);
  assert.deepEqual(body.facts.files.byStatus, {
    NOT_INSPECTED_ARCHIVE: 1, NOT_INSPECTED_ARCHIVE_UNUSED: 1, NOT_INSPECTED_COMPRESSED: 1, NOT_INSPECTED_COMPRESSED_UNUSED: 1,
    NOT_INSPECTED_EXECUTABLE: 1, NOT_INSPECTED_EXECUTABLE_UNUSED: 1, NOT_INSPECTED_UNKNOWN_CONTENT: 1,
    NOT_INSPECTED_UNSUPPORTED_TEXT: 1, SKIPPED_OTHER_BINARY: 1,
  });
  assert.equal(body.facts.files.byStatus.OTHER, undefined, "every new status has a public name");
});
