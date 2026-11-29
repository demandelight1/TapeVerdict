// Phase 6 acceptance: compares the running website with direct read-only
// database reads. It only reads: the database connection is read-only and the
// website is fetched with GET. Start the site first (npm run build && npm start)
// and set TAPEVERDICT_URL if it is not http://localhost:3000.
//
//   npm run phase6:accept
import "dotenv/config";
import pg from "pg";

const BASE = (process.env.TAPEVERDICT_URL || "http://localhost:3000").replace(/\/$/, "");
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const KEYS = ["GREEN", "YELLOW", "RED", "GREY", "NOT_CHECKED"];

const db = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: "tapeverdict-phase6-accept", options: "-c default_transaction_read_only=on -c statement_timeout=60000" });
await db.connect();
const q = async (sql, params = []) => (await db.query(sql, params)).rows;

async function snapshot() {
  const sha = async (table, order) => (await q(`SELECT count(*)::int n, encode(sha256(convert_to(coalesce(string_agg(row_to_json(t)::text, E'\\n' ORDER BY ${order}), ''), 'UTF8')), 'hex') s FROM "${table}" t`))[0];
  return {
    Site: await sha("Site", "t.id"), File: await sha("File", "t.id"), Sign: await sha("Sign", "t.id"),
    FileCheckRun: await sha("FileCheckRun", "t.id"), Scan: await sha("Scan", "t.id"), MistakeReport: await sha("MistakeReport", "t.id"),
  };
}

async function get(path, { redirect = "follow" } = {}) {
  const started = performance.now();
  const response = await fetch(`${BASE}${path}`, { redirect });
  const body = redirect === "manual" ? "" : await response.text();
  return { status: response.status, location: response.headers.get("location"), headers: response.headers, body, ms: Math.round(performance.now() - started) };
}

const before = await snapshot();

// Expected rating for every site, from the database. "Not checked" = no
// automatic rating, no report facts and no hand review (the column default is GREY).
const sites = await q(`SELECT id, address, chain, name, colour::text AS colour, "autoColour"::text AS auto, "overrideColour"::text AS ov, "overrideNote" AS note,
  ("reportFacts" IS NOT NULL) AS has_facts, ("reportFacts"->>'signCount')::int AS sign_count,
  coalesce("reportFacts"#>>'{facts,usesWallet,status}', 'UNKNOWN') AS wallet, coalesce("reportFacts"#>>'{facts,fullyOnChain,status}', 'UNKNOWN') AS onchain,
  "containerAddress" AS container FROM "Site" ORDER BY id`);
const expected = (s) => (s.auto == null && !s.has_facts && s.ov == null ? "NOT_CHECKED" : s.colour);
const dbTotals = Object.fromEntries(KEYS.map((k) => [k, sites.filter((s) => expected(s) === k).length]));
const currentSigns = new Map((await q(`SELECT g."siteId" id, count(*)::int n FROM "Sign" g JOIN "File" f ON f.id = g."fileId"
  WHERE f."changeStatus" <> 'REMOVED' AND f."downloadStatus" IN ('DOWNLOADED_VERIFIED','UNCHANGED_VERIFIED') AND f."integrityStatus" = 'VERIFIED'
    AND f.fingerprint IS NOT NULL AND f."contentSha256" IS NOT NULL AND lower(g."contentSha256") = lower(f."contentSha256") GROUP BY 1`)).map((r) => [r.id, r.n]));
console.log(`Database: ${sites.length} sites; ${JSON.stringify(dbTotals)}`);

