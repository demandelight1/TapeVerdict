// Phase 8 deployment smoke test. READ-ONLY: GET requests only, and a
// read-only database connection to compare with. Safe against production.
// Expects the Chinese release gate to be closed (TAPEVERDICT_ENABLE_ZH unset).
//
//   TAPEVERDICT_URL=http://127.0.0.1:3107 node scripts/phase8-smoke.js
import "dotenv/config";
import pg from "pg";

const BASE = (process.env.TAPEVERDICT_URL || "http://localhost:3000").replace(/\/$/, "");
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const db = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: "tapeverdict-phase8-smoke", options: "-c default_transaction_read_only=on -c statement_timeout=60000" });
await db.connect();
const q = async (sql) => (await db.query(sql)).rows;
async function snapshot() {
  const out = {};
  for (const table of ["Site", "File", "Sign", "FileCheckRun", "Scan", "MistakeReport"]) {
    out[table] = (await q(`SELECT count(*)::int n, encode(sha256(convert_to(coalesce(string_agg(row_to_json(t)::text, E'\\n' ORDER BY t.id), ''), 'UTF8')), 'hex') s FROM "${table}" t`))[0];
  }
  return out;
}
const before = await snapshot();
console.log(`Database: ${(await q("SELECT current_database() AS d"))[0].d}   site: ${BASE}`);

async function get(path, headers = {}) {
  const response = await fetch(`${BASE}${path}`, { headers, redirect: "manual" });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) };
}
const htmlLang = (text) => text.match(/<html lang="([^"]+)"/)?.[1];

// ---------------------------------------------------------------- routes
const ROUTES = [
  ["/", "Know what is behind a TapeOut site"], ["/sites", "All sites"], ["/how-we-check", "How TapeVerdict checks a site"], ["/report-mistake", "Report a mistake"],
  ["/badge", "Show your TapeVerdict badge"], ["/developers", "Public links for app builders"], ["/api-demo.html", "Public link test page"],
  ["/lookup?q=1.2.999999.tape", "Site not found"], ["/no-such-page", "Page not found"],
];
for (const [path, text] of ROUTES) {
  const page = await get(path);
  record(`page ${path}`, [200, 404].includes(page.status) && page.text.includes(text) && !page.text.includes("Results are unavailable"), `HTTP ${page.status}`);
}
const how = await get("/how-we-check");
record("How We Check lists all nine checks", ["R1", "R2", "R3", "Y1", "Y2", "Y3", "Y4", "Y5", "Y6"].every((id) => how.text.includes(`<span class="check-id">${id}</span>`)));
const form = await get("/report-mistake");
record("mistake form is present (not submitted)", form.text.includes('action="/report-mistake/submit"') && form.text.includes("Contact (optional)"));

// ---------------------------------------------------------------- reports by state
const pick = async (where) => (await q(`SELECT address, colour::text AS colour, coalesce("reportFacts"#>>'{facts,usesWallet,status}','UNKNOWN') AS wallet, coalesce("reportFacts"#>>'{facts,fullyOnChain,status}','UNKNOWN') AS onchain, ("reportFacts"#>>'{inspection,complete}') AS complete FROM "Site" WHERE ${where} ORDER BY id LIMIT 1`))[0];
const cases = {
  GREEN: await pick(`colour = 'GREEN' AND "autoColour" IS NOT NULL`),
  YELLOW: await pick(`colour = 'YELLOW' AND "autoColour" IS NOT NULL`),
  GREY: await pick(`colour = 'GREY' AND "autoColour" IS NOT NULL AND ("reportFacts"#>>'{inspection,complete}') = 'false' AND "reportFacts"#>>'{facts,usesWallet,status}' = 'UNKNOWN'`),
  NOT_CHECKED: await pick(`"autoColour" IS NULL AND "reportFacts" IS NULL AND "overrideColour" IS NULL`),
};
for (const [state, site] of Object.entries(cases)) {
  const page = await get(`/site/${site.address}`);
  const api = await get(`/api/v1/sites/${site.address}`);
  const body = api.json();
  const facts = [...page.text.matchAll(/data-value="([A-Z]+)"/g)].map((m) => m[1]);
  const inspection = state === "NOT_CHECKED" ? "NOT_CHECKED" : site.complete === "true" ? "COMPLETE" : "INCOMPLETE";
  const ok = page.status === 200 && page.text.includes(`verdict verdict-${state.toLowerCase()}`) && api.status === 200 && body.rating.value === state &&
    body.facts.usesWallet.status === site.wallet && body.facts.fullyOnChain.status === site.onchain && facts[0] === site.wallet && facts[1] === site.onchain && body.inspection.status === inspection;
  record(`${state} report (${site.address}) on the website and API`, ok, `wallet ${site.wallet}, on-chain ${site.onchain}, inspection ${inspection}`);
}
const grey = await get(`/site/${cases.GREY.address}`);
record("incomplete inspection is shown on the GREY report", grey.text.includes("Incomplete.") && grey.text.includes("How complete the check was"));
record("not-checked report says so and is not green", (await get(`/site/${cases.NOT_CHECKED.address}`)).text.includes("Not yet checked."));
const badge = await get(`/api/v1/badge/${cases.YELLOW.address}.svg`);
record("badge SVG", badge.status === 200 && /^image\/svg\+xml/.test(badge.headers.get("content-type")) && badge.text.includes(">Be careful</text>"));
const list = await get("/api/v1/sites?perPage=200");
const listBody = list.json();
const dbTotal = (await q(`SELECT count(*)::int n FROM "Site"`))[0].n;
record("site list API", list.status === 200 && listBody.total === dbTotal && listBody.sites.length === dbTotal, `${listBody.total} sites`);

