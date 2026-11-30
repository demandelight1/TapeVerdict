// R-13a static payload graph (Phase 9, stage S3; R13-R23-DESIGN.md §3, §11).
//
// Follows verified application content: verified roots (HTML, JavaScript,
// CSS, SVG, JSON) -> verified compressed manifests -> modules -> nested
// manifests or TapePack entries. It records which payloads belong to
// application families, how every child was discovered (with evidence),
// what is unresolved or unsupported, and whether traversal finished inside
// the approved ceilings.
//
// Rules:
// - Static only: decoded bytes are parsed for references and format evidence.
//   Nothing is executed, rendered, fetched or extracted to disk, and NO
//   detector runs on decoded content (that is stage S4).
// - Only bytes re-verified against their own on-chain fingerprint are read
//   (loadVerifiedBytes + verifiedPayload). A manifest hash is cross-checked,
//   never trusted in place of the fingerprint. An embedded TapePack entry
//   derives its integrity from its verified container.
// - Children are files of the same site inventory only. Foreign origins are
//   never followed (outside references are check Y3's business).
// - One shared S2 site budget: depth 3, 1,024 payload nodes, 16 MiB per
//   payload, 128 MiB per site, 50x ratio (outputs under 64 KiB exempt), 10 s
//   per payload, 120 s per site, at most 4 concurrent decodes. Every unique
//   payload node (inventory payload or embedded entry) is counted once.
// - The graph only ADDS incompleteness: a status that Priority 1 made
//   incomplete is never replaced; only fact statuses may change, and only a
//   positively identified data or obsolete-release payload stays a fact.
// - Graph completeness is separate from inspection: a COMPLETE graph with
//   application payloads still leaves those payloads uninspected (GREY)
//   until stage S4.
import { createHash } from "node:crypto";
import {
  CANDIDATE_OUTCOMES,
  classifyVerifiedContent,
  FILE_DOWNLOAD_STATUS,
  isReadableText,
  decodingMachineryIn,
} from "./phase3-files.js";
import {
  createDecodeResultCache,
  createSiteDecodeBudget,
  DECODE_LIMITS,
  selectDecoder,
  trustedFormatHint,
  verifiedPayload,
  withDecodedPayload,
} from "./phase3-decode.js";
import { parseTapePack, tapePackEntryBytes, tapePackVolumeEncoding } from "./phase3-tapepack.js";
import { buildProvenanceRecord, derivedUnitsDigest } from "./phase3-provenance.js";
import {
  APPLICATION_INNER_EXTENSIONS,
  APPLICATION_ROLE_KEYS,
  extensionChain,
  extractReferences,
  familyKey,
  innerExtension,
  isPayloadShaped,
  resolveReference,
  textKindFor,
} from "./phase3-references.js";
import { normalizePath } from "../TapeKit/kernel/src/index.js";

