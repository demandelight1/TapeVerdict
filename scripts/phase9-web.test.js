// Phase 9 S5: presentation of derived-content inspection on the report page
// and in the public API. In-memory fixtures only; no database, no network.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FILE_DOWNLOAD_STATUS } from "../lib/phase3-files.js";
import { GRAPH_REASON } from "../lib/phase3-graph.js";
import { DANGER_CHECKS } from "../lib/phase4-checks.js";
import { buildDerivedIntegritySnapshot, DERIVED_INTEGRITY_FORMAT, MAX_INTEGRITY_FILES, setSummary } from "../lib/derived-integrity.js";
import { assessDerivedInspection, buildSiteReport, calculateSiteRating, isSafelyUnchanged, REPORT_FACTS_VERSION } from "../lib/phase4-site-rating.js";
import { DERIVATION_STEPS, DERIVED_DISPLAY_LIMITS, parseEvidence, presentDerived, publicUnitId, VERIFICATION_BASES } from "../lib/web/derived.js";
import { MESSAGES, zhEnabled } from "../lib/web/i18n.js";
import { cleanText, currentFindings, reportFacts } from "../lib/web/present.js";
import { publicReport, siteListResponse, siteReportResponse } from "../lib/web/public-api.js";
import { checkRuns, derivedReportFixture, derivedRow, FIXTURE_RULESET, FP_GZ, FP_TPK, phase4Snapshot, provenanceFor, reportFactsFixture, SHA_APP, SHA_MAIN, withPhase4Snapshot } from "./phase9-web-fixture.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(path.join(ROOT, relative), "utf8");
const PAGE = read("app/site/[address]/page.js");
const FORBIDDEN = /"(id|siteId|fileId|containerAddress|reportFacts|autoColour|overrideColour|overrideNote|inventoryStatus|rulesetVersion|inventoryDigest|contentSha256|fingerprint|storagePath|downloadError|derivedContentId|fileFingerprint)"|secret-ruleset|secret-digest|DATABASE_URL|postgres/;
const clone = (value) => structuredClone(value);
const keysOf = (source, name) => {
  const block = source.match(new RegExp(`const ${name} = (?:new Set\\(\\[|\\{)([\\s\\S]*?)\\n(?:\\]\\)|\\});`))?.[1];
  assert.ok(block, `${name} found in the page`);
  return block;
};

// ---------------------------------------------------------------- integrity (S5 Part A)
// The fixture's snapshot is computed by Phase 4 itself (buildSiteReport). A
// test that changes rows AFTER that simulates data that no longer matches
// what the rating counted; a test that recomputes the snapshot afterwards
// (withPhase4Snapshot) is the paired case where Phase 4 did count the change.
const ids = (derived) => derived.findings.map((f) => `${f.level}:${f.checkId}@${f.derived.logicalPath}${f.derived.unitListed ? "" : "!"}`);
const unitPaths = (derived) => derived.units.map((unit) => `${unit.originalFile.path}#${unit.logicalPath}`);
const extraRow = (id, fileId, fingerprint, logicalPath, extra = {}) => derivedRow(id, fileId, fingerprint, logicalPath, { derivedSha256: `0x${String(id).padStart(64, "7")}`, ...extra });

test("integrity 1: an exact match of units, check runs and findings is VERIFIED and shown", () => {
  const derived = presentDerived(derivedReportFixture());
  assert.equal(derived.integrity.status, "VERIFIED");
  assert.deepEqual([derived.integrity.filesVerified, derived.integrity.filesFailed], [2, 0]);
  assert.deepEqual(unitPaths(derived), ["assets/app.js.gz#assets/app.js", "bundle.tpk#main.js", "bundle.tpk#page.html"]);
  assert.deepEqual(ids(derived), ["RED:R1@assets/app.js", "YELLOW:Y1@main.js", "YELLOW:Y3@assets/app.js"]);
  assert.deepEqual(derived.integrity.red, { counted: 1, shown: 1, detailsSuppressed: 0 });
  assert.deepEqual(derived.integrity.omitted, { units: 0, findings: 0 });
  assert.equal(derived.findings.some((f) => [5, 6].includes(f.id)), false, "old-fingerprint and other-ruleset signs were never counted");
  const first = derived.findings[0];
  assert.equal(first.path, "assets/app.js.gz", "a derived finding names the original verified file");
  assert.deepEqual([first.derived.line, first.derived.column], [12, 7]);
  assert.match(first.derived.excerpt, /^<script>alert/);
});

test("integrity 2: one unexpected unit suppresses that file only (paired with Phase 4 counting it)", () => {
  const fixture = derivedReportFixture();
  fixture.derivedContents.push(extraRow(104, 22, FP_TPK, "extra.js"));
  const derived = presentDerived(fixture);
  assert.equal(derived.integrity.status, "PARTIAL");
  assert.deepEqual(unitPaths(derived), ["assets/app.js.gz#assets/app.js"], "no bundle.tpk unit is shown, and never the extra one");
  assert.deepEqual(derived.integrity.omitted, { units: 2, findings: 1 }, "accurate counts of what the rating counted but is not shown");
  assert.deepEqual(ids(derived), ["RED:R1@assets/app.js", "YELLOW:Y3@assets/app.js"]);
  // Paired: Phase 4 counted the extra unit, so it is shown (no false positive suppression).
  const counted = withPhase4Snapshot(fixture);
  counted.files[2].provenance = provenanceFor(counted.files[2], counted.derivedContents.filter((row) => row.fileId === 22 && row.rulesetVersion === FIXTURE_RULESET));
  withPhase4Snapshot(counted);
  const shown = presentDerived(counted);
  assert.equal(shown.integrity.status, "VERIFIED");
  assert.ok(unitPaths(shown).includes("bundle.tpk#extra.js"));
});

test("integrity 3: one missing unit suppresses that file", () => {
  const fixture = derivedReportFixture();
  fixture.derivedContents = fixture.derivedContents.filter((row) => row.id !== 103);
  const derived = presentDerived(fixture);
  assert.equal(derived.integrity.filesFailed, 1);
  assert.deepEqual(unitPaths(derived), ["assets/app.js.gz#assets/app.js"]);
  assert.deepEqual(derived.integrity.omitted, { units: 2, findings: 1 });
});