// ---------------------------------------------------------------- home
const home = await get("/sites");
record("dashboard (/sites) loads", home.status === 200, `${home.ms} ms`);
const shownTotals = [...home.body.matchAll(/class="total total-([a-z_]+)[^"]*"[\s\S]*?class="total-count">(\d+)</g)].map((m) => [m[1].toUpperCase(), Number(m[2])]);
record("colour totals match the database", JSON.stringify(Object.fromEntries(shownTotals)) === JSON.stringify(dbTotals), JSON.stringify(Object.fromEntries(shownTotals)));
const rows = [...home.body.matchAll(/<a class="site-row" href="\/site\/([^"]+)"><span class="rating rating-([a-z_]+)/g)].map((m) => ({ address: decodeURIComponent(m[1]), rating: m[2].toUpperCase() }));
record("all sites are listed", rows.length === sites.length && sites.every((s) => rows.some((r) => r.address === s.address)), `${rows.length} rows`);
const wrong = sites.filter((s) => rows.find((r) => r.address === s.address)?.rating !== expected(s));
record("every listed rating matches the database", wrong.length === 0, wrong.slice(0, 5).map((s) => s.address).join(", "));
const unchecked = sites.filter((s) => expected(s) === "NOT_CHECKED");
record("unrated sites are listed as not checked, never GREEN", unchecked.length === dbTotals.NOT_CHECKED && unchecked.every((s) => rows.find((r) => r.address === s.address)?.rating === "NOT_CHECKED"), unchecked.map((s) => s.address).join(", "));

// ---------------------------------------------------------------- filters
for (const key of KEYS) {
  const page = await get(`/sites?colour=${key}`);
  const count = [...page.body.matchAll(/<a class="site-row"/g)].length;
  const ok = count === dbTotals[key] && (count > 0 || page.body.includes("No sites match these filters."));
  record(`filter colour=${key}`, ok, `${count} rows`);
}
const chainCounts = await q(`SELECT chain, count(*)::int n FROM "Site" GROUP BY 1`);
for (const { chain, n } of chainCounts) {
  const page = await get(`/sites?chain=${chain}`);
  record(`filter chain=${chain}`, [...page.body.matchAll(/<a class="site-row"/g)].length === n, `${n} expected`);
}
const otherChain = await get("/sites?chain=56");
record("filter chain=56 (no sites) shows the empty state", otherChain.body.includes("No sites match these filters."));
const combo = await get("/sites?chain=196&colour=YELLOW");
record("chain and colour filters combine", [...combo.body.matchAll(/<a class="site-row"/g)].length === sites.filter((s) => s.chain === 196 && expected(s) === "YELLOW").length);
const named = sites.find((s) => s.name && /^[A-Za-z]{4,}/.test(s.name));
if (named) {
  const word = named.name.match(/^[A-Za-z]{4,}/)[0];
  const page = await get(`/sites?filter=${encodeURIComponent(word)}`);
  const want = sites.filter((s) => s.address.toLowerCase().includes(word.toLowerCase()) || (s.name ?? "").toLowerCase().includes(word.toLowerCase())).length;
  record(`text filter "${word}"`, [...page.body.matchAll(/<a class="site-row"/g)].length === want, `${want} expected`);
}

