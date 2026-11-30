import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { xlayerSettings } from "../config/settings.js";
import { DANGER_CHECKS, detectY3 } from "../lib/phase4-checks.js";
import { expectedStoragePath, GRAPH_DEPENDENT_FACT_STATUSES, sha256 } from "../lib/phase3-files.js";
import { buildProvenanceRecord } from "../lib/phase3-provenance.js";
import {
  buildSiteReport,
  calculateSiteRating,
  CHECK_RUN_STATUS,
  clearManualOverride,
  COLOUR_TEXT,
  DEFAULT_CHECK_SCANNERS,
  inspectSite,
  inventoryFromPhase3Result,
  isSafelyUnchanged,
  persistSiteReport,
  REPORT_FACTS_VERSION,
  rateSite,
  REQUIRED_CHECK_IDS,
  REVIEWED_BY_HAND,
  assessFullyOnChain,
  GATEWAY_EVIDENCE_SOURCES,
  setManualOverride,
} from "../lib/phase4-site-rating.js";

// All inputs are synthetic. No configured database is used: the stand-in
// below keeps Sites, Signs and FileCheckRuns in memory.

const COMPLETE = { status: "COMPLETE", reason: null };
const ADDRESS = `0x${"a".repeat(40)}`;
const bytes = (value) => new TextEncoder().encode(value);
const hashOf = (label) => sha256(bytes(String(label)));

function memoryPrisma({ sites = [], signs = [], runs = [] } = {}) {
  const state = {
    sites: new Map(sites.map((site) => [site.id, { ...site }])),
    signs: signs.map((sign, index) => ({ id: index + 1, ...sign })),
    runs: runs.map((run) => ({ ...run })),
    nextSignId: signs.length + 1,
  };
  const api = {
    site: {
      async findUnique({ where }) {
        const site = state.sites.get(where.id);
        return site ? { ...site } : null;
      },
      async update({ where, data }) {
        const site = state.sites.get(where.id);
        if (!site) throw new Error("missing site");
        Object.assign(site, data);
        return { ...site };
      },
    },
    sign: {
      async findMany({ where }) {
        return state.signs.filter((sign) => sign.siteId === where.siteId).map((sign) => ({ ...sign }));
      },
      async deleteMany({ where }) {
        const before = state.signs.length;
        state.signs = state.signs.filter((sign) => !(
          sign.fileId === where.fileId &&
          sign.checkId === where.checkId &&
          (where.contentSha256 === undefined || sign.contentSha256 === where.contentSha256)
        ));
        return { count: before - state.signs.length };
      },
      async createMany({ data }) {
        for (const row of data) state.signs.push({ id: state.nextSignId++, ...row });
        return { count: data.length };
      },
    },
    fileCheckRun: {
      async upsert({ where, create, update }) {
        const { fileId, checkId } = where.fileId_checkId;
        const existing = state.runs.find((run) => run.fileId === fileId && run.checkId === checkId);
        if (existing) Object.assign(existing, update);
        else state.runs.push({ ...create });
        return existing ?? create;
      },
      async findMany({ where }) {
        return state.runs.filter((run) => run.siteId === where.siteId).map((run) => ({ ...run }));
      },
    },
  };
  return {
    state,
    ...api,
    async $transaction(callback) {
      const snapshot = {
        sites: new Map([...state.sites].map(([id, site]) => [id, { ...site }])),
        signs: state.signs.map((sign) => ({ ...sign })),
        runs: state.runs.map((run) => ({ ...run })),
      };
      try {
        return await callback(api);
      } catch (error) {
        Object.assign(state, snapshot);
        throw error;
      }
    },
  };
}

// ---------------------------------------------------------------- pure fixtures

// Phase 9 S3: a compressed, archive or executable fact is only a fact when the
// payload graph traversed the file's current content. Fixtures for such rows
// carry the record S3 writes, unless a test sets provenance itself.
function graphRecordFor(record, extra = {}) {
  return buildProvenanceRecord({
    graphRun: "test-run",
    node: { path: record.path, role: "unknown", contentClass: "compressed", format: null, encoding: null, depth: 1, reached: false, outcome: "data", status: record.downloadStatus, family: null, obsolete: null, ...extra.node },
    verification: { basis: "on-chain-fingerprint", fingerprint: record.fingerprint, contentSha256: record.fingerprint },
    parents: [], rootPaths: [], rootPathCount: 0, children: { count: 0, resolved: 0, unresolved: 0, unresolvedRefs: [] }, embedded: [], issues: extra.issues ?? [],
  });
}
const withGraphRecord = (record, overrides) => (GRAPH_DEPENDENT_FACT_STATUSES.has(record.downloadStatus) && !Object.hasOwn(overrides ?? {}, "provenance")
  ? { ...record, provenance: graphRecordFor(record) }
  : record);

let nextId = 1000;
function file(pathName, overrides = {}) {
  const id = overrides.id ?? nextId++;
  const contentSha256 = overrides.contentSha256 ?? hashOf(`${pathName}:${id}`);
  const record = {
    id,
    siteId: 1,
    path: pathName,
    type: overrides.type ?? "",
    size: overrides.size ?? 100,
    fingerprint: contentSha256,
    contentSha256,
    storagePath: `site/${pathName}`,
    integrityStatus: "VERIFIED",
    downloadStatus: "DOWNLOADED_VERIFIED",
    changeStatus: "UNCHANGED",
    ...overrides,
  };
  return withGraphRecord(record, overrides);
}

function runsFor(files, overrides = {}) {
  return files.flatMap((entry) => REQUIRED_CHECK_IDS.map((checkId) => ({
    siteId: 1,
    fileId: entry.id,
    checkId,
    contentSha256: entry.contentSha256,
    status: overrides[`${entry.id}:${checkId}`] ?? CHECK_RUN_STATUS.COMPLETE,
    findingCount: 0,
  })));
}

function sign(entry, checkId, level, overrides = {}) {
  return { siteId: 1, fileId: entry.id, checkId, level, shortEvidence: `${entry.path}:1:1 synthetic ${checkId} evidence`, contentSha256: entry.contentSha256, ...overrides };
}

const baseSite = (overrides = {}) => ({ id: 1, address: "1.2.344.tape", chain: 196, active: true, overrideColour: null, overrideNote: null, lastChanged: null, lastChecked: null, ...overrides });

function rate({ site = baseSite(), files, signs = [], checkRuns, inventory = COMPLETE, inspection = null }) {
  return buildSiteReport({ site, files, signs, checkRuns: checkRuns ?? runsFor(files.filter((entry) => entry.changeStatus !== "REMOVED")), inventory, inspection });
}

// ---------------------------------------------------------------- A. precedence

test("rating precedence follows the approved RED > GREY > YELLOW > GREEN matrix", () => {
  const html = file("index.html");
  const js = file("app.js");
  const files = [html, js];
  const incomplete = file("late.js", { downloadStatus: "INCOMPLETE", integrityStatus: null });

  const cases = [
    ["1 complete, no signs", rate({ files }), "GREEN", true],
    ["2 complete, YELLOW only", rate({ files, signs: [sign(js, "Y3", "YELLOW")] }), "YELLOW", true],
    ["3 complete, RED only", rate({ files, signs: [sign(js, "R3", "RED")] }), "RED", true],
    ["4 complete, RED and YELLOW", rate({ files, signs: [sign(js, "R3", "RED"), sign(html, "Y3", "YELLOW")] }), "RED", true],
    ["5 RED plus incomplete file", rate({ files: [...files, incomplete], signs: [sign(js, "R1", "RED")], checkRuns: runsFor(files) }), "RED", false],
    ["6 YELLOW plus incomplete file", rate({ files: [...files, incomplete], signs: [sign(js, "Y4", "YELLOW")], checkRuns: runsFor(files) }), "GREY", false],
    ["7 no signs, inactive", rate({ site: baseSite({ active: false }), files }), "GREY", false],
    ["8 YELLOW, inactive", rate({ site: baseSite({ active: false }), files, signs: [sign(js, "Y1", "YELLOW")] }), "GREY", false],
    ["9 RED, inactive", rate({ site: baseSite({ active: false }), files, signs: [sign(js, "R2", "RED")] }), "RED", false],
    ["10 incomplete manifest", rate({ files, inventory: { status: "PARTIAL", reason: "truncated" } }), "GREY", false],
    ["11 integrity failure", rate({ files: [...files, file("bad.js", { downloadStatus: "INTEGRITY_FAILED", integrityStatus: "FAILED" })], checkRuns: runsFor(files) }), "GREY", false],
    ["12 missing stored text", rate({ files: [file("gone.js", { storagePath: null })], checkRuns: [] }), "GREY", false],
    ["13 text above size limit", rate({ files: [...files, file("huge.js", { downloadStatus: "SKIPPED_TOO_LARGE", integrityStatus: null })], checkRuns: runsFor(files) }), "GREY", false],
    ["14 detector failure", rate({ files, checkRuns: runsFor(files, { [`${js.id}:Y5`]: CHECK_RUN_STATUS.FAILED }) }), "GREY", false],
    ["15 work-budget exhaustion", rate({ files, checkRuns: runsFor(files, { [`${js.id}:R1`]: CHECK_RUN_STATUS.LIMITED }) }), "GREY", false],
    ["16 not all nine checks run", rate({ files, checkRuns: runsFor(files).filter((run) => run.checkId !== "R3") }), "GREY", false],
    ["17 all nine completed, no findings", rate({ files }), "GREEN", true],
    ["18 binary skips only", rate({ files: [...files, file("logo.png", { downloadStatus: "SKIPPED_BINARY", integrityStatus: null, contentSha256: null, storagePath: null })], checkRuns: runsFor(files) }), "GREEN", true],
    ["19 historical REMOVED file", rate({ files: [...files, file("old.js", { changeStatus: "REMOVED", downloadStatus: "INCOMPLETE" })], checkRuns: runsFor(files) }), "GREEN", true],
    ["20 empty fully enumerated site", rate({ files: [], inventory: { status: "EMPTY", reason: "no files" } }), "GREY", false],
  ];
  for (const [label, report, colour, complete] of cases) {
    assert.equal(report.automaticColour, colour, label);
    assert.equal(report.effectiveColour, colour, label);
    assert.equal(report.inspection.complete, complete, label);
    assert.equal(report.colourText, COLOUR_TEXT[colour], label);
  }
  assert.ok(cases[4][1].inspection.incompleteReasons.some((entry) => entry.code === "FILE_NOT_VERIFIED"), "RED discloses the incomplete file");
  assert.match(cases[4][1].colourReason, /Inspection was incomplete/);
  assert.equal(cases[5][1].signs.length, 1, "GREY keeps the YELLOW evidence");
  assert.match(cases[5][1].colourReason, /1 YELLOW danger sign were still found/);
  assert.ok(cases[8][1].inspection.incompleteReasons.some((entry) => entry.code === "SITE_INACTIVE"));
  assert.ok(cases[12][1].inspection.incompleteReasons.some((entry) => entry.code === "FILE_TOO_LARGE"));
  assert.ok(cases[13][1].inspection.incompleteReasons.some((entry) => entry.code === "CHECK_FAILED" && entry.checkId === "Y5"));
  assert.ok(cases[14][1].inspection.incompleteReasons.some((entry) => entry.code === "CHECK_LIMIT_REACHED" && entry.checkId === "R1"));
  assert.ok(cases[15][1].inspection.incompleteReasons.some((entry) => entry.code === "CHECK_NOT_RUN" && entry.checkId === "R3"));
  assert.ok(cases[19][1].inspection.incompleteReasons.some((entry) => entry.code === "INVENTORY_EMPTY"));
  const noInventory = rate({ files, inventory: null });
  assert.equal(noInventory.automaticColour, "GREY", "no recorded inventory outcome never yields GREEN");
  assert.ok(noInventory.inspection.incompleteReasons.some((entry) => entry.code === "INVENTORY_UNKNOWN"));
  const unsupported = rate({ files: [...files, file("notes.xyz", { downloadStatus: "SKIPPED_UNSUPPORTED", integrityStatus: null })], checkRuns: runsFor(files) });
  assert.equal(unsupported.automaticColour, "GREY", "unknown file types are not treated as harmless binary");
  assert.ok(unsupported.inspection.incompleteReasons.some((entry) => entry.code === "FILE_UNSUPPORTED"));
  const emptyComplete = rate({ files: [], inventory: COMPLETE });
  assert.equal(emptyComplete.automaticColour, "GREY");
  assert.ok(emptyComplete.inspection.incompleteReasons.some((entry) => entry.code === "NO_FILES"));
});