// Every report reads the Site row including the new hand-review columns.
const all = await q(`SELECT address FROM "Site" ORDER BY id`);
const broken = [];
for (const { address } of all) {
  const page = await get(`/site/${address}`);
  if (page.status !== 200 || !page.text.includes("verdict verdict-") || page.text.includes("Results are unavailable")) broken.push(address);
}
record(`all ${all.length} reports render (the report query reads the new override columns)`, broken.length === 0, broken.slice(0, 5).join(", "));
const reviewed = (await q(`SELECT count(*)::int n FROM "Site" WHERE "overrideColour" IS NOT NULL`))[0].n;
record("no production override exists (none was created)", reviewed === 0);

// ---------------------------------------------------------------- Chinese release gate (closed)
const pagesEn = await Promise.all(["/", "/sites", "/how-we-check", "/report-mistake", "/developers"].map((path) => get(path, { Cookie: "tv_lang=zh" })));
record("with a Chinese cookie, pages are still English", pagesEn.every((page) => htmlLang(page.text) === "en" && !/class="lang-switch"/.test(page.text)));
record("no language switch is offered", !/class="lang-switch"/.test((await get("/")).text));
const sw = await get("/lang?to=zh&next=/how-we-check");
record("/lang?to=zh answers with English", sw.status === 303 && sw.headers.get("location") === "/how-we-check" && /tv_lang=en;/.test(sw.headers.get("set-cookie") ?? ""), sw.headers.get("set-cookie"));
const status = (await get("/lang/status")).json();
record("/lang/status offers English only", JSON.stringify(status.languages) === JSON.stringify(["en"]));

// ---------------------------------------------------------------- custom server and limiter
const r1 = await get("/api/v1/sites/1.2.344.tape");
const r2 = await get("/api/v1/sites/1.2.344.tape", { "X-Tapeverdict-Client": "forged 203.0.113.1", "X-Forwarded-For": "203.0.113.2" });
const remaining = [r1, r2].map((r) => Number(r.headers.get("ratelimit-remaining")));
record("rate limiter active; forged caller headers share the same bucket", r1.headers.get("ratelimit-limit") === "120" && remaining[1] === remaining[0] - 1, `remaining ${remaining.join(" -> ")}`);
record("security headers", r1.headers.get("x-content-type-options") === "nosniff" && /frame-ancestors 'none'/.test((await get("/")).headers.get("content-security-policy") ?? ""));

const after = await snapshot();
const changed = Object.keys(before).filter((table) => JSON.stringify(before[table]) !== JSON.stringify(after[table]));
record("no database table changed during the smoke test", changed.length === 0, changed.join(", ") || Object.entries(after).map(([t, v]) => `${t}=${v.n}`).join(" "));
const scan34 = (await q(`SELECT status FROM "Scan" WHERE id = 34`))[0]?.status;
record("Scan #34 is COMPLETE", scan34 === "COMPLETE");
await db.end();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exitCode = failed.length ? 1 : 0;
