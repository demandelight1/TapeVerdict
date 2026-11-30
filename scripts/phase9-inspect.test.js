// Phase 9, stage S4 (R-13b): the nine existing checks on verified derived
// content, its persistence, currency and rating. All inputs are synthetic and
// in memory (or in a temporary directory). No database, network or site
// retrieval; nothing is executed, imported or rendered.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { classifyFile, FILE_DOWNLOAD_STATUS } from "../lib/phase3-files.js";
import { buildPayloadGraph, GRAPH_STATUS } from "../lib/phase3-graph.js";
import { buildProvenanceRecord, derivedUnitsDigest, parseProvenance } from "../lib/phase3-provenance.js";
import { processSiteFiles } from "../lib/phase3-reader.js";
import { createSiteDecodeBudget, DECODE_LIMITS } from "../lib/phase3-decode.js";
import { DERIVED_CHECK_STATUS, DERIVED_REQUIRED_CHECK_IDS, derivedRowComplete, inspectDerivedUnit } from "../lib/phase4-derived.js";
import {
  buildSiteReport,
  calculateSiteRating,
  CHECK_RUN_STATUS,
  DEFAULT_CHECK_SCANNERS,
  rateSite,
  REQUIRED_CHECK_IDS,
} from "../lib/phase4-site-rating.js";
import { classifyWalletUse } from "../lib/phase4-wallet-use.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const encoder = new TextEncoder();
const toBytes = (value) => (typeof value === "string" ? encoder.encode(value) : value);
const sha = (value) => `0x${createHash("sha256").update(toBytes(value)).digest("hex")}`;
const gz = (text) => new Uint8Array(gzipSync(Buffer.from(toBytes(text))));
const OCTET = "application/octet-stream";
const SITE = { id: 7, address: "1.2.7.tape", chain: 196, containerAddress: "0x0000000000000000000000000000000000000001", active: true, name: "t" };
const RULESET = "ruleset-s4-test";
const SAFE_JS = "export function total(values) { return values.reduce((sum, value) => sum + value, 0); }\n";
const FIXTURES = {
  Y3: ["app.js", 'fetch("https://collector.example.net/track");'],
  Y4: ["app.js", 'const ws = new WebSocket("wss://relay.example.net/feed"); ws.onmessage = () => {};'],
  Y6: ["app.js", 'window.location.href = "https://other.example.net/landing";'],
  Y6html: ["page.html", '<html><body><iframe src="https://other.example.net/x" style="display:none"></iframe></body></html>'],
  Y1: ["app.js", 'await token.approve(spender, "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff");'],
  Y2: ["app.js", 'await window.ethereum.request({ method: "eth_sign", params: [account, hash] });'],
  R1: ["page.html", '<form><label>Enter your 12-word recovery phrase</label><textarea name="mnemonic"></textarea><button>Restore wallet</button></form>'],
  R3: ["app.js", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "0x000000000000000000000000000000000000dEaD"); e.preventDefault(); });'],
  Y5: ["app.js", `eval(atob('${Buffer.from("console.log(1)".repeat(40)).toString("base64")}'));`],
  R2: ["app.js", `eval(atob('${Buffer.from("window.ethereum.request({method:'eth_requestAccounts'})".repeat(5)).toString("base64")}')); window.ethereum.request({method:'eth_requestAccounts'});`],
  Y3css: ["style.css", "body{background:url(https://cdn.example.net/a.png)}"],
  Y3svg: ["icon.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>fetch("https://collector.example.net/x")</script></svg>'],
};

function tpk(entries) {
  const encoded = entries.map(([name, content]) => [encoder.encode(name), toBytes(content)]);
  const tableBytes = encoded.reduce((sum, [name]) => sum + 2 + name.length + 8, 0);
  const out = new Uint8Array(8 + tableBytes + encoded.reduce((sum, [, data]) => sum + data.length, 0));
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x54504b31);
  view.setUint16(4, 1);
  view.setUint16(6, encoded.length);
  let cursor = 8;
  let offset = 0;
  for (const [name, data] of encoded) {
    view.setUint16(cursor, name.length);
    out.set(name, cursor + 2);
    cursor += 2 + name.length;
    view.setUint32(cursor, offset);
    view.setUint32(cursor + 4, data.length);
    cursor += 8;
    offset += data.length;
  }
  for (const [, data] of encoded) {
    out.set(data, cursor);
    cursor += data.length;
  }
  return out;
}

const inspector = (siteRecord = SITE, scanners = DEFAULT_CHECK_SCANNERS, calls = null) => async (unit) => {
  calls?.push(unit.logicalPath);
  return inspectDerivedUnit({ ...unit, siteRecord, scanners });
};

/** A synthetic site after Phase 3 passes 1-2 (as in the S3 tests). */
function site() {
  const files = [];
  const texts = new Map();
  const store = new Map();
  const api = {
    files, texts, store,
    root(filePath, text, type = "") {
      files.push({ path: filePath, type, fingerprint: sha(text), size: toBytes(text).length, status: "DOWNLOADED_VERIFIED", classification: classifyFile(filePath, type) });
      texts.set(filePath, text);
      store.set(filePath, toBytes(text));
      return api;
    },
    payload(filePath, bytes, { type = OCTET, status = "SKIPPED_COMPRESSED" } = {}) {
      files.push({ path: filePath, type, fingerprint: sha(bytes), size: bytes.length, status, classification: classifyFile(filePath, type) });
      store.set(filePath, bytes);
      return api;
    },
    async graph(options = {}) {
      const result = await buildPayloadGraph({
        files, texts, graphRun: "test", rulesetVersion: RULESET, inspectUnit: inspector(), ...options,
        loadVerifiedBytes: async (file) => (options.tamper?.[file.path] ?? store.get(file.path)) ?? null,
      });
      result.byPath = Object.fromEntries(result.updates.map((update) => [update.path, update]));
      return result;
    },
  };
  return api;
}
const manifestFor = (...paths) => `<script type="application/json" id="release">${JSON.stringify({ modules: paths })}</script>`;

