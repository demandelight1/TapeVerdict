// Phase 6 website unit tests: address parsing and presentation rules.
// Pure: no database, no network.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { COLOUR_TEXT as PHASE4_COLOUR_TEXT, REVIEWED_BY_HAND as PHASE4_REVIEWED } from "../lib/phase4-site-rating.js";
import { parseSiteQuery, siteLinks } from "../lib/web/address.js";
import {
  applyFilters, cleanText, COLOUR_TEXT, currentFindings, formatBytes, formatDate, NOT_CHECKED, overrideState,
  parseFilters, ratingKey, ratingTotals, reportFacts, REVIEWED_BY_HAND,
} from "../lib/web/present.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const XLAYER = { ok: true, kind: "name", chain: 196, address: "1.2.344.tape" };

test("every supported address form resolves to the canonical name", () => {
  const forms = [
    "1.2.344.tape", "1.2.344", "1.2.344.tape.", " 1.2.344.tape ", "#1@2.344", "1@2.344",
    "tape://1.2.344.tape/", "tape://1.2.344.tape/index.html", "web+tape://1.2.344.tape/", "TAPE://1.2.344.TAPE/",
    "1-2-344.tapekit.org", "https://1-2-344.tapekit.org", "https://1-2-344.tapekit.org/", "http://1-2-344.tapekit.org/app/index.html?x=1#y",
    "1-2-344", "https://1-2-344.tapekit.org:443/",
  ];
  for (const form of forms) assert.deepEqual({ ...parseSiteQuery(form), form: undefined }, { ...XLAYER, form: undefined }, form);
  assert.equal(parseSiteQuery("https://1-2-344.tapekit.org/").form, "gateway");
});

test("container addresses, BNB names and invalid input", () => {
  assert.deepEqual(parseSiteQuery("0xC17315DACCFD657A249C2BC8BA6576BAFD06940E"), { ok: true, kind: "container", form: "container", container: "0xc17315daccfd657a249c2bc8ba6576bafd06940e" });
  assert.deepEqual({ ...parseSiteQuery("4246.0.tape"), form: undefined }, { ok: true, kind: "name", chain: 56, address: "4246.0.tape", form: undefined });
  assert.equal(parseSiteQuery("4246-0.tapekit.org").address, "4246.0.tape");
  assert.equal(parseSiteQuery("1.3.5.tape").chain, 8453);
  assert.equal(parseSiteQuery("").reason, "empty");
  assert.equal(parseSiteQuery("x".repeat(301)).reason, "too-long");
  assert.equal(parseSiteQuery("1.9.344.tape").reason, "invalid-address", "unassigned area");
  assert.equal(parseSiteQuery("0.2.344.tape").reason, "invalid-address", "token 0 does not exist");
  assert.equal(parseSiteQuery("0x1234").reason, "invalid-address");
  assert.equal(parseSiteQuery(`0x${"a".repeat(40)}#5`).reason, "processor-contract");
  assert.equal(parseSiteQuery("Chipet").reason, "not-an-address");
  assert.equal(parseSiteQuery("<script>alert(1)</script>").reason, "not-an-address");
  assert.equal(parseSiteQuery("1-9-344.tapekit.org").ok, false);
});

test("site links use the gateway form", () => {
  assert.deepEqual(siteLinks("1.2.344.tape"), { gateway: "https://1-2-344.tapekit.org/", gatewayHost: "1-2-344.tapekit.org", tape: "tape://1.2.344.tape/" });
  assert.equal(siteLinks("not an address"), null);
});

test("colour wording is exactly Phase 4's and never says safe", () => {
  assert.deepEqual(COLOUR_TEXT, PHASE4_COLOUR_TEXT);
  assert.equal(REVIEWED_BY_HAND, PHASE4_REVIEWED);
});

const site = (fields) => ({ colour: "GREY", autoColour: null, overrideColour: null, overrideNote: null, reportFacts: null, ...fields });