test("integrity 4 and 9: an unexpected non-RED finding hides that file's details but not its verified RED finding", () => {
  const fixture = derivedReportFixture();
  fixture.signs.push({ id: 7, fileId: 21, checkId: "Y5", level: "YELLOW", shortEvidence: "assets/app.js:90:1 eval(atob(x))", contentSha256: FP_GZ, derivedContentId: 101 });
  const derived = presentDerived(fixture);
  assert.equal(derived.integrity.status, "PARTIAL");
  assert.deepEqual(unitPaths(derived), ["bundle.tpk#main.js", "bundle.tpk#page.html"]);
  assert.deepEqual(ids(derived), ["RED:R1@assets/app.js!", "YELLOW:Y1@main.js"], "the RED finding stays, marked as shown without its unit");
  assert.deepEqual(derived.integrity.red, { counted: 1, shown: 1, detailsSuppressed: 0 });
  assert.deepEqual(derived.integrity.omitted, { units: 1, findings: 1 }, "Y3 (counted) is omitted; the unexpected Y5 was never counted");
  // 9 (unit mismatch variant): an unexpected unit in the same file leaves the RED digest intact.
  const unit = derivedReportFixture();
  unit.derivedContents.push(extraRow(105, 21, FP_GZ, "assets/other.js"));
  assert.deepEqual(ids(presentDerived(unit)), ["RED:R1@assets/app.js!", "YELLOW:Y1@main.js"]);
});

test("integrity 5: one missing finding suppresses that file; RED still verifies on its own", () => {
  const fixture = derivedReportFixture();
  fixture.signs = fixture.signs.filter((sign) => sign.id !== 3);
  const derived = presentDerived(fixture);
  assert.deepEqual(ids(derived), ["RED:R1@assets/app.js!", "YELLOW:Y1@main.js"]);
  assert.deepEqual(derived.integrity.omitted, { units: 1, findings: 1 });
  // Paired false-negative check: if Phase 4 counted that removal, nothing is suppressed.
  assert.equal(presentDerived(withPhase4Snapshot(fixture)).integrity.status, "VERIFIED");
});

test("integrity 6: malformed provenance beyond the 50-item reason list is never shown as current", () => {
  const fixture = derivedReportFixture();
  fixture.files[2].provenance = { ...fixture.files[2].provenance, version: 99 }; // malformed for Phase 4's full parser
  withPhase4Snapshot(fixture);
  // 60 stored explanations, none naming bundle.tpk: the website must not infer validity from the list.
  fixture.site.reportFacts.inspection = { status: "INCOMPLETE", complete: false, reasonCount: 60, incompleteReasons: Array.from({ length: 50 }, (_, index) => ({ code: "FILE_TOO_LARGE", path: `big-${index}.js`, message: "x" })) };
  const snapshot = fixture.site.reportFacts.facts.derivedIntegrity;
  const entry = snapshot.files.find((file) => file.path === "bundle.tpk");
  assert.equal(entry.provenance, "invalid", "Phase 4 validates every record, not only listed ones");
  assert.equal(entry.state, "not-counted");
  assert.deepEqual(snapshot.provenance, { records: 2, valid: 1, invalid: 1, stale: 0 });
  const derived = presentDerived(fixture);
  assert.deepEqual(unitPaths(derived), ["assets/app.js.gz#assets/app.js"]);
  assert.equal(derived.findings.some((f) => f.path === "bundle.tpk"), false);
  assert.deepEqual(derived.integrity.notCounted, { units: 2, findings: 1 }, "visible but uncounted details are counted, not shown");
});

test("integrity 7: unit truncation at 50 never weakens full-set validation", () => {
  const fixture = derivedReportFixture();
  const gz = fixture.files[1];
  const rows = Array.from({ length: 60 }, (_, index) => derivedRow(1000 + index, 21, FP_GZ, `assets/chunk-${String(index).padStart(2, "0")}.js`, { derivedSha256: `0x${index.toString(16).padStart(64, "0")}` }));
  gz.provenance = provenanceFor(gz, rows);
  fixture.derivedContents = [...rows, ...fixture.derivedContents.filter((row) => row.fileId !== 21)];
  fixture.signs = fixture.signs.filter((sign) => sign.fileId !== 21);
  withPhase4Snapshot(fixture);
  const derived = presentDerived(fixture);
  assert.deepEqual([derived.integrity.status, derived.unitCount, derived.units.length, derived.unitsTruncated], ["VERIFIED", 62, 50, true]);
  // A change to unit 60 (never displayed) still fails the whole file.
  fixture.derivedContents.find((row) => row.id === 1059).derivedSha256 = `0x${"f".repeat(64)}`;
  const changed = presentDerived(fixture);
  assert.equal(changed.integrity.filesFailed, 1);
  assert.equal(changed.units.some((unit) => unit.originalFile.path === "assets/app.js.gz"), false);
  assert.equal(changed.integrity.omitted.units, 60);
});

test("integrity 8: more than 20 findings per unit are validated in full before display truncation", () => {
  const fixture = derivedReportFixture();
  const long = "x".repeat(5000);
  fixture.signs = [...fixture.signs.filter((sign) => sign.fileId !== 21), ...Array.from({ length: 25 }, (_, index) => ({ id: 100 + index, fileId: 21, checkId: "Y3", level: "YELLOW", shortEvidence: `assets/app.js:${index + 1}:1 ${long}`, contentSha256: FP_GZ, derivedContentId: 101 }))];
  withPhase4Snapshot(fixture);
  const derived = presentDerived(fixture);
  const app = derived.units.find((unit) => unit.logicalPath === "assets/app.js");
  assert.deepEqual([derived.integrity.status, app.findingCount, app.findings.length, app.findingsTruncated], ["VERIFIED", 25, 20, true]);
  assert.ok(app.findings.every((f) => f.derived.excerpt.length <= DERIVED_DISPLAY_LIMITS.evidence + 1));
  // Removing the 25th (never displayed) finding still fails validation.
  fixture.signs = fixture.signs.filter((sign) => sign.id !== 124);
  const changed = presentDerived(fixture);
  assert.equal(changed.units.some((unit) => unit.logicalPath === "assets/app.js"), false);
  assert.deepEqual(changed.integrity.omitted, { units: 1, findings: 25 });
});

test("integrity 10 and 18: an unverifiable RED detail keeps the RED rating and count, with an explanation", () => {
  const fixture = derivedReportFixture();
  fixture.signs.find((sign) => sign.id === 2).shortEvidence = "assets/app.js:12:7 tampered";
  const report = publicReport(fixture);
  assert.equal(report.rating.value, "RED", "presentation never changes the rating");
  assert.equal(report.findings.some((f) => f.level === "RED"), false, "the unverified RED detail is not shown");
  const integrity = report.derivedContent.integrity;
  assert.deepEqual([integrity.redCounted, integrity.redShown, integrity.redDetailsSuppressed], [1, 0, 1], "the count is never silently dropped");
  assert.match(MESSAGES.en["report.integrity.redSuppressed.one"], /RED rating stands/);
  assert.match(PAGE, /report\.integrity\.redSuppressed/);
  assert.match(PAGE, /findings\.length === 0 && findingsHidden > 0/, "never an unexplained empty findings list");
});