test("inventory outcomes are derived conservatively from a Phase 3 result", () => {
  assert.equal(inventoryFromPhase3Result(null).status, "FAILED");
  assert.equal(inventoryFromPhase3Result({ active: true, stats: { filesDiscovered: 4, errors: [] } }).status, "FAILED", "no explicit outcome is never COMPLETE");
  assert.equal(inventoryFromPhase3Result({ active: true, stats: { filesDiscovered: 4, errors: [] }, inventory: { enumeration: "FAILED", reconciliation: "NOT_RUN", reason: null } }).status, "FAILED");
  assert.equal(inventoryFromPhase3Result({ active: true, stats: { filesDiscovered: 4, errors: [] }, inventory: { enumeration: "COMPLETE", reconciliation: "FAILED", reason: null } }).status, "RECONCILIATION_FAILED");
  assert.equal(inventoryFromPhase3Result({ active: true, stats: { filesDiscovered: 4, errors: [] }, inventory: { enumeration: "COMPLETE", reconciliation: "NOT_RUN", reason: null } }).status, "RECONCILIATION_FAILED", "a dry run is not a reconciled inventory");
  assert.equal(inventoryFromPhase3Result({ active: true, stats: { filesDiscovered: 4, errors: [] }, inventory: { enumeration: "EMPTY", reconciliation: "COMPLETE", reason: null } }).status, "EMPTY");
  assert.equal(inventoryFromPhase3Result({ active: true, stats: { filesDiscovered: 4, errors: [] }, inventory: { enumeration: "PARTIAL", reconciliation: "COMPLETE", reason: null } }).status, "PARTIAL");
  assert.equal(inventoryFromPhase3Result({ active: true, stats: { filesDiscovered: 4, errors: [] }, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE", reason: null } }).status, "COMPLETE");
  assert.equal(inventoryFromPhase3Result({ active: true, stats: { filesDiscovered: 4, errors: [] }, inventory: { enumeration: "BOGUS", reconciliation: "COMPLETE", reason: null } }).status, "FAILED");
  // Error text no longer decides completeness either way.
  assert.equal(inventoryFromPhase3Result({ active: true, grey: true, stats: { filesDiscovered: 4, errors: [{ reason: "fingerprint mismatch in manifest identity resolution" }] }, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE", reason: null } }).status, "COMPLETE",
    "file-level problems are captured per file, not as manifest incompleteness");
  assert.equal(inventoryFromPhase3Result({ active: false, stats: { filesDiscovered: 3, errors: [] }, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE", reason: null } }).status, "COMPLETE");
  const reconciliation = rate({ files: [file("index.html")], inventory: { status: "RECONCILIATION_FAILED", reason: "A file record could not be written" } });
  assert.equal(reconciliation.automaticColour, "GREY");
  assert.ok(reconciliation.inspection.incompleteReasons.some((entry) => entry.code === "INVENTORY_RECONCILIATION_FAILED" && /reconciliation failed: A file record/.test(entry.message)));
});

// ---------------------------------------------------------------- B. sign freshness (pure)

test("only signs for current verified content determine the colour", () => {
  const js = file("app.js");
  const changed = { ...js, contentSha256: hashOf("new content"), fingerprint: hashOf("new content"), changeStatus: "CHANGED" };
  const staleRed = sign(js, "R3", "RED");

  assert.equal(rate({ files: [js], signs: [staleRed] }).automaticColour, "RED", "1 unchanged file keeps its RED");
  const stale = rate({ files: [changed], signs: [staleRed], checkRuns: runsFor([js]) });
  assert.notEqual(stale.automaticColour, "RED", "2 stale RED from old content does not count");
  assert.equal(stale.historicalSignCount, 1);
  assert.equal(stale.automaticColour, "GREY", "2 changed content without a rerun is incomplete");
  assert.equal(rate({ files: [changed], signs: [staleRed], checkRuns: runsFor([changed]) }).automaticColour, "GREEN", "3 rerun with no finding clears the old RED");
  assert.equal(rate({ files: [changed], signs: [staleRed, sign(changed, "R3", "RED")], checkRuns: runsFor([changed]) }).automaticColour, "RED", "4 a new RED on new content counts");
  const removed = { ...js, changeStatus: "REMOVED" };
  const other = file("index.html");
  const removedReport = rate({ files: [removed, other], signs: [staleRed], checkRuns: runsFor([other]) });
  assert.equal(removedReport.automaticColour, "GREEN", "5 a removed file's RED does not count");
  assert.equal(removedReport.historicalSignCount, 1);
  const unverified = { ...js, downloadStatus: "INCOMPLETE", integrityStatus: null };
  const unverifiedReport = rate({ files: [unverified, other], signs: [staleRed], checkRuns: runsFor([other]) });
  assert.notEqual(unverifiedReport.automaticColour, "RED", "6 an unverified file's stored sign does not count");
  assert.equal(unverifiedReport.signs.length, 0);
  const legacy = rate({ files: [js], signs: [sign(js, "R3", "RED", { contentSha256: null })] });
  assert.equal(legacy.automaticColour, "GREEN", "legacy signs without a content hash are historical");
  assert.equal(legacy.historicalSignCount, 1);
});

// ---------------------------------------------------------------- C. manual override (pure)

test("a manual override wins over every automatic colour and keeps the evidence visible", () => {
  const js = file("app.js");
  const files = [js];
  const cases = [
    ["1 manual RED over GREEN", baseSite({ overrideColour: "RED", overrideNote: "Confirmed drainer" }), [], "GREEN", "RED"],
    ["2 manual YELLOW over RED", baseSite({ overrideColour: "YELLOW", overrideNote: "Honest builder tool" }), [sign(js, "R3", "RED")], "RED", "YELLOW"],
    ["3 manual GREEN over GREY", baseSite({ overrideColour: "GREEN", overrideNote: "Checked offline", active: false }), [], "GREY", "GREEN"],
    ["4 manual GREY over RED", baseSite({ overrideColour: "GREY", overrideNote: "Under review" }), [sign(js, "R1", "RED")], "RED", "GREY"],
  ];
  for (const [label, site, signs, automatic, effective] of cases) {
    const report = rate({ site, files, signs });
    assert.equal(report.automaticColour, automatic, label);
    assert.equal(report.effectiveColour, effective, label);
    assert.equal(report.manualOverride.active, true, label);
    assert.equal(report.reviewedByHand, REVIEWED_BY_HAND, label);
    assert.ok(report.colourReason.startsWith(`${REVIEWED_BY_HAND}:`), label);
    assert.equal(report.manualOverride.note, site.overrideNote, label);
    assert.equal(report.signs.length, signs.length, `${label}: automated signs stay visible`);
  }
});

// ---------------------------------------------------------------- G. presentation (pure)

test("reports present every current sign with its file, reason, and level, and never say safe", () => {
  const html = file("index.html");
  const js = file("app.js");
  const signs = [sign(js, "R3", "RED", { id: 7 }), sign(js, "Y5", "YELLOW", { id: 8 }), sign(html, "Y3", "YELLOW", { id: 9 })];
  const report = rate({ files: [html, js], signs });
  assert.equal(report.signs.length, 3);
  for (const entry of report.signs) {
    const check = DANGER_CHECKS.find((candidate) => candidate.id === entry.checkId);
    assert.equal(entry.reasonEn, check.reasonEn);
    assert.equal(entry.reasonZh, check.reasonZh);
    assert.equal(entry.level, check.level);
    assert.equal(entry.filePath, entry.fileId === js.id ? "app.js" : "index.html");
    assert.ok(entry.evidence.includes("synthetic"));
  }
  assert.deepEqual(report.signs.map((entry) => entry.signId), [7, 8, 9]);
  const green = rate({ files: [html, js] });
  for (const text of [green.colourText, green.colourReason]) assert.doesNotMatch(text, /\bsafe\b|guarantee/i);
  assert.equal(green.colourText, "No danger signs found.");
  for (const colour of ["GREEN", "YELLOW", "RED", "GREY"]) assert.doesNotMatch(COLOUR_TEXT[colour], /\bsafe\b/i);
});

// ---------------------------------------------------------------- F. file facts (pure)

test("file facts separate checked, binary-skipped, and unchecked files and sum checked bytes", () => {
  const html = file("index.html", { size: 1200 });
  const js = file("app.js", { size: 3400 });
  const partial = file("lib.js", { size: 999 });
  const image = file("logo.png", { size: 50_000, downloadStatus: "SKIPPED_BINARY", integrityStatus: null, contentSha256: null, storagePath: null });
  const broken = file("broken.css", { size: 77, downloadStatus: "INTEGRITY_FAILED", integrityStatus: "FAILED" });
  const removed = file("old.js", { size: 5000, changeStatus: "REMOVED" });
  const report = rate({
    site: baseSite({ lastChanged: new Date("2026-11-20T10:00:00Z"), lastChecked: new Date("2026-11-21T10:00:00Z") }),
    files: [html, js, partial, image, broken, removed],
    checkRuns: runsFor([html, js, partial], { [`${partial.id}:Y2`]: CHECK_RUN_STATUS.LIMITED }),
  });
  assert.deepEqual(report.facts.files, { total: 5, checked: 2, binarySkipped: 1, mediaSkipped: 1, otherBinarySkipped: 0, notInspected: { executable: 0, archive: 0, compressed: 0, obsolete: 0 }, notChecked: 2, checkedBytes: 4600 });
  assert.equal(report.facts.lastChanged.toISOString(), "2026-11-20T10:00:00.000Z");
  assert.equal(report.facts.lastChecked.toISOString(), "2026-11-21T10:00:00.000Z");
  assert.equal(report.facts.lastInspectionComplete, false, "no inspection attempt in this call");
  const huge = rate({ files: [file("a.js", { size: 2 ** 31 - 1 }), file("b.js", { size: 2 ** 31 - 1 })] });
  assert.equal(huge.facts.files.checkedBytes, 2 * (2 ** 31 - 1));
});

// ---------------------------------------------------------------- integration helpers

async function storeSite(projectRoot, siteId, entries) {
  const files = [];
  for (const [index, entry] of entries.entries()) {
    const id = siteId * 100 + index;
    if (entry.binary) {
      files.push({ id, siteId, path: entry.path, type: entry.type ?? "", size: entry.size ?? 10, fingerprint: hashOf(entry.path), contentSha256: null, storagePath: null, integrityStatus: null, downloadStatus: "SKIPPED_BINARY", changeStatus: "UNCHANGED" });
      continue;
    }
    const storagePath = expectedStoragePath(siteId, entry.path);
    await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, storagePath), bytes(entry.content));
    const digest = sha256(bytes(entry.content));
    files.push(withGraphRecord({
      id, siteId, path: entry.path, type: entry.type ?? "", size: bytes(entry.content).length, fingerprint: digest, contentSha256: digest,
      storagePath, integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW", ...entry.overrides,
    }, entry.overrides));
  }
  return { id: siteId, address: `${siteId}.2.344.tape`, chain: 196, active: true, name: null, files };
}

async function withRoot(label, callback) {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), `tapeverdict-rating-${label}-`));
  try {
    return await callback(projectRoot);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
}

const CLEAN_HTML = '<!doctype html><html><body><h1>Synthetic</h1><a href="/about">About</a><script src="./app.js"></script></body></html>';
const CLEAN_JS = "const total = [1, 2, 3].reduce((sum, value) => sum + value, 0);\nconsole.log(total);\n";

// ---------------------------------------------------------------- end-to-end

test("rateSite inspects, runs all nine checks, records runs, and persists GREEN without touching overrides", async () => {
  await withRoot("green", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 11, [
      { path: "index.html", content: CLEAN_HTML },
      { path: "app.js", content: CLEAN_JS },
      { path: "logo.png", binary: true },
    ]);
    const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined, colour: "GREY", overrideNote: "earlier note" }] });
    const at = new Date("2026-11-24T08:00:00Z");
    const { report, inspection } = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE, now: () => at });
    assert.equal(report.automaticColour, "GREEN", JSON.stringify(report.inspection.incompleteReasons));
    assert.equal(report.effectiveColour, "GREEN");
    assert.equal(report.facts.lastChecked, at);
    assert.equal(report.facts.lastInspectionComplete, true);
    assert.deepEqual(report.facts.files, { total: 3, checked: 2, binarySkipped: 1, mediaSkipped: 1, otherBinarySkipped: 0, notInspected: { executable: 0, archive: 0, compressed: 0, obsolete: 0 }, notChecked: 0, checkedBytes: siteRecord.files[0].size + siteRecord.files[1].size });
    assert.equal(report.facts.usesWallet.status, "NO");
    assert.equal(report.facts.staticReferences.status, "NONE_FOUND");
    assert.equal(report.facts.fullyOnChain.status, "UNKNOWN", "no gateway record of blocked requests exists");
    assert.equal(report.facts.fullyOnChain.runtime.status, "UNAVAILABLE");
    assert.equal(inspection.runs.length, 2 * 9);
    assert.ok(inspection.runs.every((run) => run.status === "COMPLETE"));
    assert.equal(prisma.state.runs.length, 18);
    const stored = prisma.state.sites.get(11);
    assert.equal(stored.colour, "GREEN");
    assert.equal(stored.autoColour, "GREEN");
    assert.equal(stored.inventoryStatus, "COMPLETE");
    assert.equal(stored.lastChecked, at);
    assert.equal(stored.overrideNote, "earlier note", "the note is preserved");
    assert.equal(stored.reportFacts.colourReason, report.colourReason);
    assert.equal(stored.lastChanged, undefined, "lastChanged is never written by the rating step");

    // Idempotent: repeating with the same state changes nothing and creates no duplicates.
    const signsBefore = JSON.stringify(prisma.state.signs);
    const again = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE, now: () => at });
    assert.equal(again.report.automaticColour, "GREEN");
    assert.equal(prisma.state.runs.length, 18);
    assert.equal(JSON.stringify(prisma.state.signs), signsBefore);
  });
});