// ================================================================ detector execution on derived content

test("S4 checks: each of the nine checks finds exactly what it finds in the same plain content, mapped to the original file", async () => {
  const seen = new Set();
  for (const [label, [logicalName, content]] of Object.entries(FIXTURES)) {
    const payloadPath = `code/${logicalName}.gz`;
    const built = site().root("index.html", manifestFor(payloadPath)).payload(payloadPath, gz(content));
    const g = await built.graph();
    const unit = g.byPath[payloadPath].units[0];
    assert.equal(unit.logicalPath, `code/${logicalName}`, label);
    // Plain reference: the same detectors on the same text under the same name.
    const plain = [];
    for (const checkId of REQUIRED_CHECK_IDS) {
      const { detector, detectorOptions = {} } = DEFAULT_CHECK_SCANNERS[checkId](SITE);
      for (const finding of await detector({ filePath: unit.logicalPath, content, ...detectorOptions, readVerifiedFile: async () => null })) plain.push(finding);
    }
    const project = (finding) => [finding.checkId, finding.level, finding.line, finding.column, finding.evidence, finding.filePath];
    assert.deepEqual(unit.result.findings.map(project), plain.map(project), label);
    assert.ok(unit.result.findings.length > 0, `${label} fixture finds something`);
    for (const finding of unit.result.findings) seen.add(finding.checkId);
    // Identity: the derived digest is of the decoded bytes, not the on-chain file.
    assert.equal(unit.derivedSha256, sha(content), label);
    assert.notEqual(unit.derivedSha256, built.files.find((file) => file.path === payloadPath).fingerprint, label);
    assert.equal(unit.verificationBasis, "on-chain-fingerprint+decode", label);
    assert.equal(unit.derivation, "gzip", label);
  }
  assert.deepEqual([...seen].sort(), [...REQUIRED_CHECK_IDS].sort(), "every one of the nine checks is exercised on derived content");
});

test("S4 checks: a safe decoded module completes all nine checks with no findings and can claim inspection", async () => {
  const g = await site().root("index.html", manifestFor("code/app.js.gz")).payload("code/app.js.gz", gz(SAFE_JS)).graph();
  const update = g.byPath["code/app.js.gz"];
  assert.equal(update.units.length, 1);
  assert.deepEqual(update.units[0].result.checks.map((check) => [check.checkId, check.status]), DERIVED_REQUIRED_CHECK_IDS.map((id) => [id, "COMPLETE"]));
  assert.equal(update.units[0].result.findings.length, 0);
  assert.equal(update.status, FILE_DOWNLOAD_STATUS.INSPECTED_DECOMPRESSED);
  const record = parseProvenance(update.provenance);
  assert.equal(record.ok, true);
  assert.equal(record.record.node.inspection, "inspected");
  assert.equal(record.record.inspection.unitCount, 1);
  assert.equal(record.record.inspection.unitsDigest, derivedUnitsDigest(update.units));
  assert.equal(record.record.inspection.rulesetVersion, RULESET);
  assert.equal(g.summary.inspectedNodes, 1);
});

test("S4 checks: HTML, CSS and SVG derived units use the existing extension rules", async () => {
  const g = await site().root("index.html", manifestFor("p/page.html.gz", "p/style.css.gz", "p/icon.svg.gz"))
    .payload("p/page.html.gz", gz(FIXTURES.R1[1])).payload("p/style.css.gz", gz(FIXTURES.Y3css[1])).payload("p/icon.svg.gz", gz(FIXTURES.Y3svg[1])).graph();
  assert.deepEqual(g.byPath["p/page.html.gz"].units[0].result.findings.map((finding) => finding.checkId), ["R1"]);
  assert.ok(g.byPath["p/style.css.gz"].units[0].result.findings.every((finding) => finding.checkId === "Y3"));
  assert.ok(g.byPath["p/icon.svg.gz"].units[0].result.findings.some((finding) => finding.checkId === "Y3"));
  assert.deepEqual(["p/page.html.gz", "p/style.css.gz", "p/icon.svg.gz"].map((name) => g.byPath[name].units[0].format), ["html", "css", "svg"]);
});

test("S4 checks: a missing extension takes the sniffed format's extension, recorded as synthesized", async () => {
  const g = await site().root("index.html", manifestFor("blob.gz")).payload("blob.gz", gz(SAFE_JS)).graph();
  const unit = g.byPath["blob.gz"].units[0];
  assert.deepEqual([unit.logicalPath, unit.format, unit.synthesized], ["blob.js", "javascript", true]);
});

// ================================================================ completeness