test("an unrated site is NOT_CHECKED even though the column default is GREY", () => {
  assert.equal(ratingKey(site({})), NOT_CHECKED);
  assert.equal(ratingKey(site({ colour: "GREEN", autoColour: "GREEN", reportFacts: {} })), "GREEN");
  assert.equal(ratingKey(site({ colour: "GREY", autoColour: "GREY", reportFacts: {} })), "GREY");
  const totals = ratingTotals([site({}), site({ colour: "GREEN", autoColour: "GREEN" }), site({ autoColour: "GREY" })]);
  assert.deepEqual(totals, { GREEN: 1, YELLOW: 0, RED: 0, GREY: 1, NOT_CHECKED: 1, total: 3 });
});

test("the persisted effective colour is shown, including a hand review", () => {
  const reviewed = site({ colour: "YELLOW", autoColour: "RED", overrideColour: "YELLOW", overrideNote: "Checked by hand: test page.", reportFacts: {} });
  assert.equal(ratingKey(reviewed), "YELLOW");
  assert.deepEqual(overrideState(reviewed), { active: true, colour: "YELLOW", note: "Checked by hand: test page.", automaticColour: "RED" });
  // A hand review alone makes the site rated.
  assert.equal(ratingKey(site({ colour: "RED", overrideColour: "RED", overrideNote: "n" })), "RED");
  // A cleared override keeps its note as history only.
  assert.deepEqual(overrideState(site({ autoColour: "GREEN", colour: "GREEN", overrideNote: "old" })), { active: false, colour: null, note: "old", automaticColour: "GREEN" });
});

test("current findings follow Phase 4's freshness rule", () => {
  const file = (id, extra = {}) => ({ id, path: `f${id}.js`, changeStatus: "UNCHANGED", downloadStatus: "UNCHANGED_VERIFIED", integrityStatus: "VERIFIED", fingerprint: "0xf", contentSha256: `0x${id}`, ...extra });
  const files = [file(1), file(2, { contentSha256: "0xnew" }), file(3, { changeStatus: "REMOVED" }), file(4, { downloadStatus: "SKIPPED_TOO_LARGE" })];
  const signs = [
    { id: 10, fileId: 1, checkId: "Y3", level: "YELLOW", shortEvidence: "a", contentSha256: "0X1" },
    { id: 11, fileId: 1, checkId: "R1", level: "RED", shortEvidence: "b", contentSha256: "0x1" },
    { id: 12, fileId: 2, checkId: "Y3", level: "YELLOW", shortEvidence: "old content", contentSha256: "0x2" },
    { id: 13, fileId: 3, checkId: "Y3", level: "YELLOW", shortEvidence: "removed", contentSha256: "0x3" },
    { id: 14, fileId: 4, checkId: "Y3", level: "YELLOW", shortEvidence: "unverified", contentSha256: "0x4" },
  ];
  assert.deepEqual(currentFindings(files, signs).map((finding) => finding.id), [11, 10], "RED first, stale and removed excluded");
});

test("missing facts stay UNKNOWN and fully on-chain is never inferred", () => {
  const none = reportFacts(site({}));
  assert.equal(none.usesWallet.status, "UNKNOWN");
  assert.equal(none.fullyOnChain.status, "UNKNOWN");
  assert.equal(none.files, null);
  const unsupported = reportFacts(site({ reportFacts: { facts: { usesWallet: { status: "MAYBE" }, fullyOnChain: { status: "YES", staticStatus: "NONE_FOUND", runtime: { status: "UNAVAILABLE" } } } } }));
  assert.equal(unsupported.usesWallet.status, "UNKNOWN");
  assert.equal(unsupported.fullyOnChain.status, "UNKNOWN", "YES without gateway evidence is not shown as YES");
  const evidenced = reportFacts(site({ reportFacts: { facts: { fullyOnChain: { status: "YES", staticStatus: "NONE_FOUND", runtime: { status: "NONE_BLOCKED" } } } } }));
  assert.equal(evidenced.fullyOnChain.status, "YES");
});

test("untrusted text is cleaned of control and bidi characters", () => {
  assert.equal(cleanText("Good‮gnp.exe"), "Goodgnp.exe");
  assert.equal(cleanText("a\u0000b\n\tc"), "ab c");
  assert.equal(cleanText("x".repeat(20), 10), `${"x".repeat(9)}…`);
  assert.equal(cleanText(null), "");
});