test("rateSite: RED evidence, stale signs after a content change, and rescans", async () => {
  await withRoot("fresh", async (projectRoot) => {
    const hijack = `document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "${ADDRESS}"); e.preventDefault(); });`;
    const siteRecord = await storeSite(projectRoot, 12, [{ path: "index.html", content: CLEAN_HTML }, { path: "swap.js", content: hijack }]);
    const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
    const first = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    assert.equal(first.report.automaticColour, "RED");
    const red = first.report.signs.find((entry) => entry.checkId === "R3");
    assert.equal(red.filePath, "swap.js");
    assert.equal(red.fileId, 1201);
    assert.equal(red.level, "RED");
    const stored = prisma.state.signs.find((entry) => entry.checkId === "R3");
    assert.equal(stored.contentSha256, siteRecord.files[1].contentSha256.toLowerCase(), "signs record the analysed content");

    // Content changes in Phase 3 (new hash) but Phase 4 has not rerun yet.
    const cleanSwap = "const greeting = 'hello';\n";
    await writeFile(path.resolve(projectRoot, siteRecord.files[1].storagePath), bytes(cleanSwap));
    const digest = sha256(bytes(cleanSwap));
    const changedFiles = siteRecord.files.map((entry) => entry.id === 1201 ? { ...entry, size: bytes(cleanSwap).length, fingerprint: digest, contentSha256: digest, changeStatus: "CHANGED" } : entry);
    const beforeRescan = buildSiteReport({
      site: prisma.state.sites.get(12), files: changedFiles,
      signs: await prisma.sign.findMany({ where: { siteId: 12 } }),
      checkRuns: await prisma.fileCheckRun.findMany({ where: { siteId: 12 } }),
      inventory: COMPLETE,
    });
    assert.equal(beforeRescan.automaticColour, "GREY", "the stale RED no longer counts and the new content is unchecked");
    assert.equal(beforeRescan.historicalSignCount, 1);

    const rescanned = await rateSite({ siteRecord: { ...siteRecord, files: changedFiles }, prisma, projectRoot, inventory: COMPLETE });
    assert.equal(rescanned.report.automaticColour, "GREEN", "the rescan found nothing, so the old RED no longer decides the colour");
    const r3 = prisma.state.signs.filter((entry) => entry.checkId === "R3");
    assert.equal(r3.length, 1, "the earlier content's sign is kept as history");
    assert.equal(r3[0].contentSha256, siteRecord.files[1].contentSha256.toLowerCase());
    assert.equal(rescanned.report.historicalSignCount, 1);
    assert.equal(rescanned.report.signs.length, 0);
  });
});

test("rateSite never analyses unverified content and keeps signs of removed files as history", async () => {
  await withRoot("unverified", async (projectRoot) => {
    const hijack = `document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "${ADDRESS}"); });`;
    const siteRecord = await storeSite(projectRoot, 13, [
      { path: "index.html", content: CLEAN_HTML },
      { path: "swap.js", content: hijack, overrides: { downloadStatus: "INCOMPLETE", integrityStatus: null } },
      { path: "old.js", content: hijack, overrides: { changeStatus: "REMOVED" } },
    ]);
    const removed = siteRecord.files[2];
    const prisma = memoryPrisma({
      sites: [{ ...siteRecord, files: undefined }],
      signs: [{ siteId: 13, fileId: removed.id, checkId: "R3", level: "RED", shortEvidence: "old.js:1:1 historical", contentSha256: removed.contentSha256 }],
    });
    const { report, inspection } = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    assert.equal(report.automaticColour, "GREY");
    assert.ok(report.inspection.incompleteReasons.some((entry) => entry.code === "FILE_NOT_VERIFIED" && entry.path === "swap.js"));
    assert.equal(prisma.state.signs.filter((entry) => entry.fileId === siteRecord.files[1].id).length, 0, "no sign is created from unverified content");
    assert.equal(prisma.state.signs.filter((entry) => entry.fileId === removed.id).length, 1, "historical evidence is preserved");
    assert.equal(report.historicalSignCount, 1);
    assert.ok(!inspection.runs.some((run) => run.fileId === siteRecord.files[1].id || run.fileId === removed.id));

    // Stored bytes edited after verification fail re-verification.
    const tampered = await storeSite(projectRoot, 14, [{ path: "app.js", content: CLEAN_JS }]);
    await writeFile(path.resolve(projectRoot, tampered.files[0].storagePath), bytes(`${CLEAN_JS}// edited`));
    const tamperedResult = await rateSite({ siteRecord: tampered, prisma: memoryPrisma({ sites: [{ ...tampered, files: undefined }] }), projectRoot, inventory: COMPLETE });
    assert.equal(tamperedResult.report.automaticColour, "GREY");
    assert.ok(tamperedResult.report.inspection.incompleteReasons.some((entry) => entry.code === "STORED_CONTENT_INVALID"));
  });
});

test("a real Y1 work limit is recorded LIMITED, never COMPLETE, and keeps the site GREY", async () => {
  await withRoot("y1-limit", async (projectRoot) => {
    const explode = `const b0 = { primaryType: "Order", a: 1 };\n${Array.from({ length: 22 }, (_, index) => `const b${index + 1} = { l: b${index}, r: b${index} };`).join("\n")}\nprovider.request({ method: "eth_signTypedData_v4", params: b22 });\n`;
    const siteRecord = await storeSite(projectRoot, 17, [{ path: "index.html", content: CLEAN_HTML }, { path: "explode.js", content: explode }]);
    const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
    const { report, inspection } = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    const y1 = inspection.runs.find((run) => run.checkId === "Y1" && run.fileId === siteRecord.files[1].id);
    assert.equal(y1.status, "LIMITED");
    assert.notEqual(report.automaticColour, "GREEN");
    assert.equal(report.automaticColour, "GREY");
    assert.ok(report.inspection.incompleteReasons.some((reason) => reason.code === "CHECK_LIMIT_REACHED" && reason.checkId === "Y1"));
  });
});

test("rateSite records detector failures and work limits as incomplete inspection", async () => {
  await withRoot("detectors", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 15, [{ path: "app.js", content: CLEAN_JS }]);
    const failing = { ...DEFAULT_CHECK_SCANNERS, Y4: () => ({ detector: () => { throw new Error("synthetic parser failure"); } }) };
    const failed = await rateSite({ siteRecord, prisma: memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] }), projectRoot, inventory: COMPLETE, scanners: failing });
    assert.equal(failed.report.automaticColour, "GREY");
    assert.ok(failed.report.inspection.incompleteReasons.some((entry) => entry.code === "CHECK_FAILED" && entry.checkId === "Y4" && /synthetic parser failure/.test(entry.message)));

    const limited = { ...DEFAULT_CHECK_SCANNERS, Y2: () => ({ detector: () => Object.assign([], { limitReached: true }) }) };
    const capped = await rateSite({ siteRecord, prisma: memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] }), projectRoot, inventory: COMPLETE, scanners: limited });
    assert.equal(capped.report.automaticColour, "GREY");
    assert.ok(capped.report.inspection.incompleteReasons.some((entry) => entry.code === "CHECK_LIMIT_REACHED" && entry.checkId === "Y2"));

    const missing = { ...DEFAULT_CHECK_SCANNERS };
    delete missing.R1;
    const notRun = await rateSite({ siteRecord, prisma: memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] }), projectRoot, inventory: COMPLETE, scanners: missing });
    assert.equal(notRun.report.automaticColour, "GREY");
    assert.ok(notRun.report.inspection.incompleteReasons.some((entry) => entry.checkId === "R1"));

    const realLimit = await storeSite(projectRoot, 16, [{ path: "many.js", content: 'document.addEventListener("copy", e => 1);\n'.repeat(600) }]);
    const realLimited = await rateSite({ siteRecord: realLimit, prisma: memoryPrisma({ sites: [{ ...realLimit, files: undefined }] }), projectRoot, inventory: COMPLETE });
    assert.equal(realLimited.report.automaticColour, "GREY", "a real detector cap (R3 handler cap) prevents GREEN");
    assert.ok(realLimited.report.inspection.incompleteReasons.some((entry) => entry.code === "CHECK_LIMIT_REACHED" && entry.checkId === "R3"));
  });
});