test("integrity 11: reports without a snapshot fail closed for derived details", () => {
  const fixture = derivedReportFixture();
  delete fixture.site.reportFacts.facts.derivedIntegrity;
  const derived = presentDerived(fixture);
  assert.equal(derived.integrity.status, "UNAVAILABLE");
  assert.deepEqual([derived.units.length, derived.findings.length], [0, 0]);
  assert.deepEqual(derived.integrity.omitted, { units: 3, findings: null }, "the stored unit total is reported; the finding count is unknown, never zero");
  assert.equal(derived.integrity.red.counted, null);
  assert.deepEqual(derived.integrity.visible, { units: 3, findings: 5 });
  const report = publicReport(fixture);
  assert.equal(report.rating.value, "RED");
  assert.deepEqual(report.findings.map((f) => `${f.source}:${f.checkId}`), ["file:Y6"], "ordinary findings remain");
  assert.equal(report.derivedContent.integrity.status, "UNAVAILABLE");
  assert.equal(report.derivedContent.integrity.redCounted, null);
  assert.match(MESSAGES.en["report.integrity.unavailable"], /refreshed inspection/);
  for (const bad of [{ format: "something-else" }, { ...fixture.site.reportFacts, format: undefined }, "x", { format: "tapeverdict.derived-integrity.v1", rulesetVersion: FIXTURE_RULESET, files: [{}], fileCount: 1, totals: { units: 0, checkRuns: 0, findings: 0, red: 0 } }]) {
    const copy = derivedReportFixture();
    copy.site.reportFacts.facts.derivedIntegrity = bad;
    assert.equal(presentDerived(copy).integrity.status, "UNAVAILABLE", "a malformed snapshot fails closed");
  }
});