test("filters ignore unknown values and match the displayed rating", () => {
  assert.deepEqual(parseFilters({ colour: "green", chain: "196", filter: " Chip " }), { colour: "GREEN", chain: 196, text: "Chip" });
  assert.deepEqual(parseFilters({ colour: "PURPLE", chain: "x;drop", filter: ["a", "b"] }), { colour: null, chain: null, text: "a" });
  const sites = [
    site({ id: 1, chain: 196, address: "1.2.1.tape", name: "Alpha", autoColour: "GREEN", colour: "GREEN" }),
    site({ id: 2, chain: 196, address: "2.2.1.tape", name: null }),
  ];
  assert.deepEqual(applyFilters(sites, { colour: "NOT_CHECKED", chain: null, text: "" }).map((s) => s.id), [2]);
  assert.deepEqual(applyFilters(sites, { colour: "GREY", chain: null, text: "" }).map((s) => s.id), [], "an unrated site is not GREY");
  assert.deepEqual(applyFilters(sites, { colour: null, chain: 196, text: "alp" }).map((s) => s.id), [1]);
  assert.deepEqual(applyFilters(sites, { colour: null, chain: 56, text: "" }), []);
});

test("formatting", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(10880), "10.6 KB");
  assert.equal(formatBytes(5918104), "5.6 MB");
  assert.equal(formatBytes(null), "Unknown");
  assert.equal(formatDate(new Date("2026-11-25T02:53:57.977Z")), "25 Nov 2026, 02:53 UTC");
  assert.equal(formatDate(null), null);
});