// ---------------------------------------------------------------- detector failure preserves evidence

const HIJACK = `document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "${ADDRESS}"); e.preventDefault(); });`;

// R3 throws on the named file only; every other file uses the real detector.
function r3FailsOn(failingPath) {
  return {
    ...DEFAULT_CHECK_SCANNERS,
    R3: (siteRecord) => {
      const base = DEFAULT_CHECK_SCANNERS.R3(siteRecord);
      return {
        ...base,
        detector: (input) => {
          if (input.filePath === failingPath) throw new Error("synthetic R3 failure");
          return base.detector(input);
        },
      };
    },
  };
}

async function changeStoredContent(projectRoot, siteRecord, fileId, content) {
  const target = siteRecord.files.find((entry) => entry.id === fileId);
  await writeFile(path.resolve(projectRoot, target.storagePath), bytes(content));
  const digest = sha256(bytes(content));
  return siteRecord.files.map((entry) => entry.id === fileId
    ? { ...entry, size: bytes(content).length, fingerprint: digest, contentSha256: digest, changeStatus: "CHANGED" }
    : entry);
}

test("Case A: a detector failure on unchanged content keeps the RED sign current and discloses the failure", async () => {
  await withRoot("case-a", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 17, [{ path: "index.html", content: CLEAN_HTML }, { path: "swap.js", content: HIJACK }]);
    const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
    const first = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    assert.equal(first.report.automaticColour, "RED");
    const original = { ...prisma.state.signs.find((entry) => entry.checkId === "R3") };
    const originalHash = siteRecord.files[1].contentSha256.toLowerCase();
    assert.equal(original.contentSha256, originalHash);

    const failed = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE, scanners: r3FailsOn("swap.js") });
    const kept = prisma.state.signs.filter((entry) => entry.checkId === "R3");
    assert.equal(kept.length, 1, "the failure deleted nothing");
    assert.deepEqual(kept[0], original, "the sign and its content hash are untouched");
    const run = prisma.state.runs.find((entry) => entry.fileId === 1701 && entry.checkId === "R3");
    assert.equal(run.status, "FAILED");
    assert.equal(run.contentSha256, originalHash);
    assert.match(run.detail, /synthetic R3 failure/);

    const { report } = failed;
    assert.equal(report.automaticColour, "RED", "RED evidence for the current content outranks GREY");
    assert.equal(report.effectiveColour, "RED");
    assert.equal(report.colourText, COLOUR_TEXT.RED);
    assert.equal(report.signs.length, 1);
    assert.equal(report.signs[0].checkId, "R3");
    assert.equal(report.signs[0].filePath, "swap.js");
    assert.equal(report.historicalSignCount, 0);
    assert.equal(report.inspection.complete, false);
    assert.equal(report.inspection.status, "INCOMPLETE");
    assert.ok(report.inspection.incompleteReasons.some((entry) => entry.code === "CHECK_FAILED" && entry.checkId === "R3" && entry.path === "swap.js" && /synthetic R3 failure/.test(entry.message)));
    assert.match(report.colourReason, /^Dangerous\. 1 RED danger sign found\. Inspection was incomplete/);
    assert.equal(report.facts.lastInspectionComplete, false);
    assert.equal(prisma.state.sites.get(17).autoColour, "RED");
  });
});

test("Case B: a detector failure on changed content keeps the old RED as history only", async () => {
  await withRoot("case-b", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 18, [{ path: "index.html", content: CLEAN_HTML }, { path: "swap.js", content: HIJACK }]);
    const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
    await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    const oldHash = siteRecord.files[1].contentSha256.toLowerCase();

    const changedFiles = await changeStoredContent(projectRoot, siteRecord, 1801, "const greeting = 'hello';\n");
    const { report } = await rateSite({ siteRecord: { ...siteRecord, files: changedFiles }, prisma, projectRoot, inventory: COMPLETE, scanners: r3FailsOn("swap.js") });
    const kept = prisma.state.signs.filter((entry) => entry.checkId === "R3");
    assert.equal(kept.length, 1, "the old sign is preserved");
    assert.equal(kept[0].contentSha256, oldHash, "with its original content hash");
    const run = prisma.state.runs.find((entry) => entry.fileId === 1801 && entry.checkId === "R3");
    assert.equal(run.status, "FAILED");
    assert.equal(run.contentSha256, changedFiles[1].contentSha256.toLowerCase(), "the failed run belongs to the new content");

    assert.equal(report.automaticColour, "GREY", "the old RED is not current, and the new content was not fully checked");
    assert.equal(report.colourText, COLOUR_TEXT.GREY);
    assert.equal(report.signs.length, 0);
    assert.equal(report.historicalSignCount, 1);
    assert.equal(report.historicalSigns[0].checkId, "R3");
    assert.equal(report.historicalSigns[0].contentSha256, oldHash);
    assert.equal(report.historicalSigns[0].filePath, "swap.js");
    assert.ok(report.inspection.incompleteReasons.some((entry) => entry.code === "CHECK_FAILED" && entry.checkId === "R3" && /synthetic R3 failure/.test(entry.message)));
    assert.match(report.colourReason, /^Could not check\./);

    // Another current RED still decides the colour.
    const withOther = await storeSite(projectRoot, 19, [{ path: "swap.js", content: HIJACK }, { path: "other.js", content: HIJACK.replace("copy", "cut") }]);
    const otherPrisma = memoryPrisma({ sites: [{ ...withOther, files: undefined }] });
    await rateSite({ siteRecord: withOther, prisma: otherPrisma, projectRoot, inventory: COMPLETE });
    const otherChanged = await changeStoredContent(projectRoot, withOther, 1900, "const greeting = 'hello';\n");
    const other = await rateSite({ siteRecord: { ...withOther, files: otherChanged }, prisma: otherPrisma, projectRoot, inventory: COMPLETE, scanners: r3FailsOn("swap.js") });
    assert.equal(other.report.automaticColour, "RED");
    assert.deepEqual(other.report.signs.map((entry) => entry.filePath), ["other.js"]);
    assert.equal(other.report.historicalSignCount, 1);
    assert.equal(other.report.inspection.complete, false);
  });
});

test("Case C: successful re-analysis of changed content keeps old signs as history and ties new signs to the new hash", async () => {
  await withRoot("case-c", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 20, [{ path: "index.html", content: CLEAN_HTML }, { path: "swap.js", content: HIJACK }]);
    const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
    await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    const oldHash = siteRecord.files[1].contentSha256.toLowerCase();

    const changedFiles = await changeStoredContent(projectRoot, siteRecord, 2001, `// v2\n${HIJACK}`);
    const newHash = changedFiles[1].contentSha256.toLowerCase();
    const { report } = await rateSite({ siteRecord: { ...siteRecord, files: changedFiles }, prisma, projectRoot, inventory: COMPLETE });
    const r3 = prisma.state.signs.filter((entry) => entry.checkId === "R3");
    assert.deepEqual(r3.map((entry) => entry.contentSha256).sort(), [newHash, oldHash].sort(), "one sign per content version");
    assert.equal(report.automaticColour, "RED");
    assert.equal(report.inspection.complete, true);
    assert.equal(report.signs.length, 1);
    assert.match(report.signs[0].evidence, /^swap\.js:2:/, "the current sign comes from the new content");
    assert.equal(report.historicalSignCount, 1);
    assert.equal(report.historicalSigns[0].contentSha256, oldHash);

    // Re-running on the same content is idempotent.
    await rateSite({ siteRecord: { ...siteRecord, files: changedFiles }, prisma, projectRoot, inventory: COMPLETE });
    assert.equal(prisma.state.signs.filter((entry) => entry.checkId === "R3").length, 2);
  });
});

test("the shared persistence path never deletes signs when a detector fails, and replaces only same-content signs", async () => {
  await withRoot("persistence", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 21, [{ path: "swap.js", content: HIJACK }]);
    const current = siteRecord.files[0];
    const prisma = memoryPrisma({
      sites: [{ ...siteRecord, files: undefined }],
      signs: [
        { siteId: 21, fileId: current.id, checkId: "R3", level: "RED", shortEvidence: "swap.js:1:1 older version", contentSha256: hashOf("older version") },
        { siteId: 21, fileId: current.id, checkId: "R3", level: "RED", shortEvidence: "swap.js:1:1 duplicate of current", contentSha256: current.contentSha256 },
      ],
    });
    await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE, scanners: r3FailsOn("swap.js") });
    assert.equal(prisma.state.signs.length, 2, "a failed run removed nothing");
    await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    const r3 = prisma.state.signs.filter((entry) => entry.checkId === "R3");
    assert.equal(r3.length, 2);
    assert.ok(r3.some((entry) => entry.shortEvidence === "swap.js:1:1 older version"), "the older content's sign is history");
    assert.ok(!r3.some((entry) => entry.shortEvidence === "swap.js:1:1 duplicate of current"), "the same content's sign was replaced");
  });
});

// ---------------------------------------------------------------- C. manual override (persistence)

test("manual overrides persist separately, survive recomputation, and clear back to the automatic colour", async () => {
  await withRoot("override", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 17, [{ path: "app.js", content: CLEAN_JS }]);
    const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
    await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    assert.equal(prisma.state.sites.get(17).colour, "GREEN");

    await setManualOverride({ prisma, siteId: 17, colour: "RED", note: "Confirmed scam by hand review" });
    let stored = prisma.state.sites.get(17);
    assert.deepEqual([stored.colour, stored.overrideColour, stored.autoColour, stored.overrideNote], ["RED", "RED", "GREEN", "Confirmed scam by hand review"]);

    const { report } = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE });
    stored = prisma.state.sites.get(17);
    assert.equal(report.automaticColour, "GREEN");
    assert.equal(report.effectiveColour, "RED");
    assert.equal(report.reviewedByHand, REVIEWED_BY_HAND);
    assert.deepEqual([stored.colour, stored.overrideColour, stored.overrideNote], ["RED", "RED", "Confirmed scam by hand review"], "recomputation never overwrites the override or its note");

    await clearManualOverride({ prisma, siteId: 17 });
    stored = prisma.state.sites.get(17);
    assert.deepEqual([stored.colour, stored.overrideColour, stored.overrideNote], ["GREEN", null, "Confirmed scam by hand review"], "clearing restores the automatic colour and keeps the note as history");
    await clearManualOverride({ prisma, siteId: 17, clearNote: true });
    assert.equal(prisma.state.sites.get(17).overrideNote, null);

    await assert.rejects(setManualOverride({ prisma, siteId: 17, colour: "BLUE", note: "x" }), TypeError);
    await assert.rejects(setManualOverride({ prisma, siteId: 17, colour: "RED", note: "  " }), TypeError);

    // An override set between rating and persisting is not overwritten.
    const raced = buildSiteReport({ site: prisma.state.sites.get(17), files: siteRecord.files, signs: [], checkRuns: prisma.state.runs, inventory: COMPLETE });
    await setManualOverride({ prisma, siteId: 17, colour: "YELLOW", note: "Late review" });
    await persistSiteReport({ prisma, siteId: 17, report: raced });
    stored = prisma.state.sites.get(17);
    assert.deepEqual([stored.colour, stored.overrideColour, stored.autoColour], ["YELLOW", "YELLOW", "GREEN"]);
  });
});