test("integrity 12-15: changed fingerprint, derived hash, logical path, format or ruleset", () => {
  const cases = {
    fingerprint: (f) => { f.files[1].fingerprint = `0x${"7".repeat(64)}`; },
    derivedHash: (f) => { f.derivedContents.find((row) => row.id === 101).derivedSha256 = `0x${"8".repeat(64)}`; },
    logicalPath: (f) => { f.derivedContents.find((row) => row.id === 101).logicalPath = "assets/app2.js"; },
    format: (f) => { f.derivedContents.find((row) => row.id === 101).format = "mjs"; },
    rowRuleset: (f) => { for (const row of f.derivedContents) if (row.fileId === 21) row.rulesetVersion = "older-ruleset"; },
    checkRunStatus: (f) => { f.derivedContents.find((row) => row.id === 101).checkRuns[4].status = "LIMITED"; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const fixture = derivedReportFixture();
    change(fixture);
    const derived = presentDerived(fixture);
    assert.equal(derived.units.some((unit) => unit.originalFile.path === "assets/app.js.gz"), false, `${name}: unit not shown`);
    assert.equal(derived.integrity.filesFailed, 1, name);
    // The RED finding survives only where its own identity is unchanged.
    const redKept = derived.findings.some((f) => f.level === "RED");
    assert.equal(redKept, name === "checkRunStatus", `${name}: RED ${redKept ? "kept" : "suppressed"}`);
    assert.equal(derived.integrity.red.shown + derived.integrity.red.detailsSuppressed, 1, `${name}: RED always accounted for`);
    assert.equal(publicReport(fixture).rating.value, "RED", `${name}: rating unchanged`);
  }
  const ruleset = derivedReportFixture();
  ruleset.site.reportFacts.rulesetVersion = "newer-ruleset";
  assert.equal(presentDerived(ruleset).integrity.status, "UNAVAILABLE", "a snapshot under other rules is not used");
});

test("integrity 16: multiplicity is kept; duplicates are neither merged nor ignored", () => {
  assert.equal(setSummary("finding", ["a", "a"]).count, 2);
  assert.notEqual(setSummary("finding", ["a", "a"]).digest, setSummary("finding", ["a"]).digest);
  assert.equal(setSummary("unit", ["b", "a"]).digest, setSummary("unit", ["a", "b"]).digest, "order-independent");
  assert.notEqual(setSummary("unit", ["a"]).digest, setSummary("red", ["a"]).digest, "kinds are domain-separated");
  const fixture = derivedReportFixture();
  const copy = { ...fixture.signs.find((sign) => sign.id === 3), id: 8 };
  fixture.signs.push(copy);
  withPhase4Snapshot(fixture);
  const derived = presentDerived(fixture);
  assert.equal(derived.integrity.status, "VERIFIED");
  assert.equal(derived.units.find((unit) => unit.logicalPath === "assets/app.js").findingCount, 3, "two identical findings both count");
  fixture.signs = fixture.signs.filter((sign) => sign.id !== 8);
  assert.equal(presentDerived(fixture).integrity.filesFailed, 1, "losing one duplicate is a mismatch");
});

test("integrity 17 and 18: ordinary findings and the rating never depend on derived validation", () => {
  const scenarios = [
    (f) => f,
    (f) => { f.derivedContents = []; return f; },
    (f) => { delete f.site.reportFacts.facts.derivedIntegrity; return f; },
    (f) => { f.signs.find((sign) => sign.id === 2).shortEvidence = "x"; return f; },
  ];
  for (const scenario of scenarios) {
    const report = publicReport(scenario(derivedReportFixture()));
    assert.equal(report.rating.value, "RED");
    assert.deepEqual(report.findings.filter((f) => f.source === "file").map((f) => `${f.checkId}@${f.file}:${f.evidence}`), ["Y6@index.html:index.html:4:2 <script src=\"https://cdn.example/x.js\">"]);
  }
  // Phase 4: the snapshot is built from the rating, never the other way round.
  const fixture = derivedReportFixture();
  const report = buildSiteReport({ site: fixture.site, files: fixture.files, signs: fixture.signs, checkRuns: [], inventory: { status: "COMPLETE" }, derivedContents: fixture.derivedContents, rulesetVersion: FIXTURE_RULESET });
  const rating = calculateSiteRating({ site: fixture.site, files: fixture.files, signs: fixture.signs, checkRuns: [], inventory: { status: "COMPLETE" }, derivedContents: fixture.derivedContents, rulesetVersion: FIXTURE_RULESET });
  assert.equal(report.automaticColour, rating.automaticColour);
  assert.equal(report.signs.length, rating.currentSigns.length);
});

test("integrity: Phase 4 snapshot is deterministic, versioned and refreshed by the next scan", () => {
  const fixture = derivedReportFixture();
  const shuffled = { ...fixture, files: [...fixture.files].reverse(), signs: [...fixture.signs].reverse(), derivedContents: [...fixture.derivedContents].reverse().map((row) => ({ ...row, checkRuns: [...row.checkRuns].reverse() })) };
  assert.deepEqual(phase4Snapshot(shuffled), phase4Snapshot(fixture), "input order never changes the snapshot");
  const snapshot = phase4Snapshot(fixture);
  assert.equal(snapshot.format, DERIVED_INTEGRITY_FORMAT);
  assert.deepEqual(snapshot.totals, { units: 3, checkRuns: 27, findings: 3, red: 1 });
  assert.ok(snapshot.files.every((entry) => ["units", "checkRuns", "findings", "red"].every((key) => /^sha256:[0-9a-f]{64}$/.test(entry[key].digest))));
  assert.equal(REPORT_FACTS_VERSION, 5);
  const verdict = isSafelyUnchanged({
    site: { ...fixture.site, reportFacts: { ...fixture.site.reportFacts, version: 4 } }, files: fixture.files, signs: fixture.signs, checkRuns: [], derivedContents: fixture.derivedContents,
    phase3Result: { active: true, grey: false, stats: { errorCount: 0 }, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE" } }, rulesetVersion: FIXTURE_RULESET,
  });
  assert.ok(verdict.reasons.some((reason) => reason.code === "OLD_REPORT_FORMAT"), "a version-4 report is always re-rated, which writes the snapshot");
});

test("integrity: large synthetic sites stay bounded, deterministic and fail closed beyond the file cap", () => {
  const files = [];
  const rows = [];
  const signs = [];
  for (let index = 0; index < 1100; index += 1) {
    const fp = `0x${index.toString(16).padStart(64, "a")}`;
    const fileRow = { id: 5000 + index, path: `p/${String(index).padStart(4, "0")}.js.gz`, type: "application/gzip", size: 10, changeStatus: "UNCHANGED", downloadStatus: "INSPECTED_DECOMPRESSED", integrityStatus: "VERIFIED", fingerprint: fp, contentSha256: fp };
    const unit = derivedRow(90000 + index, fileRow.id, fp, `p/${index}.js`, { derivedSha256: `0x${index.toString(16).padStart(64, "c")}` });
    fileRow.provenance = provenanceFor(fileRow, [unit]);
    files.push(fileRow);
    rows.push(unit);
    signs.push({ id: 70000 + index, fileId: fileRow.id, checkId: index % 50 === 0 ? "R1" : "Y3", level: index % 50 === 0 ? "RED" : "YELLOW", shortEvidence: `p/${index}.js:1:1 evidence ${index}`, contentSha256: fp, derivedContentId: unit.id });
  }
  const byFile = assessDerivedInspection({ files, derivedContents: rows, rulesetVersion: FIXTURE_RULESET }).byFile;
  const build = (maxFiles) => buildDerivedIntegritySnapshot({ files, derivedContents: rows, currentSigns: signs, signs, byFile, provenanceOf: () => "valid", rulesetVersion: FIXTURE_RULESET, maxFiles });
  const full = build(2000);
  assert.deepEqual(build(2000), full, "deterministic");
  const bytes = Buffer.byteLength(JSON.stringify(full));
  assert.ok(bytes < 1100 * 700, `about ${Math.round(bytes / 1100)} bytes per file (${bytes} total)`);
  const capped = build(MAX_INTEGRITY_FILES);
  assert.equal(capped.truncated, true);
  assert.equal(capped.files.length, MAX_INTEGRITY_FILES);
  assert.deepEqual(capped.totals, full.totals, "totals cover every file, listed or not");
  const site = { id: 1, address: "1.2.1.tape", reportFacts: { version: 5, rulesetVersion: FIXTURE_RULESET, facts: { derivedIntegrity: capped } } };
  const derived = presentDerived({ site, files, signs, derivedContents: rows });
  assert.equal(derived.integrity.status, "PARTIAL");
  assert.equal(derived.integrity.snapshotTruncated, true);
  assert.equal(derived.unitCount, MAX_INTEGRITY_FILES);
  assert.equal(derived.integrity.omitted.units, 1100 - MAX_INTEGRITY_FILES);
  const redBeyond = signs.filter((sign, index) => sign.level === "RED" && index >= MAX_INTEGRITY_FILES).length;
  assert.equal(derived.integrity.red.detailsSuppressed, redBeyond, "RED beyond the cap is counted, never dropped");
  assert.equal(derived.integrity.red.counted, full.totals.red);
});

test("ordinary and derived findings stay distinct", () => {
  const fixture = derivedReportFixture();
  const ordinary = currentFindings(fixture.files, fixture.signs);
  assert.deepEqual(ordinary.map((f) => f.id), [1], "derived signs are not presented by the ordinary currency rule");
  const report = publicReport(fixture);
  assert.equal(report.findingCount, 4);
  assert.deepEqual(report.findings.map((f) => f.source), ["derived", "derived", "derived", "file"]);
  assert.equal(report.findings.find((f) => f.source === "file").derived, null);
});

test("a RED derived finding counted by Phase 4 is kept when the unit's inspection is incomplete", () => {
  const fixture = derivedReportFixture();
  fixture.derivedContents[0].checkRuns = checkRuns({ R1: 1 }, { Y4: "LIMITED", Y5: "FAILED" });
  fixture.derivedContents[0].inspectionStatus = "INCOMPLETE";
  withPhase4Snapshot(fixture);
  const derived = presentDerived(fixture);
  const app = derived.units.find((unit) => unit.logicalPath === "assets/app.js");
  assert.equal(app.inspection.complete, false);
  assert.equal(app.inspection.status, "INCOMPLETE");
  assert.deepEqual(app.inspection.checks.filter((check) => check.status !== "COMPLETE").map((check) => `${check.checkId}:${check.status}`), ["Y4:LIMITED", "Y5:FAILED"]);
  assert.ok(derived.findings.some((f) => f.level === "RED" && f.checkId === "R1"), "an incomplete inspection never hides a RED finding");
  assert.equal(fixture.site.reportFacts.facts.derivedIntegrity.files.find((entry) => entry.fileId === 21).complete, false);
  const missingRun = derivedReportFixture();
  missingRun.derivedContents[0].checkRuns = missingRun.derivedContents[0].checkRuns.filter((run) => run.checkId !== "R2");
  withPhase4Snapshot(missingRun);
  const unit = presentDerived(missingRun).units[0];
  assert.equal(unit.inspection.checks.find((check) => check.checkId === "R2").status, "NOT_RUN");
  assert.equal(unit.inspection.complete, false);
});

// ---------------------------------------------------------------- hashes and provenance
test("hashes are labelled for what they are: on-chain fingerprint versus derived SHA-256", () => {
  const report = publicReport(derivedReportFixture());
  const [app, main] = report.derivedContent.units;
  assert.equal(app.originalFile.onChainFingerprint, FP_GZ);
  assert.equal(app.derivedSha256, SHA_APP);
  assert.equal(main.originalFile.onChainFingerprint, FP_TPK);
  assert.equal(main.derivedSha256, SHA_MAIN);
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /"(fingerprint|contentSha256|onChainFingerprint)":"0x(c{64}|d{64}|e{64})"/, "a derived hash never appears in a fingerprint field");
  assert.doesNotMatch(text, FORBIDDEN, "no internal ids, rulesets or raw database fields");
  // The report page: the on-chain label gets the original fingerprint, the derived label the derived hash.
  assert.match(PAGE, /label="report\.derived\.onChainHash" value=\{group\.file\.onChainFingerprint\}/);
  assert.match(PAGE, /label="report\.derived\.derivedHash" value=\{unit\.derivedSha256\}/);
  assert.match(MESSAGES.en["report.derived.derivedHashNote"], /not an on-chain fingerprint/);
  assert.match(MESSAGES.en["report.derived.derivedHashNoteContainer"], /outer container/);
});

test("TapePack entries: container basis, derivation and bounded provenance", () => {
  const derived = presentDerived(derivedReportFixture());
  const main = derived.units.find((unit) => unit.logicalPath === "main.js");
  assert.equal(main.verificationBasis, "entry-of-verified-container");
  assert.deepEqual(main.derivation, ["tapepack-entry"]);
  assert.equal(main.provenance.container, "bundle.tpk");
  assert.equal(main.provenance.entry, "main.js");
  assert.equal(main.provenance.parents.length, DERIVED_DISPLAY_LIMITS.parents);
  assert.equal(main.provenance.parentCount, 12);
  assert.equal(main.provenance.rootPaths.length, 2, "several provenance paths");
  assert.equal(main.provenance.truncated, true, "truncation is declared");
  const app = derived.units.find((unit) => unit.logicalPath === "assets/app.js");
  assert.equal(app.verificationBasis, "decoded-from-verified-file");
  assert.deepEqual(app.derivation, ["gzip"]);
  assert.equal(app.provenance.truncated, false);
  assert.deepEqual(Object.keys(DERIVATION_STEPS).sort(), ["brotli", "deflate-raw", "gzip", "none", "tpk-entry", "zlib"]);
  const chained = derivedRow(1, 1, "0x1", "x.js", { derivation: "gzip>tpk-entry>unknown-step", verificationBasis: "mystery" });
  const fp = `0x${"1".repeat(64)}`;
  chained.fileFingerprint = fp;
  const fixture = { site: { id: 1, address: "1.2.1.tape", reportFacts: { rulesetVersion: FIXTURE_RULESET, facts: {} } }, files: [{ id: 1, path: "x.gz", fingerprint: fp, downloadStatus: "INSPECTED_DECOMPRESSED", changeStatus: "UNCHANGED" }], signs: [], derivedContents: [chained] };
  fixture.files[0].provenance = provenanceFor(fixture.files[0], [chained]);
  withPhase4Snapshot(fixture);
  const unit = presentDerived(fixture).units[0];
  assert.deepEqual(unit.derivation, ["gzip", "tapepack-entry", "other"]);
  assert.equal(unit.verificationBasis, "other");
});

test("public unit ids are stable, deterministic and not row ids", () => {
  const row = derivedRow(101, 21, FP_GZ, "assets/app.js");
  assert.equal(publicUnitId(row), publicUnitId({ ...row, id: 5000 }), "independent of the database id");
  assert.notEqual(publicUnitId(row), publicUnitId({ ...row, derivedSha256: SHA_MAIN }));
  assert.match(publicUnitId(row), /^dc_[0-9a-f]{20}$/);
  const report = publicReport(derivedReportFixture());
  for (const finding of report.findings.filter((f) => f.derived)) {
    assert.ok(report.derivedContent.units.some((unit) => unit.unitId === finding.derived.unitId), "each derived finding points to a listed unit");
  }
});

// ---------------------------------------------------------------- bounds
test("bounded output with visible truncation", () => {
  const fixture = derivedReportFixture();
  const gz = fixture.files[1];
  const rows = Array.from({ length: 60 }, (_, index) => derivedRow(1000 + index, 21, FP_GZ, `assets/chunk-${String(index).padStart(2, "0")}.js`, { derivedSha256: `0x${index.toString(16).padStart(64, "0")}` }));
  gz.provenance = provenanceFor(gz, rows);
  fixture.derivedContents = [...rows, ...fixture.derivedContents.filter((row) => row.fileId !== 21)];
  const long = "x".repeat(5000);
  fixture.signs = Array.from({ length: 25 }, (_, index) => ({ id: 100 + index, fileId: 21, checkId: "Y3", level: "YELLOW", shortEvidence: `assets/chunk-00.js:${index + 1}:1 ${long}`, contentSha256: FP_GZ, derivedContentId: 1000 }));
  withPhase4Snapshot(fixture);
  const derived = presentDerived(fixture);
  assert.equal(derived.unitCount, 62);
  assert.equal(derived.units.length, DERIVED_DISPLAY_LIMITS.units);
  assert.equal(derived.unitsTruncated, true);
  const chunk = derived.units.find((unit) => unit.logicalPath === "assets/chunk-00.js");
  assert.equal(chunk.findingCount, 25);
  assert.equal(chunk.findings.length, DERIVED_DISPLAY_LIMITS.findingsPerUnit);
  assert.equal(chunk.findingsTruncated, true);
  assert.ok(chunk.findings.every((f) => f.derived.excerpt.length <= DERIVED_DISPLAY_LIMITS.evidence + 1));
  const report = publicReport(fixture);
  assert.deepEqual([report.derivedContent.unitCount, report.derivedContent.shown, report.derivedContent.truncated], [62, 50, true]);
  assert.ok(JSON.stringify(report).length < 400_000, "the report stays bounded");
  assert.ok(report.findings.every((f) => f.evidence.length <= 401));
});

test("evidence parsing and cleaning", () => {
  assert.deepEqual(parseEvidence("a/b.js:3:9 eval(x)", "a/b.js"), { line: 3, column: 9, excerpt: "eval(x)" });
  assert.deepEqual(parseEvidence("a:b.js:3:9 eval(x)", "a:b.js"), { line: 3, column: 9, excerpt: "eval(x)" }, "a colon in the logical path");
  assert.deepEqual(parseEvidence("no location here", "x.js"), { line: null, column: null, excerpt: "no location here" });
  const hostile = parseEvidence("x.js:1:1 ok‮\u0000​gnp.exe", "x.js").excerpt;
  assert.doesNotMatch(hostile, /[‮\u0000]/, "bidi overrides and control characters removed");
  assert.ok(cleanText("y".repeat(10_000), 400).length <= 401);
});

// ---------------------------------------------------------------- API compatibility
test("API: backward compatible, legacy reports and the light list", async () => {
  const legacySite = { id: 3, address: "3.2.1.tape", chain: 196, name: null, description: null, active: true, colour: "GREEN", autoColour: "GREEN", overrideColour: null, overrideNote: null, lastChanged: null, lastChecked: null, reportFacts: { version: 3, rulesetVersion: "secret-ruleset", inspection: { status: "COMPLETE", complete: true, reasonCount: 0, incompleteReasons: [] }, facts: { usesWallet: { status: "NO", evidence: [] }, fullyOnChain: { status: "YES", evidence: [] } } } };
  const legacy = publicReport({ site: legacySite, files: [], signs: [] });
  assert.equal(legacy.payloadGraph, null, "older reports have no graph outcome");
  assert.deepEqual({ ...legacy.derivedContent, integrity: undefined }, { unitCount: 0, shown: 0, truncated: false, units: [], integrity: undefined });
  assert.equal(legacy.derivedContent.integrity.status, "UNAVAILABLE", "no snapshot: derived details fail closed");
  assert.equal(legacy.derivedContent.integrity.redCounted, null, "unknown, never zero");
  assert.equal(legacy.facts.usesWallet.capabilityCount, 0);
  assert.deepEqual(legacy.facts.usesWallet.unresolved, []);
  for (const key of ["version", "site", "rating", "findingCount", "findings", "olderFindingCount", "facts", "inspection", "lastChanged", "lastChecked"]) assert.ok(key in legacy, key);
  const full = publicReport(derivedReportFixture());
  for (const finding of full.findings) {
    for (const key of ["checkId", "level", "reason", "file", "evidence"]) assert.ok(key in finding, `version 1 finding field ${key}`);
  }
  // Not checked: nothing derived is shown.
  const notChecked = publicReport({ ...derivedReportFixture(), site: { ...derivedReportFixture().site, reportFacts: null, autoColour: null } });
  assert.equal(notChecked.derivedContent.unitCount, 0);
  assert.equal(notChecked.derivedContent.integrity.status, "NOT_CHECKED");
  assert.equal(notChecked.payloadGraph, null);
  // The list stays light: no derived content, no graph.
  const list = await siteListResponse(new URLSearchParams(""), async () => [derivedReportFixture().site]);
  assert.deepEqual(Object.keys(list.body.sites[0]).sort(), ["active", "address", "chain", "chainName", "checked", "lastChecked", "links", "meaning", "name", "rating"]);
  assert.doesNotMatch(JSON.stringify(list.body), /derived|payloadGraph|provenance/);
  const sites = read("lib/web/sites.js");
  assert.doesNotMatch(sites.match(/const LIST_FIELDS = \{[\s\S]*?\};/)[0], /provenance|derived/, "the list query reads no derived data");
  // The report response goes through the same read-only loader contract.
  const response = await siteReportResponse("9.2.1.tape", async (chain, address) => (address === "9.2.1.tape" ? derivedReportFixture() : null));
  assert.equal(response.status, 200);
  assert.equal(response.body.derivedContent.unitCount, 3);
});

test("API: graph outcome is separate from inspection and passes through bounded", () => {
  const fixture = derivedReportFixture();
  const reasons = Array.from({ length: 30 }, (_, index) => ({ code: "CHILD_MISSING", path: `missing-${index}.js`, detail: "x".repeat(900) }));
  fixture.site.reportFacts.facts.graph = { ...fixture.site.reportFacts.facts.graph, status: "PARTIAL", reasonCount: 41, reasons };
  const report = publicReport(fixture);
  assert.equal(report.payloadGraph.status, "PARTIAL");
  assert.equal(report.payloadGraph.complete, false);
  assert.equal(report.payloadGraph.reasonCount, 41);
  assert.equal(report.payloadGraph.reasons.length, 20);
  assert.ok(report.payloadGraph.reasons.every((reason) => reason.detail.length <= 301));
  assert.equal(report.inspection.complete, true, "graph completeness and inspection are reported separately");
  const facts = reportFacts({ reportFacts: { ...fixture.site.reportFacts, facts: { ...fixture.site.reportFacts.facts, graph: { status: "BOGUS" } } } });
  assert.equal(facts.graph, null, "an unknown graph status is not presented");
});

test("every stored file status has public wording (no OTHER)", () => {
  const files = Object.values(FILE_DOWNLOAD_STATUS).map((status, index) => ({ id: index + 1, path: `f${index}.bin`, type: "text/plain", size: 1, changeStatus: "UNCHANGED", downloadStatus: status, integrityStatus: "VERIFIED", fingerprint: "0x1", contentSha256: "0x1" }));
  const report = publicReport({ site: derivedReportFixture().site, files, signs: [], derivedContents: [] });
  assert.equal("OTHER" in report.facts.files.byStatus, false, JSON.stringify(report.facts.files.byStatus));
});

test("wallet: capability and unresolved calls are not wallet use; UNKNOWN and NO are preserved", () => {
  const fixture = derivedReportFixture();
  fixture.site.reportFacts = reportFactsFixture();
  fixture.site.reportFacts.facts.usesWallet = {
    status: "UNKNOWN", note: "Wallet calls were found whose ownership (the application or a bundled library) could not be established, so wallet use could not be ruled out",
    evidence: [], capability: [{ path: "vendor.js", line: 1, kind: "provider-reference", detail: "window.ethereum" }],
    unresolved: [{ path: "vendor.js", line: 88, kind: "sendTransaction", detail: "a.sendTransaction(tx)" }],
  };
  const wallet = publicReport(fixture).facts.usesWallet;
  assert.equal(wallet.status, "UNKNOWN");
  assert.deepEqual([wallet.evidenceCount, wallet.capabilityCount, wallet.unresolvedCount], [0, 1, 1]);
  assert.equal(wallet.unresolved[0].kind, "sendTransaction");
  const noUse = reportFactsFixture();
  noUse.facts.usesWallet = { status: "NO", note: "Wallet capability is present (for example an SDK or read-only provider queries), but no wallet account access or authorised wallet action was found", evidence: [], capability: [{ path: "a.js", kind: "eth_chainId" }], unresolved: [] };
  const presented = reportFacts({ reportFacts: noUse }).usesWallet;
  assert.equal(presented.status, "NO", "capability alone never turns into YES");
  assert.equal(presented.capability.length, 1);
  for (const note of [noUse.facts.usesWallet.note, fixture.site.reportFacts.facts.usesWallet.note]) {
    assert.ok(MESSAGES.en[`note.${note}`] && MESSAGES.zh[`note.${note}`], `translated note: ${note}`);
  }
  // Every wallet note the rating engine can store has a translation.
  const engine = read("lib/phase4-site-rating.js");
  const block = engine.slice(engine.indexOf("usesWallet = {"), engine.indexOf("usesWallet = {") + 1600);
  for (const [, note] of block.matchAll(/"([A-Z][^"]{20,})"/g)) assert.ok(MESSAGES.en[`note.${note}`], `note translated: ${note}`);
  // fullyOnChain NO with a known outside reference is preserved.
  assert.equal(publicReport(derivedReportFixture()).facts.fullyOnChain.status, "NO");
});

// ---------------------------------------------------------------- report page wording
test("report page: every status, problem and graph reason has EN and ZH wording", () => {
  const fileKeys = [...keysOf(PAGE, "FILE_STATUS_KEY").matchAll(/(\w+): "(\w+)"/g)];
  const mapped = new Set(fileKeys.map(([, status]) => status));
  for (const status of Object.values(FILE_DOWNLOAD_STATUS)) assert.ok(mapped.has(status), `page wording for ${status}`);
  for (const [, , key] of fileKeys) {
    assert.ok(MESSAGES.en[`report.file.${key}`], `en report.file.${key}`);
    assert.ok(MESSAGES.zh[`report.file.${key}`], `zh report.file.${key}`);
  }
  const problems = [...keysOf(PAGE, "PATH_PROBLEMS").matchAll(/"([A-Z_]+)"/g)].map((match) => match[1]);
  const engine = read("lib/phase4-site-rating.js");
  const candidateCodes = [...engine.match(/const CANDIDATE_REASON_TEXT = Object\.freeze\(\{([\s\S]*?)\n\}\);/)[1].matchAll(/^\s*([A-Z_]+):/gm)].map((match) => match[1]);
  for (const code of [...candidateCodes, "DERIVED_INSPECTION_INCOMPLETE", "PAYLOAD_PROVENANCE_INVALID"]) {
    assert.ok(problems.includes(code), `page translates ${code}`);
  }
  for (const code of [...problems, "PAYLOAD_GRAPH_INCOMPLETE", "PAYLOAD_GRAPH_NOT_BUILT"]) {
    assert.ok(MESSAGES.en[`problem.${code}`] && MESSAGES.zh[`problem.${code}`], `problem.${code}`);
  }
  const graphReasons = [...keysOf(PAGE, "GRAPH_REASONS").matchAll(/"([A-Z_]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(graphReasons, Object.values(GRAPH_REASON).sort());
  for (const code of [...graphReasons, "other"]) assert.ok(MESSAGES.en[`report.graph.reason.${code}`] && MESSAGES.zh[`report.graph.reason.${code}`], code);
  const dynamic = [
    ...["COMPLETE", "PARTIAL", "NOT_RUN"].map((status) => `report.graph.status.${status}`),
    ...[...Object.values(DERIVATION_STEPS), "other"].map((step) => `report.derived.step.${step}`),
    ...[...Object.values(VERIFICATION_BASES), "other"].map((basis) => `report.derived.basis.${basis}`),
    ...["COMPLETE", "LIMITED", "FAILED", "NOT_RUN"].map((status) => `report.derived.check.${status}`),
  ];
  for (const key of dynamic) assert.ok(MESSAGES.en[key] && MESSAGES.zh[key], key);
  // Every literal key the page uses exists in both languages.
  for (const [, key] of PAGE.matchAll(/\bt(?:\.n)?\("([a-zA-Z][\w.-]+)"/g)) assert.ok(MESSAGES.en[key] && MESSAGES.zh[key], `page key ${key}`);
  for (const [, key] of PAGE.matchAll(/(?:label|note)=\{?"(report\.[\w.-]+)"/g)) assert.ok(MESSAGES.en[key] && MESSAGES.zh[key], `page key ${key}`);
  for (const [, key] of PAGE.matchAll(/"(report\.derived\.[\w.-]+)"/g)) assert.ok(MESSAGES.en[key] && MESSAGES.zh[key], `page key ${key}`);
  // "Other (STATUS)" remains only as a defensive fallback for a status added later.
});

test("report page: explains that graph completeness and decompression are not inspection", () => {
  assert.match(MESSAGES.en["report.graph.notChecks"], /does not mean that code passed the checks/);
  assert.match(MESSAGES.en["report.graph.notChecks"], /decompressing a file is not inspecting it/);
  assert.match(MESSAGES.en["report.derived.notInspectionByDefault"], /not the same as inspecting/);
  for (const colour of ["GREEN", "YELLOW", "RED", "GREY"]) assert.ok(MESSAGES.en[`rating.label.${colour}`], `rating wording ${colour} kept`);
});

test("report page and API: untrusted text is never markup or a link", () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(js|jsx|mjs|html)$/.test(entry)) files.push(full);
    }
  };
  walk(path.join(ROOT, "app"));
  walk(path.join(ROOT, "lib", "web"));
  files.push(path.join(ROOT, "public", "api-demo.js"), path.join(ROOT, "public", "api-demo.html"));
  for (const file of files) {
    // Comments may name the forbidden APIs (to forbid them); code may not.
    const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/<!--[\s\S]*?-->/g, "");
    assert.doesNotMatch(text, /dangerouslySetInnerHTML/, file);
    assert.doesNotMatch(text, /\.innerHTML\s*=|insertAdjacentHTML|outerHTML\s*=|document\.write/, file);
  }
  // Links on the report page come only from the site address, never from evidence, units or provenance.
  for (const [, expression] of PAGE.matchAll(/href=\{([^}]*)\}/g)) {
    assert.doesNotMatch(expression, /finding|derived|unit|provenance|evidence|item|reason|logical/i, `link built from untrusted data: ${expression}`);
  }
  const demo = read("public/api-demo.js");
  assert.doesNotMatch(demo, /\.href\s*=\s*(?!.*links\.page)/, "the demo builds links only from the API's own link fields");
  // API evidence is plain text; the caller escapes it (the page renders it as React text).
  const report = publicReport(derivedReportFixture());
  assert.ok(report.derivedContent.units[0].findings[0].evidence.includes("<script>"), "returned as text, never interpreted");
});

