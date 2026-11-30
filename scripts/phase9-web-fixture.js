// Phase 9 S5: an in-memory site report with derived (decompressed and
// embedded) content, shaped exactly like the rows lib/web/sites.js
// getSiteReport returns. No database, no network. Used by
// scripts/phase9-web.test.js and to produce the documented API example.
import { DANGER_CHECKS } from "../lib/phase4-checks.js";
import { derivedUnitsDigest } from "../lib/phase3-provenance.js";
import { buildSiteReport } from "../lib/phase4-site-rating.js";

export const FIXTURE_RULESET = "secret-ruleset";
export const FP_GZ = `0x${"a".repeat(64)}`;
export const FP_TPK = `0x${"b".repeat(64)}`;
export const SHA_APP = `0x${"c".repeat(64)}`;
export const SHA_MAIN = `0x${"d".repeat(64)}`;
export const SHA_PAGE = `0x${"e".repeat(64)}`;

const CHECK_IDS = DANGER_CHECKS.map((check) => check.id);

export function checkRuns(findings = {}, overrides = {}, ruleset = FIXTURE_RULESET) {
  return CHECK_IDS.map((checkId) => ({ checkId, rulesetVersion: ruleset, status: overrides[checkId] ?? "COMPLETE", findingCount: findings[checkId] ?? 0 }));
}

export function derivedRow(id, fileId, fileFingerprint, logicalPath, extra = {}) {
  return {
    id, fileId, fileFingerprint, logicalPath, format: "js", derivedSha256: SHA_APP, derivedBytes: 48211,
    derivation: "gzip", verificationBasis: "on-chain-fingerprint+decode", rulesetVersion: FIXTURE_RULESET, inspectionStatus: "COMPLETE",
    provenance: { parents: [{ path: "index.html" }], parentCount: 1, rootPaths: [["index.html", "assets/app.js.gz"]], rootPathCount: 1, truncated: false },
    walletEvidence: { analysed: true, items: [], total: 0, truncated: false, capability: { items: [], total: 0 }, unresolved: { items: [], total: 0 } },
    outsideReferences: { analysed: true },
    checkRuns: checkRuns(),
    ...extra,
  };
}

/** A File.provenance record listing an inspection of exactly these rows. */
export function provenanceFor(file, rows, ruleset = FIXTURE_RULESET, overrides = {}) {
  const units = rows.map((row) => ({ logicalPath: row.logicalPath, format: row.format, derivedSha256: row.derivedSha256 }));
  return {
    version: 1,
    node: { path: file.path, status: file.downloadStatus, outcome: "application", inspection: "inspected" },
    verification: { basis: "on-chain-fingerprint", fingerprint: file.fingerprint },
    inspection: { rulesetVersion: ruleset, units, unitCount: units.length, unitsDigest: derivedUnitsDigest(units), truncated: false },
    parents: [], parentCount: 0, rootPaths: [], rootPathCount: 0, embedded: [], embeddedCount: 0, issues: [], issueCount: 0,
    truncated: {}, children: { count: 0, unresolved: 0, unresolvedRefs: [] }, limits: null,
    ...overrides,
  };
}

const file = (id, path, extra = {}) => ({
  id, path, type: "application/javascript", size: 1000, changeStatus: "UNCHANGED", downloadStatus: "UNCHANGED_VERIFIED",
  integrityStatus: "VERIFIED", fingerprint: `0xf${id}`, contentSha256: `0x${id}`, provenance: null, ...extra,
});

export function reportFactsFixture(overrides = {}) {
  return {
    version: 4, rulesetVersion: FIXTURE_RULESET, inventoryDigest: "secret-digest",
    colourReason: "Dangerous. 1 RED danger sign found. 2 YELLOW danger signs also found.", signCount: 4, historicalSignCount: 0,
    inspection: { status: "COMPLETE", complete: true, reasonCount: 0, incompleteReasons: [] },
    facts: {
      usesWallet: {
        status: "YES", note: null,
        evidence: [{ path: "assets/app.js.gz", line: 3, kind: "eth_requestAccounts", detail: "ethereum.request({ method: \"eth_requestAccounts\" })" }],
        capability: [{ path: "bundle.tpk", line: 1, kind: "wallet-sdk", detail: "import { BrowserProvider } from \"ethers\"" }],
        unresolved: [],
      },
      fullyOnChain: { status: "NO", note: "The stored files reference something outside", evidence: [{ path: "assets/app.js.gz", line: 9, kind: "fetch", url: "https://api.example.org/data" }], runtime: { status: "UNAVAILABLE" } },
      files: { total: 3, checked: 3, binarySkipped: 0, mediaSkipped: 0, otherBinarySkipped: 0, notInspected: { executable: 0, archive: 0, compressed: 0, obsolete: 0 }, notChecked: 0, checkedBytes: 3000 },
      graph: {
        status: "COMPLETE", source: "phase3", reasonCount: 0, reasons: [], records: 2, nodes: 4, applicationNodes: 2, uninspectedApplicationNodes: 0,
        derivedInspection: { files: 2, completeFiles: 2, currentUnits: 3 },
      },
    },
    ...overrides,
  };
}