// ---------------------------------------------------------------- D. wallet-use fact

test("wallet-use fact: YES from real wallet code anywhere on the site, NO only after complete inspection", async () => {
  await withRoot("wallet", async (projectRoot) => {
    const factFor = async (siteId, entries, inventory = COMPLETE) => {
      const siteRecord = await storeSite(projectRoot, siteId, entries);
      return (await rateSite({ siteRecord, prisma: memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] }), projectRoot, inventory })).report.facts.usesWallet;
    };
    // Owner-approved definition (Phase 9 S4 correction): YES needs wallet
    // account access or an authorised wallet action. A provider reference or
    // an imported wallet library is capability only (cases 1 and 3, below).
    // Transaction / approval / signing ownership comes from bounded static
    // context, never a variable name: an unattributable call is unresolved
    // (UNKNOWN, case 2b below).
    const yes = [
      ["2 wallet request", 'const provider = window.ethereum;\nprovider.request({ method: "eth_requestAccounts" });'],
      ["4 ordinary wallet site", 'async function connect() { return window.ethereum.request({ method: "eth_requestAccounts" }); }'],
    ];
    const capabilityOnly = [
      ["1 window.ethereum", 'const provider = window.ethereum;'],
      ["3 wallet library", 'import { BrowserProvider } from "ethers";\nexport const p = new BrowserProvider(x);'],
    ];
    let siteId = 30;
    for (const [label, content] of yes) {
      const fact = await factFor(siteId++, [{ path: "index.html", content: CLEAN_HTML }, { path: "app.js", content }]);
      assert.equal(fact.status, "YES", label);
      assert.equal(fact.evidence[0].path, "app.js", label);
      assert.ok(fact.evidence[0].line > 0, label);
    }
    const unresolved = await factFor(siteId++, [{ path: "index.html", content: CLEAN_HTML }, { path: "app.js", content: "async function pay(x, t) { return x.sendTransaction(t); }" }]);
    assert.equal(unresolved.status, "UNKNOWN", "2b a wallet-authorised call whose ownership cannot be established is not YES and prevents NO");
    assert.equal(unresolved.unresolved[0].path, "app.js");
    for (const [label, content] of capabilityOnly) {
      const fact = await factFor(siteId++, [{ path: "index.html", content: CLEAN_HTML }, { path: "app.js", content }]);
      assert.equal(fact.status, "NO", `${label}: capability alone is not wallet use`);
      assert.equal(fact.capability[0].path, "app.js", `${label}: the capability is still reported`);
    }
    const no = [
      ["5 bare RPC string", 'const m = "eth_requestAccounts";'],
      ["6 comments and docs", '// window.ethereum.request({ method: "eth_requestAccounts" })\nconst doc = "Connect your wallet with window.ethereum";'],
      ["7 unrelated ethereum object", "const ethereum = { price: 1 }; ethereum.price += 1;"],
      ["8 no wallet use", CLEAN_JS],
    ];
    for (const [label, content] of no) {
      const fact = await factFor(siteId++, [{ path: "app.js", content }]);
      assert.equal(fact.status, "NO", label);
    }
    const unknown = await factFor(siteId++, [{ path: "app.js", content: CLEAN_JS }], { status: "PARTIAL", reason: "truncated" });
    assert.equal(unknown.status, "UNKNOWN", "9 incomplete inspection cannot claim NO");
    const html = '<!doctype html><button id="c">Connect</button><script>document.getElementById("c").onclick = () => window.ethereum.request({ method: "eth_requestAccounts" });</script>';
    const oneFile = await factFor(siteId++, [{ path: "index.html", content: html }, { path: "app.js", content: CLEAN_JS }, { path: "styles.css", content: "body{color:red}" }]);
    assert.equal(oneFile.status, "YES", "10 evidence in one current file is enough for the site");
    assert.equal(oneFile.evidence[0].path, "index.html");
    const partialYes = await factFor(siteId++, [{ path: "app.js", content: yes[1][1] }], { status: "PARTIAL", reason: "truncated" });
    assert.equal(partialYes.status, "YES", "found wallet evidence stands even when inspection is incomplete");
  });
});

// ---------------------------------------------------------------- E. fully-on-chain fact

test("static references count links and outside endpoints, ignore inert text, and are UNKNOWN when incomplete", async () => {
  await withRoot("onchain", async (projectRoot) => {
    let siteId = 50;
    const factFor = async (entries, inventory = COMPLETE) => {
      const siteRecord = await storeSite(projectRoot, siteId++, entries);
      const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
      return (await rateSite({ siteRecord, prisma, projectRoot, inventory })).report;
    };
    assert.equal((await factFor([{ path: "index.html", content: CLEAN_HTML }, { path: "app.js", content: CLEAN_JS }])).facts.staticReferences.status, "NONE_FOUND", "1 no outside references");
    const no = [
      ["2 external anchor", "index.html", '<a href="https://example.com/docs">Docs</a>'],
      ["3 external image", "index.html", '<img src="https://cdn.example/logo.png">'],
      ["3 external script", "index.html", '<script src="https://cdn.example/app.js"></script>'],
      ["3 external style", "styles.css", '@import url("https://cdn.example/base.css");'],
      ["4 external API", "app.js", 'fetch("https://api.example/data");'],
      ["6 WebSocket endpoint", "app.js", 'new WebSocket("wss://socket.example/live");'],
    ];
    for (const [label, filePath, content] of no) {
      const report = await factFor([{ path: filePath, content }]);
      assert.equal(report.facts.fullyOnChain.status, "NO", label);
      assert.ok(report.facts.fullyOnChain.evidence.length >= 1, label);
    }
    const yes = [
      ["7 relative URL", "index.html", '<a href="/about">About</a><img src="./logo.png">'],
      ["8 data and blob", "index.html", '<img src="data:image/png;base64,AAAA"><a href="blob:https://x/1">x</a>'],
      ["9 documentation example", "index.html", "<p>Example: https://example.com/api</p><pre><code>fetch('https://api.example')</code></pre>"],
      ["10 comment URL", "app.js", "// https://example.com\nconst x = 1;"],
    ];
    for (const [label, filePath, content] of yes) {
      const report = await factFor([{ path: filePath, content }]);
      assert.equal(report.facts.staticReferences.status, "NONE_FOUND", label);
      assert.equal(report.facts.fullyOnChain.status, "UNKNOWN", `${label}: runtime evidence is unavailable`);
    }
    assert.equal((await factFor([{ path: "app.js", content: CLEAN_JS }], { status: "PARTIAL", reason: "truncated" })).facts.fullyOnChain.status, "UNKNOWN", "11 incomplete inspection");
    const anchorOnly = await factFor([{ path: "index.html", content: '<a href="https://example.com/docs">Docs</a>' }]);
    assert.equal(anchorOnly.facts.fullyOnChain.status, "NO", "12 an ordinary link affects the fact");
    assert.equal(anchorOnly.signs.filter((entry) => entry.checkId === "Y3").length, 0, "12 but does not create a Y3 sign");
    assert.equal(anchorOnly.automaticColour, "GREEN");
    const unclassified = await factFor([{ path: "app.js", content: 'const API = "https://api.example/v1"; call(API);' }]);
    assert.equal(unclassified.facts.fullyOnChain.status, "UNKNOWN", "an unclassified external URL in code cannot be called on-chain");
  });
});