test("S4 completeness: decoding without detector execution is never inspection (S3 mode)", async () => {
  const g = await site().root("index.html", manifestFor("code/app.js.gz")).payload("code/app.js.gz", gz(SAFE_JS)).graph({ inspectUnit: null });
  assert.equal(g.byPath["code/app.js.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_APP);
  assert.equal(g.byPath["code/app.js.gz"].provenance.node.inspection, "not-inspected");
});

test("S4 completeness: one failing detector leaves the unit incomplete and the blocker in place", async () => {
  const scanners = { ...DEFAULT_CHECK_SCANNERS, Y4: () => ({ detector: () => { throw new Error("synthetic failure"); } }) };
  const g = await site().root("index.html", manifestFor("code/app.js.gz")).payload("code/app.js.gz", gz(SAFE_JS)).graph({ inspectUnit: inspector(SITE, scanners) });
  const unit = g.byPath["code/app.js.gz"].units[0];
  assert.equal(unit.status, "INCOMPLETE");
  assert.equal(unit.result.checks.find((check) => check.checkId === "Y4").status, DERIVED_CHECK_STATUS.FAILED);
  assert.equal(g.byPath["code/app.js.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_APP);
  assert.equal(g.byPath["code/app.js.gz"].provenance.node.inspection, "incomplete");
});

test("S4 completeness: an unsupported application format is an incomplete unit, never inspected", async () => {
  const g = await site().root("index.html", manifestFor("code/app.ts.gz")).payload("code/app.ts.gz", gz("let x: number = 1;")).graph();
  const unit = g.byPath["code/app.ts.gz"].units[0];
  assert.equal(unit.status, "INCOMPLETE");
  assert.ok(unit.result.checks.every((check) => check.status === DERIVED_CHECK_STATUS.NOT_RUN));
  assert.notEqual(g.byPath["code/app.ts.gz"].status, FILE_DOWNLOAD_STATUS.INSPECTED_DECOMPRESSED);
});

test("S4 completeness: a malformed relevant payload has no unit and stays incomplete", async () => {
  const g = await site().root("index.html", manifestFor("code/app.js.gz")).payload("code/app.js.gz", gz(SAFE_JS).slice(0, 12)).graph();
  assert.equal(g.byPath["code/app.js.gz"].units.length, 0);
  assert.equal(g.byPath["code/app.js.gz"].status, FILE_DOWNLOAD_STATUS.DECOMPRESSION_FAILED);
});

test("S4 completeness: per-payload timeout and site deadline stop inspection and prevent completion", async () => {
  let now = 0;
  const timed = await inspectDerivedUnit({ logicalPath: "a.js", format: "javascript", text: SAFE_JS, siteRecord: SITE, scanners: DEFAULT_CHECK_SCANNERS, clock: () => (now += 6_000), started: 0, timeoutMs: DECODE_LIMITS.payloadTimeoutMs });
  assert.equal(timed.status, "INCOMPLETE");
  assert.ok(timed.checks.some((check) => check.detail?.reason === "LIMIT:timeout"));
  const stopped = await inspectDerivedUnit({ logicalPath: "a.js", format: "javascript", text: SAFE_JS, siteRecord: SITE, scanners: DEFAULT_CHECK_SCANNERS, shouldStop: () => true });
  assert.equal(stopped.status, "INCOMPLETE");
  assert.ok(stopped.checks.every((check) => check.status === DERIVED_CHECK_STATUS.NOT_RUN));
  // A closed (aborted) site budget: nothing is decoded or inspected.
  const budget = createSiteDecodeBudget(DECODE_LIMITS);
  budget.close();
  const calls = [];
  const g = await site().root("index.html", manifestFor("code/app.js.gz")).payload("code/app.js.gz", gz(SAFE_JS)).graph({ budget, inspectUnit: inspector(SITE, DEFAULT_CHECK_SCANNERS, calls) });
  assert.deepEqual(calls, []);
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
});

test("S4 completeness: a data JSON payload is parsed for the graph but not inspected; a manifest JSON is inspected", async () => {
  // The data file is listed under a data key; a "modules" role key would (correctly) make it application content.
  const g = await site().root("index.html", '<script type="application/json">{"data":"data/levels.json.gz","release":"release/m.json.gz"}</script>')
    .payload("data/levels.json.gz", gz('{"levels":[1,2,3]}'))
    .payload("release/m.json.gz", gz('{"modules":["code/app.js.gz"]}'))
    .payload("code/app.js.gz", gz(SAFE_JS)).graph();
  assert.equal(g.byPath["data/levels.json.gz"].units.length, 0);
  assert.equal(g.byPath["data/levels.json.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
  assert.deepEqual(g.byPath["release/m.json.gz"].units.map((unit) => unit.format), ["json"]);
  assert.equal(g.byPath["release/m.json.gz"].status, FILE_DOWNLOAD_STATUS.INSPECTED_DECOMPRESSED);
});

test("S4 completeness: a payload with a graph issue never claims inspection, even when its unit is clean", async () => {
  const g = await site().root("index.html", manifestFor("release/m.json.gz")).payload("release/m.json.gz", gz('{"modules":["code/missing.js.gz"]}')).graph();
  assert.equal(g.byPath["release/m.json.gz"].units[0].status, "COMPLETE");
  assert.notEqual(g.byPath["release/m.json.gz"].status, FILE_DOWNLOAD_STATUS.INSPECTED_DECOMPRESSED);
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
});

// ================================================================ provenance, duplicates, embedded entries

test("S4 provenance: several decoded units of one TapePack file, each with its own findings and logical path", async () => {
  const volume = gz(tpk([[".tpk-boot.js", "import('./a.js')"], ["a.js", FIXTURES.R3[1]], ["b.js", FIXTURES.Y4[1]], ["data.json", '{"n":1}']]));
  const g = await site().root("index.html", manifestFor("g0.tpk")).payload("g0.tpk", volume).graph();
  const units = Object.fromEntries(g.byPath["g0.tpk"].units.map((unit) => [unit.logicalPath, unit]));
  assert.deepEqual(Object.keys(units).sort(), ["g0.tpk#.tpk-boot.js", "g0.tpk#a.js", "g0.tpk#b.js"], "the data entry is not an application unit");
  assert.deepEqual(units["g0.tpk#a.js"].result.findings.map((finding) => finding.checkId), ["R3"]);
  assert.deepEqual(units["g0.tpk#b.js"].result.findings.map((finding) => finding.checkId), ["Y4"]);
  for (const unit of Object.values(units)) {
    assert.equal(unit.verificationBasis, "parent-container");
    assert.equal(unit.derivation, "gzip>tpk-entry");
    assert.equal(unit.containerPath, "g0.tpk");
  }
  assert.equal(units["g0.tpk#a.js"].result.findings[0].filePath, "g0.tpk#a.js", "evidence names the logical path inside the container");
  assert.equal(g.byPath["g0.tpk"].status, FILE_DOWNLOAD_STATUS.INSPECTED_DECOMPRESSED, "every application entry completed");
});

test("S4 provenance: several parents reach one node; it is inspected once and keeps every parent", async () => {
  const calls = [];
  const g = await site().root("index.html", manifestFor("code/app.js.gz")).root("other.json", '{"app":"code/app.js.gz"}').root("third.json", '{"entry":"/code/app.js.gz"}')
    .payload("code/app.js.gz", gz(SAFE_JS)).graph({ inspectUnit: inspector(SITE, DEFAULT_CHECK_SCANNERS, calls) });
  assert.deepEqual(calls, ["code/app.js"]);
  assert.equal(g.byPath["code/app.js.gz"].provenance.parentCount, 3);
  assert.equal(g.byPath["code/app.js.gz"].units.length, 1);
});

test("S4 provenance: identical payloads at two paths are two units (re-decoded under the shared budget), never a shared claim", async () => {
  const bytes = gz(SAFE_JS.repeat(20));
  const g = await site().root("index.html", manifestFor("a.js.gz", "b.js.gz")).payload("a.js.gz", bytes).payload("b.js.gz", bytes).graph();
  assert.equal(g.byPath["a.js.gz"].units[0].derivedSha256, g.byPath["b.js.gz"].units[0].derivedSha256);
  assert.notEqual(g.byPath["a.js.gz"].units[0].logicalPath, g.byPath["b.js.gz"].units[0].logicalPath);
  assert.equal(g.summary.decodedBytes, SAFE_JS.length * 20 * 2, "both decodes are charged to the one site budget");
});

test("S4 safety: no detector ever receives bytes that fail on-chain re-verification", async () => {
  const calls = [];
  await site().root("index.html", manifestFor("code/app.js.gz")).payload("code/app.js.gz", gz(SAFE_JS))
    .graph({ tamper: { "code/app.js.gz": gz(FIXTURES.R3[1]) }, inspectUnit: inspector(SITE, DEFAULT_CHECK_SCANNERS, calls) });
  assert.deepEqual(calls, []);
});

test("S4 safety: one shared budget across graph and inspection (never reset)", async () => {
  const budget = createSiteDecodeBudget(DECODE_LIMITS);
  try {
    const g = await site().root("index.html", manifestFor("a.js.gz", "b.js.gz")).payload("a.js.gz", gz(SAFE_JS)).payload("b.js.gz", gz(`${SAFE_JS}//b`)).graph({ budget });
    assert.equal(budget.stats().payloads, 2);
    assert.equal(budget.stats().bytes, g.summary.decodedBytes);
    assert.equal(budget.stats().peakActive <= DECODE_LIMITS.maxConcurrentDecodes, true);
  } finally {
    budget.close();
  }
});

test("S4 static safety: the adapter never decodes, executes, imports, fetches or writes", async () => {
  const source = (await readFile(path.join(ROOT, "lib", "phase4-derived.js"), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/[^\n]*/gm, "");
  assert.doesNotMatch(source, /node:zlib|phase3-decode|phase3-graph|phase3-tapepack|\beval\s*\(|new\s+Function\b|\bimport\s*\(|\bfetch\s*\(|node:fs|node:http|child_process/);
  const graph = await readFile(path.join(ROOT, "lib", "phase3-graph.js"), "utf8");
  assert.doesNotMatch(graph, /from\s+"\.\/phase4-/, "the graph receives the inspector, it never imports detector code");
});

// ================================================================ persistence, currency and rating

const hash = (text) => sha(text);
let nextId = 9000;
function payloadFile(filePath, status, units, { fingerprint = hash(filePath), inspection = "inspected", ruleset = RULESET, issues = [] } = {}) {
  const id = nextId++;
  const provenance = buildProvenanceRecord({
    graphRun: "g",
    node: { path: filePath, role: "module", contentClass: "javascript", format: "javascript", encoding: { name: "gzip" }, depth: 1, reached: true, outcome: "application", status, family: null, obsolete: null, inspection },
    verification: { basis: "on-chain-fingerprint", fingerprint, contentSha256: fingerprint },
    parents: [], rootPaths: [], rootPathCount: 0, children: { count: 0, resolved: 0, unresolved: 0, unresolvedRefs: [] }, embedded: [], issues,
    inspection: units.length ? { rulesetVersion: ruleset, units, unitsDigest: derivedUnitsDigest(units) } : null,
  });
  return { id, siteId: 1, path: filePath, type: OCTET, size: 100, fingerprint, contentSha256: fingerprint, storagePath: `s/${id}`, integrityStatus: "VERIFIED", downloadStatus: status, changeStatus: "UNCHANGED", provenance };
}
function derivedRow(file, unit, { ruleset = RULESET, runs = DERIVED_REQUIRED_CHECK_IDS.map((checkId) => ({ checkId, status: "COMPLETE" })), status = "COMPLETE", wallet = { items: [], total: 0, truncated: false, analysed: true }, outside = null, fileFingerprint = file.fingerprint } = {}) {
  const id = nextId++;
  const list = (items = []) => ({ items, total: items.length, truncated: false });
  return {
    id, siteId: 1, fileId: file.id, fileFingerprint, logicalPath: unit.logicalPath, format: unit.format, derivedSha256: unit.derivedSha256,
    rulesetVersion: ruleset, inspectionStatus: status, walletEvidence: wallet,
    outsideReferences: outside ?? { references: list(), unclassified: list(), configuredNodeReads: list(), analysed: true },
    checkRuns: runs.map((run) => ({ derivedContentId: id, rulesetVersion: ruleset, findingCount: 0, ...run })),
  };
}
const htmlRoot = () => ({ id: nextId++, siteId: 1, path: "index.html", type: "", size: 10, fingerprint: hash(`i${nextId}`), contentSha256: null, storagePath: "s/i", integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "UNCHANGED", provenance: null });
const runsFor = (files) => files.flatMap((file) => REQUIRED_CHECK_IDS.map((checkId) => ({ siteId: 1, fileId: file.id, checkId, contentSha256: file.contentSha256, status: CHECK_RUN_STATUS.COMPLETE, findingCount: 0 })));
const SITE1 = { id: 1, address: "1.2.344.tape", chain: 196, active: true, overrideColour: null, overrideNote: null };
const graphOk = { status: "COMPLETE", reasons: [], reasonCount: 0, summary: null };
function rate({ files, rows, signs = [], graph = graphOk }) {
  for (const file of files) if (file.path === "index.html") file.contentSha256 = file.fingerprint;
  return calculateSiteRating({ site: SITE1, files, signs, checkRuns: runsFor(files.filter((file) => file.downloadStatus === "DOWNLOADED_VERIFIED")), inventory: { status: "COMPLETE", reason: null, graph }, derivedContents: rows, rulesetVersion: RULESET });
}
const unitA = { logicalPath: "code/a.js", format: "javascript", derivedSha256: hash("A") };
const unitB = { logicalPath: "code/b.js", format: "javascript", derivedSha256: hash("B") };
const codes = (rating) => rating.incompleteReasons.map((entry) => entry.code);

test("S4 rating: complete, current derived results clear the blocker; one missing or limited check keeps GREY (paired)", () => {
  const html = htmlRoot();
  const file = payloadFile("g0.tpk", "INSPECTED_DECOMPRESSED", [unitA, unitB]);
  const green = rate({ files: [html, file], rows: [derivedRow(file, unitA), derivedRow(file, unitB)] });
  assert.equal(green.automaticColour, "GREEN", JSON.stringify(green.incompleteReasons));
  const missing = rate({ files: [html, file], rows: [derivedRow(file, unitA), derivedRow(file, unitB, { runs: DERIVED_REQUIRED_CHECK_IDS.slice(1).map((checkId) => ({ checkId, status: "COMPLETE" })) })] });
  assert.deepEqual(codes(missing), ["DERIVED_INSPECTION_INCOMPLETE"]);
  const limited = rate({ files: [html, file], rows: [derivedRow(file, unitA), derivedRow(file, unitB, { runs: DERIVED_REQUIRED_CHECK_IDS.map((checkId) => ({ checkId, status: checkId === "Y5" ? "LIMITED" : "COMPLETE" })) })] });
  assert.deepEqual(codes(limited), ["DERIVED_INSPECTION_INCOMPLETE"]);
  const onlyOne = rate({ files: [html, file], rows: [derivedRow(file, unitA)] });
  assert.deepEqual(codes(onlyOne), ["DERIVED_INSPECTION_INCOMPLETE"], "every required unit must be present");
});

test("S4 rating: a changed parent fingerprint, derived hash, logical path, format or ruleset invalidates the results", () => {
  const html = htmlRoot();
  const file = payloadFile("a.js.gz", "INSPECTED_DECOMPRESSED", [unitA]);
  const cases = {
    "parent fingerprint": derivedRow(file, unitA, { fileFingerprint: hash("old-container") }),
    "derived hash": derivedRow(file, { ...unitA, derivedSha256: hash("other") }),
    "logical path": derivedRow(file, { ...unitA, logicalPath: "code/z.js" }),
    format: derivedRow(file, { ...unitA, format: "html" }),
    ruleset: derivedRow(file, unitA, { ruleset: "older-rules" }),
  };
  for (const [label, row] of Object.entries(cases)) {
    const rating = rate({ files: [html, file], rows: [row] });
    assert.equal(rating.automaticColour, "GREY", label);
    assert.deepEqual(codes(rating), ["DERIVED_INSPECTION_INCOMPLETE"], label);
  }
  // A stale provenance ruleset alone also invalidates.
  const staleRules = payloadFile("b.js.gz", "INSPECTED_DECOMPRESSED", [unitA], { ruleset: "older-rules" });
  assert.equal(rate({ files: [html, staleRules], rows: [derivedRow(staleRules, unitA)] }).automaticColour, "GREY");
});

test("S4 rating: derived signs count only for current units; a RED survives other incompleteness", () => {
  const html = htmlRoot();
  const file = payloadFile("code/a.js.gz", "SKIPPED_COMPRESSED_APP", [unitA], { inspection: "incomplete" });
  const row = derivedRow(file, unitA, { status: "INCOMPLETE", runs: [{ checkId: "R3", status: "COMPLETE" }] });
  const red = { siteId: 1, fileId: file.id, checkId: "R3", level: "RED", shortEvidence: "code/a.js:1:60 clipboard", contentSha256: file.fingerprint, derivedContentId: row.id };
  const rating = rate({ files: [html, file], rows: [row], signs: [red] });
  assert.equal(rating.automaticColour, "RED");
  assert.ok(codes(rating).includes("FILE_COMPRESSED_APP"), "the incompleteness is still reported");
  // The same sign for a stale unit, or with another on-chain fingerprint, is historical.
  const stale = rate({ files: [html, file], rows: [derivedRow(file, unitA, { fileFingerprint: hash("old") })], signs: [red] });
  assert.equal(stale.currentSigns.length, 0);
  const wrongHash = rate({ files: [html, file], rows: [row], signs: [{ ...red, contentSha256: hash("other") }] });
  assert.equal(wrongHash.currentSigns.length, 0);
});

test("S4 rating: YELLOW with complete inspection; an unrelated GREY reason survives a complete S4 inspection", () => {
  const html = htmlRoot();
  const file = payloadFile("code/a.js.gz", "INSPECTED_DECOMPRESSED", [unitA]);
  const row = derivedRow(file, unitA);
  const yellow = { siteId: 1, fileId: file.id, checkId: "Y4", level: "YELLOW", shortEvidence: "code/a.js:1:12 ws", contentSha256: file.fingerprint, derivedContentId: row.id };
  assert.equal(rate({ files: [html, file], rows: [row], signs: [yellow] }).automaticColour, "YELLOW");
  const big = { ...htmlRoot(), path: "huge.js", downloadStatus: "SKIPPED_TOO_LARGE", integrityStatus: "NOT_CHECKED", storagePath: null };
  const rating = rate({ files: [html, file, big], rows: [row] });
  assert.equal(rating.automaticColour, "GREY");
  assert.deepEqual(codes(rating), ["FILE_TOO_LARGE"]);
  // A complete inspection never clears a graph that is not COMPLETE.
  assert.ok(codes(rate({ files: [html, file], rows: [row], graph: { status: "PARTIAL", reasons: [], reasonCount: 1 } })).includes("PAYLOAD_GRAPH_INCOMPLETE"));
  // Another, uninspected application payload keeps the site GREY.
  const other = payloadFile("code/b.js.gz", "SKIPPED_COMPRESSED_APP", [], { inspection: "not-inspected" });
  assert.ok(codes(rate({ files: [html, file, other], rows: [row] })).includes("FILE_COMPRESSED_APP"));
});

test("S4 rating: an INSPECTED claim without stored results, or with an invalid record, is never trusted", () => {
  const html = htmlRoot();
  const file = payloadFile("code/a.js.gz", "INSPECTED_DECOMPRESSED", [unitA]);
  assert.deepEqual(codes(rate({ files: [html, file], rows: [] })), ["DERIVED_INSPECTION_INCOMPLETE"]);
  const noRecord = { ...file, provenance: null };
  assert.deepEqual(codes(rate({ files: [html, noRecord], rows: [derivedRow(noRecord, unitA)] })), ["PAYLOAD_GRAPH_NOT_RUN"]);
  assert.equal(derivedRowComplete(derivedRow(file, unitA, { wallet: { items: [], total: 0, truncated: true, analysed: false } }), RULESET), false, "evidence that could not be gathered is incomplete");
});

test("S4 evidence: derived wallet and outside-reference evidence aggregate site-wide; absence needs complete inspection", () => {
  const html = htmlRoot();
  const file = payloadFile("code/a.js.gz", "INSPECTED_DECOMPRESSED", [unitA]);
  const site = { ...SITE1, files: [] };
  const report = (rows, extra = []) => {
    const files = [html, file, ...extra];
    html.contentSha256 = html.fingerprint;
    return buildSiteReport({ site, files, signs: [], checkRuns: runsFor([html]), inventory: { status: "COMPLETE", reason: null, graph: graphOk }, derivedContents: rows, rulesetVersion: RULESET });
  };
  const none = report([derivedRow(file, unitA)]);
  assert.equal(none.facts.usesWallet.status, "NO", "complete inspection and no evidence");
  const walletRow = derivedRow(file, unitA, { wallet: { items: [{ path: "code/a.js", kind: "wallet RPC method", detail: "eth_requestAccounts", line: 1, column: 1 }], total: 1, truncated: false, analysed: true } });
  assert.equal(report([walletRow]).facts.usesWallet.status, "YES");
  // Truncated evidence still proves presence (true total kept), never absence.
  const truncated = derivedRow(file, unitA, { wallet: { items: [{ path: "code/a.js", kind: "signing call", detail: ".signMessage()", line: 1, column: 1 }], total: 40, truncated: true, analysed: true } });
  assert.equal(report([truncated]).facts.usesWallet.status, "YES");
  // Incomplete inspection elsewhere: no evidence gives UNKNOWN, never NO.
  const uninspected = payloadFile("code/b.js.gz", "SKIPPED_COMPRESSED_APP", [], { inspection: "not-inspected" });
  assert.equal(report([derivedRow(file, unitA)], [uninspected]).facts.usesWallet.status, "UNKNOWN");
  // A known outside reference in derived content gives fullyOnChain NO even when another part is incomplete.
  const list = (items) => ({ items, total: items.length, truncated: false });
  const outsideRow = derivedRow(file, unitA, { outside: { references: list([{ path: "code/a.js", kind: "fetch", url: "https://collector.example.net", line: 1, column: 1 }]), unclassified: list([]), configuredNodeReads: list([]), analysed: true } });
  const outside = report([outsideRow], [uninspected]);
  assert.equal(outside.facts.staticReferences.status, "FOUND");
  assert.equal(outside.facts.fullyOnChain.status, "NO");
  assert.equal(outside.automaticColour, "GREY");
});

test("S4 evidence: the wallet-use classifier applies to derived content exactly as to plain content", async () => {
  const cases = [
    ["bare SDK name only", 'const sdk = "ethers"; const label = "wallet";', false],
    ["provider reference only", "if (window.ethereum) showConnect();", false],
    ["account request", 'await window.ethereum.request({ method: "eth_requestAccounts" });', true],
    ["signing call", "const signer = await new ethers.BrowserProvider(window.ethereum).getSigner(); await signer.signMessage(message);", true],
    ["unattributable signing call", "await signer.signMessage(message);", false],
  ];
  for (const [label, content, expected] of cases) {
    const plain = classifyWalletUse({ filePath: "code/a.js", content }).application.length > 0;
    const unit = await inspectDerivedUnit({ logicalPath: "code/a.js", format: "javascript", text: content, siteRecord: SITE, scanners: DEFAULT_CHECK_SCANNERS });
    assert.equal(unit.walletEvidence.total > 0, plain, `${label}: same answer as plain content`);
    assert.equal(plain, expected, label);
  }
  const unresolved = await inspectDerivedUnit({ logicalPath: "code/a.js", format: "javascript", text: "await signer.signMessage(message);", siteRecord: SITE, scanners: DEFAULT_CHECK_SCANNERS });
  assert.equal(unresolved.walletEvidence.unresolved.total, 1, "an unattributable call is recorded as unresolved");
  // Capability evidence is kept, separately, in the derived record too.
  const sdk = await inspectDerivedUnit({ logicalPath: "code/a.js", format: "javascript", text: 'import { BrowserProvider } from "ethers"; const p = new BrowserProvider(window.ethereum);', siteRecord: SITE, scanners: DEFAULT_CHECK_SCANNERS });
  assert.equal(sdk.walletEvidence.total, 0);
  assert.ok(sdk.walletEvidence.capability.total >= 1);
});

// ================================================================ Phase 3 -> Phase 4 end to end (memory database)

function memoryDb(siteRow) {
  const state = { sites: [{ ...siteRow }], files: [], signs: [], checkRuns: [], derivedContents: [], derivedCheckRuns: [] };
  let ids = 1;
  const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => {
    if (value && typeof value === "object" && !Array.isArray(value) && "in" in value) return value.in.includes(row[key]);
    if (value === null) return row[key] === null || row[key] === undefined;
    return row[key] === value;
  });
  const db = {
    state,
    site: {
      async findUnique({ where, include }) {
        const site = state.sites.find((row) => row.id === where.id);
        if (!site) return null;
        return include?.files ? { ...site, files: state.files.filter((file) => file.siteId === site.id).map((file) => ({ ...file })) } : { ...site };
      },
      async update({ where, data }) {
        const site = state.sites.find((row) => row.id === where.id);
        Object.assign(site, data);
        return { ...site };
      },
    },
    file: {
      async findMany({ where }) { return state.files.filter((row) => matches(row, where)).map((row) => ({ ...row })); },
      async upsert({ where, create, update }) {
        const key = where.siteId_path;
        const found = state.files.find((row) => row.siteId === key.siteId && row.path === key.path);
        if (found) Object.assign(found, update);
        else state.files.push({ id: ids++, ...create });
        return { ...(found ?? state.files.at(-1)) };
      },
      async updateMany({ where, data }) {
        const rows = state.files.filter((row) => matches(row, where));
        for (const row of rows) Object.assign(row, data);
        return { count: rows.length };
      },
    },
    sign: {
      async findMany({ where }) { return state.signs.filter((row) => matches(row, where)).map((row) => ({ ...row })); },
      async deleteMany({ where }) {
        const before = state.signs.length;
        state.signs = state.signs.filter((row) => !matches(row, where));
        return { count: before - state.signs.length };
      },
      async createMany({ data }) {
        for (const row of data) state.signs.push({ id: ids++, derivedContentId: null, ...row });
        return { count: data.length };
      },
    },
    fileCheckRun: {
      async findMany({ where }) { return state.checkRuns.filter((row) => matches(row, where)).map((row) => ({ ...row })); },
      async upsert({ where, create, update }) {
        const key = where.fileId_checkId;
        const found = state.checkRuns.find((row) => row.fileId === key.fileId && row.checkId === key.checkId);
        if (found) Object.assign(found, update);
        else state.checkRuns.push({ id: ids++, ...create });
        return found ?? state.checkRuns.at(-1);
      },
    },
    derivedContent: {
      async upsert({ where, create, update }) {
        const key = where.fileId_fileFingerprint_logicalPath_format_derivedSha256;
        const found = state.derivedContents.find((row) => Object.entries(key).every(([field, value]) => row[field] === value));
        if (found) Object.assign(found, update);
        else state.derivedContents.push({ id: ids++, ...create });
        return { ...(found ?? state.derivedContents.at(-1)) };
      },
      async findMany({ where, include }) {
        return state.derivedContents.filter((row) => matches(row, where)).map((row) => ({
          ...row,
          ...(include?.checkRuns ? { checkRuns: state.derivedCheckRuns.filter((run) => run.derivedContentId === row.id).map((run) => ({ ...run })) } : {}),
        }));
      },
    },
    derivedCheckRun: {
      async upsert({ where, create, update }) {
        const key = where.derivedContentId_checkId_rulesetVersion;
        const found = state.derivedCheckRuns.find((row) => Object.entries(key).every(([field, value]) => row[field] === value));
        if (found) Object.assign(found, update);
        else state.derivedCheckRuns.push({ id: ids++, ...create });
        return found ?? state.derivedCheckRuns.at(-1);
      },
    },
    async $transaction(callback) { return callback(db); },
  };
  return db;
}

function byteKernel(entries) {
  const data = new Map(entries.map((entry) => {
    const content = toBytes(entry.content);
    return [entry.path, { content, type: entry.type ?? "text/html", sha: sha(content) }];
  }));
  const handle = {
    manifest: { paths: [...data.keys()], truncated: false, fallback: "index.html" },
    async info(filePath) {
      const file = data.get(filePath);
      return { size: file.content.length, contentType: file.type, sha: file.sha, chunkCount: 1 };
    },
    async get(filePath) {
      const file = data.get(filePath);
      return { path: filePath, bytes: file.content, size: file.content.length, contentType: file.type, declaredSha: file.sha, sha256: file.sha, verified: true, status: "ok" };
    },
  };
  return {
    async resolve(address) { return { status: "ok", chainId: 196, container: SITE.containerAddress, paid: true, name: address }; },
    async openSite() { return handle; },
  };
}

async function scanAndRate(entries, { db = memoryDb(SITE), projectRoot } = {}) {
  const root = projectRoot ?? await mkdtemp(path.join(os.tmpdir(), "tapeverdict-s4-"));
  try {
    const phase3 = await processSiteFiles({ siteRecord: SITE, kernel: byteKernel(entries), prisma: db, projectRoot: root, maxTextFileBytes: 2 * 1024 * 1024 });
    const { inventoryFromPhase3Result } = await import("../lib/phase4-site-rating.js");
    const siteRecord = await db.site.findUnique({ where: { id: SITE.id }, include: { files: true } });
    const { report } = await rateSite({ siteRecord, prisma: db, projectRoot: root, inventory: inventoryFromPhase3Result(phase3) });
    return { phase3, report, db, root };
  } finally {
    if (!projectRoot) await rm(root, { recursive: true, force: true });
  }
}

const CLEAN_INDEX = `<!doctype html><title>t</title>${manifestFor("code/app.0123456789ab.js.gz.bin")}`;

test("S4 end to end: a fully inspected compressed application rates GREEN; the same with a RED in decoded code rates RED (paired)", async () => {
  const clean = await scanAndRate([{ path: "index.html", content: CLEAN_INDEX }, { path: "code/app.0123456789ab.js.gz.bin", content: gz(SAFE_JS), type: OCTET }]);
  const file = clean.db.state.files.find((row) => row.path === "code/app.0123456789ab.js.gz.bin");
  assert.equal(file.downloadStatus, FILE_DOWNLOAD_STATUS.INSPECTED_DECOMPRESSED);
  assert.equal(clean.db.state.derivedContents.length, 1);
  const row = clean.db.state.derivedContents[0];
  assert.equal(row.fileId, file.id);
  assert.equal(row.fileFingerprint, file.fingerprint, "anchored to the original on-chain fingerprint");
  assert.equal(row.derivedSha256, sha(SAFE_JS), "the derived digest is of the decoded bytes");
  assert.notEqual(row.derivedSha256, row.fileFingerprint);
  assert.equal(clean.db.state.derivedCheckRuns.length, 9);
  assert.equal(clean.report.automaticColour, "GREEN", JSON.stringify(clean.report.inspection.incompleteReasons));
  assert.equal(clean.report.facts.graph.derivedInspection.completeFiles, 1);

  const red = await scanAndRate([{ path: "index.html", content: CLEAN_INDEX }, { path: "code/app.0123456789ab.js.gz.bin", content: gz(FIXTURES.R3[1]), type: OCTET }]);
  const sign = red.db.state.signs.find((entry) => entry.checkId === "R3");
  const redFile = red.db.state.files.find((entry) => entry.path === "code/app.0123456789ab.js.gz.bin");
  assert.equal(sign.fileId, redFile.id, "the sign maps to the original inventory file");
  assert.equal(sign.contentSha256, redFile.fingerprint, "it carries the original on-chain fingerprint");
  assert.equal(sign.derivedContentId, red.db.state.derivedContents[0].id, "the derived identity comes from the linked unit");
  assert.match(sign.shortEvidence, /^code\/app\.0123456789ab\.js:1:\d+ /, "evidence names the logical path and location");
  assert.equal(red.report.automaticColour, "RED");
});

test("S4 end to end: rescanning is idempotent; ordinary signs keep their meaning", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-s4-rerun-"));
  try {
    const db = memoryDb(SITE);
    const entries = [{ path: "index.html", content: CLEAN_INDEX }, { path: "code/app.0123456789ab.js.gz.bin", content: gz(FIXTURES.R3[1]), type: OCTET }, { path: "y.js", content: FIXTURES.Y4[1], type: "text/javascript" }];
    await scanAndRate(entries, { db, projectRoot });
    const first = db.state.signs.map((sign) => [sign.checkId, sign.derivedContentId === null]).sort();
    await scanAndRate(entries, { db, projectRoot });
    assert.deepEqual(db.state.signs.map((sign) => [sign.checkId, sign.derivedContentId === null]).sort(), first, "no duplicate signs");
    assert.equal(db.state.derivedContents.length, 1);
    assert.equal(db.state.derivedCheckRuns.length, 9);
    const ordinary = db.state.signs.find((sign) => sign.checkId === "Y4");
    assert.equal(ordinary.derivedContentId, null, "an ordinary sign stays ordinary");
    assert.equal(ordinary.fileId, db.state.files.find((file) => file.path === "y.js").id);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("S4 end to end: when derived results cannot be stored, no inspected claim is made", async () => {
  const db = memoryDb(SITE);
  delete db.derivedContent;
  const result = await scanAndRate([{ path: "index.html", content: CLEAN_INDEX }, { path: "code/app.0123456789ab.js.gz.bin", content: gz(SAFE_JS), type: OCTET }], { db });
  const file = db.state.files.find((row) => row.path === "code/app.0123456789ab.js.gz.bin");
  assert.notEqual(file.downloadStatus, FILE_DOWNLOAD_STATUS.INSPECTED_DECOMPRESSED);
  assert.equal(file.provenance.node.status, file.downloadStatus, "the record matches the status actually stored");
  assert.equal(result.report.automaticColour, "GREY");
  assert.equal(result.phase3.stats.derivedPersistenceUnavailable, 1);
});

test("S4 end to end: a TapePack volume yields one stored unit per application entry with separate signs", async () => {
  const volume = gz(tpk([["a.js", FIXTURES.R3[1]], ["b.js", FIXTURES.Y4[1]], ["c.js", SAFE_JS]]));
  const result = await scanAndRate([{ path: "index.html", content: `<!doctype html>${manifestFor("g0.tpk")}` }, { path: "g0.tpk", content: volume, type: OCTET }]);
  const rows = result.db.state.derivedContents;
  assert.deepEqual(rows.map((row) => row.logicalPath).sort(), ["g0.tpk#a.js", "g0.tpk#b.js", "g0.tpk#c.js"]);
  assert.ok(rows.every((row) => row.verificationBasis === "parent-container" && row.fileId === rows[0].fileId));
  const signsByUnit = Object.fromEntries(rows.map((row) => [row.logicalPath, result.db.state.signs.filter((sign) => sign.derivedContentId === row.id).map((sign) => sign.checkId)]));
  assert.deepEqual(signsByUnit, { "g0.tpk#a.js": ["R3"], "g0.tpk#b.js": ["Y4"], "g0.tpk#c.js": [] });
  assert.equal(result.report.automaticColour, "RED");
});

// ================================================================ migration

test("S4 migration: additive tables and one nullable Sign column; the S3 migration is untouched", async () => {
  const directory = path.join(ROOT, "prisma", "migrations");
  const names = (await readdir(directory)).filter((name) => /^\d{14}_/.test(name)).sort();
  assert.equal(names.at(-1), "20261130120000_phase9_derived_content");
  const sql = (await readFile(path.join(directory, names.at(-1), "migration.sql"), "utf8")).replace(/--[^\n]*/g, "");
  assert.doesNotMatch(sql, /\bDROP\b|\bUPDATE\s+"|DELETE\s+FROM|\bRENAME\b|ALTER\s+COLUMN/i);
  assert.match(sql, /ALTER TABLE "Sign" ADD COLUMN\s+"derivedContentId" INTEGER;/);
  assert.match(sql, /CREATE TABLE "DerivedContent"/);
  assert.match(sql, /CREATE TABLE "DerivedCheckRun"/);
  assert.match(sql, /CREATE UNIQUE INDEX "DerivedContent_fileId_fileFingerprint_logicalPath_format_de_key"/);
  assert.match(sql, /CREATE UNIQUE INDEX "DerivedCheckRun_derivedContentId_checkId_rulesetVersion_key"/);
  const s3 = await readFile(path.join(directory, "20261129150000_phase9_file_provenance", "migration.sql"), "utf8");
  assert.match(s3, /ALTER TABLE "File" ADD COLUMN\s+"provenance" JSONB;/);
});