/**
 * Site 9: index.html (ordinary file), assets/app.js.gz (gzip of app code,
 * one derived unit with two findings), bundle.tpk (TapePack container, two
 * entries, one finding). Plus a stale derived sign and a sign for a row that
 * is not current, which must never be shown.
 */
export function derivedReportFixture() {
  const html = file(20, "index.html", { type: "text/html" });
  const gz = file(21, "assets/app.js.gz", { type: "application/gzip", downloadStatus: "INSPECTED_DECOMPRESSED", fingerprint: FP_GZ, contentSha256: `0x${"1".repeat(64)}` });
  const tpk = file(22, "bundle.tpk", { type: "application/octet-stream", downloadStatus: "INSPECTED_DECOMPRESSED", fingerprint: FP_TPK, contentSha256: `0x${"2".repeat(64)}` });
  const app = derivedRow(101, 21, FP_GZ, "assets/app.js", { checkRuns: checkRuns({ R1: 1, Y3: 1 }) });
  const main = derivedRow(102, 22, FP_TPK, "main.js", {
    derivedSha256: SHA_MAIN, derivedBytes: 9120, derivation: "tpk-entry", verificationBasis: "parent-container", checkRuns: checkRuns({ Y1: 1 }),
    provenance: {
      containerPath: "bundle.tpk", entryPath: "main.js",
      parents: Array.from({ length: 10 }, (_, index) => ({ path: "bundle.tpk", innerPath: `page-${index}.html` })), parentCount: 12,
      rootPaths: [["index.html", "bundle.tpk", "main.js"], ["about.html", "bundle.tpk", "main.js"]], rootPathCount: 2, truncated: true,
    },
  });
  const page = derivedRow(103, 22, FP_TPK, "page.html", {
    format: "html", derivedSha256: SHA_PAGE, derivedBytes: 2210, derivation: "tpk-entry", verificationBasis: "parent-container",
    provenance: { containerPath: "bundle.tpk", entryPath: "page.html", parents: [{ path: "index.html" }], parentCount: 1, rootPaths: [["index.html", "bundle.tpk", "page.html"]], rootPathCount: 1 },
  });
  gz.provenance = provenanceFor(gz, [app]);
  tpk.provenance = provenanceFor(tpk, [main, page]);
  const signs = [
    { id: 1, fileId: 20, checkId: "Y6", level: "YELLOW", shortEvidence: "index.html:4:2 <script src=\"https://cdn.example/x.js\">", contentSha256: "0x20", derivedContentId: null },
    { id: 2, fileId: 21, checkId: "R1", level: "RED", shortEvidence: "assets/app.js:12:7 <script>alert(\"x\")</script> <input placeholder=\"Enter your 12-word recovery phrase\"> javascript:send() https://drain.example/", contentSha256: FP_GZ, derivedContentId: 101 },
    { id: 3, fileId: 21, checkId: "Y3", level: "YELLOW", shortEvidence: "assets/app.js:40:1 fetch(\"https://api.example.org/data\")", contentSha256: FP_GZ, derivedContentId: 101 },
    { id: 4, fileId: 22, checkId: "Y1", level: "YELLOW", shortEvidence: "main.js:2:15 approve(router, 2n ** 256n - 1n)", contentSha256: FP_TPK, derivedContentId: 102 },
    // Stale: an older on-chain fingerprint of the same file.
    { id: 5, fileId: 21, checkId: "R2", level: "RED", shortEvidence: "assets/app.js:1:1 old", contentSha256: `0x${"9".repeat(64)}`, derivedContentId: 101 },
    // A row that is not part of the current unit set.
    { id: 6, fileId: 22, checkId: "R3", level: "RED", shortEvidence: "old.js:1:1 old", contentSha256: FP_TPK, derivedContentId: 999 },
  ];
  // Rows from another ruleset never count (sites.js filters them too).
  const otherRuleset = derivedRow(999, 22, FP_TPK, "old.js", { rulesetVersion: "older-ruleset" });
  const site = {
    id: 9, address: "9.2.1.tape", chain: 196, name: "Derived Fixture", description: null, active: true, containerAddress: "0xabc",
    inventoryStatus: "COMPLETE", colour: "RED", autoColour: "RED", overrideColour: null, overrideNote: null,
    lastChanged: new Date("2026-11-29T10:00:00Z"), lastChecked: new Date("2026-11-30T09:00:00Z"), reportFacts: reportFactsFixture(),
  };
  return withPhase4Snapshot({ site, files: [html, gz, tpk], signs, derivedContents: [app, main, page, otherRuleset] });
}

/**
 * The integrity snapshot exactly as Phase 4 computes it for these rows
 * (lib/phase4-site-rating.js buildSiteReport), stored in the site's report
 * facts. Tests change rows AFTER this to simulate data that no longer matches
 * what the rating counted.
 */
export function phase4Snapshot({ site, files, signs, derivedContents, rulesetVersion = FIXTURE_RULESET }) {
  const report = buildSiteReport({ site, files, signs, checkRuns: [], inventory: { status: "COMPLETE" }, derivedContents, rulesetVersion });
  return report.facts.derivedIntegrity;
}

export function withPhase4Snapshot(fixture) {
  fixture.site.reportFacts.facts.derivedIntegrity = phase4Snapshot(fixture);
  return fixture;
}