test("static references allow wallet reads and the configured public nodes only", async () => {
  await withRoot("nodes", async (projectRoot) => {
    let siteId = 80;
    const rated = async (entries) => {
      const siteRecord = await storeSite(projectRoot, siteId++, entries);
      const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
      return (await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE })).report;
    };
    const signIds = (report) => report.signs.map((entry) => entry.checkId).sort();
    const [configured] = xlayerSettings.rpcUrls;
    assert.ok(configured, "the central configuration lists the public nodes");

    // 1. Only an approved configured node.
    const nodeRead = `fetch("${configured}", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }) });`;
    for (const [label, content] of [
      ["fetch", nodeRead],
      ["provider", `const provider = new ethers.JsonRpcProvider("${xlayerSettings.rpcUrls[1]}");`],
      ["viem transport", `const client = createPublicClient({ transport: http("${xlayerSettings.rpcUrls[2]}") });`],
    ]) {
      const report = await rated([{ path: "index.html", content: CLEAN_HTML }, { path: "app.js", content }]);
      assert.equal(report.facts.staticReferences.status, "NONE_FOUND", `1 ${label}`);
      assert.ok(report.facts.staticReferences.configuredNodeReads.length >= 1, `1 ${label} evidence is shown`);
      assert.match(report.facts.staticReferences.note, /configured public nodes/);
      assert.equal(report.facts.fullyOnChain.status, "UNKNOWN", `1 ${label}: allowed, but subject to the gateway-evidence requirement`);
    }
    const jsonNode = await rated([{ path: "config.json", content: JSON.stringify({ rpcUrl: xlayerSettings.rpcUrls[3] }) }]);
    assert.equal(jsonNode.facts.staticReferences.status, "NONE_FOUND", "1 configured node in JSON configuration");

    // 2. Reads through the wallet.
    const walletRead = await rated([{ path: "app.js", content: 'const block = await window.ethereum.request({ method: "eth_blockNumber" });\nconst provider = new ethers.BrowserProvider(window.ethereum);' }]);
    assert.equal(walletRead.facts.staticReferences.status, "NONE_FOUND", "2 window.ethereum reads");
    assert.equal(walletRead.facts.fullyOnChain.status, "UNKNOWN", "2 subject to the gateway-evidence requirement");
    // Read-only provider queries are wallet capability, not wallet use (owner-approved definition).
    assert.equal(walletRead.facts.usesWallet.status, "NO");
    assert.ok(walletRead.facts.usesWallet.capability.length >= 1);

    // 3–5. Ordinary links, external APIs and external WebSockets.
    assert.equal((await rated([{ path: "index.html", content: '<a href="https://example.com/docs">Docs</a>' }])).facts.fullyOnChain.status, "NO", "3 external hyperlink");
    assert.equal((await rated([{ path: "app.js", content: 'fetch("https://api.example/prices");' }])).facts.fullyOnChain.status, "NO", "4 external API");
    assert.equal((await rated([{ path: "app.js", content: 'new WebSocket("wss://socket.example/live");' }])).facts.fullyOnChain.status, "NO", "5 external WebSocket");
    const nodeLink = await rated([{ path: "index.html", content: `<a href="${configured}">Node</a>` }]);
    assert.equal(nodeLink.facts.fullyOnChain.status, "NO", "a hyperlink to a node is still an ordinary link");

    // 6. Unconfigured RPC endpoints are not approved: conservative NO.
    for (const [label, content] of [
      ["fetch", 'fetch("https://mainnet.infura.io/v3/key", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "eth_call" }) });'],
      ["provider", 'const provider = new ethers.JsonRpcProvider("https://other-rpc.example");'],
      ["look-alike host", `fetch("${configured}.evil.example", { method: "POST" });`],
      ["another path on a node host", `fetch("${configured}/proxy/other", { method: "POST" });`],
    ]) {
      const report = await rated([{ path: "app.js", content }]);
      assert.equal(report.facts.fullyOnChain.status, "NO", `6 unconfigured RPC ${label}`);
    }

    // 7. A dynamic endpoint cannot be resolved statically.
    for (const [label, content] of [
      ["provider", "const provider = new ethers.JsonRpcProvider(settings.rpcUrl);"],
      ["fetch", 'fetch(endpoint, { method: "POST" });'],
      ["transport", "const client = createPublicClient({ chain, transport: http() });"],
    ]) {
      const report = await rated([{ path: "app.js", content }]);
      assert.equal(report.facts.fullyOnChain.status, "UNKNOWN", `7 dynamic RPC ${label}`);
      assert.ok(report.facts.fullyOnChain.evidence.length >= 1, `7 ${label} evidence`);
    }

    // 8. An approved node plus an external hyperlink.
    const mixed = await rated([{ path: "index.html", content: `<a href="https://example.com">Docs</a><script>${nodeRead}</script>` }]);
    assert.equal(mixed.facts.fullyOnChain.status, "NO", "8 approved node + external hyperlink");
    assert.ok(mixed.facts.fullyOnChain.evidence.every((entry) => entry.kind !== "fetch request"), "8 only the link is an outside reference");

    // 9. A permitted node read creates no Y3 sign.
    const permitted = await rated([{ path: "app.js", content: nodeRead }]);
    assert.deepEqual(signIds(permitted), [], "9 no sign for a configured node read");
    assert.equal(permitted.automaticColour, "GREEN");

    // 10. Y3 and Y4 behaviour is unchanged.
    assert.deepEqual(signIds(await rated([{ path: "app.js", content: 'fetch("https://api.example/prices");' }])), ["Y3"], "10 external API is still Y3");
    assert.deepEqual(signIds(await rated([{ path: "app.js", content: 'fetch("https://mainnet.infura.io/v3/key", { method: "POST" });' }])), ["Y3"], "10 unconfigured RPC is still Y3");
    assert.deepEqual(signIds(await rated([{ path: "app.js", content: 'new WebSocket("wss://socket.example/live");' }])), ["Y4"], "10 WebSocket is still Y4");
    assert.deepEqual(signIds(await rated([{ path: "app.js", content: `new WebSocket("${configured.replace("https:", "wss:")}");` }])), ["Y4"], "10 a live connection to a node is still Y4");
    assert.deepEqual(signIds(await rated([{ path: "index.html", content: '<a href="https://example.com/docs">Docs</a>' }])), [], "10 an ordinary link is still not Y3");
    for (const url of xlayerSettings.rpcUrls) {
      assert.deepEqual(detectY3({ filePath: "app.js", content: `fetch("${url}", { method: "POST" });`, rpcUrls: xlayerSettings.rpcUrls }), [], `10 Y3 still excludes ${url}`);
    }
  });
});

test("fully-on-chain status needs authoritative gateway evidence, which does not exist, so a clean site is UNKNOWN", async () => {
  // No authoritative TapeOut gateway blocked-request source is available.
  assert.deepEqual(GATEWAY_EVIDENCE_SOURCES, []);

  await withRoot("badge", async (projectRoot) => {
    let siteId = 90;
    const rated = async (entries) => {
      const siteRecord = await storeSite(projectRoot, siteId++, entries);
      const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] });
      return (await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE })).report;
    };

    // 1. No outside references; the gateway-evidence source is absent → UNKNOWN.
    const clean = await rated([{ path: "index.html", content: CLEAN_HTML }, { path: "app.js", content: CLEAN_JS }]);
    assert.equal(clean.facts.staticReferences.status, "NONE_FOUND");
    assert.equal(clean.facts.fullyOnChain.status, "UNKNOWN");
    assert.equal(clean.facts.fullyOnChain.runtime.status, "UNAVAILABLE");
    assert.equal(clean.facts.fullyOnChain.runtime.source, null);
    assert.match(clean.facts.fullyOnChain.note, /reference nothing outside.*runtime condition could not be verified/);
    assert.equal(clean.automaticColour, "GREEN", "the badge never changes the colour");

    // A zero-blocked record from an unrecognised source is not evidence.
    const site = baseSite();
    const files = [file("index.html")];
    const unrecognised = rate({ site, files, inspection: { files: null, facts: { walletEvidence: [], outsideReferences: [], unclassifiedReferences: [], configuredNodeReads: [] } } });
    assert.equal(unrecognised.facts.staticReferences.status, "NONE_FOUND");
    const claimed = buildSiteReport({
      site, files, signs: [], checkRuns: runsFor(files), inventory: COMPLETE,
      gatewayEvidence: { source: "self-reported", complete: true, observedFrom: "2026-11-01T00:00:00Z", observedTo: "2026-11-02T00:00:00Z", blockedRequests: [] },
    });
    assert.equal(claimed.facts.fullyOnChain.status, "UNKNOWN");
    assert.equal(claimed.facts.fullyOnChain.runtime.status, "UNAVAILABLE");

    // 5–8 at the badge level.
    for (const [label, entries] of [
      ["5 external hyperlink", [{ path: "index.html", content: '<a href="https://example.com/docs">Docs</a>' }]],
      ["6 external CSS resource", [{ path: "styles.css", content: '@import url("https://cdn.example/base.css");\nbody { background: url("https://cdn.example/bg.png"); }' }]],
      ["7 external API call", [{ path: "app.js", content: 'fetch("https://api.example/prices");' }]],
      ["8 external WebSocket", [{ path: "app.js", content: 'new WebSocket("wss://socket.example/live");' }]],
    ]) {
      const report = await rated(entries);
      assert.equal(report.facts.staticReferences.status, "FOUND", label);
      assert.equal(report.facts.fullyOnChain.status, "NO", label);
      assert.ok(report.facts.fullyOnChain.evidence.length >= 1, label);
    }

    // 9–12: allowed reads and inert text never reach YES without gateway evidence; dynamic endpoints stay UNKNOWN.
    for (const [label, content, staticStatus] of [
      ["9 configured node read", `fetch("${xlayerSettings.rpcUrls[0]}", { method: "POST" });`, "NONE_FOUND"],
      ["10 wallet-mediated read", 'window.ethereum.request({ method: "eth_blockNumber" });', "NONE_FOUND"],
      ["11 inert URL example", "// see https://example.com/docs\nconst note = 1;", "NONE_FOUND"],
      ["12 dynamic endpoint", "const provider = new ethers.JsonRpcProvider(settings.rpcUrl);", "UNKNOWN"],
    ]) {
      const report = await rated([{ path: "app.js", content }]);
      assert.equal(report.facts.staticReferences.status, staticStatus, label);
      assert.equal(report.facts.fullyOnChain.status, "UNKNOWN", label);
    }
  });
});

test("fully-on-chain decision rule: missing, incomplete, blocked and static outcomes", () => {
  const none = { status: "NONE_FOUND", evidence: [], note: null };
  const found = { status: "FOUND", evidence: [{ kind: "a.href", url: "https://example.com" }], note: null };
  const unresolved = { status: "UNKNOWN", evidence: [{ kind: "dynamic RPC endpoint" }], note: "Some external URLs could not be classified statically" };

  // 2. No gateway telemetry.
  const missing = assessFullyOnChain({ staticReferences: none });
  assert.equal(missing.status, "UNKNOWN");
  assert.equal(missing.runtime.status, "UNAVAILABLE");

  // The rules below exercise only the decision logic for NO and UNKNOWN; a
  // test-only source name is passed explicitly and never reaches the report.
  const gatewaySources = ["test-only-gateway-record"];
  const period = { observedFrom: "2026-11-01T00:00:00Z", observedTo: "2026-11-02T00:00:00Z" };

  // 3. Incomplete telemetry is not a confirmed zero.
  for (const evidence of [
    { source: gatewaySources[0], complete: false, ...period, blockedRequests: [] },
    { source: gatewaySources[0], complete: true, observedFrom: period.observedFrom, blockedRequests: [] },
    { source: gatewaySources[0], ...period },
  ]) {
    const result = assessFullyOnChain({ staticReferences: none, gatewayEvidence: evidence, gatewaySources });
    assert.equal(result.status, "UNKNOWN");
    assert.equal(result.runtime.status, "INCOMPLETE");
    assert.match(result.note, /incomplete/);
  }

  // 4. A confirmed blocked outside request is NO, even from a partial observation.
  const blockedRequests = [{ url: "https://cdn.example/x.js", type: "script-src" }];
  for (const complete of [true, false]) {
    const result = assessFullyOnChain({ staticReferences: none, gatewayEvidence: { source: gatewaySources[0], complete, ...period, blockedRequests }, gatewaySources });
    assert.equal(result.status, "NO");
    assert.equal(result.runtime.status, "BLOCKED");
    assert.deepEqual(result.evidence, blockedRequests);
  }
  assert.equal(assessFullyOnChain({ staticReferences: unresolved, gatewayEvidence: { source: gatewaySources[0], ...period, blockedRequests }, gatewaySources }).status, "NO");
  // A blocked request from an unrecognised source is not confirmed.
  assert.equal(assessFullyOnChain({ staticReferences: none, gatewayEvidence: { source: "self-reported", ...period, blockedRequests } }).status, "UNKNOWN");

  // Static outcomes.
  assert.equal(assessFullyOnChain({ staticReferences: found }).status, "NO");
  assert.deepEqual(assessFullyOnChain({ staticReferences: found }).evidence, found.evidence);
  const dynamic = assessFullyOnChain({ staticReferences: unresolved });
  assert.equal(dynamic.status, "UNKNOWN");
  assert.equal(dynamic.note, unresolved.note);
  assert.equal(assessFullyOnChain({ staticReferences: { status: "UNKNOWN", evidence: [], note: "Inspection was incomplete" } }).status, "UNKNOWN");
});