test("derived presentation never executes or imports site content, and stays read-only", () => {
  const source = read("lib/web/derived.js");
  assert.doesNotMatch(source, /\beval\(|new Function|import\(|require\(|\bvm\.|child_process|writeFile|readFile|\bdb\b|prisma|\.(create|createMany|updateMany|upsert|delete|deleteMany)\(/);
  const sites = read("lib/web/sites.js");
  assert.doesNotMatch(sites, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|executeRaw|queryRaw)\(/, "website reads only");
  const routes = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry === "route.js") routes.push(full);
    }
  };
  walk(path.join(ROOT, "app"));
  // S5 adds no endpoint: the route set is exactly the pre-existing one (the
  // report-a-mistake form is the only, pre-existing, POST route), plus the
  // GET-only hosting health check (app/api/health, scripts/server-runtime.test.js).
  const relative = routes.map((route) => path.relative(ROOT, route).split(path.sep).join("/")).sort();
  assert.deepEqual(relative, [
    "app/api/health/route.js",
    "app/api/v1/badge/[address]/route.js", "app/api/v1/sites/[address]/route.js", "app/api/v1/sites/route.js",
    "app/lang/route.js", "app/lang/status/route.js", "app/report-mistake/submit/route.js", "app/search/route.js",
  ]);
  for (const route of routes.filter((route) => route.includes(`${path.sep}api${path.sep}`))) {
    assert.doesNotMatch(readFileSync(route, "utf8"), /export\s+(async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b|export\s+const\s+(POST|PUT|PATCH|DELETE)\b/, `no write endpoint: ${route}`);
  }
});

test("developer documentation shows every field the API actually returns", () => {
  const docs = read("app/developers/page.js");
  const example = docs.match(/const REPORT_EXAMPLE = `([\s\S]*?)`;/)[1];
  const report = publicReport(derivedReportFixture());
  const unit = report.derivedContent.units[0];
  const derivedFinding = report.findings.find((finding) => finding.source === "derived");
  const keys = new Set([
    ...Object.keys(report), ...Object.keys(report.payloadGraph), ...Object.keys(report.derivedContent),
    ...Object.keys(unit), ...Object.keys(unit.originalFile), ...Object.keys(unit.inspection), ...Object.keys(unit.provenance),
    ...Object.keys(unit.findings[0]), ...Object.keys(derivedFinding), ...Object.keys(derivedFinding.derived),
    ...Object.keys(report.facts.usesWallet), ...Object.keys(report.facts.files.notInspected), ...Object.keys(report.derivedContent.integrity),
  ]);
  for (const key of keys) assert.match(example, new RegExp(`"${key}"`), `documented: ${key}`);
  // Every key in the example exists somewhere in a real response (no invented fields).
  const real = new Set();
  const collect = (value) => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) { real.add(key); collect(inner); }
  };
  collect(report);
  collect(publicReport({ site: derivedReportFixture().site, files: [{ id: 1, path: "a.png", type: "image/png", size: 1, changeStatus: "UNCHANGED", downloadStatus: "SKIPPED_BINARY", integrityStatus: "NOT_CHECKED", fingerprint: "0x1", contentSha256: null }], signs: [] }));
  for (const [, key] of example.matchAll(/"([a-zA-Z_]+)":/g)) assert.ok(real.has(key), `example key exists in the API: ${key}`);
  assert.match(example, /"source": "derived"/);
  assert.match(example, /"verificationBasis": "entry-of-verified-container"/);
  for (const rule of ["wallet", "graph", "derived", "integrity", "hashes"]) assert.ok(MESSAGES.en[`dev.rule.${rule}`] && MESSAGES.zh[`dev.rule.${rule}`], rule);
  assert.match(docs, /"wallet", "files", "inspection", "graph", "derived", "integrity", "hashes"/);
});

