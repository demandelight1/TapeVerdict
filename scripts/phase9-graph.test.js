// Phase 9, stage S3 (R-13a): payload graph, provenance and migration tests.
// All inputs are synthetic and in memory (or in a temporary directory). No
// database, network, site retrieval or detector run on decoded content.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from "node:zlib";
import { CANDIDATE_OUTCOMES, classifyFile, FILE_DOWNLOAD_STATUS, GRAPH_DEPENDENT_FACT_STATUSES } from "../lib/phase3-files.js";
import { buildPayloadGraph, GRAPH_REASON, GRAPH_STATUS } from "../lib/phase3-graph.js";
import { buildProvenanceRecord, parseProvenance, PROVENANCE_LIMITS, PROVENANCE_TRUNCATED, PROVENANCE_VERSION, provenanceMatchesFile } from "../lib/phase3-provenance.js";
import { extractReferences, familyKey, innerExtension, isPayloadShaped, resolveReference } from "../lib/phase3-references.js";
import { processSiteFiles } from "../lib/phase3-reader.js";
import { DECODE_LIMITS } from "../lib/phase3-decode.js";
import {
  assessPayloadGraph,
  buildSiteReport,
  calculateSiteRating,
  CHECK_RUN_STATUS,
  graphFromPhase3Result,
  inspectSite,
  inventoryFromPhase3Result,
  isSafelyUnchanged,
  REPORT_FACTS_VERSION,
  REQUIRED_CHECK_IDS,
} from "../lib/phase4-site-rating.js";
import { CONTENT_OUTCOME_STATUSES } from "../lib/phase5-scan.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const encoder = new TextEncoder();
const toBytes = (value) => (typeof value === "string" ? encoder.encode(value) : value);
const sha = (value) => `0x${createHash("sha256").update(toBytes(value)).digest("hex")}`;
const gz = (text) => new Uint8Array(gzipSync(Buffer.from(toBytes(text))));
const zl = (text) => new Uint8Array(deflateSync(Buffer.from(toBytes(text))));
const rawDeflate = (text) => new Uint8Array(deflateRawSync(Buffer.from(toBytes(text))));
const br = (text) => new Uint8Array(brotliCompressSync(Buffer.from(toBytes(text))));
const OCTET = "application/octet-stream";
const MACHINERY = '<script>const s=new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"));</script>';
const JS = "export const run = () => document.title;";

/** A raw TPK1 container: big-endian header and table, then the data area. */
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

/**
 * A synthetic site after Phase 3 passes 1-2. Text files (html/js/json/css)
 * are verified roots; everything else gets the given (Priority 1) status.
 */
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
    payload(filePath, bytes, { type = OCTET, status = "SKIPPED_COMPRESSED", fingerprint } = {}) {
      files.push({ path: filePath, type, fingerprint: fingerprint === undefined ? sha(bytes) : fingerprint, size: bytes.length, status, classification: classifyFile(filePath, type) });
      store.set(filePath, bytes);
      return api;
    },
    media(filePath, type = "image/png") {
      files.push({ path: filePath, type, fingerprint: sha(filePath), size: 10, status: "SKIPPED_BINARY", classification: classifyFile(filePath, type) });
      return api;
    },
    other(filePath, status, type = "") {
      files.push({ path: filePath, type, fingerprint: null, size: null, status, classification: classifyFile(filePath, type).kind === "candidate" ? classifyFile(filePath, type) : { kind: "unknown", reason: "METADATA_FAILED" } });
      return api;
    },
    async graph(options = {}) {
      const result = await buildPayloadGraph({
        files, texts, graphRun: "test", loadVerifiedBytes: async (file) => (options.tamper?.[file.path] ?? store.get(file.path)) ?? null, ...options,
      });
      result.byPath = Object.fromEntries(result.updates.map((update) => [update.path, update]));
      return result;
    },
  };
  return api;
}
const codes = (result) => result.reasons.map((entry) => entry.code);

// ================================================================ references and resolution

test("S3 references: payload shapes, inner extensions and family keys follow the observed naming", () => {
  assert.equal(isPayloadShaped("code/app.350552768bc9af1704fc.js.gz.bin"), true);
  assert.equal(isPayloadShaped("g0.tpk"), true);
  assert.equal(isPayloadShaped("logo.png"), false);
  assert.equal(innerExtension("code/app.350552768bc9af1704fc.js.gz.bin"), ".js");
  assert.equal(innerExtension("data/export.csv.gz"), ".csv");
  assert.equal(familyKey("code/app.350552768bc9af1704fc.js.gz.bin"), "code/*.<hash>.js.gz.bin");
  assert.equal(familyKey("code/other.0123456789ab.js.gz.bin"), "code/*.<hash>.js.gz.bin");
  assert.equal(familyKey("styles/s.0123456789ab.css.gz.bin"), "styles/*.<hash>.css.gz.bin");
  assert.notEqual(familyKey("code/app.js.gz"), familyKey("code/app.0123456789ab.js.gz"), "a hash-less name is a different shape");
  assert.equal(familyKey("index.html"), null);
});

test("S3 references: resolution stays inside the site, normalises aliases and rejects unsafe forms", () => {
  assert.deepEqual(resolveReference("./code/a.js.gz", "index.html"), { ok: true, path: "code/a.js.gz" });
  assert.deepEqual(resolveReference("/code/a.js.gz", "pages/x.html"), { ok: true, path: "code/a.js.gz" });
  assert.deepEqual(resolveReference("../code/a.js.gz?v=1#x", "pages/x.html"), { ok: true, path: "code/a.js.gz" });
  assert.deepEqual(resolveReference("code/a%2Ejs.gz", "index.html"), { ok: true, path: "code/a.js.gz" });
  assert.equal(resolveReference("../../etc/x.gz", "index.html").why, "traversal");
  assert.equal(resolveReference("https://cdn.example/app.js.gz", "index.html").why, "foreign-origin");
  assert.equal(resolveReference("//cdn.example/app.js.gz", "index.html").why, "foreign-origin");
  assert.equal(resolveReference("data:application/gzip;base64,AAAA", "index.html").why, "scheme");
  assert.equal(resolveReference("code\\a.js.gz", "index.html").why, "backslash");
  assert.equal(resolveReference("a\u0000.gz", "index.html").why, "control-character");
  assert.equal(resolveReference("%E0%A4%A.gz", "index.html").why, "malformed");
  // Found in real verified site code: a string with an unpaired surrogate is
  // one malformed reference, not an error that stops the whole graph.
  assert.equal(resolveReference("a\uD800b.gz", "index.html").why, "malformed");
  assert.equal(resolveReference("%ED%A0%80.gz", "index.html").why, "malformed");
});

test("S3 references: a verified root containing an unpaired-surrogate string does not break the graph", async () => {
  const g = await site().root("app.js", 'const odd = "x\\uD800y.gz"; const ok = 1;', "text/javascript").graph();
  assert.equal(g.status, GRAPH_STATUS.COMPLETE);
});

test("S3 references: JSON keys, inline JSON, literals, template heads and CSS urls carry their evidence", () => {
  const html = `<script type="application/json" id="rel">{"format":1,"app":{"path":"code/a.js.gz.bin","gzip":true,"sha256":"${"ab".repeat(32)}"}}</script><script>fetch(\`code/\${id}.js.gz.bin\`); x="b.gz"</script>`;
  const extracted = extractReferences(html, "html");
  const inline = extracted.references.find((entry) => entry.ref === "code/a.js.gz.bin");
  assert.equal(inline.via.kind, "inline-json");
  assert.equal(inline.via.key, "#rel.app.path");
  assert.equal(inline.role, "app");
  assert.equal(inline.hints.encoding, "gzip");
  assert.equal(inline.hints.sha256, `0x${"ab".repeat(32)}`);
  assert.ok(extracted.references.some((entry) => entry.ref === "b.gz" && entry.via.kind === "html-literal" && Number.isInteger(entry.via.offset)));
  assert.deepEqual(extracted.markers.map((marker) => [marker.head, marker.sink]), [["code/", "fetch("]]);
  const css = extractReferences('a{background:url("../img/a.png")} @import "theme.css";', "css");
  assert.deepEqual(css.references.map((entry) => [entry.ref, entry.via.kind]), [["../img/a.png", "css-url"], ["theme.css", "css-import"]]);
});

// ================================================================ graph structure

test("S3 graph: a single verified parent, its fingerprint and the shortest root path are preserved", async () => {
  const manifest = JSON.stringify({ modules: { main: { path: "code/main.0123456789ab.js.gz.bin" } } });
  const g = await site().root("manifest.json", manifest).payload("code/main.0123456789ab.js.gz.bin", gz(JS)).graph();
  const child = g.byPath["code/main.0123456789ab.js.gz.bin"];
  assert.equal(g.status, GRAPH_STATUS.COMPLETE);
  assert.equal(child.status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_APP, "reached application code is incomplete until S4 inspects it");
  assert.equal(child.provenance.parentCount, 1);
  assert.deepEqual(child.provenance.parents[0], {
    path: "manifest.json", innerPath: null, fingerprint: sha(manifest), verification: "on-chain-fingerprint", edge: "manifest",
    via: { kind: "json-key", key: "modules.main.path", offset: null }, occurrences: 1, depth: 0,
  });
  assert.deepEqual(child.provenance.rootPaths, [["manifest.json", "code/main.0123456789ab.js.gz.bin"]]);
  assert.equal(child.provenance.node.role, "module");
  assert.equal(child.provenance.node.inspection, "not-inspected");
  assert.equal(child.provenance.verification.basis, "on-chain-fingerprint");
  assert.equal(child.provenance.node.encoding.name, "gzip");
  assert.ok(g.byPath["manifest.json"], "a root with edges keeps a record of its children");
  assert.equal(g.byPath["manifest.json"].provenance.children.resolved, 1);
});

test("S3 graph: several verified roots reaching one child give one node with every parent and root path", async () => {
  const s = site()
    .root("index.html", `<script type="application/json" id="r">{"app":{"path":"code/a.js.gz"}}</script>${MACHINERY}`)
    .root("boot.js", 'import("./code/a.js.gz")', "text/javascript")
    .root("other.json", '{"entry":"/code/a.js.gz"}')
    .payload("code/a.js.gz", gz(JS));
  const g = await s.graph();
  const node = g.byPath["code/a.js.gz"];
  assert.equal(g.summary.inventoryNodes, 1);
  assert.equal(node.provenance.parentCount, 3);
  assert.deepEqual(node.provenance.parents.map((parent) => parent.path).sort(), ["boot.js", "index.html", "other.json"]);
  assert.equal(node.provenance.rootPathCount, 3);
  assert.ok(node.provenance.rootPaths.some((entry) => entry[0] === "index.html#r"), "inline manifests are labelled by their element id");
});