test("gateway evidence validation: malformed evidence never yields a confirmed zero", () => {
  const none = { status: "NONE_FOUND", evidence: [], note: null };
  // Test-only trusted source, passed directly to the pure function. It is
  // not in GATEWAY_EVIDENCE_SOURCES and cannot reach a report.
  const gatewaySources = ["test-only-gateway-record"];
  const source = gatewaySources[0];
  const period = { observedFrom: "2026-11-01T00:00:00Z", observedTo: "2026-11-02T00:00:00Z" };
  const assess = (gatewayEvidence) => assessFullyOnChain({ staticReferences: none, gatewayEvidence, gatewaySources });
  const expect = (gatewayEvidence, status, runtimeStatus, label) => {
    const result = assess(gatewayEvidence);
    assert.equal(result.status, status, label);
    assert.equal(result.runtime.status, runtimeStatus, label);
    return result;
  };

  expect({ source, complete: true, ...period }, "UNKNOWN", "INCOMPLETE", "missing blockedRequests");
  const counted = expect({ source, complete: true, ...period, blockedRequests: 5 }, "NO", "BLOCKED", "blockedRequests: 5");
  assert.equal(counted.runtime.blockedCount, 5);
  for (const value of [0, -1, 1.5, Number.NaN, "0", "", "none", null, {}, { length: 0 }, true, false]) {
    expect({ source, complete: true, ...period, blockedRequests: value }, "UNKNOWN", "INCOMPLETE", `blockedRequests: ${JSON.stringify(value)}`);
  }
  expect({ source, complete: true, blockedRequests: [] }, "UNKNOWN", "INCOMPLETE", "missing dates");
  expect({ source, complete: true, observedFrom: period.observedFrom, blockedRequests: [] }, "UNKNOWN", "INCOMPLETE", "missing end date");
  for (const [from, to] of [["not a date", period.observedTo], [period.observedFrom, "2026-13-45"], [12345, 67890], ["", period.observedTo], [new Date("invalid"), new Date(period.observedTo)]]) {
    expect({ source, complete: true, observedFrom: from, observedTo: to, blockedRequests: [] }, "UNKNOWN", "INCOMPLETE", `invalid dates ${String(from)} / ${String(to)}`);
  }
  expect({ source, complete: true, observedFrom: period.observedTo, observedTo: period.observedFrom, blockedRequests: [] }, "UNKNOWN", "INCOMPLETE", "reversed dates");
  expect({ source, complete: false, ...period, blockedRequests: [] }, "UNKNOWN", "INCOMPLETE", "complete: false");
  expect({ source, complete: "true", ...period, blockedRequests: [] }, "UNKNOWN", "INCOMPLETE", "complete as a string");

  // Pure-function level only: a complete trusted observation with valid dates and an empty list.
  const zero = expect({ source, complete: true, ...period, blockedRequests: [] }, "YES", "NONE_BLOCKED", "complete trusted zero");
  assert.equal(zero.runtime.blockedCount, 0);
  expect({ source, complete: true, observedFrom: new Date(period.observedFrom), observedTo: new Date(period.observedFrom), blockedRequests: [] }, "YES", "NONE_BLOCKED", "equal Date start and end");

  // Positive evidence from a partial or badly dated observation is still BLOCKED.
  const blocked = [{ url: "https://cdn.example/x.js", type: "script-src" }];
  expect({ source, complete: false, blockedRequests: blocked }, "NO", "BLOCKED", "non-empty list, incomplete observation");
  expect({ source, complete: false, observedFrom: "bad", observedTo: "worse", blockedRequests: 3 }, "NO", "BLOCKED", "count, invalid dates");
});

test("untrusted gateway evidence cannot bypass the production source allowlist", () => {
  assert.ok(Object.isFrozen(GATEWAY_EVIDENCE_SOURCES));
  assert.deepEqual(GATEWAY_EVIDENCE_SOURCES, []);
  assert.throws(() => GATEWAY_EVIDENCE_SOURCES.push("test-only-gateway-record"));

  const none = { status: "NONE_FOUND", evidence: [], note: null };
  const period = { observedFrom: "2026-11-01T00:00:00Z", observedTo: "2026-11-02T00:00:00Z" };
  const claims = {
    blocked: [
      { source: "test-only-gateway-record", complete: true, ...period, blockedRequests: [{ url: "https://cdn.example/x.js" }] },
      { source: "self-reported", complete: true, ...period, blockedRequests: 7 },
    ],
    zero: [
      { source: "test-only-gateway-record", complete: true, ...period, blockedRequests: [] },
      { source: "self-reported", complete: true, ...period, blockedRequests: [] },
      { source: undefined, complete: true, ...period, blockedRequests: [] },
    ],
  };
  const site = baseSite();
  const files = [file("index.html")];
  for (const [kind, list] of Object.entries(claims)) {
    for (const gatewayEvidence of list) {
      // Pure function with the production default list.
      const pure = assessFullyOnChain({ staticReferences: none, gatewayEvidence });
      assert.equal(pure.status, "UNKNOWN", `untrusted ${kind} claim is ignored (${gatewayEvidence.source})`);
      assert.equal(pure.runtime.status, "UNAVAILABLE");
      assert.equal(pure.runtime.source, null);
      // The report path, which accepts no source list at all.
      const report = buildSiteReport({ site, files, signs: [], checkRuns: runsFor(files), inventory: COMPLETE, gatewayEvidence, gatewaySources: ["test-only-gateway-record", "self-reported"] });
      assert.equal(report.facts.staticReferences.status, "NONE_FOUND");
      assert.equal(report.facts.fullyOnChain.status, "UNKNOWN", `report ignores untrusted ${kind} claim`);
      assert.equal(report.facts.fullyOnChain.runtime.status, "UNAVAILABLE");
    }
  }
});

// ---------------------------------------------------------------- F. timestamps and partial attempts (integration)

test("last changed comes from the Site, last checked from the attempt, and partial attempts are labelled partial", async () => {
  await withRoot("timestamps", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 70, [{ path: "app.js", content: CLEAN_JS }]);
    const changed = new Date("2026-11-01T00:00:00Z");
    const prisma = memoryPrisma({ sites: [{ ...siteRecord, files: undefined, lastChanged: changed }] });
    const first = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE, now: () => new Date("2026-11-24T01:00:00Z") });
    const second = await rateSite({ siteRecord, prisma, projectRoot, inventory: COMPLETE, now: () => new Date("2026-11-24T07:00:00Z") });
    assert.equal(first.report.facts.lastChanged, changed);
    assert.equal(second.report.facts.lastChanged, changed, "an unchanged rescan does not move last changed");
    assert.equal(prisma.state.sites.get(70).lastChanged, changed);
    assert.equal(second.report.facts.lastChecked.toISOString(), "2026-11-24T07:00:00.000Z");
    assert.equal(prisma.state.sites.get(70).lastChecked.toISOString(), "2026-11-24T07:00:00.000Z");
    assert.equal(second.report.facts.lastInspectionComplete, true);
    const partial = await rateSite({ siteRecord, prisma, projectRoot, inventory: { status: "PARTIAL", reason: "truncated" }, now: () => new Date("2026-11-24T13:00:00Z") });
    assert.equal(partial.report.facts.lastInspectionComplete, false);
    assert.equal(partial.report.inspection.status, "INCOMPLETE");
    assert.equal(prisma.state.sites.get(70).reportFacts.inspection.status, "INCOMPLETE");
    assert.equal(prisma.state.sites.get(70).inventoryStatus, "PARTIAL");
  });
});

test("inspectSite only reads content that re-verifies and never inspects removed files", async () => {
  await withRoot("inspect", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 80, [
      { path: "index.html", content: CLEAN_HTML },
      { path: "logo.png", binary: true },
      { path: "notes.xyz", content: "plain notes", overrides: { downloadStatus: "SKIPPED_UNSUPPORTED", integrityStatus: null } },
      { path: "gone.js", content: CLEAN_JS, overrides: { changeStatus: "REMOVED" } },
    ]);
    const inspection = await inspectSite({ siteRecord, prisma: memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] }), projectRoot, inventory: COMPLETE });
    assert.deepEqual(inspection.files.map((entry) => [entry.path, entry.outcome]), [
      ["index.html", "VERIFIED"], ["logo.png", "BINARY_SKIPPED"], ["notes.xyz", "NOT_INSPECTED"],
    ]);
    assert.equal(inspection.runs.length, 9);
    assert.deepEqual([...new Set(inspection.runs.map((run) => run.checkId))].sort(), [...REQUIRED_CHECK_IDS].sort());
  });
});

// ---------------------------------------------------------------- Priority 1: octet-stream candidates

const OCTET = "application/octet-stream";
const candidate = (pathName, downloadStatus, overrides = {}) => file(pathName, { type: OCTET, downloadStatus, ...overrides });

test("Phase 4 rates untyped files only from Phase 3's verified content classification", () => {
  const html = file("index.html");
  const cases = [
    // [status, expected colour, expected reason code or null, outcome]
    ["SKIPPED_BINARY_VERIFIED", "GREEN", null, "BINARY_SKIPPED"],
    ["SKIPPED_EXECUTABLE", "GREEN", null, "NOT_INSPECTED_FACT"],
    ["SKIPPED_ARCHIVE", "GREEN", null, "NOT_INSPECTED_FACT"],
    ["SKIPPED_COMPRESSED", "GREEN", null, "NOT_INSPECTED_FACT"],
    ["SKIPPED_UNSUPPORTED_TEXT", "GREY", "FILE_UNSUPPORTED_TEXT", "NOT_INSPECTED"],
    ["SKIPPED_AMBIGUOUS", "GREY", "FILE_AMBIGUOUS_CONTENT", "NOT_INSPECTED"],
    ["SKIPPED_COMPRESSED_USED", "GREY", "FILE_COMPRESSED_USED", "NOT_INSPECTED"],
    ["SKIPPED_ARCHIVE_USED", "GREY", "FILE_ARCHIVE_USED", "NOT_INSPECTED"],
    ["SKIPPED_EXECUTABLE_USED", "GREY", "FILE_EXECUTABLE_USED", "NOT_INSPECTED"],
    // Never verified and classified: incomplete, whatever the name suggests.
    ["SKIPPED_BINARY", "GREY", "FILE_NOT_VERIFIED", "NOT_INSPECTED"], // legacy record, no fallback to binary
    ["PENDING", "GREY", "FILE_NOT_VERIFIED", "NOT_INSPECTED"],
    ["FAILED_RETRIEVAL", "GREY", "FILE_NOT_VERIFIED", "NOT_INSPECTED"],
    ["INTEGRITY_FAILED", "GREY", "FILE_NOT_VERIFIED", "NOT_INSPECTED"],
    ["MISSING_FINGERPRINT", "GREY", "FILE_NOT_VERIFIED", "NOT_INSPECTED"],
    ["SKIPPED_TOO_LARGE", "GREY", "FILE_TOO_LARGE", "NOT_INSPECTED"],
    ["DOWNLOADED_VERIFIED", "GREY", "FILE_NOT_VERIFIED", "NOT_INSPECTED"], // a candidate is never inspected as text
  ];
  for (const [status, colour, code, outcome] of cases) {
    const untyped = candidate("payload.bin", status);
    const report = rate({ files: [html, untyped], checkRuns: runsFor([html]) });
    assert.equal(report.automaticColour, colour, status);
    const codes = report.inspection.incompleteReasons.map((entry) => entry.code);
    assert.deepEqual(codes, code ? [code] : [], status);
    const state = calculateSiteRating({ site: baseSite(), files: [html, untyped], signs: [], checkRuns: runsFor([html]), inventory: COMPLETE })
      .fileStates.find((entry) => entry.path === "payload.bin");
    assert.equal(state.outcome, outcome, status);
    assert.equal(state.checked, false, `${status}: an untyped file is never counted as checked`);
  }
});

test("a declared media type keeps the intentional skip; the same name as octet-stream does not", () => {
  const html = file("index.html");
  const media = file("logo.png", { type: "image/png", downloadStatus: "SKIPPED_BINARY", integrityStatus: null, contentSha256: null, storagePath: null });
  assert.equal(rate({ files: [html, media], checkRuns: runsFor([html]) }).automaticColour, "GREEN");
  const untypedLegacy = candidate("logo.png", "SKIPPED_BINARY", { integrityStatus: null, contentSha256: null, storagePath: null });
  assert.equal(rate({ files: [html, untypedLegacy], checkRuns: runsFor([html]) }).automaticColour, "GREY");
});