function walk(dir) {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

test("website code never renders raw HTML, never writes, never starts scans", () => {
  const files = [...walk(path.join(ROOT, "app")), ...walk(path.join(ROOT, "lib", "web"))].filter((file) => /\.(js|jsx)$/.test(file));
  assert.ok(files.length >= 8);
  for (const file of files) {
    const source = readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "");
    const name = path.relative(ROOT, file);
    // The text dictionaries describe "eval(" and "new Function(" as clues (check Y5); they are data, not code.
    const isDictionary = /lib[\\/]web[\\/]i18n(-checks)?\.js$/.test(name);
    assert.doesNotMatch(source, isDictionary ? /dangerouslySetInnerHTML|innerHTML/ : /dangerouslySetInnerHTML|innerHTML|eval\(|new Function/, `${name} must not render raw markup`);
    // The one permitted write: lib/web/mistake-store.js may create a MistakeReport, and nothing else.
    // The one permitted raw query: lib/web/health.js may run exactly `SELECT 1` (read-only client), and nothing else.
    const posix = name.split(path.sep).join("/");
    const writes = posix === "lib/web/mistake-store.js" ? source.replace("mistakeReport.create(", "")
      : posix === "lib/web/health.js" ? source.replace("$queryRaw`SELECT 1`", "") : source;
    assert.doesNotMatch(writes, /\b(site|file|sign|scan|fileCheckRun|mistakeReport)\s*\.\s*(create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(|\$executeRaw\w*|\$queryRaw\w*|\$transaction/, `${name} must not write to the database`);
    assert.doesNotMatch(source, /phase2-|phase3-|phase5-|phase4-site-rating|scripts\//, `${name} must not import discovery, retrieval, scanning or rating code`);
    assert.doesNotMatch(source, /lib\/prisma\.js|\.\.\/prisma\.js/, `${name} must use the read-only client`);
  }
});

test('user-facing website text never uses the word "safe"', () => {
  const files = walk(path.join(ROOT, "app")).filter((file) => /\.(js|jsx)$/.test(file)).concat([path.join(ROOT, "lib", "web", "present.js"), path.join(ROOT, "lib", "web", "address.js")]);
  for (const file of files) {
    // String literals and JSX text only.
    const source = readFileSync(file, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    const visible = [...source.matchAll(/"([^"\n]*)"|'([^'\n]*)'|`([^`]*)`|>([^<>{}]+)</g)].map((match) => match.slice(1).find(Boolean) ?? "");
    for (const text of visible) assert.doesNotMatch(text, /\bsafe(ly|ty)?\b/i, `${path.relative(ROOT, file)}: "${text.trim().slice(0, 60)}"`);
  }
});

test("untyped-file wording exists in both languages and only declared media is called media", async () => {
  const { MESSAGES } = await import("../lib/web/i18n.js");
  const { fileStatusKey } = await import("../lib/web/present.js");
  const keys = [
    "report.file.NOT_CONTENT_CHECKED", "report.file.SKIPPED_BINARY_VERIFIED", "report.file.SKIPPED_EXECUTABLE", "report.file.SKIPPED_EXECUTABLE_USED",
    "report.file.SKIPPED_ARCHIVE", "report.file.SKIPPED_ARCHIVE_USED", "report.file.SKIPPED_COMPRESSED", "report.file.SKIPPED_COMPRESSED_USED",
    "report.file.SKIPPED_UNSUPPORTED_TEXT", "report.file.SKIPPED_AMBIGUOUS",
    "report.fact.binarySkippedLegacy", "report.fact.otherBinarySkipped", "report.fact.notInspectedExecutable",
    "report.fact.notInspectedArchive", "report.fact.notInspectedCompressed",
    "problem.FILE_UNSUPPORTED_TEXT", "problem.FILE_AMBIGUOUS_CONTENT", "problem.FILE_COMPRESSED_USED", "problem.FILE_ARCHIVE_USED", "problem.FILE_EXECUTABLE_USED",
  ];
  for (const key of keys) {
    assert.ok(MESSAGES.en[key], `${key} (en)`);
    assert.ok(MESSAGES.zh[key], `${key} (zh)`);
  }
  for (const [key, text] of Object.entries(MESSAGES.en)) {
    if (/image or media/i.test(text)) assert.match(key, /^report\.(fact\.mediaSkipped|file\.SKIPPED_BINARY)(\.one)?$/, `${key} must not call other content media`);
  }
  assert.equal(fileStatusKey({ downloadStatus: "SKIPPED_BINARY", type: "application/octet-stream" }), "NOT_CONTENT_CHECKED");
  assert.equal(fileStatusKey({ downloadStatus: "SKIPPED_BINARY", type: "application/octet-stream; charset=binary" }), "NOT_CONTENT_CHECKED");
  assert.equal(fileStatusKey({ downloadStatus: "SKIPPED_BINARY", type: "image/png" }), "SKIPPED_BINARY");
  assert.equal(fileStatusKey({ downloadStatus: "SKIPPED_UNSUPPORTED_TEXT", type: "application/octet-stream" }), "SKIPPED_UNSUPPORTED_TEXT");
});

test("R-23: website mirrors of the declared-container lists match Phase 3, and legacy declared containers are not media", async () => {
  const phase3 = await import("../lib/phase3-files.js");
  const present = await import("../lib/web/present.js");
  assert.deepEqual([...present.DECLARED_CONTAINER_MIME_TYPES].sort(), [...phase3.DECLARED_CONTAINER_MIME_TYPES.keys()].sort());
  assert.deepEqual([...present.DECLARED_CONTAINER_EXTENSIONS].sort(), [...phase3.DECLARED_CONTAINER_EXTENSIONS.keys()].sort());
  const { fileStatusKey } = present;
  assert.equal(fileStatusKey({ path: "app.js.gz", type: "application/gzip", downloadStatus: "SKIPPED_BINARY" }), "NOT_CONTENT_CHECKED_DECLARED");
  assert.equal(fileStatusKey({ path: "engine.wasm", type: "application/wasm", downloadStatus: "SKIPPED_BINARY" }), "NOT_CONTENT_CHECKED_DECLARED");
  assert.equal(fileStatusKey({ path: "bundle.gz", type: "", downloadStatus: "SKIPPED_BINARY" }), "NOT_CONTENT_CHECKED_DECLARED");
  assert.equal(fileStatusKey({ path: "logo.png", type: "image/png", downloadStatus: "SKIPPED_BINARY" }), "SKIPPED_BINARY");
  assert.equal(fileStatusKey({ path: "app.js.gz", type: "application/gzip", downloadStatus: "SKIPPED_COMPRESSED_USED" }), "SKIPPED_COMPRESSED_USED");
  const { MESSAGES } = await import("../lib/web/i18n.js");
  assert.ok(MESSAGES.en["report.file.NOT_CONTENT_CHECKED_DECLARED"] && MESSAGES.zh["report.file.NOT_CONTENT_CHECKED_DECLARED"]);
  assert.doesNotMatch(MESSAGES.en["report.file.NOT_CONTENT_CHECKED_DECLARED"], /image or media/i);
});