export const GRAPH_STATUS = Object.freeze({ COMPLETE: "COMPLETE", PARTIAL: "PARTIAL", NOT_RUN: "NOT_RUN" });
// Site-level reasons a graph is PARTIAL. Every one is incomplete.
export const GRAPH_REASON = Object.freeze({
  CHILD_MISSING: "CHILD_MISSING", // a required payload reference names no file of the site
  CHILD_UNSAFE: "CHILD_UNSAFE", // a required payload reference is malformed or escapes the site
  CHILD_AMBIGUOUS: "CHILD_AMBIGUOUS", // a reference resolves to more than one file, or an aliased record
  CHILD_UNVERIFIED: "CHILD_UNVERIFIED", // a reached child was not retrieved and verified (size, fingerprint, retrieval)
  CHILD_CONTENT_UNRESOLVED: "CHILD_CONTENT_UNRESOLVED", // a reached child's (or entry's) content is ambiguous
  STORED_CONTENT_UNAVAILABLE: "STORED_CONTENT_UNAVAILABLE", // verified bytes could not be re-read and re-verified
  MANIFEST_HASH_MISMATCH: "MANIFEST_HASH_MISMATCH",
  DECOMPRESSION_FAILED: "DECOMPRESSION_FAILED",
  CONTAINER_INVALID: "CONTAINER_INVALID",
  DECODER_UNSUPPORTED: "DECODER_UNSUPPORTED",
  ENCODING_CONFLICT: "ENCODING_CONFLICT",
  LIMIT: "LIMIT",
  FAMILY_UNRESOLVED: "FAMILY_UNRESOLVED",
  PAYLOAD_UNRESOLVED: "PAYLOAD_UNRESOLVED",
  DYNAMIC_REFERENCE_UNRESOLVED: "DYNAMIC_REFERENCE_UNRESOLVED",
  DECLARED_MEDIA_ENCODED: "DECLARED_MEDIA_ENCODED", // a verified manifest says a declared-media file is an encoded payload
  GRAPH_ERROR: "GRAPH_ERROR",
  GRAPH_NOT_RUN: "GRAPH_NOT_RUN",
});
const VERIFIED_TEXT_STATUSES = new Set([FILE_DOWNLOAD_STATUS.DOWNLOADED_VERIFIED, FILE_DOWNLOAD_STATUS.UNCHANGED_VERIFIED]);
const MAX_REASONS = 50;
const MAX_FAMILIES_LISTED = 50;
const MAX_ROOT_PATHS = 8;
// Keys whose listed paths name superseded releases (an obsolete listing, not a load).
const SUPERSESSION_KEYS = new Set(["previous", "supersedes", "superseded", "obsolete", "replaces", "history", "older"]);
// Fields that order releases; obsolescence needs an older value in the same field.
const ORDER_FIELDS = ["sequence", "build", "buildnumber", "release", "releasenumber", "version", "createdat", "builtat", "timestamp", "time", "date"];
const CODE_SNIFF = {
  html: /<(?:!doctype\s+html|html|head|body|script|iframe|template|meta|link|style)\b/i,
  js: /\b(?:function\s*\*?\s*[\w$]*\s*\(|import\s*[\w{*("']|export\s+(?:default|const|let|var|function|class|\{)|require\s*\(|document\.|window\.|globalThis\.|new\s+Function|eval\s*\(|class\s+[\w$]+\s*[{e]|(?:const|let|var)\s+[\w${[]+\s*=)|=>/,
  css: /(?:^|[}\s])(?:[.#]?[\w-]+|\*|:root|@media[^{]*|@font-face|@keyframes[^{]*)\s*\{[^{}]*[\w-]+\s*:[^{}]*\}/,
};
const ACTIVE_JSON_STRING = /<script\b|<iframe\b|javascript:/i;
// Code built from fetched bytes: an application-consumption pathway for
// any payload kind fetched in the same verified text.
const GENERIC_CONSUMPTION = /\bURL\s*\.\s*createObjectURL\s*\(|\bnew\s+Function\s*\(|\beval\s*\(/;
const sha256Hex = (bytes) => `0x${createHash("sha256").update(bytes).digest("hex")}`;
const byPath = (left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
const lastExtension = (filePath) => extensionChain(filePath).at(-1) ?? "";
const decoderExtension = (filePath) => (lastExtension(filePath) === ".bin" ? extensionChain(filePath).at(-2) ?? null : lastExtension(filePath) || null);
const stripEncodingSuffix = (name) => String(name).replace(/(?:\.(?:gz|br|zz|deflate))?(?:\.bin)?$/i, "");
const issue = (code, detail) => ({ code, detail: detail == null ? null : String(detail).slice(0, 300) });

function rootRole(filePath) {
  const kind = textKindFor(filePath);
  return kind === "json" ? "manifest" : kind === "css" ? "style" : kind === "javascript" ? "module" : "page";
}

function roleFromInner(filePath) {
  const extension = innerExtension(filePath);
  if ([".html", ".htm", ".svg"].includes(extension)) return "page";
  if ([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx"].includes(extension)) return "module";
  if (extension === ".css") return "style";
  if (extension === ".wasm") return "executable";
  return null;
}

function roleLabel(key) {
  const value = String(key).toLowerCase();
  if (["pages", "page"].includes(value)) return "page";
  if (["styles", "style"].includes(value)) return "style";
  return "module";
}

/**
 * Classifies decoded bytes for application-versus-data decisions (§3.6,
 * §11.2). Ambiguity resolves to application (fail-closed).
 */
function sniffDecoded(bytes, innerName) {
  if (!isReadableText(bytes)) {
    const content = classifyVerifiedContent(innerName, bytes);
    return { kind: content.contentClass, format: content.format, text: null, app: content.contentClass !== "passive-binary" };
  }
  const text = new TextDecoder("utf-8").decode(bytes);
  try {
    JSON.parse(text.replace(/^﻿/, ""));
    const active = ACTIVE_JSON_STRING.test(text);
    return { kind: "json", format: "json", text, app: active };
  } catch {
    // not JSON
  }
  const code = CODE_SNIFF.html.test(text) ? "html" : CODE_SNIFF.js.test(text) ? "javascript" : CODE_SNIFF.css.test(text) ? "css" : null;
  return { kind: code ?? "text", format: code ?? "text", text, app: Boolean(code) };
}

/**
 * Builds the payload graph of one site from verified evidence only.
 *
 * files: every current inventory record after Phase 3 passes 1-2:
 *   { path, type, fingerprint, size, status, classification }.
 * texts: Map(path -> verified UTF-8 text) of supported text files (roots).
 * loadVerifiedBytes(file): stored bytes re-verified against the file's own
 *   on-chain fingerprint, or null.
 * Returns { status, reasons, reasonCount, updates, summary }.
 *   updates: [{ path, status, provenance }] for every payload node and every
 *   root with edges or issues; status is the file's new downloadStatus.
 */
export async function buildPayloadGraph({
  files,
  texts,
  loadVerifiedBytes,
  graphRun,
  limits = DECODE_LIMITS,
  budget: providedBudget = null,
  clock = () => Date.now(),
  // S4: inspects one verified derived text unit inside the decode callback
  // (lib/phase4-derived.js inspectDerivedUnit, bound by Phase 3). Null keeps
  // the S3 behaviour: nothing is inspected.
  inspectUnit = null,
  rulesetVersion = null,
}) {
  const budget = providedBudget ?? createSiteDecodeBudget(limits);
  try {
    return await runGraph({ files, texts, loadVerifiedBytes, graphRun: String(graphRun ?? ""), limits, budget, clock, inspectUnit, rulesetVersion });
  } finally {
    if (!providedBudget) budget.close();
  }
}

// S4: the logical path and inspection format of a derived text unit. An
// extension that names a scannable format decides; otherwise the content
// sniff does, and the logical path gains that extension (recorded as
// synthesized). Mirrors lib/phase4-derived.js (the graph never imports
// detector code).
const UNIT_EXTENSION_FORMATS = Object.freeze({
  ".html": "html", ".htm": "html", ".svg": "svg", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".css": "css", ".json": "json", ".webmanifest": "json",
});
const UNIT_FORMAT_EXTENSIONS = Object.freeze({ html: ".html", javascript: ".js", css: ".css", json: ".json" });
function unitShape(innerName, sniffKind) {
  const extension = (String(innerName).toLowerCase().match(/\.[^./#]+$/)?.[0]) ?? "";
  if (UNIT_EXTENSION_FORMATS[extension]) return { logicalPath: innerName, format: UNIT_EXTENSION_FORMATS[extension], synthesized: false };
  if (UNIT_FORMAT_EXTENSIONS[sniffKind]) return { logicalPath: `${innerName}${UNIT_FORMAT_EXTENSIONS[sniffKind]}`, format: sniffKind, synthesized: true };
  return null;
}
const isTextUtf8 = (bytes) => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};

async function runGraph({ files, texts, loadVerifiedBytes, graphRun, limits, budget, clock, inspectUnit, rulesetVersion }) {
  // Payload nodes are counted once each, at admission, against the shared
  // site counter; their decodes therefore do not count a second time.
  const decodeBudget = { ...budget, registerPayloads: () => true };
  const decodeCache = createDecodeResultCache(); // metadata only (S2)
  const analysisCache = new Map(); // fingerprint:encoding -> extracted references and class, never bytes
  const reasons = [];
  let reasonCount = 0;
  const addReason = (code, path, detail = null) => {
    reasonCount += 1;
    if (reasons.length < MAX_REASONS) reasons.push({ code, path: path ?? null, detail: detail == null ? null : String(detail).slice(0, 300) });
  };

  // ------------------------------------------------------------ inventory
  const inventory = new Map(); // canonical path -> record
  const aliased = new Set();
  for (const file of [...files].sort(byPath)) {
    const canonical = normalizePath(file.path);
    if (canonical === null) continue;
    if (inventory.has(canonical)) aliased.add(canonical);
    else inventory.set(canonical, file);
  }
  const isPayload = (file) => file?.classification?.kind === "candidate" && file.status !== FILE_DOWNLOAD_STATUS.SKIPPED_BINARY_VERIFIED;
  const isDeclaredMedia = (file) => file?.classification?.kind === "binary";
  const nodes = new Map();
  for (const [canonical, file] of inventory) {
    if (!isPayload(file)) continue;
    nodes.set(canonical, {
      path: canonical, file, depth: null, reached: false, processed: false, admitted: false,
      parents: new Map(), listings: new Map(), possible: new Map(), obsoleteListings: new Set(), hints: [],
      content: null, encoding: null, analysis: null, issues: [],
      children: { count: 0, resolved: 0, unresolved: 0, unresolvedRefs: [] },
      embedded: [], limit: null, decodeFailure: null, hashMismatch: null, unsupported: false, unverified: false, unavailable: false,
      p1Used: /_USED$/.test(file.status), role: roleFromInner(canonical),
      units: [], // S4: derived units inspected for this file
    });
  }
  const roots = new Map();
  for (const [filePath, text] of [...(texts ?? [])].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const canonical = normalizePath(filePath);
    const file = canonical && inventory.get(canonical);
    if (!file || typeof text !== "string" || !file.fingerprint) continue;
    roots.set(canonical, { path: canonical, file, text, edges: 0, issues: [], children: { count: 0, resolved: 0, unresolved: 0, unresolvedRefs: [] } });
  }
  // Machinery in one verified text: decoders, WebAssembly, archives, the
  // TapePack magic check, and code built from fetched bytes.
  const textMachinery = (text) => ({
    ...decodingMachineryIn(text),
    tapepack: /0x54504b31|\b1414548273\b/i.test(text),
    generic: GENERIC_CONSUMPTION.test(text),
  });
  for (const root of roots.values()) root.machinery = textMachinery(root.text);
  const markers = []; // dynamic-reference markers in current code: { source, prefix, sink, offset }
  const releaseManifests = []; // JSON objects found in verified sources: { path, innerPath, current, json }

  // ------------------------------------------------------------ resolution bases (refinement C)
  const dirOf = (filePath) => {
    const value = String(filePath ?? "");
    const cut = value.lastIndexOf("/");
    return cut === -1 ? "" : value.slice(0, cut + 1);
  };
  const resolveAt = (ref, baseDir) => resolveReference(ref, `${baseDir}x`);
  const unique = (list) => [...new Set(list)];
  // The location a source's own relative URLs are relative to.
  const ownLocation = (source) => source.entryPath ?? source.decodedName ?? source.path;
  /** Document base(s) of an HTML source; more than one only when it genuinely cannot be established. */
  function documentBases(source) {
    if (source.depth === 0 && ["html", "svg"].includes(source.format)) {
      if (!source.baseHref) return [dirOf(source.path)];
      const resolved = resolveAt(`${source.baseHref.value.replace(/[?#].*$/, "")}${source.baseHref.value.endsWith("/") ? "" : "/"}x`, dirOf(source.path));
      // A foreign or unusable <base href>: the base cannot be established here.
      return resolved.ok ? [dirOf(resolved.path)] : [dirOf(source.path), ""];
    }
    // A TapePack entry page is served at its own entry path.
    if (source.entryPath) return [dirOf(source.entryPath)];
    // A decoded page is inserted into a document that is not known statically.
    return unique([dirOf(ownLocation(source)), ""]);
  }
  // Documents that load a verified root script, from <script src> / module
  // preload in verified HTML roots: script path -> [{ base, prefix }].
  const loadingDocuments = new Map();
  /** Base(s) for one reference, following its format's own semantics. */
  function basesFor(reference, source) {
    if (Array.isArray(reference.bases)) return reference.bases;
    const kind = reference.via?.kind;
    if (kind === "css-url" || kind === "css-import") return [dirOf(ownLocation(source))];
    if (typeof reference.base === "string") {
      // An explicit manifest base decides. A relative base is relative to the
      // manifest itself (the document, for inline JSON).
      const anchors = kind === "inline-json" ? documentBases(source) : [dirOf(ownLocation(source))];
      const value = reference.base.replace(/[?#].*$/, "");
      const resolved = anchors.map((anchor) => resolveAt(`${value}${value.endsWith("/") ? "" : "/"}x`, anchor)).filter((entry) => entry.ok).map((entry) => dirOf(entry.path));
      if (resolved.length) return unique(resolved);
    }
    if (kind === "inline-json" || kind === "html-literal") return documentBases(source);
    if (kind === "js-literal") {
      // Import specifiers, import(), importScripts and new URL(x, import.meta.url)
      // resolve against the module or script itself.
      if (reference.module) return [dirOf(ownLocation(source))];
      // Everything else runs against the document that loaded the script.
      if (source.depth === 0 && loadingDocuments.has(source.path)) return unique(loadingDocuments.get(source.path).map((entry) => entry.base));
      return unique([dirOf(ownLocation(source)), ""]);
    }
    // JSON manifest data with no declared base: the loader's base is not
    // stated, so both the manifest location and the site root are possible.
    return unique([dirOf(ownLocation(source)), ""]);
  }

  // ------------------------------------------------------------ references and edges
  // Whether a verified source can consume this payload kind (refinement B).
  const consumes = (machinery, node) => {
    if (!machinery) return false;
    const status = node.file.status;
    const tpk = /\.tpk$/i.test(node.path);
    if (/COMPRESSED/.test(status)) return machinery.compressed || machinery.generic || (tpk && machinery.tapepack);
    if (/ARCHIVE/.test(status)) return machinery.archive || machinery.compressed;
    if (/EXECUTABLE/.test(status)) return machinery.executable;
    return machinery.compressed || machinery.archive || machinery.executable || machinery.tapepack || machinery.generic;
  };
  const anyConsumption = (machinery) => Boolean(machinery && (machinery.compressed || machinery.archive || machinery.executable || machinery.tapepack || machinery.generic));
  const identityOf = (source) => (source.innerPath ? `${source.path}#${source.innerPath}` : source.path);
  const queue = [];

  const signal = (source) => { source.signals = (source.signals ?? 0) + 1; };
  function addEdge(node, source, reference) {
    signal(source);
    const key = identityOf(source);
    const existing = node.parents.get(key);
    if (existing) existing.occurrences += 1;
    else {
      // Counters count distinct children; repeats only raise occurrences.
      source.owner.children.count += 1;
      source.owner.children.resolved += 1;
      if (source.owner.edges !== undefined) source.owner.edges += 1;
      node.parents.set(key, {
        path: source.path, innerPath: source.innerPath ?? null, fingerprint: source.fingerprint ?? null,
        verification: source.verification, edge: reference.context === "manifest" || source.depth > 0 ? "manifest" : "direct",
        via: reference.via, occurrences: 1, depth: source.depth, role: reference.role ?? null,
      });
    }
    if (reference.role) node.role = roleLabel(reference.role);
    if (reference.hints) node.hints.push({ ...reference.hints, from: source });
    if (!node.reached) {
      node.reached = true;
      node.depth = source.depth + 1;
      queue.push(node);
    }
  }

  function addEntryParent(entry, source, reference) {
    signal(source);
    const key = identityOf(source);
    const existing = entry.parents.get(key);
    if (existing) existing.occurrences += 1;
    else entry.parents.set(key, { path: source.path, innerPath: source.innerPath ?? null, fingerprint: source.fingerprint ?? null, verification: source.verification, edge: "manifest", via: reference.via, occurrences: 1, depth: source.depth });
  }

  function recordUnresolved(source, reference, why, code) {
    signal(source);
    source.owner.children.unresolved += 1;
    source.owner.children.unresolvedRefs.push({ ref: reference.ref, why, via: reference.via });
    source.owner.issues.push(issue(code, `${reference.ref} (${why})`));
    addReason(code, identityOf(source), `${reference.ref} (${why})`);
  }

  /**
   * Whether a reference is an application reference (refinement B):
   * manifest entries and loading contexts always are; a fetch only when the
   * same verified text can consume the payload kind; a plain string only
   * inside an already-followed application payload; asset references never.
   */
  function admissible(reference, source, node) {
    if (reference.context === "manifest" || reference.context === "load") return true;
    if (reference.context === "fetch") return node ? consumes(source.machinery, node) : anyConsumption(source.machinery);
    if (reference.context === "literal") return source.depth > 0;
    return false;
  }

  /**
   * One candidate reference from a verified source.
   * source: { path, innerPath, entryPath, decodedName, format, baseHref,
   *   machinery, fingerprint, verification, depth, current, owner, container }.
   */
  function handleReference(reference, source) {
    const bases = basesFor(reference, source);
    const resolutions = bases.map((base) => resolveAt(reference.ref, base));
    if (source.container) {
      // TapePack rules: an entry's references name other entries of the
      // same verified container (paths in the TapePack namespace) first.
      const entryTarget = resolutions.find((entry) => entry.ok && source.container.entriesByPath.has(entry.path) && entry.path !== source.entryPath);
      if (entryTarget) {
        addEntryParent(source.container.entriesByPath.get(entryTarget.path), source, reference);
        return;
      }
    }
    const candidates = unique(resolutions.filter((entry) => entry.ok && inventory.has(entry.path)).map((entry) => entry.path));
    const first = resolutions[0] ?? { ok: false, why: "empty" };
    const supersession = String(reference.via?.key ?? "").toLowerCase().split(".").some((key) => SUPERSESSION_KEYS.has(key));
    if (!candidates.length) {
      if (!isPayloadShaped(String(reference.ref).split(/[?#]/)[0])) return;
      if (!first.ok && ["foreign-origin", "scheme", "empty"].includes(first.why)) return; // never followed (Y3)
      if (!admissible(reference, source, null) || !source.current || supersession) return;
      recordUnresolved(source, reference, first.ok ? "not-in-inventory" : first.why, first.ok ? GRAPH_REASON.CHILD_MISSING : GRAPH_REASON.CHILD_UNSAFE);
      return;
    }
    // Ambiguous only when the base genuinely could not be established and
    // several real inventory files remain, or the inventory itself aliases.
    const ambiguous = candidates.length > 1 || candidates.some((candidate) => aliased.has(candidate));
    for (const target of candidates) {
      if (target === source.path && !source.innerPath) continue;
      const file = inventory.get(target);
      const node = nodes.get(target);
      if (!node) {
        if (!source.current || supersession) continue;
        if (isDeclaredMedia(file)) {
          // Declared media keeps its intentional skip (no retrieval). Only a
          // verified manifest entry that declares it an encoded payload makes
          // it an unresolved dependency (unresolved until a separately
          // approved retrieval and inspection path exists).
          if (reference.context === "manifest" && (reference.hints?.encoding || reference.hints?.gzipDeclared === true)) {
            recordUnresolved(source, reference, "declared-media-encoded", GRAPH_REASON.DECLARED_MEDIA_ENCODED);
          }
        } else if (!VERIFIED_TEXT_STATUSES.has(file.status) && file.status !== FILE_DOWNLOAD_STATUS.SKIPPED_BINARY_VERIFIED
          && admissible(reference, source, null) && (reference.context === "manifest" || isPayloadShaped(target) || reference.context === "load")) {
          // A required child that exists but was never retrieved and verified
          // (metadata failure, unsupported or conflicting type, size, integrity).
          recordUnresolved(source, reference, `child-unverified:${file.status}`, GRAPH_REASON.CHILD_UNVERIFIED);
        }
        continue;
      }
      if (supersession) {
        node.obsoleteListings.add(source.path);
        continue;
      }
      if (!admissible(reference, source, node)) {
        // Only a possible reference: recorded as evidence, never an edge.
        if (source.current && !node.possible.has(identityOf(source))) node.possible.set(identityOf(source), { source, reference });
        continue;
      }
      if (!source.current) {
        signal(source);
        if (!node.listings.has(identityOf(source))) node.listings.set(identityOf(source), { source, reference });
        continue;
      }
      addEdge(node, source, reference);
      if (ambiguous) {
        node.issues.push(issue(GRAPH_REASON.CHILD_AMBIGUOUS, `${reference.ref} resolves to ${candidates.join(", ")}`));
        addReason(GRAPH_REASON.CHILD_AMBIGUOUS, target, `${reference.ref} from ${identityOf(source)}`);
      }
    }
  }

  function applyExtracted(extracted, kind, source) {
    source.format = kind;
    source.baseHref = extracted.baseHref ?? null;
    for (const reference of extracted.references) handleReference(reference, source);
    if (source.current) {
      for (const marker of extracted.markers ?? []) {
        for (const base of basesFor({ via: { kind: "js-literal" }, module: false }, source)) {
          const probe = resolveAt(`${marker.head}x`, base);
          if (!probe.ok) continue;
          const prefix = probe.path.slice(0, -1);
          if (prefix) markers.push({ source: identityOf(source), prefix, sink: marker.sink, offset: marker.offset });
        }
      }
    }
    const objects = kind === "json" ? [extracted.json] : (extracted.inline ?? []).map((block) => block.json);
    for (const json of objects) {
      if (json && typeof json === "object" && !Array.isArray(json)) {
        releaseManifests.push({ path: source.path, innerPath: source.innerPath ?? null, current: source.current, json });
      }
    }
  }

  const readText = (text, kind, source) => {
    source.machinery = textMachinery(text);
    const extracted = extractReferences(text, kind);
    applyExtracted(extracted, kind, source);
    return extracted;
  };

  // ------------------------------------------------------------ roots
  const rootSource = (root) => ({
    path: root.path, innerPath: null, fingerprint: root.file.fingerprint, verification: "on-chain-fingerprint", depth: 0, current: true, owner: root, machinery: root.machinery,
  });
  const rootExtracted = new Map();
  for (const root of roots.values()) rootExtracted.set(root.path, extractReferences(root.text, textKindFor(root.path)));
  // Pre-pass: which verified documents load which verified scripts.
  for (const root of roots.values()) {
    const kind = textKindFor(root.path);
    if (!["html", "svg"].includes(kind)) continue;
    const extracted = rootExtracted.get(root.path);
    const source = { ...rootSource(root), format: kind, baseHref: extracted.baseHref ?? null };
    const docBases = documentBases(source);
    for (const reference of extracted.references) {
      if (reference.context !== "load" || !/^(?:script-src|modulepreload|preload-)/.test(reference.via?.key ?? "")) continue;
      for (const base of docBases) {
        const resolved = resolveAt(reference.ref, base);
        if (!resolved.ok || !roots.has(resolved.path)) continue;
        if (!loadingDocuments.has(resolved.path)) loadingDocuments.set(resolved.path, []);
        loadingDocuments.get(resolved.path).push({ base, prefix: extracted.tapePackPrefix });
      }
    }
  }
  for (const root of roots.values()) {
    const kind = textKindFor(root.path);
    const extracted = rootExtracted.get(root.path);
    // A verified TapePack loader: each volume is fetched at the loading
    // document's base + its declared TPK prefix + the volume name.
    if (extracted.tapePackVolumes?.length) {
      const documents = loadingDocuments.get(root.path) ?? [];
      for (const volume of extracted.tapePackVolumes) {
        const bases = documents.length
          ? unique(documents.map((entry) => {
            const prefixed = resolveAt(`${entry.prefix ?? ""}x`, entry.base);
            return prefixed.ok ? dirOf(prefixed.path) : entry.base;
          }))
          : unique([dirOf(root.path), ""]);
        extracted.references.push({
          ref: volume.name, via: { kind: "tapepack-volume-table", key: `G[${volume.index}]`, offset: volume.offset },
          role: null, hints: volume.gzip ? { encoding: "gzip", gzipDeclared: true, sha256: null, rawSha256: null } : null, context: "load", bases,
        });
      }
    }
    applyExtracted(extracted, kind, rootSource(root));
  }

  // ------------------------------------------------------------ node processing
  const admit = (node) => {
    if (node.admitted) return true;
    if (!budget.registerPayloads(1)) {
      node.limit = "LIMIT:payload-count";
      return false;
    }
    node.admitted = true;
    return true;
  };

  const pickHint = (node) => {
    const hints = node.hints.filter((hint) => hint.encoding).sort((a, b) => a.from.depth - b.from.depth || (a.from.path < b.from.path ? -1 : 1));
    if (!hints.length) return null;
    const encodings = new Set(hints.map((hint) => hint.encoding));
    if (encodings.size > 1) {
      node.issues.push(issue(GRAPH_REASON.ENCODING_CONFLICT, [...encodings].join(", ")));
      addReason(GRAPH_REASON.ENCODING_CONFLICT, node.path, [...encodings].join(", "));
    }
    try {
      return trustedFormatHint(hints[0].encoding, { manifestPath: hints[0].from.path, manifestSha256: hints[0].from.fingerprint });
    } catch {
      return null;
    }
  };

  async function processNode(node, current) {
    node.processed = true;
    const depth = node.depth ?? 1;
    if (budget.signal.aborted) {
      node.limit = "LIMIT:site-deadline";
      return;
    }
    if (!admit(node)) return;
    if (depth > limits.maxDepth) {
      node.limit = "LIMIT:depth";
      return;
    }
    if (!CANDIDATE_OUTCOMES[node.file.status] || !node.file.fingerprint) {
      node.unverified = true;
      return;
    }
    let payload = null;
    try {
      const bytes = await loadVerifiedBytes(node.file);
      payload = bytes ? verifiedPayload(bytes, node.file.fingerprint) : null;
    } catch {
      payload = null;
    }
    if (!payload) {
      node.unavailable = true;
      return;
    }
    const bytes = payload.bytes;
    // A manifest's sha256 is cross-checked against the on-chain fingerprint,
    // never used in its place.
    for (const hint of node.hints) {
      if (hint.sha256 && hint.sha256 !== node.file.fingerprint.toLowerCase()) {
        node.hashMismatch = `${hint.from.path} declares sha256 ${hint.sha256}; the on-chain fingerprint is ${node.file.fingerprint}`;
      }
    }
    node.content = classifyVerifiedContent(node.path, bytes, { declaredFormat: node.file.classification?.declaredFormat ?? null });
    if (["executable", "archive", "passive-binary"].includes(node.content.contentClass)) return;
    const started = clock();
    // Decoded content is located at its inner name (code/app.1a2b.js.gz.bin -> code/app.1a2b.js).
    const source = { path: node.path, innerPath: null, entryPath: null, decodedName: stripEncodingSuffix(node.path), fingerprint: node.file.fingerprint, verification: "on-chain-fingerprint", depth, current, owner: node };
    if (tapePackVolumeEncoding(bytes) === "raw") {
      node.encoding = { name: "none", evidence: "TPK1 signature", result: "container" };
      await analyzeContainer(node, bytes, depth, source, null, started, []);
      return;
    }
    const selection = selectDecoder({
      bytes,
      declaredFormat: node.file.classification?.declaredFormat ?? null,
      mime: node.file.type,
      extension: decoderExtension(node.path),
      hint: pickHint(node),
    });
    if (!selection.encoding) {
      if (selection.reason === "DECOMPRESSION_FAILED:signature-missing") node.decodeFailure = selection.reason;
      else if (node.content.contentClass === "compressed") node.unsupported = true;
      return;
    }
    node.encoding = { name: selection.encoding, evidence: selection.evidence, result: null };
    const cacheKey = `${node.file.fingerprint}:${selection.encoding}`;
    // When inspecting, each file's units need their own bytes, so an identical
    // payload at another path is decoded again (charged to the shared budget).
    const cached = inspectUnit ? null : analysisCache.get(cacheKey);
    if (cached) {
      // Identical verified payload at another path: decoded once, its
      // references applied again from this path with its own provenance.
      node.encoding = { ...node.encoding, result: "decoded (duplicate of an identical payload)", inputBytes: cached.inputBytes, outputBytes: cached.outputBytes };
      node.analysis = cached.analysis;
      checkRawHash(node, cached.rawSha256);
      if (cached.extracted) applyExtracted(cached.extracted, cached.kind, source);
      if (cached.container) await reanalyzeCachedContainer(node, depth, source, started, cacheKey);
      return;
    }
    const result = await withDecodedPayload(payload, { encoding: selection.encoding, budget: decodeBudget, depth }, async (decoded, meta) => {
      const rawSha256 = sha256Hex(decoded);
      checkRawHash(node, rawSha256);
      if (tapePackVolumeEncoding(decoded) === "raw") {
        await analyzeContainer(node, decoded, depth, source, null, started, [selection.encoding]);
        return { rawSha256, container: true, meta };
      }
      const innerName = stripEncodingSuffix(node.path);
      const sniff = sniffDecoded(decoded, innerName);
      node.analysis = { kind: sniff.kind, format: sniff.format, app: sniff.app };
      let extracted = null;
      let kind = null;
      if (sniff.text !== null) {
        kind = sniff.kind === "json" ? "json" : ["html", "css"].includes(sniff.kind) ? sniff.kind : sniff.kind === "javascript" ? "javascript" : textKindFor(innerName);
        if (kind === "text") kind = "javascript";
        extracted = readText(sniff.text, kind, source);
      }
      await inspectDecoded(node, {
        innerName, sniff, bytes: decoded, signals: source.signals ?? 0, derivation: [selection.encoding],
        verificationBasis: "on-chain-fingerprint+decode", containerPath: null, entryPath: null, started,
        readSibling: async (target) => rootCss(target),
      });
      if (clock() - started > limits.payloadTimeoutMs) node.limit = "LIMIT:timeout";
      return { rawSha256, container: false, extracted, kind, meta };
    });
    if (!result.ok) {
      if (/^LIMIT:|^CANCELLED/.test(result.reason)) node.limit = result.reason;
      else node.decodeFailure = result.reason;
      node.encoding.result = result.reason;
      decodeCache.set(node.file.fingerprint, selection.encoding, { ok: false, reason: result.reason });
      return;
    }
    node.encoding = { ...node.encoding, result: "decoded", inputBytes: result.inputBytes, outputBytes: result.outputBytes };
    decodeCache.set(node.file.fingerprint, selection.encoding, { ok: true, outputBytes: result.outputBytes, rawSha256: result.value.rawSha256 });
    if (!node.limit && !node.decodeFailure) {
      analysisCache.set(cacheKey, {
        analysis: node.analysis, rawSha256: result.value.rawSha256, extracted: result.value.extracted, kind: result.value.kind,
        container: result.value.container, inputBytes: result.inputBytes, outputBytes: result.outputBytes, owner: node,
      });
    }
  }

  function checkRawHash(node, rawSha256) {
    for (const hint of node.hints) {
      if (hint.rawSha256 && hint.rawSha256 !== rawSha256) {
        node.hashMismatch = `${hint.from.path} declares rawSha256 ${hint.rawSha256}; the decoded content is ${rawSha256}`;
      }
    }
  }

  // A duplicate TapePack volume: its entry records (not bytes) are copied
  // from the first identical volume; each counts as this node's own entries.
  async function reanalyzeCachedContainer(node, depth, source, started, cacheKey) {
    const original = analysisCache.get(cacheKey).owner;
    node.role = "container";
    node.analysis = { ...original.analysis };
    for (const record of original.embedded) {
      if (!budget.registerPayloads(1)) {
        node.embedded.push({ ...record, parents: new Map(), status: "limit:LIMIT:payload-count" });
        node.limit ??= "LIMIT:payload-count";
        continue;
      }
      node.embedded.push({ ...record, parents: new Map() });
    }
    if (original.decodeFailure) node.decodeFailure = original.decodeFailure;
    if (clock() - started > limits.payloadTimeoutMs) node.limit ??= "LIMIT:timeout";
  }

  /**
   * Parses a TapePack container from verified (or verified-and-decoded)
   * bytes and records its effective entries as embedded payload nodes, each
   * counted once against the site budget. prefix is the identity of an outer
   * entry for a nested container.
   */
  async function analyzeContainer(owner, bytes, depth, source, prefix, started, chain = []) {
    const parsed = parseTapePack(bytes);
    if (!prefix) {
      owner.role = "container";
      owner.analysis = { kind: "tapepack", format: "tapepack", app: false };
    }
    if (!parsed.ok) {
      const failure = `DECOMPRESSION_FAILED:tpk:${parsed.reason}`;
      if (!prefix) owner.decodeFailure = failure;
      return { ok: false, failure, app: true };
    }
    const records = parsed.effective.map((index) => {
      const entry = parsed.entries[index];
      return { entry, entryPath: entry.path, innerPath: prefix ? `${prefix}#${entry.path}` : entry.path, parents: new Map(), status: null, role: entry.role, class: null, depth: depth + 1 };
    });
    const container = { entriesByPath: new Map(records.map((record) => [record.entryPath, record])) };
    // Linked CSS for check Y6, read from this verified container (plain text entries only).
    container.readText = (entryPath) => {
      const record = container.entriesByPath.get(entryPath);
      return record && /\.css$/i.test(entryPath) ? isTextUtf8(tapePackEntryBytes(bytes, record.entry)) : null;
    };
    container.chain = [...chain, "tpk-entry"];
    container.started = started;
    let limit = null;
    for (const record of records) {
      owner.embedded.push(record);
      if (budget.signal.aborted) {
        record.status = "limit:LIMIT:site-deadline";
        limit ??= "LIMIT:site-deadline";
        continue;
      }
      if (!budget.registerPayloads(1)) {
        record.status = "limit:LIMIT:payload-count";
        limit ??= "LIMIT:payload-count";
        continue;
      }
      if (record.depth > limits.maxDepth) {
        record.status = "limit:LIMIT:depth";
        limit ??= "LIMIT:depth";
        continue;
      }
      const entrySource = { ...source, innerPath: record.innerPath, entryPath: record.entryPath, depth: record.depth, verification: "parent-container", container };
      await analyzeEntry(owner, record, tapePackEntryBytes(bytes, record.entry), entrySource);
      if (/^limit:/.test(record.status ?? "")) limit ??= record.status.slice(6);
      if (clock() - started > limits.payloadTimeoutMs) {
        limit ??= "LIMIT:timeout";
        break;
      }
    }
    if (limit) owner.limit ??= limit;
    const app = records.some((record) => record.class === "application" || record.class === "ambiguous" || /^failed|^limit/.test(record.status ?? ""));
    if (!prefix) owner.analysis.app = app;
    return { ok: true, app, limit };
  }

  async function analyzeEntry(owner, record, entryBytes, source) {
    if (record.role === "deletions" || record.role === "index") {
      record.class = "data";
      record.status = "data";
      return;
    }
    let bytes = entryBytes;
    const entryChain = [...(source.container?.chain ?? ["tpk-entry"])];
    const extension = lastExtension(record.entryPath);
    const gzipped = bytes.length >= 3 && bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 0x08;
    if (gzipped || [".gz", ".br", ".zz", ".deflate"].includes(extension)) {
      const selection = selectDecoder({ bytes, extension });
      if (!selection.encoding) {
        record.class = "ambiguous";
        record.status = `failed:${selection.reason}`;
        return;
      }
      // Integrity basis: the bytes are a range of the verified container.
      const payload = verifiedPayload(bytes, sha256Hex(bytes));
      let decodedCopy = null;
      const result = await withDecodedPayload(payload, { encoding: selection.encoding, budget: decodeBudget, depth: record.depth }, async (decoded) => {
        decodedCopy = decoded;
        return true;
      });
      if (!result.ok) {
        record.class = "ambiguous";
        record.status = /^LIMIT:/.test(result.reason) ? `limit:${result.reason}` : `failed:${result.reason}`;
        return;
      }
      bytes = decodedCopy;
      entryChain.push(selection.encoding);
    }
    if (tapePackVolumeEncoding(bytes) === "raw") {
      record.isContainer = true;
      const nested = await analyzeContainer(owner, bytes, record.depth, source, record.innerPath, clock(), entryChain);
      record.class = nested.ok ? "application" : "ambiguous";
      record.status = nested.ok ? (nested.limit ? `limit:${nested.limit}` : "not-inspected") : `failed:${nested.failure}`;
      return;
    }
    const innerName = record.entryPath.replace(/\.(?:gz|br|zz|deflate)$/i, "");
    const sniff = sniffDecoded(bytes, innerName);
    if (sniff.text !== null) {
      let kind = sniff.kind === "json" ? "json" : textKindFor(innerName);
      if (kind === "text") kind = "javascript";
      readText(sniff.text, kind, source);
    }
    if (["ambiguous", "compressed", "archive"].includes(sniff.kind)) {
      record.class = "ambiguous";
      record.status = "ambiguous";
      return;
    }
    const appByName = APPLICATION_INNER_EXTENSIONS.has(lastExtension(innerName)) || record.role === "boot-script";
    record.class = sniff.app || appByName || sniff.kind === "executable" ? "application" : "data";
    record.status = record.class === "application" ? "not-inspected" : "data";
    // S4: an application entry (or a manifest entry) is inspected under its
    // own logical path; its integrity derives from the verified container.
    const container = source.container;
    const entryInner = record.innerPath.replace(/\.(?:gz|br|zz|deflate)$/i, "");
    const unit = await inspectDecoded(owner, {
      innerName: `${owner.path}#${entryInner}`, sniff, bytes, signals: source.signals ?? 0, derivation: entryChain,
      verificationBasis: "parent-container", containerPath: owner.path, entryPath: record.innerPath,
      started: container?.started ?? clock(), application: record.class === "application",
      readSibling: async (target) => {
        const value = String(target ?? "");
        const relative = value.includes("#") ? value.slice(value.lastIndexOf("#") + 1) : value;
        return container?.readText?.(relative) ?? rootCss(value);
      },
    });
    if (unit) {
      record.unit = unit.key;
      record.status = unit.status === "COMPLETE" ? "inspected" : "inspection-incomplete";
    }
  }

  // S4: verified CSS from the inventory, for check Y6's linked-stylesheet reads.
  function rootCss(target) {
    const canonical = normalizePath(String(target ?? ""));
    const root = canonical && roots.get(canonical);
    return root && /\.css$/i.test(canonical) ? root.text : null;
  }

  /**
   * S4: inspects one decoded unit inside the decode callback (the bytes are
   * released when the callback returns). Application text in a scannable
   * format, or a JSON manifest, is inspected by the nine checks; application
   * content that cannot be inspected is recorded as an unsupported unit
   * (incomplete). Passive or data content is not a unit.
   */
  async function inspectDecoded(owner, { innerName, sniff, bytes, signals, derivation, verificationBasis, containerPath, entryPath, started, readSibling, application = null }) {
    if (!inspectUnit) return null;
    const shape = sniff.text !== null ? unitShape(innerName, sniff.kind) : null;
    const isApplication = application ?? (sniff.app || APPLICATION_INNER_EXTENSIONS.has(lastExtension(innerName) ?? ""));
    let logicalPath;
    let format;
    let text = null;
    if (shape && shape.format === "json") {
      // A JSON unit is inspected only as a manifest (it names payloads) or
      // as application content; pure data is parsed for the graph only.
      if (!signals && !isApplication) return null;
      ({ logicalPath, format } = shape);
      text = sniff.text;
    } else if (shape && isApplication) {
      ({ logicalPath, format } = shape);
      text = sniff.text;
    } else if (isApplication) {
      logicalPath = innerName;
      format = sniff.kind ?? "unknown"; // no supported format: incomplete
    } else {
      return null;
    }
    const derivedSha256 = sha256Hex(bytes);
    const key = `${logicalPath}|${format}|${derivedSha256}`;
    const existing = owner.units.find((unit) => unit.key === key);
    if (existing) return existing;
    const result = await inspectUnit({
      logicalPath, format, text, started, timeoutMs: limits.payloadTimeoutMs,
      shouldStop: () => budget.signal.aborted, readVerifiedFile: readSibling,
    });
    const unit = {
      key, logicalPath, format, derivedSha256, derivedBytes: bytes.length, derivation: derivation.join(">") || "none",
      verificationBasis, containerPath, entryPath, synthesized: Boolean(shape?.synthesized), status: result.status, result,
    };
    owner.units.push(unit);
    return unit;
  }

  // Breadth-first over current edges, so every node is first expanded at its
  // shortest depth. Nodes are processed one at a time in (depth, path) order,
  // which keeps the graph and every ceiling boundary deterministic.
  let cursor = 0;
  while (cursor < queue.length) {
    const level = queue.slice(cursor).filter((node) => !node.processed).sort((a, b) => a.depth - b.depth || byPath(a, b));
    cursor = queue.length;
    for (const node of level) {
      if (!node.processed) await processNode(node, true);
    }
  }
  // Payloads the current graph did not reach are still decoded (same budget)
  // to identify passive data, application code or release manifests; their
  // references are listings, never current edges.
  for (const node of [...nodes.values()].filter((entry) => !entry.processed).sort(byPath)) {
    node.depth = 1;
    await processNode(node, false);
  }

  // ------------------------------------------------------------ families (§11.2)
  const listers = new Set();
  for (const node of nodes.values()) for (const key of node.listings.keys()) listers.add(key);
  const isManifestNode = (node) => node.children.resolved > 0 || node.children.unresolved > 0 || listers.has(node.path);
  const isApplicationNode = (node) => Boolean(
    node.analysis?.app
    || isManifestNode(node)
    || APPLICATION_INNER_EXTENSIONS.has(innerExtension(node.path) ?? "")
    || node.content?.contentClass === "executable"
    || ((node.reached || node.p1Used) && ["module", "page", "style", "container", "executable"].includes(node.role)),
  );
  const families = new Map(); // key -> { basis, establishedBy }
  for (const node of [...nodes.values()].sort(byPath)) {
    if (!(node.reached || node.p1Used) || !isApplicationNode(node)) continue;
    const key = familyKey(node.path);
    if (!key || families.has(key)) continue;
    const roleFromManifest = [...node.parents.values()].some((parent) => parent.role && APPLICATION_ROLE_KEYS.has(String(parent.role).toLowerCase()));
    families.set(key, { basis: roleFromManifest ? "manifest-role" : node.analysis?.app ? "content" : "usage-and-path-pattern", establishedBy: node.path });
  }

  // ------------------------------------------------------------ obsolete releases (§11.2)
  const lowerKeys = (object) => JSON.stringify(Object.keys(object).map((key) => key.toLowerCase()).sort());
  const orderValue = (object) => {
    for (const field of ORDER_FIELDS) {
      const key = Object.keys(object).find((candidate) => candidate.toLowerCase() === field);
      if (key === undefined) continue;
      const value = object[key];
      if (typeof value === "number" && Number.isFinite(value)) return { field, value };
      if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(Date.parse(value))) return { field, value: Date.parse(value) };
    }
    return null;
  };
  const listsPayloads = (manifest) => {
    const node = nodes.get(manifest.path);
    if (node) return isManifestNode(node);
    return (roots.get(manifest.path)?.edges ?? 0) > 0;
  };
  const currentReleases = releaseManifests.filter((manifest) => manifest.current && !manifest.innerPath && listsPayloads(manifest));
  const obsoleteManifests = new Map(); // path -> { current, basis }
  for (const manifest of releaseManifests) {
    if (manifest.current || manifest.innerPath) continue;
    const owner = nodes.get(manifest.path);
    if (!owner || owner.reached || owner.p1Used || !owner.analysis || owner.decodeFailure || owner.limit || !listsPayloads(manifest)) continue;
    const peers = currentReleases.filter((current) => lowerKeys(current.json) === lowerKeys(manifest.json) && current.json.format === manifest.json.format);
    if (!peers.length) continue;
    const mine = orderValue(manifest.json);
    const older = Boolean(mine) && peers.every((peer) => {
      const theirs = orderValue(peer.json);
      return theirs && theirs.field === mine.field && mine.value < theirs.value;
    });
    const listedBy = [...owner.obsoleteListings].find((listing) => currentReleases.some((current) => current.path === listing));
    if (older || listedBy) {
      obsoleteManifests.set(manifest.path, {
        current: listedBy ?? peers[0].path,
        basis: listedBy ? `listed as superseded by the current release ${listedBy}` : `same release format as the current ${peers[0].path}, with an older ${mine.field}`,
      });
    }
  }
  const coveringMarker = (node) => markers.find((marker) => node.path.startsWith(marker.prefix)) ?? null;

  // Directory association (refinement A): a location (directory plus the
  // compression/container suffix chain, e.g. "code/|.gz.bin") from which the
  // application demonstrably consumes a payload: one reached by a verified
  // reference or shown used by Priority 1 evidence.
  const PAYLOAD_SUFFIX_CHAIN = new Set([".gz", ".br", ".zz", ".deflate", ".tpk", ".zst", ".xz", ".bz2", ".bin"]);
  const locationKey = (filePath) => {
    const chain = extensionChain(filePath);
    const suffix = [];
    while (chain.length && PAYLOAD_SUFFIX_CHAIN.has(chain.at(-1))) suffix.unshift(chain.pop());
    return suffix.length ? `${dirOf(filePath)}|${suffix.join("")}` : null;
  };
  const consumedLocations = new Set();
  for (const node of nodes.values()) {
    if (!(node.reached || node.p1Used)) continue;
    const key = locationKey(node.path);
    if (key) consumedLocations.add(key);
  }

  // ------------------------------------------------------------ outcomes
  const statusFor = (node, factReplacement) => (CANDIDATE_OUTCOMES[node.file.status]?.effect === "fact" ? factReplacement : node.file.status);
  let applicationNodes = 0;
  let unresolvedNodes = 0;
  let embeddedNodes = 0;
  let obsoleteNodes = 0;
  let inspectedNodes = 0;
  // Statuses an S4 inspection may replace: the uninspected application states.
  const INSPECTION_REPLACEABLE = new Set([
    FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_APP, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_USED,
    FILE_DOWNLOAD_STATUS.SKIPPED_AMBIGUOUS, FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED_TEXT,
  ]);
  const familyKeysUsed = new Set();
  for (const node of [...nodes.values()].sort(byPath)) {
    let outcome;
    let status = node.file.status;
    const key = familyKey(node.path);
    const family = key && families.has(key) ? { id: key, ...families.get(key) } : null;
    const current = node.reached || node.p1Used;
    const marker = current ? null : coveringMarker(node);
    const obsoleteBy = current || marker ? null
      : obsoleteManifests.has(node.path) ? node.path
        : node.listings.size && [...node.listings.keys()].every((listing) => obsoleteManifests.has(listing)) ? [...node.listings.keys()].sort()[0] : null;
    // Refinement A (final): relevance needs evidence that ties a consumer to
    // THIS payload: reached by a verified reference (manifest, loader path,
    // fetch-to-decode pathway), Priority 1 usage evidence, a demonstrated
    // application family, a dynamic loader prefix covering it, a directory
    // association with a payload the application demonstrably consumes, or
    // a name that marks it as code. A decoder somewhere in the site's code
    // is NOT enough on its own; a payload with no such tie keeps its visible
    // prior status.
    const relevant = current || Boolean(family) || Boolean(marker)
      || consumedLocations.has(locationKey(node.path))
      || APPLICATION_INNER_EXTENSIONS.has(innerExtension(node.path) ?? "");
    const nodeIssue = (code, detail) => {
      node.issues.push(issue(code, detail));
      addReason(code, node.path, detail);
    };
    if (node.limit) {
      outcome = `limit:${node.limit}`;
      nodeIssue(GRAPH_REASON.LIMIT, node.limit);
      status = statusFor(node, node.limit === "LIMIT:payload-bytes" ? FILE_DOWNLOAD_STATUS.DECOMPRESSED_TOO_LARGE : FILE_DOWNLOAD_STATUS.GRAPH_LIMIT_REACHED);
    } else if (node.unverified) {
      outcome = "unverified";
      if (node.reached) nodeIssue(GRAPH_REASON.CHILD_UNVERIFIED, node.file.status);
    } else if (node.unavailable) {
      outcome = "stored-content-unavailable";
      nodeIssue(GRAPH_REASON.STORED_CONTENT_UNAVAILABLE, "stored bytes are missing or no longer match the on-chain fingerprint");
      status = statusFor(node, FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED);
    } else if (node.hashMismatch) {
      outcome = "manifest-hash-mismatch";
      nodeIssue(GRAPH_REASON.MANIFEST_HASH_MISMATCH, node.hashMismatch);
      status = statusFor(node, FILE_DOWNLOAD_STATUS.MANIFEST_HASH_MISMATCH);
    } else if (node.decodeFailure) {
      if (relevant) {
        outcome = "decode-failed";
        nodeIssue(/tpk/.test(node.decodeFailure) ? GRAPH_REASON.CONTAINER_INVALID : GRAPH_REASON.DECOMPRESSION_FAILED, node.decodeFailure);
        status = statusFor(node, FILE_DOWNLOAD_STATUS.DECOMPRESSION_FAILED);
      } else {
        // Demonstrably unrelated malformed content: it keeps its visible
        // (not passive, not obsolete) Priority 1 status; the failure is
        // recorded in provenance, not as a graph reason.
        outcome = "decode-failed-unrelated";
      }
    } else if (node.content && ["executable", "archive"].includes(node.content.contentClass)) {
      // ZIP/TAR are not extracted (deferred); WebAssembly is not inspected.
      // Reached by the graph means consumed as application content.
      outcome = node.reached ? "used-by-graph" : node.p1Used ? "used" : "not-reached";
      if (node.reached) status = statusFor(node, node.content.contentClass === "executable" ? FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE_USED : FILE_DOWNLOAD_STATUS.SKIPPED_ARCHIVE_USED);
      if (current) applicationNodes += 1;
    } else if (node.unsupported) {
      outcome = relevant ? "unsupported" : "unsupported-unrelated";
      if (relevant) {
        nodeIssue(GRAPH_REASON.DECODER_UNSUPPORTED, node.content?.format ?? null);
        status = statusFor(node, FILE_DOWNLOAD_STATUS.DECODER_UNSUPPORTED);
      }
    } else if (node.analysis) {
      const application = isApplicationNode(node);
      if (current) {
        outcome = application ? "application" : "data";
        status = statusFor(node, application ? FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_APP : FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
        if (application) applicationNodes += 1;
        for (const record of node.embedded) {
          if (record.status === "ambiguous") nodeIssue(GRAPH_REASON.CHILD_CONTENT_UNRESOLVED, `${record.innerPath}: content is not a recognised format`);
        }
      } else if (obsoleteBy) {
        outcome = "obsolete";
        status = statusFor(node, FILE_DOWNLOAD_STATUS.SKIPPED_OBSOLETE_RELEASE);
        obsoleteNodes += 1;
      } else if (family) {
        outcome = "family-unresolved";
        nodeIssue(GRAPH_REASON.FAMILY_UNRESOLVED, `member of ${family.id}, established by ${family.establishedBy}`);
        status = statusFor(node, FILE_DOWNLOAD_STATUS.PAYLOAD_FAMILY_UNRESOLVED);
      } else if (marker && application) {
        outcome = "dynamic-unresolved";
        nodeIssue(GRAPH_REASON.DYNAMIC_REFERENCE_UNRESOLVED, `${marker.source} builds "${marker.prefix}…" for ${marker.sink}`);
        status = statusFor(node, FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED);
      } else if (application) {
        outcome = "unresolved";
        nodeIssue(GRAPH_REASON.PAYLOAD_UNRESOLVED, `own content is ${node.analysis.kind}`);
        status = statusFor(node, FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED);
      } else {
        outcome = "data";
        status = statusFor(node, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_DATA);
      }
    } else if (node.content?.contentClass === "ambiguous") {
      outcome = "ambiguous";
      if (node.reached) nodeIssue(GRAPH_REASON.CHILD_CONTENT_UNRESOLVED, "content is not a recognised format");
    } else {
      outcome = node.content?.contentClass ?? "not-processed";
    }
    for (const record of node.embedded) {
      if (/^failed/.test(record.status ?? "")) nodeIssue(GRAPH_REASON.CONTAINER_INVALID, `${record.innerPath}: ${record.status}`);
    }
    if (family && (outcome === "application" || outcome === "family-unresolved")) familyKeysUsed.add(family.id);
    if (["family-unresolved", "dynamic-unresolved", "unresolved"].includes(outcome)) unresolvedNodes += 1;
    embeddedNodes += node.embedded.length;
    node.outcome = outcome;
    node.newStatus = status;
    node.statusWithoutInspection = status;
    // S4: a reached (or Priority-1-used) application payload whose every
    // required derived unit completed all nine checks, with no graph issue,
    // limit, decode failure or mismatch, may claim INSPECTED_DECOMPRESSED.
    // Phase 4 accepts the claim only against the persisted, current results.
    node.inspectionState = node.units.length ? "incomplete" : "not-inspected";
    if (inspectUnit && outcome === "application" && current && INSPECTION_REPLACEABLE.has(status)) {
      const entriesNeeded = node.embedded.filter((record) => record.class === "application" && !record.isContainer);
      const entriesClean = node.embedded.every((record) => !/^failed|^limit|^ambiguous/.test(record.status ?? "") && record.class !== "ambiguous");
      const unitsNeeded = node.embedded.length ? entriesNeeded.length : 1;
      const complete = node.units.length > 0
        && node.units.length >= unitsNeeded
        && entriesNeeded.every((record) => record.status === "inspected")
        && node.units.every((unit) => unit.status === "COMPLETE");
      if (complete && entriesClean && !node.limit && !node.decodeFailure && !node.hashMismatch && !node.unavailable && node.issues.length === 0) {
        node.newStatus = FILE_DOWNLOAD_STATUS.INSPECTED_DECOMPRESSED;
        node.inspectionState = "inspected";
        inspectedNodes += 1;
      }
    }
    node.familyInfo = family ? { id: family.id, basis: current ? family.basis : "path-pattern", observed: current, establishedBy: family.establishedBy } : null;
    node.obsoleteInfo = outcome === "obsolete" ? { release: obsoleteBy, basis: obsoleteManifests.get(obsoleteBy)?.basis ?? "listed only by an obsolete release manifest", current: obsoleteManifests.get(obsoleteBy)?.current ?? null } : null;
  }
  for (const canonical of [...aliased].sort()) addReason(GRAPH_REASON.CHILD_AMBIGUOUS, canonical, "two inventory records share this canonical path");

  // ------------------------------------------------------------ root paths (shortest-path DAG)
  const labelFor = (parent) => {
    if (parent.innerPath) return `${parent.path}#${parent.innerPath}`;
    const key = String(parent.via?.key ?? "");
    if (parent.via?.kind === "inline-json" && key.startsWith("#") && !key.startsWith("#inline")) return `${parent.path}${key.split(".")[0]}`;
    return parent.path;
  };
  const sortedParents = (node) => [...node.parents.values()].sort((a, b) => a.depth - b.depth || (labelFor(a) < labelFor(b) ? -1 : labelFor(a) > labelFor(b) ? 1 : 0));
  const pathMemo = new Map();
  const rootPathsOf = (node) => {
    if (pathMemo.has(node.path)) return pathMemo.get(node.path);
    pathMemo.set(node.path, { paths: [], count: 0 }); // cycle guard
    const paths = [];
    let count = 0;
    for (const parent of sortedParents(node).filter((entry) => entry.depth < node.depth)) {
      if (parent.depth === 0) {
        count = Math.min(Number.MAX_SAFE_INTEGER, count + 1);
        if (paths.length < MAX_ROOT_PATHS) paths.push([labelFor(parent), node.path]);
        continue;
      }
      const owner = nodes.get(parent.path);
      if (!owner) continue;
      const upstream = rootPathsOf(owner);
      count = Math.min(Number.MAX_SAFE_INTEGER, count + upstream.count);
      for (const pathList of upstream.paths) {
        if (paths.length >= MAX_ROOT_PATHS) break;
        paths.push([...pathList, ...(parent.innerPath ? [labelFor(parent)] : []), node.path]);
      }
    }
    const result = { paths, count };
    pathMemo.set(node.path, result);
    return result;
  };

  // ------------------------------------------------------------ provenance
  const updates = [];
  for (const node of [...nodes.values()].sort(byPath)) {
    const paths = node.reached ? rootPathsOf(node) : { paths: [], count: 0 };
    const listings = [...node.listings.values(), ...node.possible.values()]
      .map(({ source, reference }) => ({ path: source.path, innerPath: source.innerPath, fingerprint: source.fingerprint, verification: source.verification, edge: source.current && !node.listings.has(identityOf(source)) ? "possible-reference" : "listing", via: reference.via, occurrences: 1, depth: null }))
      .sort((a, b) => (a.edge < b.edge ? -1 : a.edge > b.edge ? 1 : labelFor(a) < labelFor(b) ? -1 : 1));
    updates.push({
      path: node.file.path,
      status: node.newStatus,
      provenance: buildProvenanceRecord({
        graphRun,
        node: {
          path: node.path,
          role: node.role ?? (node.analysis?.kind === "json" ? "data" : node.content?.contentClass === "archive" ? "container" : "unknown"),
          contentClass: node.analysis?.kind ?? node.content?.contentClass ?? null,
          format: node.analysis?.format ?? node.content?.format ?? null,
          encoding: node.encoding,
          depth: node.depth,
          reached: node.reached,
          outcome: node.outcome,
          status: node.newStatus,
          family: node.familyInfo,
          obsolete: node.obsoleteInfo,
          inspection: node.inspectionState,
        },
        inspection: node.units.length
          ? { rulesetVersion, units: node.units, unitsDigest: derivedUnitsDigest(node.units) }
          : null,
        verification: { basis: "on-chain-fingerprint", fingerprint: node.file.fingerprint ?? null, contentSha256: node.unverified || node.unavailable ? null : node.file.fingerprint ?? null },
        parents: [...sortedParents(node), ...listings],
        rootPaths: paths.paths,
        rootPathCount: paths.count,
        children: node.children,
        embedded: node.embedded.map((record) => ({
          innerPath: record.innerPath, role: record.role, class: record.class, status: record.status,
          offset: record.entry?.offset ?? null, length: record.entry?.length ?? null, depth: record.depth, verification: "parent-container",
          parents: [...record.parents.values()],
        })),
        issues: node.issues,
      }),
      // S4: full unit results (checks, findings, evidence) for persistence,
      // and the status to fall back to if they cannot be persisted.
      units: node.units,
      statusWithoutInspection: node.statusWithoutInspection,
    });
  }
  for (const root of roots.values()) {
    if (!root.edges && !root.issues.length) continue;
    updates.push({
      path: root.file.path,
      status: root.file.status,
      provenance: buildProvenanceRecord({
        graphRun,
        node: { path: root.path, role: rootRole(root.path), contentClass: "text", format: textKindFor(root.path), encoding: null, depth: 0, reached: true, outcome: "root", status: root.file.status, family: null, obsolete: null },
        verification: { basis: "on-chain-fingerprint", fingerprint: root.file.fingerprint, contentSha256: root.file.fingerprint },
        parents: [],
        rootPaths: [],
        rootPathCount: 0,
        children: root.children,
        embedded: [],
        issues: root.issues,
      }),
    });
  }

  const summary = {
    status: reasonCount ? GRAPH_STATUS.PARTIAL : GRAPH_STATUS.COMPLETE,
    graphRun,
    roots: roots.size,
    rootsWithEdges: [...roots.values()].filter((root) => root.edges > 0).length,
    nodes: budget.stats().payloads,
    inventoryNodes: nodes.size,
    embeddedNodes,
    reachedNodes: [...nodes.values()].filter((node) => node.reached).length,
    applicationNodes,
    // S3 never inspects decoded content: every application node waits for S4.
    uninspectedApplicationNodes: applicationNodes,
    unresolvedNodes,
    families: familyKeysUsed.size,
    familyKeys: [...familyKeysUsed].sort().slice(0, MAX_FAMILIES_LISTED),
    obsoleteReleaseManifests: obsoleteManifests.size,
    obsoleteNodes,
    // S4: nodes whose every required derived unit completed all nine checks.
    inspectedNodes,
    derivedUnits: [...nodes.values()].reduce((sum, node) => sum + node.units.length, 0),
    dynamicMarkers: markers.length,
    decodedBytes: budget.stats().bytes,
    reasonCount,
  };
  return { status: summary.status, reasons, reasonCount, updates, summary };
}
