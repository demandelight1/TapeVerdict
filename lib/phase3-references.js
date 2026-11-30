// Static, literal reference extraction and safe child resolution for the
// R-13a payload graph (Phase 9, stage S3; R13-R23-DESIGN.md §3.2, §3.4).
// Pure: nothing is fetched, executed, rendered or written. Every reference
// carries the evidence location (kind, key or offset) it was found at.
//
// Sources: JSON (manifest files, inline JSON in verified HTML, decoded JSON),
// quoted string literals and template-literal heads in JavaScript, HTML and
// SVG, and CSS url()/@import literals. A string is only ever a CANDIDATE
// reference; the graph decides whether it names a file of the same site.
import { normalizePath } from "../TapeKit/kernel/src/index.js";

export const REFERENCE_LIMITS = Object.freeze({
  maxReferencesPerText: 100_000,
  maxJsonValues: 200_000,
  maxJsonDepth: 64,
  maxReferenceLength: 1024,
  sinkWindow: 160,
});

// Manifest keys that put a listed file in an application-code role (§11.2 a).
export const APPLICATION_ROLE_KEYS = Object.freeze(new Set([
  "modules", "module", "pages", "page", "styles", "style", "app", "entry", "entries", "code", "scripts", "script",
  "chunks", "chunk", "bundles", "bundle", "workers", "worker", "boot",
]));
// Inner extensions that mark a payload as code or markup (§3.6 a).
export const APPLICATION_INNER_EXTENSIONS = Object.freeze(new Set([".js", ".mjs", ".cjs", ".html", ".htm", ".css", ".svg", ".wasm", ".jsx", ".ts", ".tsx"]));
// Compression and container suffixes that make a path "payload-shaped".
const PAYLOAD_SUFFIXES = new Set([".gz", ".br", ".zz", ".deflate", ".zst", ".xz", ".bz2", ".tpk", ".wasm", ".zip", ".tgz", ".tar", ".7z", ".rar", ".svgz"]);
const ENCODING_NAMES = new Map([
  ["gzip", "gzip"], ["gz", "gzip"], ["br", "brotli"], ["brotli", "brotli"], ["deflate", "deflate-raw"], ["deflate-raw", "deflate-raw"],
  ["raw-deflate", "deflate-raw"], ["zlib", "zlib"],
]);
const SINK = /\b(?:fetch|import|importScripts|Worker|SharedWorker)\s*\(|\bnew\s+URL\s*\(|\.open\s*\(/g;
const INLINE_JSON_TYPES = new Set(["application/json", "application/ld+json", "importmap", "application/importmap+json"]);

/** The extension chain after the last directory, lower-case: "a.js.gz.bin" -> [".js", ".gz", ".bin"]. */
export function extensionChain(filePath) {
  const name = String(filePath).split("/").pop().toLowerCase();
  const parts = name.split(".");
  return parts.length > 1 ? parts.slice(1).map((part) => `.${part}`) : [];
}

/** True when the path's suffix names a compressed, container, archive or executable payload (optionally followed by .bin). */
export function isPayloadShaped(filePath) {
  const chain = extensionChain(filePath);
  if (chain.at(-1) === ".bin") chain.pop();
  return PAYLOAD_SUFFIXES.has(chain.at(-1));
}

/** The inner (decoded) extension of a payload: "code/app.1a2b.js.gz.bin" -> ".js"; null when none. */
export function innerExtension(filePath) {
  const chain = extensionChain(filePath);
  if (chain.at(-1) === ".bin") chain.pop();
  while (chain.length && PAYLOAD_SUFFIXES.has(chain.at(-1)) && chain.at(-1) !== ".wasm") chain.pop();
  return chain.at(-1) ?? null;
}

const isHashSegment = (segment) => /^[0-9a-f]{6,}$/i.test(segment);

/**
 * The naming-pattern family key of a payload path (§11.2 b): its directory,
 * whether its name has a hash segment, its inner extension and its
 * compression suffixes. "code/app.350552768bc9af1704fc.js.gz.bin" ->
 * "code/*.<hash>.js.gz.bin". Null for a path with no payload suffix.
 */
export function familyKey(filePath) {
  if (!isPayloadShaped(filePath)) return null;
  const segments = String(filePath).split("/");
  const name = segments.pop();
  const parts = name.split(".");
  const suffix = [];
  while (parts.length > 1) {
    const last = `.${parts.at(-1).toLowerCase()}`;
    if (last === ".bin" || PAYLOAD_SUFFIXES.has(last) || APPLICATION_INNER_EXTENSIONS.has(last) || [".json", ".txt", ".csv", ".xml", ".map"].includes(last)) {
      suffix.unshift(last);
      parts.pop();
    } else break;
  }
  const hash = parts.length > 1 && isHashSegment(parts.at(-1)) ? ".<hash>" : "";
  const directory = segments.length ? `${segments.join("/")}/` : "";
  return `${directory}*${hash}${suffix.join("")}`;
}

function encodingFromHint(object) {
  if (!object || typeof object !== "object") return null;
  if (object.gzip === true) return "gzip";
  for (const field of ["encoding", "compression", "contentEncoding", "codec"]) {
    const value = typeof object[field] === "string" ? object[field].trim().toLowerCase() : null;
    if (value && ENCODING_NAMES.has(value)) return ENCODING_NAMES.get(value);
  }
  return null;
}

const hexHash = (value) => {
  const text = typeof value === "string" ? value.trim().toLowerCase().replace(/^0x/, "") : "";
  return /^[0-9a-f]{64}$/.test(text) ? `0x${text}` : null;
};

/**
 * Walks parsed JSON and returns every string value as a candidate reference
 * with its key path, the application role (first role key on the path) and
 * any sibling integrity/encoding hints. Bounded by value count and depth.
 */
export function referencesFromJson(value, { viaKind = "json-key", baseOffset = null, limits = REFERENCE_LIMITS } = {}) {
  const references = [];
  let visited = 0;
  let truncated = false;
  const walk = (node, keys, depth, parent) => {
    if (truncated) return;
    visited += 1;
    if (visited > limits.maxJsonValues || depth > limits.maxJsonDepth) {
      truncated = true;
      return;
    }
    if (typeof node === "string") {
      if (node.length === 0 || node.length > limits.maxReferenceLength) return;
      const role = keys.map((key) => String(key).toLowerCase()).find((key) => APPLICATION_ROLE_KEYS.has(key)) ?? null;
      const field = keys.at(-1);
      const hints = parent && typeof parent === "object" && !Array.isArray(parent) && ["path", "src", "href", "url", "file"].includes(String(field))
        ? {
          encoding: encodingFromHint(parent),
          gzipDeclared: typeof parent.gzip === "boolean" ? parent.gzip : null,
          sha256: hexHash(parent.sha256),
          rawSha256: hexHash(parent.rawSha256),
        }
        : null;
      references.push({ ref: node, via: { kind: viaKind, key: keys.join(".").slice(0, 200), offset: baseOffset }, role, hints, context: "manifest" });
      if (references.length >= limits.maxReferencesPerText) truncated = true;
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, [...keys, index], depth + 1, node));
    } else if (node && typeof node === "object") {
      for (const [key, item] of Object.entries(node)) walk(item, [...keys, key], depth + 1, node);
    }
  };
  walk(value, [], 0, null);
  // A manifest may state its own path base; when it does, that base decides.
  const base = explicitManifestBase(value);
  if (base !== null) for (const reference of references) reference.base = base;
  return { references, truncated };
}

const BASE_FIELDS = ["base", "baseUrl", "baseURL", "basePath", "publicPath", "assetBase", "assetsBase"];
/** The path base a JSON manifest declares at its top level, or null. */
export function explicitManifestBase(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  for (const field of BASE_FIELDS) {
    if (typeof value[field] === "string" && value[field].trim() && value[field].length <= 1024) return value[field].trim();
  }
  return null;
}

// Loading and consumption contexts for a string literal (refinement B). A
// literal is an application reference only in one of these contexts; a bare
// string that merely contains a file name is a possible reference.
//   load   - the platform loads it as code: static/dynamic import, <script
//            src>, module preload, Worker, importScripts, service worker.
//   fetch  - fetched or addressed (fetch, XHR, new URL): an application
//            reference only when the same verified file can consume the
//            payload kind (decoder, WebAssembly, archive, TapePack, or code
//            built from fetched bytes).
//   asset  - an ordinary image, media, stylesheet, link or document
//            reference: never application-code consumption.
// module: true when the literal resolves against its own module/script URL
// (import specifiers, import(), importScripts, new URL(x, import.meta.url));
// otherwise it resolves against the document that runs the code.
const IMPORT_CALL = /\bimport\s*\(\s*$/;
const STATIC_IMPORT = /(?:^|[;\s}{)])(?:import|export)\b[^;'"`]*?\bfrom\s*$|(?:^|[;\s}{)])import\s*$/;
const WORKER_CALL = /\bnew\s+(?:Shared)?Worker\s*\(\s*$/;
const WORKER_URL = /\bnew\s+(?:Shared)?Worker\s*\(\s*new\s+URL\s*\(\s*$/;
const IMPORT_SCRIPTS = /\bimportScripts\s*\([^)]*$/;
const SERVICE_WORKER = /\bserviceWorker\s*\.\s*register\s*\(\s*$/;
const FETCH_CALL = /\bfetch\s*\(\s*$|\.open\s*\(\s*["'][A-Za-z]+["']\s*,\s*$|\bnew\s+URL\s*\(\s*$/;
const META_URL_AFTER = /^\s*,\s*import\.meta\.url\b/;

function tagAround(text, start) {
  const open = text.lastIndexOf("<", start);
  if (open === -1 || text.lastIndexOf(">", start) > open) return null;
  const close = text.indexOf(">", start);
  return text.slice(open, close === -1 ? text.length : close + 1);
}
const attribute = (tag, name) => {
  const match = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return match ? (match[1] ?? match[2] ?? match[3] ?? "").toLowerCase() : null;
};

/** The loading context of the literal at [start, end) in a verified text. */
export function literalContext(text, start, end, kind) {
  const before = text.slice(Math.max(0, start - 160), start);
  const after = text.slice(end, end + 40);
  if (kind === "html" || kind === "svg") {
    const tag = tagAround(text, start);
    if (tag) {
      const name = tag.match(/^<\s*([a-z][\w-]*)/i)?.[1]?.toLowerCase() ?? "";
      if (name === "script" && /\bsrc\s*=\s*$/i.test(before)) return { context: "load", loader: "script-src", module: false };
      if (name === "link" && /\bhref\s*=\s*$/i.test(before)) {
        const rel = attribute(tag, "rel") ?? "";
        const as = attribute(tag, "as") ?? "";
        if (/\bmodulepreload\b/.test(rel)) return { context: "load", loader: "modulepreload", module: false };
        if (/\b(?:preload|prefetch)\b/.test(rel) && ["script", "worker", "sharedworker", "serviceworker"].includes(as)) return { context: "load", loader: `preload-${as}`, module: false };
      }
      return { context: "asset", loader: `${name || "tag"}-attribute`, module: false };
    }
  }
  if (IMPORT_CALL.test(before)) return { context: "load", loader: "dynamic-import", module: true };
  if (STATIC_IMPORT.test(before)) return { context: "load", loader: "static-import", module: true };
  if (WORKER_URL.test(before) && META_URL_AFTER.test(after)) return { context: "load", loader: "worker", module: true };
  if (WORKER_CALL.test(before)) return { context: "load", loader: "worker", module: false };
  if (IMPORT_SCRIPTS.test(before)) return { context: "load", loader: "importScripts", module: true };
  if (SERVICE_WORKER.test(before)) return { context: "load", loader: "service-worker", module: false };
  if (FETCH_CALL.test(before)) return { context: "fetch", loader: "fetch", module: /\bnew\s+URL\s*\(\s*$/.test(before) && META_URL_AFTER.test(after) };
  return { context: "literal", loader: null, module: false };
}

/**
 * A verified TapePack loader (the @tapepack/core shape observed on TapeOut
 * sites): it checks the TPK1 magic and declares a volume table
 * `G = [[name, flags], ...]`, flag bit 1 meaning a gzip volume. Returns the
 * volumes, or null when the text is not such a loader.
 */
export function tapePackLoaderVolumes(text) {
  const source = String(text);
  if (!/0x54504b31|\b1414548273\b/i.test(source)) return null;
  // The table is recognised by its shape, not its variable name (minified
  // copies rename it): an array of [ "<name>.tpk", flags, ... ] entries.
  const table = source.match(/[\w$]+\s*=\s*(\[\s*\[\s*"[^"\n]{1,200}\.tpk"\s*,[\s\S]*?\]\s*\])\s*[;,)]/);
  if (!table) return null;
  let parsed;
  try {
    parsed = JSON.parse(table[1]);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed
    .filter((entry) => Array.isArray(entry) && typeof entry[0] === "string" && entry.length <= 3)
    .filter((entry) => entry[2] === undefined || entry[2] === 0 || entry[2] === null) // embedded volumes are not fetched
    .map((entry, index) => ({ name: entry[0], gzip: (Number(entry[1]) & 1) === 1, offset: table.index, index }));
}

/** The TapePack prefix a page declares (`TPK = [pagePath, prefix]`), or null. */
export function tapePackPagePrefix(html) {
  const match = String(html).match(/\bTPK\s*=\s*(\[[^\]]*\])/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]);
    return Array.isArray(parsed) && typeof parsed[1] === "string" ? parsed[1] : "";
  } catch {
    return null;
  }
}

/** The <base href> of an HTML document: { value } when present, else null. */
export function htmlBaseHref(html) {
  const match = String(html).match(/<base\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  return match ? { value: match[1] ?? match[2] ?? match[3] ?? "" } : null;
}

function unescapeLiteral(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (match, code) => {
    if (code.startsWith("u{")) return String.fromCodePoint(Number.parseInt(code.slice(2, -1), 16));
    if (code.startsWith("u") && code.length === 5) return String.fromCharCode(Number.parseInt(code.slice(1), 16));
    if (code.startsWith("x")) return String.fromCharCode(Number.parseInt(code.slice(1), 16));
    return { n: "\n", t: "\t", r: "\r", 0: "\0" }[code] ?? code;
  });
}

/**
 * Quoted string literals ('...', "...") and template literals in JavaScript,
 * HTML or SVG text. A template literal yields its head (the text before the
 * first ${) as a dynamic candidate. Returns { references, dynamicHeads }.
 */
export function literalsFromCode(text, { viaKind = "js-literal", kind = "javascript", limits = REFERENCE_LIMITS } = {}) {
  const references = [];
  const dynamicHeads = [];
  const pattern = /(["'])((?:\\.|(?!\1)[^\\\r\n]){1,1024})\1|`((?:\\.|[^\\`]){0,4096})`/g;
  let match;
  let truncated = false;
  while ((match = pattern.exec(text)) !== null) {
    if (references.length + dynamicHeads.length >= limits.maxReferencesPerText) {
      truncated = true;
      break;
    }
    const offset = match.index;
    if (match[2] !== undefined) {
      const value = unescapeLiteral(match[2]);
      const after = text.slice(pattern.lastIndex, pattern.lastIndex + 8);
      if (/^\s*\+/.test(after)) dynamicHeads.push({ head: value, offset, via: { kind: "concatenation", key: null, offset } });
      const found = literalContext(text, offset, pattern.lastIndex, kind);
      references.push({ ref: value, via: { kind: viaKind, key: found.loader, offset }, role: null, hints: null, context: found.context, module: found.module });
    } else if (match[3] !== undefined) {
      const body = match[3];
      const cut = body.indexOf("${");
      const found = literalContext(text, offset, pattern.lastIndex, kind);
      if (cut === -1) references.push({ ref: unescapeLiteral(body), via: { kind: viaKind, key: found.loader, offset }, role: null, hints: null, context: found.context, module: found.module });
      else dynamicHeads.push({ head: unescapeLiteral(body.slice(0, cut)), offset, via: { kind: "template", key: null, offset } });
    }
  }
  return { references, dynamicHeads, truncated };
}

/** CSS url(...) and @import literals. */
export function referencesFromCss(text) {
  const references = [];
  for (const match of String(text).matchAll(/url\(\s*(["']?)([^"')\s]{1,1024})\1\s*\)|@import\s+(["'])([^"']{1,1024})\3/gi)) {
    const value = match[2] ?? match[4];
    // Stylesheet and asset references, never application-code consumption.
    references.push({ ref: value, via: { kind: match[2] !== undefined ? "css-url" : "css-import", key: null, offset: match.index }, role: null, hints: null, context: "asset" });
  }
  return { references, dynamicHeads: [], truncated: false };
}

/** Inline JSON blocks of verified HTML: <script type="application/json|importmap|..."> with their offsets. */
export function inlineJsonBlocks(html) {
  const blocks = [];
  for (const match of String(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const type = match[1].match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const value = (type?.[1] ?? type?.[2] ?? type?.[3] ?? "").trim().toLowerCase();
    if (!INLINE_JSON_TYPES.has(value)) continue;
    const id = match[1].match(/\bid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    blocks.push({ id: id?.[1] ?? id?.[2] ?? id?.[3] ?? null, text: match[2], offset: match.index + match[0].indexOf(">") + 1 });
  }
  return blocks;
}

/** Where dynamic path construction reaches a loading sink (§3.2): heads within the sink window after fetch(, import(, new URL(, .open(, Worker(. */
function dynamicMarkers(text, dynamicHeads, limits) {
  const sinks = [];
  for (const match of String(text).matchAll(SINK)) sinks.push({ offset: match.index, sink: match[0].replace(/\s+/g, "") });
  if (!sinks.length) return [];
  return dynamicHeads
    .filter((head) => head.head.length >= 1)
    .map((head) => {
      const sink = sinks.find((entry) => entry.offset <= head.offset && head.offset - entry.offset <= limits.sinkWindow);
      return sink ? { head: head.head, offset: head.offset, sink: sink.sink, via: head.via } : null;
    })
    .filter(Boolean);
}

/**
 * All candidate references in one verified text. kind: "json", "html",
 * "svg", "javascript", "css" or "text" (unknown text is read like code).
 * Returns { references, markers, malformedJson, truncated }.
 */
export function extractReferences(text, kind, { limits = REFERENCE_LIMITS } = {}) {
  const source = String(text);
  if (kind === "json") {
    try {
      const parsed = JSON.parse(source.replace(/^﻿/, ""));
      const result = referencesFromJson(parsed, { limits });
      return { references: result.references, markers: [], malformedJson: false, truncated: result.truncated, json: parsed };
    } catch {
      return { references: [], markers: [], malformedJson: true, truncated: false, json: undefined };
    }
  }
  if (kind === "css") return { ...referencesFromCss(source), markers: [], malformedJson: false };
  const references = [];
  let truncated = false;
  const inline = [];
  // Inline JSON is read once, as a manifest; its text is blanked (offsets
  // kept) before the literal pass so its strings are not counted twice.
  let literalSource = source;
  if (kind === "html" || kind === "svg") {
    for (const block of inlineJsonBlocks(source)) {
      literalSource = literalSource.slice(0, block.offset) + " ".repeat(block.text.length) + literalSource.slice(block.offset + block.text.length);
      try {
        const parsed = JSON.parse(block.text);
        const result = referencesFromJson(parsed, { viaKind: "inline-json", baseOffset: block.offset, limits });
        for (const reference of result.references) {
          reference.via.key = `${block.id ? `#${block.id}` : "#inline"}${reference.via.key ? `.${reference.via.key}` : ""}`.slice(0, 200);
          references.push(reference);
        }
        inline.push({ id: block.id, json: parsed, offset: block.offset });
        truncated ||= result.truncated;
      } catch {
        // Malformed inline JSON is not a manifest; its strings are still read below as literals.
      }
    }
  }
  const literals = literalsFromCode(literalSource, { viaKind: kind === "html" || kind === "svg" ? "html-literal" : "js-literal", kind: kind === "html" || kind === "svg" ? kind : "javascript", limits });
  references.push(...literals.references);
  return {
    references,
    markers: dynamicMarkers(literalSource, literals.dynamicHeads, limits),
    malformedJson: false,
    truncated: truncated || literals.truncated,
    inline,
    baseHref: kind === "html" || kind === "svg" ? htmlBaseHref(source) : null,
    tapePackVolumes: kind === "html" || kind === "svg" ? null : tapePackLoaderVolumes(source),
    tapePackPrefix: kind === "html" || kind === "svg" ? tapePackPagePrefix(source) : null,
  };
}

/** The text kind for a path, from its (inner) extension. */
export function textKindFor(filePath) {
  const extension = innerExtension(filePath) ?? extensionChain(filePath).at(-1) ?? "";
  if ([".html", ".htm"].includes(extension)) return "html";
  if (extension === ".svg") return "svg";
  if ([".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx"].includes(extension)) return "javascript";
  if (extension === ".css") return "css";
  if ([".json", ".webmanifest", ".map"].includes(extension)) return "json";
  return "text";
}

/**
 * Resolves a candidate reference against the canonical path of the file that
 * contains it, within the same site (or container) only. Returns
 * { ok: true, path } or { ok: false, why } with why one of: "empty",
 * "foreign-origin", "scheme", "backslash", "control-character",
 * "malformed", "traversal". Never performs any request.
 */
export function resolveReference(reference, parentPath) {
  const raw = String(reference ?? "");
  if (!raw.trim()) return { ok: false, why: "empty" };
  if (raw.includes("\\")) return { ok: false, why: "backslash" };
  if (/[\u0000-\u001f\u007f]/.test(raw)) return { ok: false, why: "control-character" };
  const value = raw.trim();
  if (/^\/\//.test(value)) return { ok: false, why: "foreign-origin" };
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    return { ok: false, why: /^(?:https?|wss?|ftp):/i.test(value) ? "foreign-origin" : "scheme" };
  }
  let decoded;
  try {
    decoded = decodeURIComponent(value.split(/[?#]/)[0]);
  } catch {
    return { ok: false, why: "malformed" };
  }
  if (!decoded) return { ok: false, why: "empty" };
  if (decoded.includes("\\") || /[\u0000-\u001f\u007f]/.test(decoded)) return { ok: false, why: "malformed" };
  const baseSegments = decoded.startsWith("/") ? [] : String(parentPath ?? "").split("/").slice(0, -1);
  const segments = [...baseSegments];
  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (!segments.length) return { ok: false, why: "traversal" };
      segments.pop();
    } else segments.push(segment);
  }
  if (!segments.length) return { ok: false, why: "empty" };
  // The TapeKit kernel's own normalisation decides the canonical site path.
  // An unpaired surrogate (possible in JavaScript strings) cannot be encoded:
  // the reference is malformed, never an error for the whole graph.
  let encoded;
  try {
    encoded = segments.map((segment) => encodeURIComponent(segment)).join("/");
  } catch {
    return { ok: false, why: "malformed" };
  }
  const canonical = normalizePath(encoded);
  if (canonical === null) return { ok: false, why: "malformed" };
  return { ok: true, path: canonical };
}