test("S3 graph: direct and nested compressed manifests are followed breadth-first to depth 3", async () => {
  const leaf = "code/leaf.js.gz";
  const sub = JSON.stringify({ modules: [leaf] });
  const top = JSON.stringify({ manifests: ["release/sub.json.gz"], app: "code/app.js.gz" });
  const s = site()
    .root("index.html", `<script type="application/json" id="r">{"release":"release/top.json.gz"}</script>`)
    .payload("release/top.json.gz", gz(top))
    .payload("release/sub.json.gz", gz(sub))
    .payload("code/app.js.gz", gz(JS))
    .payload(leaf, gz(JS));
  const g = await s.graph();
  assert.equal(g.status, GRAPH_STATUS.COMPLETE);
  assert.equal(g.byPath["release/top.json.gz"].provenance.node.depth, 1);
  assert.equal(g.byPath["release/sub.json.gz"].provenance.node.depth, 2);
  assert.equal(g.byPath[leaf].provenance.node.depth, 3);
  assert.deepEqual(g.byPath[leaf].provenance.rootPaths, [["index.html#r", "release/top.json.gz", "release/sub.json.gz", leaf]]);
  assert.equal(g.byPath["release/top.json.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_APP, "a manifest of further payloads is application content");
});

test("S3 graph: a depth-4 chain stops at the depth ceiling and the graph is PARTIAL", async () => {
  const s = site().root("index.html", '<script type="application/json">{"m":"m1.json.gz"}</script>')
    .payload("m1.json.gz", gz('{"m":"m2.json.gz"}'))
    .payload("m2.json.gz", gz('{"m":"m3.json.gz"}'))
    .payload("m3.json.gz", gz('{"m":"m4.json.gz"}'))
    .payload("m4.json.gz", gz('{"x":1}'));
  const g = await s.graph();
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
  assert.equal(g.byPath["m4.json.gz"].status, FILE_DOWNLOAD_STATUS.GRAPH_LIMIT_REACHED);
  assert.equal(g.byPath["m4.json.gz"].provenance.node.outcome, "limit:LIMIT:depth");
  assert.ok(g.reasons.some((entry) => entry.code === GRAPH_REASON.LIMIT && entry.detail === "LIMIT:depth"));
});

test("S3 graph: a cycle is processed once, both relationships are kept and the graph completes", async () => {
  const s = site().root("index.html", '<script type="application/json">{"m":"a.json.gz"}</script>')
    .payload("a.json.gz", gz('{"next":"b.json.gz"}'))
    .payload("b.json.gz", gz('{"back":"a.json.gz"}'));
  const g = await s.graph();
  assert.equal(g.status, GRAPH_STATUS.COMPLETE);
  assert.equal(g.summary.nodes, 2, "each node admitted once");
  assert.deepEqual(g.byPath["a.json.gz"].provenance.parents.map((parent) => parent.path), ["index.html", "b.json.gz"]);
  assert.equal(g.byPath["a.json.gz"].provenance.rootPathCount, 1, "root paths follow only the shortest-path edges");
});

test("S3 graph: aliases of one path are one node with one parent relationship and an occurrence count", async () => {
  const g = await site().root("index.html", `<script type="application/json">{"a":"./x.js.gz","b":"/x.js.gz","c":"x.js.gz","d":"x%2Ejs.gz"}</script>`)
    .payload("x.js.gz", gz(JS)).graph();
  const node = g.byPath["x.js.gz"];
  assert.equal(node.provenance.parentCount, 1);
  assert.equal(node.provenance.parents[0].occurrences, 4);
  assert.equal(g.summary.inventoryNodes, 1);
});

test("S3 graph: identical payloads at two paths are decoded once, each keeps its own provenance", async () => {
  const bytes = gz(JS.repeat(50));
  const g = await site().root("index.html", '<script type="application/json">{"a":"a.js.gz","b":"b.js.gz"}</script>')
    .payload("a.js.gz", bytes).payload("b.js.gz", bytes).graph();
  assert.equal(g.summary.decodedBytes, JS.length * 50, "the site byte budget was charged for one decode");
  assert.match(g.byPath["b.js.gz"].provenance.node.encoding.result, /duplicate/);
  assert.equal(g.byPath["a.js.gz"].status, g.byPath["b.js.gz"].status);
  assert.equal(g.byPath["b.js.gz"].provenance.parents[0].via.key, "#inline.b");
});

// ================================================================ formats

test("S3 formats: gzip, zlib, hinted raw deflate and Brotli are decoded through the S2 decoders", async () => {
  const manifest = JSON.stringify({
    a: { path: "a.js.gz" }, b: { path: "b.zz" }, c: { path: "c.bin", encoding: "deflate" }, d: { path: "d.bin", encoding: "br" }, e: { path: "e.br" },
  });
  const s = site().root("m.json", manifest)
    .payload("a.js.gz", gz(JS))
    .payload("b.zz", zl(JS), { type: "application/zlib" })
    .payload("c.bin", rawDeflate(JS), { status: "SKIPPED_AMBIGUOUS" })
    .payload("d.bin", br(JS), { status: "SKIPPED_AMBIGUOUS" })
    .payload("e.br", br(JS), { type: "application/x-brotli", status: "SKIPPED_AMBIGUOUS" });
  const g = await s.graph();
  assert.equal(g.status, GRAPH_STATUS.COMPLETE, JSON.stringify(g.reasons));
  assert.deepEqual(["a.js.gz", "b.zz", "c.bin", "d.bin", "e.br"].map((name) => g.byPath[name].provenance.node.encoding.name), ["gzip", "zlib", "deflate-raw", "brotli", "brotli"]);
  // d.bin and e.br hold identical bytes: the second is a decoded duplicate.
  for (const name of ["a.js.gz", "b.zz", "c.bin", "d.bin", "e.br"]) assert.match(g.byPath[name].provenance.node.encoding.result, /^decoded/, name);
  // No downgrade: Priority 1 incomplete statuses stay incomplete.
  assert.equal(g.byPath["c.bin"].status, "SKIPPED_AMBIGUOUS");
});

test("S3 formats: an unhinted raw-deflate or Brotli payload is never guessed", async () => {
  const g = await site().root("index.html", "<p>x</p>").payload("blob.bin", rawDeflate(JS), { status: "SKIPPED_AMBIGUOUS" }).graph();
  assert.equal(g.byPath["blob.bin"].provenance.node.encoding, null);
  assert.equal(g.byPath["blob.bin"].status, "SKIPPED_AMBIGUOUS");
});

test("S3 formats: a TapePack volume's entry table becomes embedded nodes with their offsets and verification basis", async () => {
  const volume = gz(tpk([[".tpk-boot.js", "import('./app.js')"], ["app.js", JS], ["data/levels.json", '{"n":1}'], [".tpk-index.json", "{}"]]));
  const g = await site()
    .root("index.html", `${MACHINERY}<script>var G=[["g0.tpk",1]]</script>`)
    .payload("g0.tpk", volume, { status: "SKIPPED_COMPRESSED_USED" }).graph();
  const record = g.byPath["g0.tpk"].provenance;
  assert.equal(record.node.role, "container");
  assert.equal(record.embeddedCount, 4);
  const entries = Object.fromEntries(record.embedded.map((entry) => [entry.innerPath, entry]));
  assert.equal(entries[".tpk-boot.js"].role, "boot-script");
  assert.equal(entries["app.js"].class, "application");
  assert.equal(entries["app.js"].status, "not-inspected");
  assert.equal(entries["data/levels.json"].class, "data");
  assert.equal(entries[".tpk-index.json"].role, "index");
  assert.ok(record.embedded.every((entry) => entry.verification === "parent-container"));
  assert.equal(entries["app.js"].offset, "import('./app.js')".length, "byte range from the S2 parser");
  assert.deepEqual(entries["app.js"].parents.map((parent) => parent.innerPath), [".tpk-boot.js"], "the boot script's reference to app.js is kept as a parent");
  assert.equal(g.byPath["g0.tpk"].status, "SKIPPED_COMPRESSED_USED", "Priority 1 incomplete status is kept");
  assert.equal(g.summary.nodes, 5, "outer volume once plus four unique entries");
});

test("S3 formats: an unsupported relevant encoding is incomplete; an unrelated one stays a visible fact", async () => {
  const zstd = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3, 4]);
  const g = await site().root("m.json", '{"app":"app.js.zst"}')
    .payload("app.js.zst", zstd).payload("archive/old.dat.zst", zstd).graph();
  assert.equal(g.byPath["app.js.zst"].status, FILE_DOWNLOAD_STATUS.DECODER_UNSUPPORTED);
  assert.equal(g.byPath["archive/old.dat.zst"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED);
  assert.equal(g.byPath["archive/old.dat.zst"].provenance.node.outcome, "unsupported-unrelated");
  assert.deepEqual(codes(g), [GRAPH_REASON.DECODER_UNSUPPORTED]);
});

test("S3 formats: a manifest with no declared base and two real candidates is genuinely ambiguous (incomplete)", async () => {
  // JSON manifest data states no base: its own directory and the site root
  // are both possible, and both name a real file.
  const g = await site().root("pages/m.json", '{"m":"code/a.js.gz"}')
    .payload("code/a.js.gz", gz(JS)).payload("pages/code/a.js.gz", gz(`${JS} `)).graph();
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
  assert.ok(codes(g).includes(GRAPH_REASON.CHILD_AMBIGUOUS));
  // With only one real candidate the same reference is not ambiguous.
  const single = await site().root("pages/m.json", '{"m":"code/a.js.gz"}').payload("code/a.js.gz", gz(JS)).graph();
  assert.equal(single.status, GRAPH_STATUS.COMPLETE);
  assert.equal(single.byPath["code/a.js.gz"].provenance.node.reached, true);
});

test("S3 formats: CSS url() references are asset references against the stylesheet, never application edges", async () => {
  const g = await site().root("index.html", MACHINERY).root("styles/site.css", "body{background:url(../img/bg.svg.gz)}")
    .payload("img/bg.svg.gz", gz("<svg xmlns='http://www.w3.org/2000/svg'></svg>")).graph();
  const parent = g.byPath["img/bg.svg.gz"].provenance.parents[0];
  assert.equal(parent.via.kind, "css-url");
  assert.equal(parent.path, "styles/site.css", "resolved against the stylesheet");
  assert.equal(parent.edge, "possible-reference");
  assert.equal(g.byPath["img/bg.svg.gz"].provenance.node.reached, false);
});

test("S3 loading evidence: a bare filename string is only a possible reference, even with decoding machinery", async () => {
  const without = await site().root("index.html", '<a href="app.js.gz">download</a>').payload("app.js.gz", gz(JS)).graph();
  assert.equal(without.byPath["app.js.gz"].provenance.node.reached, false);
  assert.equal(without.byPath["app.js.gz"].status, FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED, "its own decoded content is code");
  for (const html of [`<a href="app.js.gz">x</a>${MACHINERY}`, `<script>const name = "app.js.gz";</script>${MACHINERY}`]) {
    const g = await site().root("index.html", html).payload("app.js.gz", gz(JS)).graph();
    assert.equal(g.byPath["app.js.gz"].provenance.node.reached, false, html);
    assert.equal(g.byPath["app.js.gz"].provenance.parents[0].edge, "possible-reference", html);
  }
});

test("S3 loading evidence: imports, script and module references, workers and service workers are application loads", async () => {
  const cases = [
    ["index.html", '<script type="module" src="a.js.gz"></script>', "script-src"],
    ["index.html", '<link rel="modulepreload" href="a.js.gz">', "modulepreload"],
    ["index.html", '<link href="a.js.gz" as="worker" rel="preload">', "preload-worker"],
    ["main.js", 'import x from "./a.js.gz";', "static-import"],
    ["main.js", 'import "./a.js.gz";', "static-import"],
    ["main.js", 'export * from "./a.js.gz";', "static-import"],
    ["main.js", 'const m = await import("./a.js.gz");', "dynamic-import"],
    ["main.js", 'new Worker("a.js.gz");', "worker"],
    ["main.js", 'new SharedWorker(new URL("./a.js.gz", import.meta.url));', "worker"],
    ["main.js", 'importScripts("x.js", "a.js.gz");', "importScripts"],
    ["main.js", 'navigator.serviceWorker.register("a.js.gz");', "service-worker"],
  ];
  for (const [rootPath, text, loader] of cases) {
    const g = await site().root(rootPath, text, rootPath.endsWith(".js") ? "text/javascript" : "").payload("a.js.gz", gz(JS)).graph();
    const node = g.byPath["a.js.gz"];
    assert.equal(node.provenance.node.reached, true, text);
    assert.equal(node.provenance.parents[0].edge, "direct", text);
    assert.equal(node.provenance.parents[0].via.key, loader, text);
  }
});

test("S3 loading evidence: a fetch is an application reference only with a consumption pathway in the same verified file", async () => {
  const consumed = await site().root("main.js", 'fetch("a.js.gz").then((r) => r.body.pipeThrough(new DecompressionStream("gzip")));', "text/javascript").payload("a.js.gz", gz(JS)).graph();
  assert.equal(consumed.byPath["a.js.gz"].provenance.node.reached, true);
  assert.equal(consumed.byPath["a.js.gz"].provenance.parents[0].via.key, "fetch");
  const blob = await site().root("main.js", 'fetch("a.js.gz").then((r) => r.blob()).then((b) => import(URL.createObjectURL(b)));', "text/javascript").payload("a.js.gz", gz(JS)).graph();
  assert.equal(blob.byPath["a.js.gz"].provenance.node.reached, true, "code built from fetched bytes");
  const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const instantiated = await site().root("main.js", 'WebAssembly.instantiateStreaming(fetch("engine.wasm"));', "text/javascript").payload("engine.wasm", wasm, { status: "SKIPPED_EXECUTABLE" }).graph();
  assert.equal(instantiated.byPath["engine.wasm"].status, FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE_USED);
  // A plain fetch with no way to consume the payload kind in that file is only possible.
  const plain = await site().root("main.js", 'fetch("a.js.gz").then((r) => r.text()).then(console.log);', "text/javascript").root("other.js", 'new DecompressionStream("gzip");', "text/javascript").payload("a.js.gz", gz(JS)).graph();
  assert.equal(plain.byPath["a.js.gz"].provenance.node.reached, false);
  assert.equal(plain.byPath["a.js.gz"].provenance.parents[0].edge, "possible-reference");
});

test("S3 loading evidence: image, media, stylesheet and document references stay asset references", async () => {
  for (const html of ['<img src="a.png.gz">', '<video src="a.png.gz"></video>', '<link rel="stylesheet" href="a.png.gz">', '<iframe src="a.png.gz"></iframe>', '<link rel="preload" as="image" href="a.png.gz">']) {
    const g = await site().root("index.html", `${html}${MACHINERY}`).payload("a.png.gz", gz("png-ish data")).graph();
    assert.equal(g.byPath["a.png.gz"].provenance.node.reached, false, html);
    assert.equal(g.byPath["a.png.gz"].provenance.parents[0].edge, "possible-reference", html);
  }
});

test("S3 loading evidence: a verified TapePack loader's volume table is followed with its page prefix and gzip flag", async () => {
  const loader = 'var G = [["g0.tpk",1],["g1.tpk",0],["inline.tpk",0,"AAAA"]];function parse(u8){var dv=new DataView(u8.buffer);if(dv.getUint32(0)!==0x54504b31)throw new Error("bad magic")}function getVol(u){return fetch(u)}getVol((R?R[1]:"")+g[0]);';
  const g = await site()
    .root("index.html", '<script>var TPK=["index.html","./releases/r1/"]</script><script src="./releases/r1/tpk-loader.js"></script>')
    .root("releases/r1/tpk-loader.js", loader, "text/javascript")
    .payload("releases/r1/g0.tpk", gz(tpk([["app.js", JS]])))
    .payload("releases/r1/g1.tpk", tpk([["data.json", "{}"]]), { status: "SKIPPED_AMBIGUOUS" })
    .payload("g0.tpk", gz(tpk([["other.js", JS]]))).graph();
  const volume = g.byPath["releases/r1/g0.tpk"].provenance;
  assert.equal(volume.node.reached, true);
  assert.deepEqual([volume.parents[0].via.kind, volume.parents[0].via.key, volume.parents[0].path], ["tapepack-volume-table", "G[0]", "releases/r1/tpk-loader.js"]);
  assert.equal(volume.node.encoding.evidence, "gzip signature");
  assert.equal(g.byPath["releases/r1/g1.tpk"].provenance.node.reached, true, "a raw (flag 0) volume is followed too");
  assert.equal(g.byPath["g0.tpk"].provenance.node.reached, false, "the page prefix decides the base: the root g0.tpk is not the loaded volume");
  // A minified loader (renamed table, decimal magic, as observed on a real site) is recognised by shape.
  const minified = await site().root("index.html", '<script src="l.js"></script>')
    .root("l.js", '(function(){"use strict";var l=[["g0.tpk",1],["g2.tpk",3]],q=1;function U(e){var n=new DataView(e.buffer);if(n.getUint32(0)!==1414548273)throw new Error("tpk bad magic")}})();', "text/javascript")
    .payload("g0.tpk", gz(tpk([["a.js", JS]]))).payload("g2.tpk", gz(tpk([["b.js", JS]]))).graph();
  assert.equal(minified.byPath["g0.tpk"].provenance.node.reached, true);
  assert.equal(minified.byPath["g2.tpk"].provenance.node.reached, true, "flag 3 (gzip, deferred) is a gzip volume");
  // A table without the TPK1 magic check is not a recognised loader.
  const notLoader = await site().root("index.html", '<script src="l.js"></script>').root("l.js", 'var G = [["g0.tpk",1]];', "text/javascript").payload("g0.tpk", gz(tpk([["a.js", JS]]))).graph();
  assert.equal(notLoader.byPath["g0.tpk"].provenance.node.reached, false);
});

// ================================================================ refinement C: resolution bases

test("S3 resolution: normal relative URLs use the document; root-relative URLs use the site root", async () => {
  const s = () => site().payload("js/app.js.gz", gz(JS)).payload("pages/js/app.js.gz", gz(`${JS} `));
  const relative = await s().root("pages/index.html", '<script src="js/app.js.gz"></script>').graph();
  assert.equal(codes(relative).includes(GRAPH_REASON.CHILD_AMBIGUOUS), false, "a document has one base: not ambiguous");
  assert.equal(relative.byPath["pages/js/app.js.gz"].provenance.node.reached, true);
  assert.equal(relative.byPath["js/app.js.gz"].provenance.node.reached, false);
  const rooted = await s().root("pages/index.html", '<script src="/js/app.js.gz"></script>').graph();
  assert.equal(rooted.byPath["js/app.js.gz"].provenance.node.reached, true);
  assert.equal(rooted.byPath["pages/js/app.js.gz"].provenance.node.reached, false);
  const inline = await s().root("pages/index.html", '<script type="application/json">{"app":"js/app.js.gz"}</script>').graph();
  assert.equal(codes(inline).includes(GRAPH_REASON.CHILD_AMBIGUOUS), false, "inline JSON resolves against its document");
  assert.equal(inline.byPath["pages/js/app.js.gz"].provenance.node.reached, true);
  const based = await s().root("index.html", '<base href="pages/"><script src="js/app.js.gz"></script>').graph();
  assert.equal(based.byPath["pages/js/app.js.gz"].provenance.node.reached, true, "<base href> is honoured");
});

test("S3 resolution: module specifiers use the module; document-relative calls use the loading document", async () => {
  const s = () => site()
    .root("index.html", '<script type="module" src="lib/main.js"></script>')
    .payload("lib/x.js.gz", gz(JS)).payload("x.js.gz", gz(`${JS} `));
  const moduleRelative = await s().root("lib/main.js", 'await import("./x.js.gz");', "text/javascript").graph();
  assert.equal(moduleRelative.byPath["lib/x.js.gz"].provenance.node.reached, true);
  assert.equal(moduleRelative.byPath["x.js.gz"].provenance.node.reached, false);
  const metaUrl = await s().root("lib/main.js", 'new Worker(new URL("x.js.gz", import.meta.url));', "text/javascript").graph();
  assert.equal(metaUrl.byPath["lib/x.js.gz"].provenance.node.reached, true);
  const documentRelative = await s().root("lib/main.js", 'new Worker("x.js.gz");', "text/javascript").graph();
  assert.equal(documentRelative.byPath["x.js.gz"].provenance.node.reached, true, "a classic worker URL resolves against index.html");
  assert.equal(documentRelative.byPath["lib/x.js.gz"].provenance.node.reached, false);
  assert.equal(codes(documentRelative).includes(GRAPH_REASON.CHILD_AMBIGUOUS), false);
});

test("S3 resolution: an explicit manifest base takes precedence", async () => {
  const s = () => site().payload("assets/a.js.gz", gz(JS)).payload("pages/a.js.gz", gz(`${JS} `)).payload("pages/lib/a.js.gz", gz(`${JS}  `)).payload("a.js.gz", gz(`${JS}   `));
  const rooted = await s().root("pages/m.json", '{"base":"/assets/","app":"a.js.gz"}').graph();
  assert.equal(codes(rooted).includes(GRAPH_REASON.CHILD_AMBIGUOUS), false);
  assert.equal(rooted.byPath["assets/a.js.gz"].provenance.node.reached, true);
  assert.equal(rooted.byPath["pages/a.js.gz"].provenance.node.reached, false);
  const relative = await s().root("pages/m.json", '{"publicPath":"lib/","app":"a.js.gz"}').graph();
  assert.equal(relative.byPath["pages/lib/a.js.gz"].provenance.node.reached, true, "a relative base is relative to the manifest");
  const none = await s().root("pages/m.json", '{"app":"a.js.gz"}').graph();
  assert.ok(codes(none).includes(GRAPH_REASON.CHILD_AMBIGUOUS), "without a base both readings remain and both files exist");
});

test("S3 resolution: TapePack entry references use the TapePack namespace", async () => {
  const volume = gz(tpk([["js/boot.js", "import('./util.js')"], ["js/util.js", JS], ["util.js", JS]]));
  const g = await site().root("m.json", '{"v":"g.tpk"}').payload("g.tpk", volume).graph();
  const entries = Object.fromEntries(g.byPath["g.tpk"].provenance.embedded.map((entry) => [entry.innerPath, entry]));
  assert.deepEqual(entries["js/util.js"].parents.map((parent) => parent.innerPath), ["js/boot.js"]);
  assert.equal(entries["util.js"].parents.length, 0);
});

// ================================================================ refinement A: relevance of malformed payloads

test("S3 relevance: a demonstrably unrelated malformed payload stays a visible fact; relevance makes it incomplete (paired)", async () => {
  const broken = gz("x").slice(0, 8); // truncated gzip
  // False-GREY prevention: no reference, no family, no dynamic prefix, not
  // named as code, and no verified code on the site can decode anything.
  const unrelated = await site().root("index.html", "<p>hello</p>").payload("backup/old.dat.gz", broken).graph();
  assert.equal(unrelated.status, GRAPH_STATUS.COMPLETE);
  assert.equal(unrelated.byPath["backup/old.dat.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED, "kept as a visible fact, never passive or obsolete");
  assert.equal(unrelated.byPath["backup/old.dat.gz"].provenance.node.outcome, "decode-failed-unrelated");
  assert.match(unrelated.byPath["backup/old.dat.gz"].provenance.node.encoding.result, /DECOMPRESSION_FAILED/);
  // False-GREEN prevention: each relevance signal makes the same bytes incomplete.
  const relevantCases = [
    ["directory association with a payload the loader consumes", site().root("index.html", `${MACHINERY}<script>fetch("backup/current.dat.gz").then(r=>r.body.pipeThrough(new DecompressionStream("gzip")))</script>`).payload("backup/current.dat.gz", gz("a,b")).payload("backup/old.dat.gz", broken)],
    ["reached by a verified manifest", site().root("m.json", '{"d":"backup/old.dat.gz"}').payload("backup/old.dat.gz", broken)],
    ["named as code", site().root("index.html", "<p/>").payload("backup/old.js.gz", broken)],
    ["dynamic loader prefix", site().root("index.html", `${MACHINERY}<script>fetch(\`backup/\${n}.dat.gz\`)</script>`).payload("backup/old.dat.gz", broken)],
    ["application family member", site().root("m.json", '{"modules":["code/app.0123456789ab.js.gz.bin"]}').payload("code/app.0123456789ab.js.gz.bin", gz(JS)).payload("code/old.abcdef012345.js.gz.bin", broken)],
  ];
  for (const [label, builder] of relevantCases) {
    const g = await builder.graph();
    assert.equal(g.status, GRAPH_STATUS.PARTIAL, label);
    const brokenUpdate = g.updates.find((update) => /old/.test(update.path));
    assert.notEqual(brokenUpdate.status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED, label);
    assert.notEqual(brokenUpdate.status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA, label);
  }
});

test("S3 relevance: a generic decoder alone never makes an unrelated malformed gzip incomplete (paired)", async () => {
  const broken = gz("x").slice(0, 8); // truncated gzip
  // 1. A decoder exists in verified code, but nothing ties it to this payload:
  //    no reference, family, dynamic prefix, consumed sibling location or code name.
  const generic = await site().root("index.html", MACHINERY).root("app.js", 'fetch("api/data").then(r=>r.body.pipeThrough(new DecompressionStream("gzip")))', "text/javascript")
    .payload("backup/old.0123456789ab.dat.gz", broken).graph();
  assert.equal(generic.status, GRAPH_STATUS.COMPLETE);
  assert.equal(generic.byPath["backup/old.0123456789ab.dat.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED, "visible prior status retained");
  assert.equal(generic.byPath["backup/old.0123456789ab.dat.gz"].provenance.node.outcome, "decode-failed-unrelated");
  // 2. The same malformed bytes in an application payload family that the
  //    loader consumes (verified manifest + decoder): incomplete.
  const family = await site()
    .root("index.html", `<script type="application/json" id="release">{"app":{"path":"code/app.0123456789ab.js.gz.bin","gzip":true}}</script>${MACHINERY}`)
    .payload("code/app.0123456789ab.js.gz.bin", gz(JS))
    .payload("code/old.abcdef012345.js.gz.bin", broken).graph();
  assert.equal(family.status, GRAPH_STATUS.PARTIAL);
  assert.equal(family.byPath["code/old.abcdef012345.js.gz.bin"].status, FILE_DOWNLOAD_STATUS.DECOMPRESSION_FAILED);
  assert.equal(family.byPath["code/old.abcdef012345.js.gz.bin"].provenance.node.family.id, "code/*.<hash>.js.gz.bin");
  assert.ok(codes(family).includes(GRAPH_REASON.DECOMPRESSION_FAILED));
});

test("S3 relevance: a malformed orphan TapePack is incomplete only when a loader path ties it to consumed volumes", async () => {
  const unrelated = await site().root("index.html", "<p/>").payload("g0.tpk", gz("TPK1")).graph();
  assert.equal(unrelated.byPath["g0.tpk"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED);
  assert.equal(unrelated.status, GRAPH_STATUS.COMPLETE);
  // A TapePack magic check alone (no volume table naming anything) is not a tie.
  const magicOnly = await site().root("index.html", '<script>if(dv.getUint32(0)!==0x54504b31)throw 1</script>').payload("g0.tpk", gz("TPK1")).graph();
  assert.equal(magicOnly.byPath["g0.tpk"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED);
  // A verified loader whose volume table consumes volumes in the same location: incomplete.
  const loader = 'var G=[["g1.tpk",1]];function p(u8){var dv=new DataView(u8.buffer);if(dv.getUint32(0)!==0x54504b31)throw 1}fetch(G[0][0]);';
  const tied = await site().root("index.html", '<script src="l.js"></script>').root("l.js", loader, "text/javascript")
    .payload("g1.tpk", gz(tpk([["a.js", JS]]))).payload("g0.tpk", gz("TPK1")).graph();
  assert.equal(tied.byPath["g0.tpk"].status, FILE_DOWNLOAD_STATUS.DECOMPRESSION_FAILED);
  assert.ok(codes(tied).includes(GRAPH_REASON.CONTAINER_INVALID));
});

test("S3 relevance: unrelated undecodable content is never labelled passive data or obsolete", async () => {
  const zstd = new Uint8Array([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3, 4]);
  const g = await site().root("index.html", "<p/>").payload("x.dat.zst", zstd).payload("y.dat.gz", gz("x").slice(0, 6)).graph();
  for (const name of ["x.dat.zst", "y.dat.gz"]) {
    assert.equal(g.byPath[name].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED, name);
    assert.equal(g.byPath[name].provenance.node.obsolete, null, name);
    assert.notEqual(g.byPath[name].provenance.node.outcome, "data", name);
  }
});

// ================================================================ integrity and path safety

test("S3 integrity: a missing child named by a verified manifest makes the graph PARTIAL", async () => {
  const g = await site().root("index.html", '<script type="application/json">{"app":"code/missing.js.gz"}</script>').graph();
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
  assert.deepEqual(codes(g), [GRAPH_REASON.CHILD_MISSING]);
  assert.equal(g.byPath["index.html"].provenance.children.unresolved, 1);
  assert.equal(g.byPath["index.html"].provenance.children.unresolvedRefs[0].why, "not-in-inventory");
});

test("S3 integrity: foreign origins are never followed; traversal and malformed payload paths are unsafe", async () => {
  const g = await site().root("m.json", JSON.stringify({ a: "https://cdn.example/app.js.gz", b: "../../etc/x.gz", c: "%E0%A4%A.gz" })).graph();
  assert.deepEqual(codes(g).sort(), [GRAPH_REASON.CHILD_UNSAFE, GRAPH_REASON.CHILD_UNSAFE]);
  assert.deepEqual(g.byPath["m.json"].provenance.children.unresolvedRefs.map((entry) => entry.why).sort(), ["malformed", "traversal"]);
});

test("S3 integrity: a reached child without a fingerprint, or never retrieved and verified, is unresolved", async () => {
  const g = await site().root("m.json", '{"a":"a.js.gz","b":"b.js.gz","c":"c.dat"}')
    .payload("a.js.gz", gz(JS), { status: "MISSING_FINGERPRINT", fingerprint: null })
    .payload("b.js.gz", gz(JS), { status: "FAILED_RETRIEVAL" })
    .other("c.dat", "FAILED_RETRIEVAL").graph();
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
  assert.deepEqual(codes(g).sort(), [GRAPH_REASON.CHILD_UNVERIFIED, GRAPH_REASON.CHILD_UNVERIFIED, GRAPH_REASON.CHILD_UNVERIFIED]);
  assert.equal(g.byPath["a.js.gz"].status, "MISSING_FINGERPRINT", "statuses that are already incomplete are kept");
});

test("S3 integrity: bytes that no longer match the on-chain fingerprint are never decoded", async () => {
  const s = site().root("m.json", '{"a":"a.js.gz"}').payload("a.js.gz", gz(JS));
  let decodedAnything = false;
  const g = await s.graph({ tamper: { "a.js.gz": gz("<script>evil()</script>") }, clock: () => { decodedAnything = true; return Date.now(); } });
  assert.equal(g.byPath["a.js.gz"].provenance.node.outcome, "stored-content-unavailable");
  assert.equal(g.byPath["a.js.gz"].status, FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED);
  assert.equal(decodedAnything, false, "no decode or parse started");
  assert.deepEqual(codes(g), [GRAPH_REASON.STORED_CONTENT_UNAVAILABLE]);
});

test("S3 integrity: a manifest sha256 or rawSha256 that disagrees with the file is a mismatch (incomplete)", async () => {
  const bytes = gz(JS);
  const good = await site().root("m.json", JSON.stringify({ app: { path: "a.js.gz", sha256: sha(bytes).slice(2), rawSha256: sha(JS).slice(2) } })).payload("a.js.gz", bytes).graph();
  assert.equal(good.status, GRAPH_STATUS.COMPLETE);
  const wrong = await site().root("m.json", JSON.stringify({ app: { path: "a.js.gz", sha256: "11".repeat(32) } })).payload("a.js.gz", bytes).graph();
  assert.equal(wrong.byPath["a.js.gz"].status, FILE_DOWNLOAD_STATUS.MANIFEST_HASH_MISMATCH);
  const wrongRaw = await site().root("m.json", JSON.stringify({ app: { path: "a.js.gz", rawSha256: "22".repeat(32) } })).payload("a.js.gz", bytes).graph();
  assert.equal(wrongRaw.byPath["a.js.gz"].status, FILE_DOWNLOAD_STATUS.MANIFEST_HASH_MISMATCH);
  assert.deepEqual(codes(wrongRaw), [GRAPH_REASON.MANIFEST_HASH_MISMATCH]);
});

test("S3 integrity: two inventory records aliasing one canonical path are ambiguous", async () => {
  const g = await site().root("m.json", '{"a":"a.js.gz"}').payload("a.js.gz", gz(JS)).payload("a%2Ejs.gz", gz(JS + ";")).graph();
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
  assert.ok(codes(g).includes(GRAPH_REASON.CHILD_AMBIGUOUS));
});

test("S3 integrity: embedded entries derive integrity from their verified container; a tampered container exposes no entries", async () => {
  const volume = gz(tpk([["app.js", JS]]));
  const s = site().root("index.html", `${MACHINERY}<script>var G="g0.tpk"</script>`).payload("g0.tpk", volume, { status: "SKIPPED_COMPRESSED_USED" });
  const g = await s.graph();
  assert.equal(g.byPath["g0.tpk"].provenance.embedded[0].verification, "parent-container");
  const tampered = await s.graph({ tamper: { "g0.tpk": gz(tpk([["app.js", "evil()"]])) } });
  assert.equal(tampered.byPath["g0.tpk"].provenance.embeddedCount, 0);
  assert.ok(codes(tampered).includes(GRAPH_REASON.STORED_CONTENT_UNAVAILABLE));
});

test("S3 integrity: a malformed TapePack table is a container failure (incomplete)", async () => {
  const g = await site().root("m.json", '{"v":"g0.tpk"}').payload("g0.tpk", gz("TPK1")).graph();
  assert.equal(g.byPath["g0.tpk"].status, FILE_DOWNLOAD_STATUS.DECOMPRESSION_FAILED);
  assert.ok(codes(g).includes(GRAPH_REASON.CONTAINER_INVALID));
});

// ================================================================ families and obsolete releases

test("S3 families: a manifest listing application members establishes a family; unreached siblings are unresolved", async () => {
  const g = await site().root("index.html", `<script type="application/json" id="ember-release">${JSON.stringify({ format: 1, app: { path: "code/app.0123456789ab.js.gz.bin", gzip: true } })}</script>`)
    .payload("code/app.0123456789ab.js.gz.bin", gz(JS))
    .payload("code/old.abcdef012345.js.gz.bin", gz(JS))
    .payload("code/old2.abcdef012346.js.gz.bin", gz('{"just":"data"}')).graph();
  const reached = g.byPath["code/app.0123456789ab.js.gz.bin"].provenance.node.family;
  assert.deepEqual(reached, { id: "code/*.<hash>.js.gz.bin", basis: "manifest-role", observed: true, establishedBy: "code/app.0123456789ab.js.gz.bin" });
  for (const name of ["code/old.abcdef012345.js.gz.bin", "code/old2.abcdef012346.js.gz.bin"]) {
    assert.equal(g.byPath[name].status, FILE_DOWNLOAD_STATUS.PAYLOAD_FAMILY_UNRESOLVED, name);
    assert.deepEqual(g.byPath[name].provenance.node.family, { id: "code/*.<hash>.js.gz.bin", basis: "path-pattern", observed: false, establishedBy: "code/app.0123456789ab.js.gz.bin" }, "membership is inferred, not observed");
  }
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
});

test("S3 families: a Priority 1 used member (basename evidence) also establishes its path-pattern family", async () => {
  const g = await site().root("index.html", "<p>x</p>")
    .payload("pages/home.0123456789ab.html.gz.bin", gz("<html><body>x</body></html>"), { status: "SKIPPED_COMPRESSED_USED" })
    .payload("pages/about.0123456789ac.html.gz.bin", gz("<html><body>y</body></html>")).graph();
  assert.equal(g.byPath["pages/about.0123456789ac.html.gz.bin"].status, FILE_DOWNLOAD_STATUS.PAYLOAD_FAMILY_UNRESOLVED);
});

test("S3 families: code identified only in a payload's own decoded content is unresolved without a family", async () => {
  const g = await site().root("index.html", "<p>x</p>").payload("misc/blob.gz", gz("function x(){ return document.cookie }")).graph();
  assert.equal(g.byPath["misc/blob.gz"].status, FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED);
  assert.equal(g.byPath["misc/blob.gz"].provenance.node.outcome, "unresolved");
  assert.equal(g.byPath["misc/blob.gz"].provenance.node.family, null);
});

test("S3 families: generic decompression machinery alone never makes unrelated payloads application content", async () => {
  const g = await site().root("index.html", MACHINERY).payload("downloads/scores.csv.gz", gz("name,score\nana,3\n")).payload("img/photo.gz", gz(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]))).graph();
  assert.equal(g.status, GRAPH_STATUS.COMPLETE);
  assert.equal(g.byPath["downloads/scores.csv.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
  assert.equal(g.byPath["img/photo.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA, "positively identified passive binary");
  assert.equal(g.summary.families, 0);
});

test("S3 obsolete: an unreached release manifest of the same format with an older release is positively obsolete, with the files only it lists", async () => {
  const current = { format: 1, release: 5, app: { path: "code/app.0123456789ab.js.gz.bin" } };
  const old = { format: 1, release: 3, app: { path: "code/app.abcdef012345.js.gz.bin" } };
  const g = await site()
    .root("index.html", `<script type="application/json">{"release":"release/manifest.000000000005.json.gz.bin"}</script>`)
    .payload("release/manifest.000000000005.json.gz.bin", gz(JSON.stringify(current)))
    .payload("release/manifest.000000000003.json.gz.bin", gz(JSON.stringify(old)))
    .payload("code/app.0123456789ab.js.gz.bin", gz(JS))
    .payload("code/app.abcdef012345.js.gz.bin", gz(JS)).graph();
  assert.equal(g.status, GRAPH_STATUS.COMPLETE, JSON.stringify(g.reasons));
  for (const name of ["release/manifest.000000000003.json.gz.bin", "code/app.abcdef012345.js.gz.bin"]) {
    assert.equal(g.byPath[name].status, FILE_DOWNLOAD_STATUS.SKIPPED_OBSOLETE_RELEASE, name);
    assert.equal(g.byPath[name].provenance.node.obsolete.release, "release/manifest.000000000003.json.gz.bin");
    assert.equal(g.byPath[name].provenance.node.obsolete.current, "release/manifest.000000000005.json.gz.bin");
    assert.match(g.byPath[name].provenance.node.obsolete.basis, /older release/);
  }
  assert.equal(g.summary.obsoleteReleaseManifests, 1);
});

test("S3 obsolete: a current manifest that lists a release as superseded establishes it too", async () => {
  const g = await site()
    .root("m.json", JSON.stringify({ format: 1, app: "code/new.0123456789ab.js.gz", previous: ["release/r1.json.gz"] }))
    .payload("code/new.0123456789ab.js.gz", gz(JS))
    .payload("release/r1.json.gz", gz(JSON.stringify({ format: 1, app: "code/old.0123456789ac.js.gz", previous: [] })))
    .payload("code/old.0123456789ac.js.gz", gz(JS)).graph();
  assert.equal(g.byPath["release/r1.json.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_OBSOLETE_RELEASE);
  assert.equal(g.byPath["code/old.0123456789ac.js.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_OBSOLETE_RELEASE);
  assert.match(g.byPath["release/r1.json.gz"].provenance.node.obsolete.basis, /listed as superseded/);
});

test("S3 obsolete: an unreferenced file, or an unreached manifest without ordering evidence, is never assumed obsolete", async () => {
  const current = { format: 1, app: { path: "code/app.0123456789ab.js.gz.bin" } };
  const other = { format: 1, app: { path: "code/app.abcdef012345.js.gz.bin" } };
  const g = await site()
    .root("index.html", `<script type="application/json">{"release":"release/manifest.000000000005.json.gz.bin"}</script>`)
    .payload("release/manifest.000000000005.json.gz.bin", gz(JSON.stringify(current)))
    .payload("release/manifest.000000000003.json.gz.bin", gz(JSON.stringify(other)))
    .payload("code/app.0123456789ab.js.gz.bin", gz(JS))
    .payload("code/app.abcdef012345.js.gz.bin", gz(JS)).graph();
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
  assert.equal(g.byPath["release/manifest.000000000003.json.gz.bin"].status, FILE_DOWNLOAD_STATUS.PAYLOAD_FAMILY_UNRESOLVED);
  assert.equal(g.byPath["code/app.abcdef012345.js.gz.bin"].status, FILE_DOWNLOAD_STATUS.PAYLOAD_FAMILY_UNRESOLVED);
  assert.equal(g.summary.obsoleteNodes, 0);
});

test("S3 passive data: verified data reached by the graph, or unreached without application signals, stays a fact", async () => {
  const g = await site().root("m.json", '{"data":{"path":"data/levels.json.gz"}}')
    .payload("data/levels.json.gz", gz('{"levels":[1,2,3]}'))
    .payload("data/notes.txt.gz", gz("plain notes\n")).graph();
  assert.equal(g.status, GRAPH_STATUS.COMPLETE);
  assert.equal(g.byPath["data/levels.json.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
  assert.equal(g.byPath["data/notes.txt.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
  assert.equal(g.byPath["data/levels.json.gz"].provenance.node.reached, true);
  assert.equal(g.byPath["data/notes.txt.gz"].provenance.node.reached, false);
});

test("S3 passive data: JSON carrying script markup is not passive data", async () => {
  const g = await site().root("index.html", "<p/>").payload("data/x.json.gz", gz('{"html":"<script>alert(1)</script>"}')).graph();
  assert.equal(g.byPath["data/x.json.gz"].status, FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED);
});

test("S3 dynamic references: a template path reaching a loading sink leaves unexplained application payloads unresolved", async () => {
  const g = await site().root("index.html", `${MACHINERY}<script>fetch(\`code/\${name}.js.gz.bin\`)</script>`)
    .payload("code/a.js.gz.bin", gz(JS)).payload("code/table.json.gz.bin", gz('{"a":1}')).graph();
  assert.equal(g.byPath["code/a.js.gz.bin"].provenance.node.outcome, "dynamic-unresolved");
  assert.equal(g.byPath["code/a.js.gz.bin"].status, FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED);
  assert.equal(g.byPath["code/table.json.gz.bin"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA, "positively identified data stays a fact");
  assert.ok(codes(g).includes(GRAPH_REASON.DYNAMIC_REFERENCE_UNRESOLVED));
});

test("S3 declared media: ordinary asset references keep the intentional skip; only an encoded-payload manifest entry is unresolved", async () => {
  const ordinary = await site().root("index.html", `<img src="logo.png"><script type="application/json">{"media":{"c":{"path":"media/cover.webp","gzip":false}}}</script>${MACHINERY}`)
    .media("logo.png").media("media/cover.webp", "image/webp").graph();
  assert.equal(ordinary.status, GRAPH_STATUS.COMPLETE);
  assert.equal(ordinary.updates.length, 0, "no record for media and no root edge");
  const encoded = await site().root("index.html", '<script type="application/json">{"art":{"path":"media/art.webp","gzip":true}}</script>').media("media/art.webp", "image/webp").graph();
  assert.equal(encoded.status, GRAPH_STATUS.PARTIAL);
  assert.deepEqual(codes(encoded), [GRAPH_REASON.DECLARED_MEDIA_ENCODED]);
});

test("S3 no downgrade: Priority 1 incomplete statuses are never replaced, even by a data outcome", async () => {
  const g = await site().root("m.json", '{"a":"a.json.gz"}').payload("a.json.gz", gz('{"x":1}'), { status: "SKIPPED_COMPRESSED_USED" }).graph();
  assert.equal(g.byPath["a.json.gz"].provenance.node.outcome, "data");
  assert.equal(g.byPath["a.json.gz"].status, "SKIPPED_COMPRESSED_USED");
});

test("S3 archives and WebAssembly: reached by a manifest they become used (incomplete); unreached they stay facts", async () => {
  const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]);
  const g = await site().root("m.json", '{"modules":["engine.wasm","pack.zip"]}')
    .payload("engine.wasm", wasm, { status: "SKIPPED_EXECUTABLE" }).payload("pack.zip", zip, { status: "SKIPPED_ARCHIVE" })
    .payload("spare.wasm", wasm, { status: "SKIPPED_EXECUTABLE" }).graph();
  assert.equal(g.byPath["engine.wasm"].status, FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE_USED);
  assert.equal(g.byPath["pack.zip"].status, FILE_DOWNLOAD_STATUS.SKIPPED_ARCHIVE_USED);
  assert.equal(g.byPath["spare.wasm"].status, FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE);
  assert.ok(g.byPath["spare.wasm"].provenance, "an unreached fact carries the record that shows the graph ran");
});

// ================================================================ provenance storage

const baseInput = (overrides = {}) => ({
  graphRun: "r",
  node: { path: "a.gz", role: "module", contentClass: "javascript", format: "javascript", encoding: null, depth: 1, reached: true, outcome: "application", status: "SKIPPED_COMPRESSED_APP", family: null, obsolete: null },
  verification: { basis: "on-chain-fingerprint", fingerprint: sha("a"), contentSha256: sha("a") },
  parents: [], rootPaths: [], rootPathCount: 0, children: { count: 0, resolved: 0, unresolved: 0, unresolvedRefs: [] }, embedded: [], issues: [],
  ...overrides,
});
const parentList = (count) => Array.from({ length: count }, (_, index) => ({ path: `p${String(index).padStart(3, "0")}.json`, fingerprint: sha(`p${index}`), verification: "on-chain-fingerprint", edge: "manifest", via: { kind: "json-key", key: "a", offset: null }, depth: 0 }));

test("S3 provenance: legacy rows have no record; a valid versioned record round-trips through JSON", () => {
  assert.deepEqual(parseProvenance(null), { ok: false, reason: "missing" });
  assert.deepEqual(parseProvenance(undefined), { ok: false, reason: "missing" });
  const record = buildProvenanceRecord(baseInput({ parents: parentList(2), rootPaths: [["p000.json", "a.gz"]], rootPathCount: 1 }));
  assert.equal(record.version, PROVENANCE_VERSION);
  const roundTrip = JSON.parse(JSON.stringify(record));
  assert.equal(parseProvenance(roundTrip).ok, true);
  assert.equal(provenanceMatchesFile(roundTrip, { path: "a.gz", downloadStatus: "SKIPPED_COMPRESSED_APP", fingerprint: sha("a").toUpperCase().replace("0X", "0x") }), true);
  assert.equal(provenanceMatchesFile(roundTrip, { path: "a.gz", downloadStatus: "SKIPPED_COMPRESSED_APP", fingerprint: sha("b") }), false, "another fingerprint is stale");
  assert.equal(provenanceMatchesFile(roundTrip, { path: "a.gz", downloadStatus: "SKIPPED_COMPRESSED", fingerprint: sha("a") }), false, "another status is stale");
});

test("S3 provenance: exactly 32 parents are kept untruncated; 33 keep the first 32, the true total and a flag", () => {
  const at = buildProvenanceRecord(baseInput({ parents: parentList(32) }));
  assert.equal(at.parents.length, 32);
  assert.equal(at.parentCount, 32);
  assert.equal(at.truncated.parents, false);
  const over = buildProvenanceRecord(baseInput({ parents: parentList(33) }));
  assert.equal(over.parents.length, 32);
  assert.equal(over.parentCount, 33);
  assert.equal(over.truncated.parents, true);
  assert.deepEqual(over.parents.map((parent) => parent.path), parentList(32).map((parent) => parent.path), "earlier parents are never overwritten");
  assert.equal(parseProvenance(over).ok, true);
});

test("S3 provenance: 8 root paths are kept; more are counted and flagged", () => {
  const paths = Array.from({ length: 9 }, (_, index) => [`r${index}.html`, "a.gz"]);
  const at = buildProvenanceRecord(baseInput({ rootPaths: paths.slice(0, 8), rootPathCount: 8 }));
  assert.equal(at.truncated.rootPaths, false);
  const over = buildProvenanceRecord(baseInput({ rootPaths: paths, rootPathCount: 9 }));
  assert.equal(over.rootPaths.length, 8);
  assert.equal(over.rootPathCount, 9);
  assert.equal(over.truncated.rootPaths, true);
});

test("S3 provenance: 256 embedded entries are kept; 257 are counted and flagged", () => {
  const entries = (count) => Array.from({ length: count }, (_, index) => ({ innerPath: `e${index}.js`, role: "file", class: "application", status: "not-inspected", offset: index, length: 1, depth: 2 }));
  const at = buildProvenanceRecord(baseInput({ embedded: entries(256) }));
  assert.equal(at.embedded.length, 256);
  assert.equal(at.truncated.embedded, false);
  const over = buildProvenanceRecord(baseInput({ embedded: entries(257) }));
  assert.equal(over.embedded.length, 256);
  assert.equal(over.embeddedCount, 257);
  assert.equal(over.truncated.embedded, true);
});

test("S3 provenance: a record over 64 KiB keeps its node, verification and true totals with an explicit flag", () => {
  const longParents = Array.from({ length: 32 }, (_, index) => ({ path: `${"d/".repeat(400)}p${index}.json`, fingerprint: sha(`${index}`), verification: "on-chain-fingerprint", edge: "manifest", via: { kind: "json-key", key: "k".repeat(200), offset: 1 }, depth: 0 }));
  const entries = Array.from({ length: 256 }, (_, index) => ({ innerPath: `${"x/".repeat(100)}e${index}.js`, role: "file", class: "application", status: "not-inspected", offset: index, length: 1, depth: 2, parents: longParents.slice(0, 4) }));
  const record = buildProvenanceRecord(baseInput({ parents: longParents, embedded: entries, rootPaths: [["a", "b"]], rootPathCount: 5 }));
  assert.ok(Buffer.byteLength(JSON.stringify(record)) <= PROVENANCE_LIMITS.maxBytes);
  assert.equal(record.limits, PROVENANCE_TRUNCATED);
  assert.equal(record.truncated.record, true);
  assert.equal(record.parentCount, 32);
  assert.equal(record.embeddedCount, 256);
  assert.equal(record.rootPathCount, 5);
  assert.equal(record.node.status, "SKIPPED_COMPRESSED_APP");
  assert.equal(record.verification.fingerprint, sha("a"));
  assert.equal(parseProvenance(record).ok, true);
});

test("S3 provenance: malformed persisted records are rejected", () => {
  const good = buildProvenanceRecord(baseInput({ parents: parentList(3) }));
  const broken = [
    ["unsupported-version", { ...good, version: 2 }],
    ["invalid-node", { ...good, node: null }],
    ["invalid-fingerprint", { ...good, verification: { ...good.verification, fingerprint: "nope" } }],
    ["invalid-parents", { ...good, parentCount: 1 }],
    ["undeclared-truncation:parents", { ...good, parentCount: 40 }],
    ["invalid-inspection", { ...good, node: { ...good.node, inspection: "done" } }],
    // S4: "inspected" is valid only with an inspection section that proves the unit set.
    ["invalid-inspection-section", { ...good, node: { ...good.node, inspection: "inspected" } }],
    ["invalid-limits", { ...good, limits: "whatever" }],
    ["not-an-object", "text"],
    ["over-size", { ...good, padding: "x".repeat(70_000) }],
  ];
  for (const [reason, value] of broken) assert.deepEqual(parseProvenance(value), { ok: false, reason }, reason);
});

// ================================================================ TapePack accounting

test("S3 TapePack: duplicate table entries and repeated references do not create extra nodes", async () => {
  const volume = gz(tpk([["a.js", "x"], ["a.js", "import './b.js'; import './b.js'"], ["b.js", JS], ["c.js", "import('./b.js')"]]));
  const g = await site().root("m.json", '{"v":"g.tpk","again":"./g.tpk"}').payload("g.tpk", volume).graph();
  const record = g.byPath["g.tpk"].provenance;
  assert.equal(record.embeddedCount, 3, "the later duplicate entry is the effective one");
  assert.equal(g.summary.nodes, 4, "outer volume once plus three unique entries");
  const b = record.embedded.find((entry) => entry.innerPath === "b.js");
  assert.deepEqual(b.parents.map((parent) => [parent.innerPath, parent.occurrences]), [["a.js", 2], ["c.js", 1]]);
  assert.equal(record.parents[0].occurrences, 2, "two references to the volume are one parent relationship");
});

test("S3 TapePack: 1,024 payload nodes complete; the 1,025th is refused and the graph is PARTIAL", async () => {
  const entries = (count) => Array.from({ length: count }, (_, index) => [`d/${index}.json`, "{}"]);
  const atLimit = await site().root("m.json", '{"v":"g.tpk"}').payload("g.tpk", gz(tpk(entries(1023)))).graph();
  assert.equal(atLimit.summary.nodes, 1024);
  assert.equal(atLimit.status, GRAPH_STATUS.COMPLETE);
  const over = await site().root("m.json", '{"v":"g.tpk"}').payload("g.tpk", gz(tpk(entries(1024)))).graph();
  assert.equal(over.summary.nodes, 1024);
  assert.equal(over.status, GRAPH_STATUS.PARTIAL);
  assert.ok(over.reasons.some((entry) => entry.detail === "LIMIT:payload-count"));
  assert.equal(over.byPath["g.tpk"].provenance.node.outcome, "limit:LIMIT:payload-count");
  assert.equal(over.byPath["g.tpk"].status, FILE_DOWNLOAD_STATUS.GRAPH_LIMIT_REACHED);
  assert.equal(over.byPath["g.tpk"].provenance.embeddedCount, 1024, "every entry is recorded, the refused one included");
});

test("S3 TapePack: a nested container inside an entry is parsed within depth and its entries counted once", async () => {
  const inner = gz(tpk([["deep.js", JS]]));
  const outer = gz(tpk([["boot.js", "x"], ["inner.tpk", inner]]));
  const g = await site().root("m.json", '{"v":"g.tpk"}').payload("g.tpk", outer).graph();
  const record = g.byPath["g.tpk"].provenance;
  assert.deepEqual(record.embedded.map((entry) => entry.innerPath), ["boot.js", "inner.tpk", "inner.tpk#deep.js"]);
  assert.equal(g.summary.nodes, 4);
  assert.equal(record.embedded.find((entry) => entry.innerPath === "inner.tpk#deep.js").depth, 3);
});

test("S3 static safety: graph modules never execute, fetch, extract to disk or decompress synchronously", async () => {
  for (const name of ["phase3-graph.js", "phase3-references.js", "phase3-provenance.js"]) {
    const source = await readFile(path.join(ROOT, "lib", name), "utf8");
    const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/[^\n]*/gm, "");
    assert.doesNotMatch(code, /\b(?:inflateSync|gunzipSync|brotliDecompressSync|unzipSync|inflateRawSync)\b/, name);
    assert.doesNotMatch(code, /\beval\s*\(|new\s+Function\b|\bimport\s*\(|\bfetch\s*\(|node:http|node:https|node:net|child_process|\bvm\b/, name);
    assert.doesNotMatch(code, /from\s+"node:fs|from\s+"fs|writeFile|createWriteStream|mkdir/, name);
    assert.doesNotMatch(code, /from\s+"\.\/phase4-/, `${name} must not import a detector`);
  }
});

// ================================================================ completeness and rating

const hash = (text) => sha(text);
let nextId = 5000;
function row(filePath, overrides = {}) {
  const id = nextId++;
  const fingerprint = overrides.fingerprint ?? hash(`${filePath}:${id}`);
  return { id, siteId: 1, path: filePath, type: "", size: 100, fingerprint, contentSha256: fingerprint, storagePath: `s/${id}`, integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "UNCHANGED", provenance: null, ...overrides };
}
const payloadRow = (filePath, status, { outcome = "data", issues = [], provenance } = {}) => {
  const base = row(filePath, { type: OCTET, downloadStatus: status });
  base.provenance = provenance === undefined ? buildProvenanceRecord(baseInput({ node: { ...baseInput().node, path: filePath, status, outcome }, verification: { basis: "on-chain-fingerprint", fingerprint: base.fingerprint, contentSha256: base.fingerprint }, issues })) : provenance;
  return base;
};
const runs = (files) => files.flatMap((file) => REQUIRED_CHECK_IDS.map((checkId) => ({ siteId: 1, fileId: file.id, checkId, contentSha256: file.contentSha256, status: CHECK_RUN_STATUS.COMPLETE, findingCount: 0 })));
const site1 = { id: 1, address: "1.2.344.tape", chain: 196, active: true, overrideColour: null, overrideNote: null };
const graphComplete = { status: "COMPLETE", reasons: [], reasonCount: 0, summary: null };
const graphPartial = { status: "PARTIAL", reasons: [{ code: "CHILD_MISSING", path: "index.html", detail: "x" }], reasonCount: 1, summary: null };
const inventory = (graph) => ({ status: "COMPLETE", reason: null, ...(graph === undefined ? {} : { graph }) });
const rate = ({ files, signs = [], graph = graphComplete, siteOverrides = {} }) => calculateSiteRating({ site: { ...site1, ...siteOverrides }, files, signs, checkRuns: runs(files.filter((file) => file.downloadStatus === "DOWNLOADED_VERIFIED")), inventory: inventory(graph) });
const reasonCodes = (rating) => rating.incompleteReasons.map((entry) => entry.code);

test("S3 rating: an incomplete graph prevents GREEN; a complete graph with only facts allows it (paired)", () => {
  const html = row("index.html");
  const data = payloadRow("data.csv.gz", "SKIPPED_COMPRESSED_DATA");
  assert.equal(rate({ files: [html, data], graph: graphComplete }).automaticColour, "GREEN", "false-GREY prevention");
  const partial = rate({ files: [html, data], graph: graphPartial });
  assert.equal(partial.automaticColour, "GREY", "false-GREEN prevention");
  assert.deepEqual(reasonCodes(partial), ["PAYLOAD_GRAPH_INCOMPLETE"]);
});

test("S3 rating: a COMPLETE graph never clears uninspected application payloads (only S4 can)", () => {
  const html = row("index.html");
  const app = payloadRow("code/a.js.gz", "SKIPPED_COMPRESSED_APP", { outcome: "application" });
  const rating = rate({ files: [html, app], graph: graphComplete });
  assert.equal(rating.automaticColour, "GREY");
  assert.deepEqual(reasonCodes(rating), ["FILE_COMPRESSED_APP"]);
  assert.match(rating.incompleteReasons[0].message, /has not been inspected/);
  for (const status of ["PAYLOAD_FAMILY_UNRESOLVED", "PAYLOAD_UNRESOLVED", "MANIFEST_HASH_MISMATCH", "DECOMPRESSION_FAILED", "DECOMPRESSED_TOO_LARGE", "DECODER_UNSUPPORTED", "GRAPH_LIMIT_REACHED", "SKIPPED_COMPRESSED_USED"]) {
    assert.equal(rate({ files: [html, payloadRow("x.gz", status)], graph: graphComplete }).automaticColour, "GREY", status);
  }
});

test("S3 rating: historical rows without provenance, or with stale or malformed records, are handled conservatively", () => {
  const html = row("index.html");
  for (const status of GRAPH_DEPENDENT_FACT_STATUSES) {
    const legacy = payloadRow("x.gz", status, { provenance: null });
    const rating = rate({ files: [html, legacy] });
    assert.equal(rating.automaticColour, "GREY", status);
    assert.deepEqual(reasonCodes(rating), ["PAYLOAD_GRAPH_NOT_RUN"], status);
  }
  const stale = payloadRow("x.gz", "SKIPPED_COMPRESSED_DATA");
  stale.fingerprint = hash("changed");
  assert.deepEqual(reasonCodes(rate({ files: [html, stale] })), ["PAYLOAD_GRAPH_NOT_RUN"]);
  const badRoot = row("index.html", { provenance: { version: 1, junk: true } });
  assert.deepEqual(reasonCodes(rate({ files: [badRoot] })), ["PAYLOAD_PROVENANCE_INVALID"]);
  // Passive verified binaries never need a graph record.
  assert.equal(rate({ files: [html, row("a.bin", { type: OCTET, downloadStatus: "SKIPPED_BINARY_VERIFIED" })] }).automaticColour, "GREEN");
});

test("S3 rating: a Phase 3 read without a graph outcome is NOT_RUN, and NOT_RUN is incomplete", () => {
  assert.equal(graphFromPhase3Result({ inventory: {} }).status, "NOT_RUN");
  assert.equal(inventoryFromPhase3Result({ inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE" } }).graph.status, "NOT_RUN");
  const html = row("index.html");
  const rating = rate({ files: [html], graph: { status: "NOT_RUN", reason: "x", reasons: [], reasonCount: 0 } });
  assert.deepEqual(reasonCodes(rating), ["PAYLOAD_GRAPH_INCOMPLETE"]);
  assert.match(rating.incompleteReasons[0].message, /not built/);
});

test("S3 rating: a stored-only rating reads graph issues from the persisted records", () => {
  const html = row("index.html");
  const withIssue = payloadRow("code/old.js.gz", "SKIPPED_COMPRESSED_DATA", { issues: [{ code: "FAMILY_UNRESOLVED", detail: "x" }] });
  const result = assessPayloadGraph({ files: [html, withIssue], inventory: { status: "COMPLETE" } });
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.source, "stored-provenance");
  // An in-memory COMPLETE never hides a persisted issue.
  assert.equal(assessPayloadGraph({ files: [html, withIssue], inventory: inventory(graphComplete) }).status, "PARTIAL");
  assert.equal(rate({ files: [html, withIssue], graph: undefined }).automaticColour, "GREY");
});

test("S3 rating: RED > GREY > YELLOW > GREEN precedence holds with graph outcomes", () => {
  const html = row("index.html");
  const js = row("app.js");
  const sign = (file, level) => ({ siteId: 1, fileId: file.id, checkId: level === "RED" ? "R1" : "Y3", level, shortEvidence: "e", contentSha256: file.contentSha256 });
  assert.equal(rate({ files: [html, js], signs: [sign(js, "RED")], graph: graphPartial }).automaticColour, "RED");
  assert.equal(rate({ files: [html, js], signs: [sign(js, "YELLOW")], graph: graphPartial }).automaticColour, "GREY");
  assert.equal(rate({ files: [html, js, payloadRow("d.gz", "SKIPPED_COMPRESSED_DATA")], signs: [sign(js, "YELLOW")], graph: graphComplete }).automaticColour, "YELLOW");
  assert.equal(rate({ files: [html, js, payloadRow("d.gz", "SKIPPED_OBSOLETE_RELEASE")], graph: graphComplete }).automaticColour, "GREEN");
});

test("S3 rating: a manual override still decides the effective colour; the automatic colour stays GREY", () => {
  const html = row("index.html");
  const rating = rate({ files: [html], graph: graphPartial, siteOverrides: { overrideColour: "GREEN", overrideNote: "reviewed" } });
  assert.equal(rating.automaticColour, "GREY");
  assert.equal(rating.effectiveColour, "GREEN");
  assert.equal(rating.manualOverride.active, true);
});

test("S3 report: facts.graph records the outcome and the uninspected application count; obsolete facts are counted", () => {
  const html = row("index.html");
  const files = [html, payloadRow("old.gz", "SKIPPED_OBSOLETE_RELEASE", { outcome: "obsolete" }), payloadRow("a.js.gz", "SKIPPED_COMPRESSED_APP", { outcome: "application" })];
  const summary = { nodes: 2, applicationNodes: 1, uninspectedApplicationNodes: 1, unresolvedNodes: 0, embeddedNodes: 0, families: 0, obsoleteReleaseManifests: 1, graphRun: "g" };
  const report = buildSiteReport({ site: site1, files, signs: [], checkRuns: runs([html]), inventory: inventory({ ...graphComplete, summary }) });
  assert.equal(report.facts.graph.status, "COMPLETE");
  assert.equal(report.facts.graph.uninspectedApplicationNodes, 1);
  assert.equal(report.facts.files.notInspected.obsolete, 1);
  assert.equal(report.automaticColour, "GREY");
});

test("S3 rating: the unchanged-site skip is refused when the graph is not COMPLETE or missing", () => {
  const html = row("index.html");
  const files = [html];
  const base = buildSiteReport({ site: site1, files, signs: [], checkRuns: runs(files), inventory: inventory(graphComplete) });
  const stored = { ...site1, autoColour: "GREEN", colour: "GREEN", inventoryStatus: "COMPLETE", reportFacts: { version: REPORT_FACTS_VERSION, inspection: { complete: true }, rulesetVersion: base.rulesetVersion, inventoryDigest: base.inventoryDigest } };
  const phase3 = (graph) => ({ active: true, grey: false, stats: { errorCount: 0 }, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE" }, ...(graph ? { graph } : {}) });
  assert.equal(isSafelyUnchanged({ site: stored, files, signs: [], checkRuns: runs(files), phase3Result: phase3(graphComplete) }).safe, true);
  assert.equal(isSafelyUnchanged({ site: stored, files, signs: [], checkRuns: runs(files), phase3Result: phase3(graphPartial) }).safe, false);
  assert.equal(isSafelyUnchanged({ site: stored, files, signs: [], checkRuns: runs(files), phase3Result: phase3(null) }).safe, false);
});

test("S3 inspection: no detector ever receives decoded or graph-identified payload content", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-s3-inspect-"));
  try {
    const app = payloadRow("code/a.js.gz", "SKIPPED_COMPRESSED_APP", { outcome: "application" });
    const data = payloadRow("d.csv.gz", "SKIPPED_COMPRESSED_DATA");
    const seen = [];
    const scanners = Object.fromEntries(REQUIRED_CHECK_IDS.map((checkId) => [checkId, () => ({ detector: async ({ filePath }) => { seen.push(filePath); return []; } })]));
    const inspection = await inspectSite({ siteRecord: { ...site1, files: [app, data] }, prisma: { fileCheckRun: { upsert: async () => {} } }, projectRoot, inventory: inventory(graphComplete), scanners });
    assert.deepEqual(seen, []);
    assert.deepEqual(inspection.files.map((entry) => entry.outcome), ["NOT_INSPECTED", "NOT_INSPECTED_FACT"]);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("S3 Phase 5: every new incomplete status is a content outcome; the new facts are not", () => {
  for (const [status, outcome] of Object.entries(CANDIDATE_OUTCOMES)) {
    if (outcome.effect === "incomplete") assert.ok(CONTENT_OUTCOME_STATUSES.has(status), status);
    else assert.equal(CONTENT_OUTCOME_STATUSES.has(status), false, status);
  }
});

// ================================================================ Phase 3 integration

function byteKernel(entries) {
  const data = new Map(entries.map((entry) => {
    const content = toBytes(entry.content);
    return [entry.path, { content, type: entry.type ?? "text/html", sha: sha(content) }];
  }));
  const calls = { get: [], info: [] };
  const handle = {
    manifest: { paths: [...data.keys()], truncated: false, fallback: "index.html" },
    async info(filePath) {
      calls.info.push(filePath);
      const file = data.get(filePath);
      return { size: file.content.length, contentType: file.type, sha: file.sha, chunkCount: 1 };
    },
    async get(filePath) {
      calls.get.push(filePath);
      const file = data.get(filePath);
      return { path: filePath, bytes: file.content, size: file.content.length, contentType: file.type, declaredSha: file.sha, sha256: file.sha, verified: true, status: "ok" };
    },
  };
  return {
    calls,
    kernel: {
      async resolve(address) { return { status: "ok", chainId: 196, container: "0x0000000000000000000000000000000000000001", paid: true, name: address }; },
      async openSite() { return handle; },
    },
  };
}

function memoryDb() {
  const files = [];
  return {
    files,
    file: {
      async findMany({ where }) { return files.filter((file) => file.siteId === where.siteId).map((file) => ({ ...file })); },
      async upsert({ where, create, update }) {
        const found = files.find((file) => file.siteId === where.siteId_path.siteId && file.path === where.siteId_path.path);
        if (found) Object.assign(found, update);
        else files.push({ id: files.length + 1, ...create });
        return found ?? files.at(-1);
      },
      async updateMany() { return { count: 0 }; },
    },
    site: { async update() { return {}; } },
  };
}

const siteRecord = { id: 7, address: "1.2.7.tape", chain: 196, containerAddress: "0x0000000000000000000000000000000000000001", active: true, name: "t" };

async function readSite(entries, { db = memoryDb(), projectRoot, graphLimits } = {}) {
  const root = projectRoot ?? await mkdtemp(path.join(os.tmpdir(), "tapeverdict-s3-"));
  const fake = byteKernel(entries);
  try {
    const result = await processSiteFiles({ siteRecord, kernel: fake.kernel, prisma: db, projectRoot: root, maxTextFileBytes: 2 * 1024 * 1024, graphLimits });
    return { result, db, calls: fake.calls, byPath: Object.fromEntries(db.files.map((file) => [file.path, file])), root };
  } finally {
    if (!projectRoot) await rm(root, { recursive: true, force: true });
  }
}

const emberIndex = (paths) => `<!doctype html><script type="application/json" id="ember-release">${JSON.stringify({ format: 1, app: { path: paths[0], gzip: true } })}</script><script src="loader.js"></script>`;
const emberLoader = { path: "loader.js", type: "text/javascript", content: "const s=new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));" };

test("S3 Phase 3: pass 3 persists statuses and provenance, and Phase 4 consumes the outcome", async () => {
  const { result, byPath } = await readSite([
    { path: "index.html", content: emberIndex(["code/app.0123456789ab.js.gz.bin"]) },
    emberLoader,
    { path: "code/app.0123456789ab.js.gz.bin", content: gz(JS), type: OCTET },
    { path: "code/old.abcdef012345.js.gz.bin", content: gz(JS), type: OCTET },
  ]);
  assert.equal(result.graph.status, "PARTIAL");
  assert.equal(byPath["code/old.abcdef012345.js.gz.bin"].downloadStatus, FILE_DOWNLOAD_STATUS.PAYLOAD_FAMILY_UNRESOLVED);
  assert.equal(parseProvenance(byPath["code/app.0123456789ab.js.gz.bin"].provenance).ok, true);
  assert.equal(byPath["index.html"].provenance.children.resolved, 1);
  assert.equal(byPath["loader.js"].provenance, null, "roots without edges have no record");
  assert.equal(result.grey, true);
  const inventoryInput = inventoryFromPhase3Result(result);
  assert.equal(inventoryInput.graph.status, "PARTIAL");
  const rating = calculateSiteRating({ site: site1, files: Object.values(byPath), signs: [], checkRuns: runs(Object.values(byPath)), inventory: inventoryInput });
  assert.equal(rating.automaticColour, "GREY");
  assert.ok(reasonCodes(rating).includes("PAYLOAD_GRAPH_INCOMPLETE"));
});

test("S3 Phase 3: a site whose graph is complete and data-only rates GREEN; provenance is rebuilt each run", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-s3-rerun-"));
  try {
    const db = memoryDb();
    const entries = [{ path: "index.html", content: "<!doctype html><title>t</title>" }, { path: "data/export.csv.gz", content: gz("a,b\n1,2\n"), type: "application/gzip" }];
    const first = await readSite(entries, { db, projectRoot });
    assert.equal(first.result.graph.status, "COMPLETE");
    assert.equal(first.byPath["data/export.csv.gz"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
    const firstRun = first.byPath["data/export.csv.gz"].provenance.graphRun;
    const second = await readSite(entries, { db, projectRoot });
    assert.equal(second.calls.get.includes("data/export.csv.gz"), false, "the graph re-reads re-verified stored bytes, never retrieves again");
    assert.equal(second.byPath["data/export.csv.gz"].changeStatus, "UNCHANGED");
    assert.equal(second.byPath["data/export.csv.gz"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
    assert.ok(second.byPath["data/export.csv.gz"].provenance.graphRun >= firstRun);
    const files = Object.values(second.byPath);
    const rating = calculateSiteRating({ site: site1, files, signs: [], checkRuns: runs(files), inventory: inventoryFromPhase3Result(second.result) });
    assert.equal(rating.automaticColour, "GREEN", JSON.stringify(rating.incompleteReasons));
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("S3 Phase 3: the graph never requests anything outside the site inventory", async () => {
  const { calls, result } = await readSite([
    { path: "index.html", content: `<script type="application/json">{"app":"code/missing.js.gz","cdn":"https://cdn.example/x.js.gz"}</script>` },
  ]);
  assert.deepEqual(calls.get, ["index.html"]);
  assert.deepEqual(calls.info, ["index.html"]);
  assert.equal(result.graph.status, "PARTIAL");
  assert.equal(result.graph.reasons[0].code, "CHILD_MISSING");
});

test("S3 Phase 3: a graph error is recorded as PARTIAL (never COMPLETE) and the site stays incomplete", async () => {
  const { result } = await readSite([{ path: "index.html", content: "<p>x</p>" }], { graphLimits: null });
  assert.equal(result.graph.status, "PARTIAL");
  assert.equal(result.graph.reasons[0].code, "GRAPH_ERROR");
  assert.equal(result.grey, true);
});

// ================================================================ performance and worst cases

test("S3 performance: 1,000 payloads with 500 duplicate references stay bounded and deduplicated", async () => {
  const s = site();
  const list = [];
  for (let index = 0; index < 1000; index += 1) {
    const name = `d/${index}.json.gz`;
    s.payload(name, gz(`{"i":${index}}`));
    list.push(name);
    if (index < 500) list.push(`./${name}`);
  }
  s.root("m.json", JSON.stringify({ data: list }));
  const started = Date.now();
  const g = await s.graph();
  const elapsed = Date.now() - started;
  assert.equal(g.summary.nodes, 1000);
  assert.equal(g.status, GRAPH_STATUS.COMPLETE);
  assert.equal(g.byPath["d/0.json.gz"].provenance.parents[0].occurrences, 2);
  const sizes = g.updates.map((update) => Buffer.byteLength(JSON.stringify(update.provenance)));
  assert.ok(Math.max(...sizes) <= PROVENANCE_LIMITS.maxBytes);
  assert.ok(elapsed < 60_000, `graph of 1,000 payloads took ${elapsed} ms`);
  console.log(`# S3 perf: 1,000 payloads in ${elapsed} ms; largest record ${Math.max(...sizes)} bytes`);
});

test("S3 worst case: 1,100 payloads exhaust the node budget deterministically with bounded, exact reasons", async () => {
  const s = site();
  for (let index = 0; index < 1100; index += 1) s.payload(`d/${String(index).padStart(4, "0")}.json.gz`, gz("{}"));
  s.root("index.html", "<p/>");
  const g = await s.graph();
  assert.equal(g.summary.nodes, 1024);
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
  assert.equal(g.reasonCount, 76);
  assert.equal(g.reasons.length, 50, "stored reasons are bounded; the count is exact");
  assert.equal(g.byPath["d/1023.json.gz"].status, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
  assert.equal(g.byPath["d/1024.json.gz"].status, FILE_DOWNLOAD_STATUS.GRAPH_LIMIT_REACHED);
});

test("S3 worst case: one node with 500 parents keeps a bounded record and the true total", async () => {
  const s = site().payload("shared.js.gz", gz(JS));
  for (let index = 0; index < 500; index += 1) s.root(`r${index}.json`, '{"app":"shared.js.gz"}');
  const g = await s.graph();
  const record = g.byPath["shared.js.gz"].provenance;
  assert.equal(record.parentCount, 500);
  assert.equal(record.parents.length, 32);
  assert.equal(record.rootPathCount, 500);
  assert.equal(record.rootPaths.length, 8);
  assert.ok(Buffer.byteLength(JSON.stringify(record)) <= PROVENANCE_LIMITS.maxBytes);
});

test("S3 worst case: a nested bomb is stopped by the shared site budget, never reset per container", async () => {
  const bomb = gz(new Uint8Array(4 * 1024 * 1024));
  const limits = { ...DECODE_LIMITS, maxSiteBytes: 6 * 1024 * 1024, maxExpansionRatio: 100_000 };
  const g = await site().root("m.json", '{"a":"a.bin.gz","b":"b.bin.gz"}').payload("a.bin.gz", bomb).payload("b.bin.gz", gz(new Uint8Array(4 * 1024 * 1024).fill(1))).graph({ limits });
  assert.equal(g.status, GRAPH_STATUS.PARTIAL);
  assert.ok(g.reasons.some((entry) => entry.detail === "LIMIT:site-bytes"));
  assert.ok(g.summary.decodedBytes <= limits.maxSiteBytes, "one budget for the whole site");
});

// ================================================================ migration

test("S3 migration: one additive, nullable JSONB column, after every earlier migration; schema matches", async () => {
  const directory = path.join(ROOT, "prisma", "migrations");
  const names = (await readdir(directory)).filter((name) => /^\d{14}_/.test(name)).sort();
  const s3 = "20261129150000_phase9_file_provenance";
  assert.ok(names.indexOf(s3) > names.indexOf("20261126190000_phase8_override_review"), "after every earlier migration");
  const sql = await readFile(path.join(directory, s3, "migration.sql"), "utf8");
  const statements = sql.split("\n").filter((line) => line.trim() && !line.trim().startsWith("--"));
  assert.deepEqual(statements, ['ALTER TABLE "File" ADD COLUMN     "provenance" JSONB;']);
  assert.doesNotMatch(sql.replace(/--[^\n]*/g, ""), /DROP|UPDATE|DELETE|NOT NULL|DEFAULT|RENAME/i);
  const schema = await readFile(path.join(ROOT, "prisma", "schema.prisma"), "utf8");
  assert.match(schema, /\n[ \t]+provenance[ \t]+Json\?\r?\n/);
});