test("wallet wording: one explanation on the page, in the API and in the developer docs", () => {
  const keys = ["YES", "NO", "UNKNOWN", "capability"];
  const report = publicReport(derivedReportFixture());
  const definitions = report.facts.usesWallet.definitions;
  assert.deepEqual(Object.keys(definitions), keys);
  for (const key of keys) {
    assert.equal(definitions[key], MESSAGES.en[`wallet.meaning.${key}`], `API ${key} matches the page wording`);
    assert.ok(MESSAGES.zh[`wallet.meaning.${key}`], `zh ${key}`);
    assert.ok(MESSAGES.en["dev.rule.wallet"].includes(MESSAGES.en[`wallet.meaning.${key}`]), `developer docs repeat ${key} verbatim`);
  }
  const capability = definitions.capability;
  for (const part of ["wallet SDK imports", "provider references", "eth_chainId", "eth_call", "does not establish wallet use"]) assert.ok(capability.includes(part), part);
  assert.match(capability, /not a separate inventory of read-only calls/, "no claim of a read-only call inventory");
  assert.match(definitions.YES, /accesses a wallet account or requests an authorised wallet action/);
  assert.match(definitions.NO, /complete.*no wallet-use evidence and no unresolved wallet actions/);
  assert.match(definitions.UNKNOWN, /incomplete.*could not be established.*no wallet use was proven/);
  // The page renders the same four keys; nothing claims separate read-only evidence.
  assert.match(PAGE, /\["YES", "NO", "UNKNOWN", "capability"\]\.map\(\(key\) => <li key=\{key\}>\{t\(`wallet\.meaning\.\$\{key\}`\)\}<\/li>\)/);
  const api = read("lib/web/public-api.js");
  assert.doesNotMatch(api, /readOnly(Calls|Queries)|read_only_calls/, "no invented read-only evidence field");
  // Legacy reports carry the definitions too (additive, constant).
  const legacy = publicReport({ site: { ...derivedReportFixture().site, reportFacts: { version: 3, rulesetVersion: "x", facts: { usesWallet: { status: "NO", evidence: [] } } } }, files: [], signs: [] });
  assert.deepEqual(legacy.facts.usesWallet.definitions, definitions);
  for (const key of ["status", "note", "evidenceCount", "evidence"]) assert.ok(key in legacy.facts.usesWallet, `version 1 field ${key}`);
});

test("Chinese stays behind its unchanged gate", () => {
  assert.equal(zhEnabled({}), false);
  assert.equal(zhEnabled({ TAPEVERDICT_ENABLE_ZH: "true" }), false);
  assert.equal(zhEnabled({ TAPEVERDICT_ENABLE_ZH: "1" }), true);
  assert.deepEqual(Object.keys(MESSAGES.en).filter((key) => !(key in MESSAGES.zh)), [], "every English string has a Chinese draft");
});

test("checks shown per unit are always the nine danger checks", () => {
  const unit = presentDerived(derivedReportFixture()).units[0];
  assert.deepEqual(unit.inspection.checks.map((check) => check.checkId), DANGER_CHECKS.map((check) => check.id));
});