// ---------------------------------------------------------------- reports
let slowest = { ms: 0 };
const reportProblems = [];
for (const s of sites) {
  const page = await get(`/site/${s.address}`);
  if (page.ms > slowest.ms) slowest = { ms: page.ms, address: s.address };
  const key = expected(s);
  const problems = [];
  if (page.status !== 200) problems.push(`HTTP ${page.status}`);
  if (page.ms >= 5000) problems.push(`${page.ms} ms`);
  if (!page.body.includes(`verdict verdict-${key.toLowerCase()}`)) problems.push("wrong verdict colour");
  const findings = [...page.body.matchAll(/<span class="finding-file/g)].length;
  const want = key === "NOT_CHECKED" ? 0 : currentSigns.get(s.id) ?? 0;
  if (findings !== want) problems.push(`findings ${findings} != ${want}`);
  if (s.sign_count != null && key !== "NOT_CHECKED" && findings !== s.sign_count) problems.push(`findings ${findings} != stored ${s.sign_count}`);
  const facts = [...page.body.matchAll(/class="fact-value fact-([a-z]+)"/g)].map((m) => m[1].toUpperCase());
  if (facts[0] !== s.wallet || facts[1] !== s.onchain) problems.push(`facts ${facts.slice(0, 2)} != ${s.wallet},${s.onchain}`);
  if (key === "NOT_CHECKED" && (!page.body.includes("Not yet checked.") || page.body.includes("verdict-green"))) problems.push("not shown as not yet checked");
  if (s.ov && !page.body.includes("Reviewed by hand")) problems.push("override not shown");
  if (problems.length) reportProblems.push(`${s.address}: ${problems.join("; ")}`);
}
record(`all ${sites.length} report pages render the stored result, findings and facts`, reportProblems.length === 0, reportProblems.slice(0, 5).join(" | "));
record("every report loads in under 5 seconds", slowest.ms < 5000, `slowest ${slowest.ms} ms (${slowest.address})`);
const most = [...currentSigns.entries()].sort((a, b) => b[1] - a[1])[0];
if (most) {
  const site = sites.find((s) => s.id === most[0]);
  const page = await get(`/site/${site.address}`);
  const checks = new Set((await q(`SELECT DISTINCT "checkId" FROM "Sign" WHERE "siteId" = $1`, [site.id])).map((r) => r.checkId));
  record(`site with most findings (${site.address}) shows all ${most[1]}`, [...page.body.matchAll(/<span class="finding-file/g)].length === most[1] && [...checks].every((c) => page.body.includes(`<span class="check-id">${c}</span>`)));
}
const overrides = sites.filter((s) => s.ov);
record("override display with real data", overrides.length > 0, overrides.length ? `${overrides.length} overrides checked above` : "NOT TESTABLE: no site has an override in the database (covered by unit tests only)");
const unknownBoth = sites.find((s) => s.has_facts && s.wallet === "UNKNOWN" && s.onchain === "UNKNOWN");
if (unknownBoth) {
  const page = await get(`/site/${unknownBoth.address}`);
  const facts = [...page.body.matchAll(/class="fact-value fact-([a-z]+)"/g)].map((m) => m[1]);
  record(`UNKNOWN wallet and on-chain preserved (${unknownBoth.address})`, facts[0] === "unknown" && facts[1] === "unknown");
}

// ---------------------------------------------------------------- search forms
const target = sites.find((s) => s.address === "1.2.344.tape") ?? sites.find((s) => s.container);
const [token, area, cpu] = target.address.split(".");
const forms = [
  target.address, `${token}.${area}.${cpu}`, `#${token}@${area}.${cpu}`, `tape://${target.address}/`, `tape://${target.address}/index.html`,
  `web+tape://${target.address}/`, `${token}-${area}-${cpu}.tapekit.org`, `https://${token}-${area}-${cpu}.tapekit.org/`,
  `https://${token}-${area}-${cpu}.tapekit.org/index.html?x=1`, `${token}-${area}-${cpu}`, ` ${target.address.toUpperCase()} `,
];
if (target.container) forms.push(target.container, target.container.toUpperCase().replace("0X", "0x"));
for (const form of forms) {
  const response = await get(`/search?q=${encodeURIComponent(form)}`, { redirect: "manual" });
  record(`search "${form}"`, [303, 307, 308].includes(response.status) && response.location?.endsWith(`/site/${target.address}`), `${response.status} -> ${response.location}`);
}
const timed = await get(`/search?q=${encodeURIComponent(`https://${token}-${area}-${cpu}.tapekit.org/`)}`);
record("pasting an address shows its report in under 5 seconds", timed.status === 200 && timed.body.includes(`verdict verdict-`) && timed.ms < 5000, `${timed.ms} ms`);
const uniqueName = (await q(`SELECT name, min(address) address FROM "Site" WHERE name ~ '^[A-Za-z][A-Za-z0-9 -]{4,}$' GROUP BY name HAVING count(*) = 1 LIMIT 1`))[0];
if (uniqueName) {
  const response = await get(`/search?q=${encodeURIComponent(uniqueName.name)}`, { redirect: "manual" });
  record(`search by site name "${uniqueName.name}"`, response.location?.endsWith(`/site/${uniqueName.address}`), String(response.location));
}
// While streaming, Next sends this redirect as a meta refresh inside a 200 page.
const canonical = await get(`/site/${encodeURIComponent(`${token}-${area}-${cpu}.tapekit.org`)}`);
record("report URL in gateway form redirects to the canonical report", canonical.location?.endsWith(`/site/${target.address}`) || canonical.body.includes(`url=/site/${target.address}`), String(canonical.location ?? "meta refresh"));

// ---------------------------------------------------------------- unknown input
const unknown = [
  ["/lookup?q=1.2.999999.tape", "Site not found"], ["/search?q=1.2.999999.tape", "Site not found"], ["/search?q=zzzz", "We could not find that site"], ["/lookup?q=4246.0.tape", "X Layer sites only"], ["/lookup?q=zzzz%20no%20such%20site", "We could not find that site"],
  [`/lookup?q=0x${"0".repeat(40)}`, "No known site uses the container address"], [`/lookup?q=0x${"a".repeat(40)}%235`, "processor contract"],
  ["/lookup?q=1.9.1.tape", "not valid"], ["/lookup?q=", "Look up a site"], ["/site/1.2.999999.tape", "Site not found"], ["/site/not-an-address", "We could not find that site"],
  ["/no-such-page", "Page not found"],
];
for (const [path, text] of unknown) {
  const page = await get(path);
  record(`unknown input ${path}`, [200, 404].includes(page.status) && page.body.includes(text) && !page.body.includes("Application error"), `HTTP ${page.status}`);
}

// ---------------------------------------------------------------- safety
const xss = await get(`/lookup?q=${encodeURIComponent('<script>alert(1)</script><img src=x onerror=alert(2)>')}`);
record("search text is escaped (no reflected XSS)", !xss.body.includes("<script>alert(1)") && !xss.body.includes("<img src=x") && xss.body.includes("&lt;script&gt;"));
const xss2 = await get(`/site/${encodeURIComponent('<script>alert(1)</script>')}`);
record("report URL is escaped", !xss2.body.includes("<script>alert(1)"));
record("security headers are sent", home.headers.get("x-content-type-options") === "nosniff" && /frame-ancestors 'none'/.test(home.headers.get("content-security-policy") ?? "") && !home.headers.get("x-powered-by"));
// Our own wording must never call a site "safe". Untrusted site data (names,
// descriptions, file paths and evidence) is removed before searching.
const untrustedClass = /<(\w+)[^>]*class="[^"]*\b(site-name|page-title|report-description|mono|break|finding-evidence|evidence-detail|finding-file)\b[^"]*"[^>]*>[^<]*<\/\1>/g;
const visible = (html) => html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<title>[\s\S]*?<\/title>/g, "").replace(untrustedClass, "").replace(/<blockquote[\s\S]*?<\/blockquote>/g, "").replace(/<[^>]+>/g, " ");
const samplePages = ["/", "/sites", "/lookup?q=1.2.999999.tape", ...sites.filter((s, i) => i % 9 === 0 || s.ov || (currentSigns.get(s.id) ?? 0) > 0).map((s) => `/site/${s.address}`)];
const safeHits = [];
for (const path of samplePages) {
  const text = visible((await get(path)).body);
  for (const m of text.matchAll(/.{0,40}\bsafe\b.{0,40}/gi)) safeHits.push(`${path}: ${m[0].trim()}`);
}
record(`TapeVerdict's own text never says "safe" (${samplePages.length} pages)`, safeHits.length === 0, safeHits.slice(0, 3).join(" | "));

// ---------------------------------------------------------------- no writes
const after = await snapshot();
const changed = Object.keys(before).filter((table) => JSON.stringify(before[table]) !== JSON.stringify(after[table]));
record("no database table changed during the run", changed.length === 0, changed.join(", ") || Object.entries(after).map(([t, v]) => `${t}=${v.n}`).join(" "));
const latest = (await q(`SELECT id, status FROM "Scan" ORDER BY id DESC LIMIT 1`))[0];
record("no scan was started", after.Scan.n === before.Scan.n, `latest Scan #${latest.id} ${latest.status}`);
await db.end();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exitCode = failed.length ? 1 : 0;