test("an incomplete untyped file outranks YELLOW but never hides RED", () => {
  const html = file("index.html");
  const js = file("app.js");
  const text = candidate("deploy.sh", "SKIPPED_UNSUPPORTED_TEXT");
  const yellow = rate({ files: [html, js, text], signs: [sign(js, "Y3", "YELLOW")], checkRuns: runsFor([html, js]) });
  assert.equal(yellow.automaticColour, "GREY");
  assert.equal(yellow.signs.length, 1, "YELLOW signs remain listed");
  const red = rate({ files: [html, js, text], signs: [sign(js, "R3", "RED")], checkRuns: runsFor([html, js]) });
  assert.equal(red.automaticColour, "RED");
});

test("file facts and reasons distinguish media, other binary, executable, archive, compressed, text and unknown content", () => {
  const html = file("index.html", { size: 500 });
  const files = [
    html,
    file("logo.png", { type: "image/png", downloadStatus: "SKIPPED_BINARY", integrityStatus: null, contentSha256: null, storagePath: null }),
    candidate("sprite.bin", "SKIPPED_BINARY_VERIFIED"),
    candidate("engine.wasm", "SKIPPED_EXECUTABLE"),
    candidate("source.zip", "SKIPPED_ARCHIVE"),
    candidate("data.gz.bin", "SKIPPED_COMPRESSED"),
  ];
  const green = rate({ files, checkRuns: runsFor([html]) });
  assert.equal(green.automaticColour, "GREEN");
  assert.deepEqual(green.facts.files, {
    total: 6, checked: 1, binarySkipped: 2, mediaSkipped: 1, otherBinarySkipped: 1,
    notInspected: { executable: 1, archive: 1, compressed: 1, obsolete: 0 }, notChecked: 0, checkedBytes: 500,
  });
  assert.match(green.colourReason, /3 WebAssembly, archive or compressed files could not be inspected; no inspected code was found to use them\./);

  const grey = rate({ files: [html, candidate("LICENSE", "SKIPPED_UNSUPPORTED_TEXT"), candidate("blob.bin", "SKIPPED_AMBIGUOUS"), candidate("g0.tpk", "SKIPPED_COMPRESSED_USED")], checkRuns: runsFor([html]) });
  assert.equal(grey.automaticColour, "GREY");
  assert.equal(grey.facts.files.notChecked, 3);
  const messages = grey.inspection.incompleteReasons.map((entry) => entry.message).join("\n");
  assert.match(messages, /LICENSE is readable text in a format the nine danger checks cannot inspect/);
  assert.match(messages, /blob\.bin has content that is neither readable text nor a recognised file format/);
  assert.match(messages, /g0\.tpk is compressed content that the site's own code decompresses and uses/);
  assert.doesNotMatch(`${messages}\n${grey.colourReason}`, /image or media/i);
});

test("inspectSite never passes untyped (candidate) content to the danger checks", async () => {
  await withRoot("candidate", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 81, [
      { path: "index.html", content: CLEAN_HTML },
      // Stored and verified bytes that look like a script, but persisted as unsupported text.
      { path: "evil.bin", type: OCTET, content: "<script>document.cookie</script>", overrides: { downloadStatus: "SKIPPED_UNSUPPORTED_TEXT" } },
      { path: "engine.wasm", type: OCTET, content: "wasm", overrides: { downloadStatus: "SKIPPED_EXECUTABLE" } },
      { path: "legacy.bin", type: OCTET, binary: true },
    ]);
    const inspection = await inspectSite({ siteRecord, prisma: memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] }), projectRoot, inventory: COMPLETE });
    assert.deepEqual(inspection.files.map((entry) => [entry.path, entry.outcome]), [
      ["index.html", "VERIFIED"], ["evil.bin", "NOT_INSPECTED"], ["engine.wasm", "NOT_INSPECTED_FACT"], ["legacy.bin", "NOT_INSPECTED"],
    ]);
    assert.equal(inspection.runs.length, 9, "only index.html is run through the nine checks");
    assert.ok(inspection.runs.every((run) => run.fileId === siteRecord.files[0].id));
  });
});

test("reports stored before the octet-stream change are never treated as safely unchanged", () => {
  // Version 4 (Phase 9 S3) adds facts.graph; version 5 (S5) adds
  // facts.derivedIntegrity. Every older report is re-rated.
  assert.equal(REPORT_FACTS_VERSION, 5);
  const html = file("index.html");
  const files = [html];
  const report = rate({ files });
  const site = { ...baseSite(), autoColour: "GREEN", colour: "GREEN", inventoryStatus: "COMPLETE",
    reportFacts: { version: 2, inspection: { complete: true }, rulesetVersion: report.rulesetVersion, inventoryDigest: report.inventoryDigest } };
  const verdict = isSafelyUnchanged({ site, files, signs: [], checkRuns: runsFor(files), phase3Result: { active: true, grey: false, stats: { errorCount: 0 }, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE" } } });
  assert.equal(verdict.safe, false);
  assert.ok(verdict.reasons.some((entry) => entry.code === "OLD_REPORT_FORMAT"));
});

// ---------------------------------------------------------------- Phase 9 S1: R-23 declared containers

const GZIP = "application/gzip";
const WASM = "application/wasm";
const declaredFile = (pathName, type, downloadStatus, overrides = {}) => file(pathName, { type, downloadStatus, ...overrides });

test("R-23 Phase 4: declared containers are rated only from Phase 3's verified content classification", () => {
  const html = file("index.html");
  const cases = [
    [GZIP, "app.js.gz", "SKIPPED_COMPRESSED", "GREEN", []],
    [GZIP, "app.js.gz", "SKIPPED_COMPRESSED_USED", "GREY", ["FILE_COMPRESSED_USED"]],
    [GZIP, "plain.gz", "SKIPPED_UNSUPPORTED_TEXT", "GREY", ["FILE_UNSUPPORTED_TEXT"]],
    [GZIP, "noise.gz", "SKIPPED_AMBIGUOUS", "GREY", ["FILE_AMBIGUOUS_CONTENT"]],
    [GZIP, "really-png.gz", "SKIPPED_BINARY_VERIFIED", "GREEN", []],
    [WASM, "engine.wasm", "SKIPPED_EXECUTABLE", "GREEN", []],
    [WASM, "engine.wasm", "SKIPPED_EXECUTABLE_USED", "GREY", ["FILE_EXECUTABLE_USED"]],
    ["application/zip", "source.zip", "SKIPPED_ARCHIVE", "GREEN", []],
    ["application/zip", "source.zip", "SKIPPED_ARCHIVE_USED", "GREY", ["FILE_ARCHIVE_USED"]],
    // Never verified and identified: incomplete, never media.
    [GZIP, "app.js.gz", "SKIPPED_BINARY", "GREY", ["FILE_NOT_VERIFIED"]], // legacy record from before S1
    [WASM, "engine.wasm", "PENDING", "GREY", ["FILE_NOT_VERIFIED"]],
    [GZIP, "app.js.gz", "INTEGRITY_FAILED", "GREY", ["FILE_NOT_VERIFIED"]],
    [GZIP, "app.js.gz", "FAILED_RETRIEVAL", "GREY", ["FILE_NOT_VERIFIED"]],
    ["application/zip", "huge.zip", "SKIPPED_TOO_LARGE", "GREY", ["FILE_TOO_LARGE"]],
  ];
  for (const [type, pathName, status, colour, codes] of cases) {
    const report = rate({ files: [html, declaredFile(pathName, type, status)], checkRuns: runsFor([html]) });
    assert.equal(report.automaticColour, colour, `${type} ${status}`);
    assert.deepEqual(report.inspection.incompleteReasons.map((entry) => entry.code), codes, `${type} ${status}`);
    assert.equal(report.facts.files.mediaSkipped, 0, `${type} ${status}: a declared container is never counted as media`);
  }
  const legacy = rate({ files: [html, declaredFile("app.js.gz", GZIP, "SKIPPED_BINARY")], checkRuns: runsFor([html]) });
  assert.match(legacy.inspection.incompleteReasons[0].message, /app\.js\.gz is declared as compressed, archive or executable content, and its bytes have not been retrieved, verified and identified \(SKIPPED_BINARY\)/);
});

test("R-23 Phase 4: declared media keeps the intentional skip and is still counted as media", () => {
  const html = file("index.html");
  const media = [["logo.png", "image/png"], ["clip.mp4", "video/mp4"], ["song.mp3", "audio/mpeg"], ["font.woff2", "font/woff2"], ["doc.pdf", "application/pdf"]]
    .map(([pathName, type]) => file(pathName, { type, downloadStatus: "SKIPPED_BINARY", integrityStatus: null, contentSha256: null, storagePath: null }));
  const report = rate({ files: [html, ...media], checkRuns: runsFor([html]) });
  assert.equal(report.automaticColour, "GREEN");
  assert.equal(report.facts.files.mediaSkipped, 5);
});

test("R-23 Phase 4: an incomplete declared container outranks YELLOW but never hides RED", () => {
  const html = file("index.html");
  const js = file("app.js");
  const used = declaredFile("app.js.gz", GZIP, "SKIPPED_COMPRESSED_USED");
  assert.equal(rate({ files: [html, js, used], signs: [sign(js, "Y3", "YELLOW")], checkRuns: runsFor([html, js]) }).automaticColour, "GREY");
  assert.equal(rate({ files: [html, js, used], signs: [sign(js, "R3", "RED")], checkRuns: runsFor([html, js]) }).automaticColour, "RED");
  assert.equal(rate({ files: [html, js, declaredFile("data.csv.gz", GZIP, "SKIPPED_COMPRESSED")], signs: [sign(js, "Y3", "YELLOW")], checkRuns: runsFor([html, js]) }).automaticColour, "YELLOW");
});

test("R-23 inspectSite never passes declared compressed or executable content to the danger checks", async () => {
  await withRoot("declared", async (projectRoot) => {
    const siteRecord = await storeSite(projectRoot, 82, [
      { path: "index.html", content: CLEAN_HTML },
      // Verified bytes that look like script, persisted as a used compressed payload.
      { path: "app.js.gz", type: GZIP, content: "<script>document.cookie</script>", overrides: { downloadStatus: "SKIPPED_COMPRESSED_USED" } },
      { path: "engine.wasm", type: WASM, content: "wasm", overrides: { downloadStatus: "SKIPPED_EXECUTABLE" } },
      { path: "legacy.js.gz", type: GZIP, binary: true },
    ]);
    const inspection = await inspectSite({ siteRecord, prisma: memoryPrisma({ sites: [{ ...siteRecord, files: undefined }] }), projectRoot, inventory: COMPLETE });
    assert.deepEqual(inspection.files.map((entry) => [entry.path, entry.outcome]), [
      ["index.html", "VERIFIED"], ["app.js.gz", "NOT_INSPECTED"], ["engine.wasm", "NOT_INSPECTED_FACT"], ["legacy.js.gz", "NOT_INSPECTED"],
    ]);
    assert.ok(inspection.runs.every((run) => run.fileId === siteRecord.files[0].id), "only index.html runs the nine checks");
  });
});
