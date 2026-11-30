import { createHash } from "node:crypto";
import path from "node:path";
import { normalizePath } from "../TapeKit/kernel/src/index.js";

const TEXT_EXTENSIONS = new Map([
  [".html", "html"],
  [".htm", "html"],
  [".js", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
  [".css", "css"],
  [".json", "json"],
  [".webmanifest", "json"],
  [".svg", "svg"],
]);

const BINARY_EXTENSIONS = new Set([
  ".avif", ".bmp", ".eot", ".gif", ".ico", ".jpeg", ".jpg", ".mp3",
  ".mp4", ".ogg", ".otf", ".pdf", ".png", ".ttf", ".wav",
  ".webm", ".webp", ".woff", ".woff2",
]);

// R-23 (Phase 9, stage S1): declared compressed, archive and executable
// content. A declaration (MIME type or extension) names a format but proves
// nothing about the bytes, so these files are content-checked candidates:
// retrieved, verified with verifyReadResult and classified from their bytes.
// Values are the declared format, used only to note MIME/signature mismatches.
export const DECLARED_CONTAINER_MIME_TYPES = Object.freeze(new Map([
  ["application/gzip", "gzip"], ["application/x-gzip", "gzip"],
  ["application/zlib", "deflate"], ["application/deflate", "deflate"], ["application/x-deflate", "deflate"],
  ["application/x-brotli", "brotli"], ["application/brotli", "brotli"],
  ["application/zstd", "zstd"], ["application/x-zstd", "zstd"],
  ["application/x-xz", "xz"],
  ["application/x-bzip2", "bzip2"], ["application/x-bzip", "bzip2"],
  ["application/zip", "zip"], ["application/x-zip-compressed", "zip"],
  ["application/x-tar", "tar"], ["application/x-gtar", "tar"],
  ["application/x-7z-compressed", "7z"],
  ["application/vnd.rar", "rar"], ["application/x-rar-compressed", "rar"],
  ["application/wasm", "wasm"],
]));
export const DECLARED_CONTAINER_EXTENSIONS = Object.freeze(new Map([
  [".gz", "gzip"], [".svgz", "gzip"], [".tgz", "tar+gzip"],
  [".deflate", "deflate"], [".zz", "deflate"],
  [".br", "brotli"],
  [".zst", "zstd"], [".xz", "xz"], [".bz2", "bzip2"],
  [".zip", "zip"], [".tar", "tar"], [".7z", "7z"], [".rar", "rar"],
  [".wasm", "wasm"],
]));

const TEXT_MIME_TYPES = new Map([
  ["text/html", "html"],
  ["application/xhtml+xml", "html"],
  ["application/javascript", "javascript"],
  ["text/javascript", "javascript"],
  ["application/ecmascript", "javascript"],
  ["text/ecmascript", "javascript"],
  ["application/x-javascript", "javascript"],
  ["text/css", "css"],
  ["application/json", "json"],
  ["text/json", "json"],
  ["image/svg+xml", "svg"],
]);

const BINARY_MIME_PREFIXES = ["image/", "audio/", "video/", "font/"];
const ZERO_SHA256 = `0x${"0".repeat(64)}`;
const MAX_METADATA_LENGTHS = Object.freeze({
  name: 160,
  description: 2_000,
  category: 80,
});

export const FILE_DOWNLOAD_STATUS = Object.freeze({
  PENDING: "PENDING",
  DOWNLOADED_VERIFIED: "DOWNLOADED_VERIFIED",
  UNCHANGED_VERIFIED: "UNCHANGED_VERIFIED",
  SKIPPED_BINARY: "SKIPPED_BINARY",
  SKIPPED_TOO_LARGE: "SKIPPED_TOO_LARGE",
  SKIPPED_INACTIVE: "SKIPPED_INACTIVE",
  SKIPPED_UNSUPPORTED: "SKIPPED_UNSUPPORTED",
  MISSING_FINGERPRINT: "MISSING_FINGERPRINT",
  INCOMPLETE: "INCOMPLETE",
  INTEGRITY_FAILED: "INTEGRITY_FAILED",
  FAILED_RETRIEVAL: "FAILED_RETRIEVAL",
  INVALID_UTF8: "INVALID_UTF8",
  DRY_RUN: "DRY_RUN",
  // Content-checked outcomes for "candidate" files: files declared as
  // application/octet-stream (no useful type information) whose extension is
  // not a supported text type. Each is decided from bytes that passed
  // verifyReadResult, never from the name or declared MIME alone.
  SKIPPED_BINARY_VERIFIED: "SKIPPED_BINARY_VERIFIED", // recognised passive binary format
  SKIPPED_EXECUTABLE: "SKIPPED_EXECUTABLE", // WebAssembly; no evidence the site loads it
  SKIPPED_EXECUTABLE_USED: "SKIPPED_EXECUTABLE_USED", // WebAssembly the site's code loads
  SKIPPED_ARCHIVE: "SKIPPED_ARCHIVE", // archive; no evidence the site extracts it
  SKIPPED_ARCHIVE_USED: "SKIPPED_ARCHIVE_USED", // archive the site's code extracts
  SKIPPED_COMPRESSED: "SKIPPED_COMPRESSED", // compressed data; no evidence the site decompresses it
  SKIPPED_COMPRESSED_USED: "SKIPPED_COMPRESSED_USED", // compressed data the site's code decompresses
  SKIPPED_UNSUPPORTED_TEXT: "SKIPPED_UNSUPPORTED_TEXT", // readable text no danger check can inspect
  SKIPPED_AMBIGUOUS: "SKIPPED_AMBIGUOUS", // neither readable text nor a recognised format
  // Phase 9 stage S3 (R-13a payload graph). Set only by the graph pass, and
  // only on a file whose Priority 1 status was a fact; an incomplete status is
  // never replaced by a fact (no downgrade). Each carries File.provenance.
  SKIPPED_COMPRESSED_APP: "SKIPPED_COMPRESSED_APP", // decoded application payload, not inspected (S4)
  SKIPPED_COMPRESSED_DATA: "SKIPPED_COMPRESSED_DATA", // decoded and positively identified passive data
  SKIPPED_OBSOLETE_RELEASE: "SKIPPED_OBSOLETE_RELEASE", // positively established obsolete-release content
  PAYLOAD_FAMILY_UNRESOLVED: "PAYLOAD_FAMILY_UNRESOLVED", // unreached member of a demonstrated application family
  PAYLOAD_UNRESOLVED: "PAYLOAD_UNRESOLVED", // unreached application, ambiguous or dynamically referenced payload
  MANIFEST_HASH_MISMATCH: "MANIFEST_HASH_MISMATCH", // a verified manifest's hash disagrees with the file
  DECOMPRESSION_FAILED: "DECOMPRESSION_FAILED", // malformed, truncated or invalid stream or container
  DECOMPRESSED_TOO_LARGE: "DECOMPRESSED_TOO_LARGE", // decoded output over the per-payload cap
  DECODER_UNSUPPORTED: "DECODER_UNSUPPORTED", // a relevant payload in an encoding with no approved decoder
  GRAPH_LIMIT_REACHED: "GRAPH_LIMIT_REACHED", // a depth, count, byte, ratio or time ceiling stopped traversal
  // Phase 9 stage S4 (R-13b): every required derived unit of this reached
  // application payload completed all nine checks. A claim only: Phase 4
  // accepts it solely against current DerivedContent / DerivedCheckRun rows.
  INSPECTED_DECOMPRESSED: "INSPECTED_DECOMPRESSED",
});

/**
 * How a candidate file's persisted status counts for inspection completeness.
 * "intentional": a recognised passive binary, skipped like media.
 * "fact": not inspected and shown as a visible fact, without evidence that the
 *   site's code uses it, so it does not make the inspection incomplete.
 * "incomplete": not inspected and required, so the inspection is incomplete.
 * Any status not listed (including the legacy SKIPPED_BINARY, PENDING and every
 * retrieval, integrity or size outcome) means the content was never verified
 * and classified, so a candidate is never treated as harmless.
 */
export const CANDIDATE_OUTCOMES = Object.freeze({
  SKIPPED_BINARY_VERIFIED: Object.freeze({ effect: "intentional", category: "binary" }),
  SKIPPED_EXECUTABLE: Object.freeze({ effect: "fact", category: "executable" }),
  SKIPPED_ARCHIVE: Object.freeze({ effect: "fact", category: "archive" }),
  SKIPPED_COMPRESSED: Object.freeze({ effect: "fact", category: "compressed" }),
  SKIPPED_EXECUTABLE_USED: Object.freeze({ effect: "incomplete", category: "executable", code: "FILE_EXECUTABLE_USED" }),
  SKIPPED_ARCHIVE_USED: Object.freeze({ effect: "incomplete", category: "archive", code: "FILE_ARCHIVE_USED" }),
  SKIPPED_COMPRESSED_USED: Object.freeze({ effect: "incomplete", category: "compressed", code: "FILE_COMPRESSED_USED" }),
  SKIPPED_UNSUPPORTED_TEXT: Object.freeze({ effect: "incomplete", category: "text", code: "FILE_UNSUPPORTED_TEXT" }),
  SKIPPED_AMBIGUOUS: Object.freeze({ effect: "incomplete", category: "unknown", code: "FILE_AMBIGUOUS_CONTENT" }),
  // Phase 9 S3 graph outcomes. The two facts are valid only with a matching
  // File.provenance record (Phase 4 checks it); without one they are incomplete.
  SKIPPED_COMPRESSED_DATA: Object.freeze({ effect: "fact", category: "compressed" }),
  SKIPPED_OBSOLETE_RELEASE: Object.freeze({ effect: "fact", category: "obsolete" }),
  SKIPPED_COMPRESSED_APP: Object.freeze({ effect: "incomplete", category: "compressed", code: "FILE_COMPRESSED_APP" }),
  PAYLOAD_FAMILY_UNRESOLVED: Object.freeze({ effect: "incomplete", category: "compressed", code: "PAYLOAD_FAMILY_UNRESOLVED" }),
  PAYLOAD_UNRESOLVED: Object.freeze({ effect: "incomplete", category: "compressed", code: "PAYLOAD_UNRESOLVED" }),
  MANIFEST_HASH_MISMATCH: Object.freeze({ effect: "incomplete", category: "compressed", code: "MANIFEST_HASH_MISMATCH" }),
  DECOMPRESSION_FAILED: Object.freeze({ effect: "incomplete", category: "compressed", code: "DECOMPRESSION_FAILED" }),
  DECOMPRESSED_TOO_LARGE: Object.freeze({ effect: "incomplete", category: "compressed", code: "DECOMPRESSED_TOO_LARGE" }),
  DECODER_UNSUPPORTED: Object.freeze({ effect: "incomplete", category: "compressed", code: "DECODER_UNSUPPORTED" }),
  GRAPH_LIMIT_REACHED: Object.freeze({ effect: "incomplete", category: "compressed", code: "GRAPH_LIMIT_REACHED" }),
  // S4: "inspected" is complete only when Phase 4 verifies the persisted derived results.
  INSPECTED_DECOMPRESSED: Object.freeze({ effect: "inspected", category: "compressed" }),
});

/**
 * Candidate statuses whose "fact" effect is valid only when the payload graph
 * (Phase 9 S3) produced a matching File.provenance record for the file's
 * current fingerprint. A legacy row with one of these statuses and no valid
 * record was never traversed, so it is treated as incomplete.
 */
export const GRAPH_DEPENDENT_FACT_STATUSES = Object.freeze(new Set([
  "SKIPPED_EXECUTABLE", "SKIPPED_ARCHIVE", "SKIPPED_COMPRESSED", "SKIPPED_COMPRESSED_DATA", "SKIPPED_OBSOLETE_RELEASE",
]));

export function sha256(bytes) {
  return `0x${createHash("sha256").update(bytes).digest("hex")}`;
}

export function normalizeFingerprint(value) {
  if (typeof value !== "string" || !/^0x[0-9a-f]{64}$/i.test(value)) {
    throw new Error("TapeKit returned an invalid SHA-256 fingerprint");
  }
  const fingerprint = value.toLowerCase();
  return fingerprint === ZERO_SHA256 ? null : fingerprint;
}

function mimeClass(contentType) {
  const mime = String(contentType || "").split(";", 1)[0].trim().toLowerCase();
  if (TEXT_MIME_TYPES.has(mime)) return { kind: "text", type: TEXT_MIME_TYPES.get(mime) };
  if (mime.endsWith("+json")) return { kind: "text", type: "json" };
  if (
    mime === "text/plain" ||
    mime === ""
  ) {
    return null;
  }
  if (mime === "application/octet-stream") return { kind: "generic-binary" };
  if (DECLARED_CONTAINER_MIME_TYPES.has(mime)) return { kind: "container", format: DECLARED_CONTAINER_MIME_TYPES.get(mime) };
  if (BINARY_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) {
    return { kind: "binary" };
  }
  if (mime === "application/pdf") return { kind: "binary" };
  return { kind: "unknown" };
}

export function classifyFile(filePath, contentType) {
  const extension = path.posix.extname(String(filePath).toLowerCase());
  const extensionType = TEXT_EXTENSIONS.get(extension);
  const extensionIsBinary = BINARY_EXTENSIONS.has(extension);
  const mime = mimeClass(contentType);

  if (extensionType && mime?.kind === "text" && mime.type !== extensionType) {
    return { kind: "unknown", reason: "CONFLICTING_FILE_TYPE" };
  }
  if (extensionType && (mime?.kind === "binary" || mime?.kind === "container")) {
    return { kind: "unknown", reason: "CONFLICTING_FILE_TYPE" };
  }
  if (extensionType && mime?.kind === "generic-binary") {
    return { kind: "text", type: extensionType };
  }
  if (extensionType && mime?.kind === "unknown") {
    return { kind: "unknown", reason: "UNRECOGNIZED_CONTENT_TYPE" };
  }
  if (mime?.kind === "text" && (!extensionType || mime.type !== extensionType)) {
    return { kind: "unknown", reason: "CONFLICTING_FILE_TYPE" };
  }
  if (extensionType) return { kind: "text", type: extensionType };
  if (extensionIsBinary && mime?.kind === "text") {
    return { kind: "unknown", reason: "CONFLICTING_FILE_TYPE" };
  }
  // application/octet-stream carries no useful type information. Without a
  // supported text extension (handled above) the file's content decides, so it
  // must be retrieved, verified and classified by classifyVerifiedContent().
  // A binary-looking extension alone is not proof of passive binary content.
  const declaredByExtension = DECLARED_CONTAINER_EXTENSIONS.get(extension) ?? null;
  if (mime?.kind === "generic-binary") {
    return { kind: "candidate", reason: "UNTYPED_CONTENT", declaredFormat: declaredByExtension };
  }
  // R-23: a declared compressed, archive or executable type is a candidate,
  // whatever the extension (a supported text extension is a conflict, above).
  if (mime?.kind === "container") {
    return { kind: "candidate", reason: mime.format === "wasm" ? "DECLARED_EXECUTABLE" : "DECLARED_CONTAINER", declaredFormat: mime.format };
  }
  // A container extension with no useful MIME (empty, text/plain, unrecognised)
  // or with a contradicting passive MIME: the bytes decide.
  if (declaredByExtension) {
    return { kind: "candidate", reason: declaredByExtension === "wasm" ? "DECLARED_EXECUTABLE" : "DECLARED_CONTAINER", declaredFormat: declaredByExtension };
  }
  if (extensionIsBinary || mime?.kind === "binary") {
    return { kind: "binary" };
  }
  return { kind: "unknown", reason: "UNRECOGNIZED_FILE_TYPE" };
}

export function compareFingerprint(previousFingerprint, currentFingerprint, exists) {
  if (!exists) return "NEW";
  return (previousFingerprint ?? null) === (currentFingerprint ?? null) ? "UNCHANGED" : "CHANGED";
}

export function expectedStoragePath(siteId, filePath) {
  if (!Number.isSafeInteger(siteId) || siteId < 1) {
    throw new Error("Invalid site ID for file storage");
  }
  if (typeof filePath !== "string") {
    throw new Error("Invalid file path for file storage");
  }
  const pathHash = createHash("sha256").update(filePath, "utf8").digest("hex");
  return path.join(".tapeverdict-data", "site-files", String(siteId), `${pathHash}.bin`);
}

export function resolveStoredFilePath(projectRoot, siteId, filePath, storedPath) {
  const expected = expectedStoragePath(siteId, filePath);
  if (storedPath !== expected) return null;
  const absolutePath = path.resolve(projectRoot, expected);
  const relative = path.relative(path.resolve(projectRoot), absolutePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return absolutePath;
}

export function verifyReadResult(file, metadata) {
  if (!file || file.status !== "ok" || file.verified !== true) {
    return { ok: false, status: file?.status || "error" };
  }

  if (!(file.bytes instanceof Uint8Array)) {
    return { ok: false, status: "incomplete" };
  }

  const fingerprint = metadata.fingerprint === null
    ? null
    : normalizeFingerprint(metadata.fingerprint);
  if (!fingerprint) return { ok: false, status: "no-hash" };

  const actualHash = sha256(file.bytes);
  if (
    file.bytes.byteLength !== metadata.size ||
    file.size !== metadata.size ||
    file.declaredSha?.toLowerCase() !== fingerprint ||
    file.sha256?.toLowerCase() !== fingerprint ||
    actualHash !== fingerprint
  ) {
    return { ok: false, status: "integrity-failed" };
  }
  return { ok: true, bytes: file.bytes, contentSha256: actualHash };
}

export function decodeUtf8(bytes) {
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false };
  }
}

// ------------------------------------------------ content-based classification

const startsWith = (bytes, signature, offset = 0) =>
  bytes.length >= offset + signature.length && signature.every((value, index) => bytes[offset + index] === value);
const ascii = (text) => [...text].map((character) => character.charCodeAt(0));

// Signatures are only consulted for content that is NOT readable text, so an
// ASCII "magic" at the start of a text file can never make it passive binary.
const PASSIVE_SIGNATURES = Object.freeze([
  { format: "png", test: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { format: "jpeg", test: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  { format: "gif", test: (b) => startsWith(b, ascii("GIF87a")) || startsWith(b, ascii("GIF89a")) },
  { format: "webp", test: (b) => startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8) },
  { format: "wav", test: (b) => startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WAVE"), 8) },
  { format: "avi", test: (b) => startsWith(b, ascii("RIFF")) && startsWith(b, ascii("AVI "), 8) },
  { format: "bmp", test: (b) => startsWith(b, ascii("BM")) && b.length >= 14 && b[6] === 0 && b[7] === 0 && b[8] === 0 && b[9] === 0 },
  { format: "ico", test: (b) => (startsWith(b, [0, 0, 1, 0]) || startsWith(b, [0, 0, 2, 0])) && b.length >= 6 && (b[4] | (b[5] << 8)) > 0 },
  { format: "iso-media", test: (b) => startsWith(b, ascii("ftyp"), 4) }, // MP4, M4A, MOV, 3GP, AVIF, HEIC
  { format: "matroska", test: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]) }, // WebM, MKV
  { format: "woff", test: (b) => startsWith(b, ascii("wOFF")) },
  { format: "woff2", test: (b) => startsWith(b, ascii("wOF2")) },
  { format: "truetype", test: (b) => startsWith(b, [0x00, 0x01, 0x00, 0x00]) || startsWith(b, ascii("true")) },
  { format: "opentype", test: (b) => startsWith(b, ascii("OTTO")) },
  { format: "font-collection", test: (b) => startsWith(b, ascii("ttcf")) },
  { format: "ogg", test: (b) => startsWith(b, ascii("OggS")) },
  { format: "flac", test: (b) => startsWith(b, ascii("fLaC")) },
  { format: "mp3", test: (b) => startsWith(b, ascii("ID3")) || mpegAudioFrame(b) },
  { format: "aac", test: (b) => b.length >= 2 && b[0] === 0xff && (b[1] === 0xf1 || b[1] === 0xf9) },
  { format: "pdf", test: (b) => startsWith(b, ascii("%PDF-")) },
  { format: "ds-store", test: (b) => startsWith(b, [0, 0, 0, 1]) && startsWith(b, ascii("Bud1"), 4) },
]);

function mpegAudioFrame(b) {
  if (b.length < 4 || b[0] !== 0xff || (b[1] & 0xe0) !== 0xe0) return false;
  const version = (b[1] >> 3) & 0x03;
  const layer = (b[1] >> 1) & 0x03;
  const bitrate = (b[2] >> 4) & 0x0f;
  const sampleRate = (b[2] >> 2) & 0x03;
  return version !== 1 && layer !== 0 && bitrate !== 0x0f && sampleRate !== 0x03;
}

const EXECUTABLE_SIGNATURES = Object.freeze([
  { format: "wasm", test: (b) => startsWith(b, [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]) },
]);
const COMPRESSED_SIGNATURES = Object.freeze([
  { format: "gzip", test: (b) => startsWith(b, [0x1f, 0x8b, 0x08]) },
  { format: "zstd", test: (b) => startsWith(b, [0x28, 0xb5, 0x2f, 0xfd]) },
  { format: "xz", test: (b) => startsWith(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]) },
  { format: "bzip2", test: (b) => startsWith(b, ascii("BZh")) && b.length >= 4 && b[3] >= 0x31 && b[3] <= 0x39 },
]);
const ARCHIVE_SIGNATURES = Object.freeze([
  { format: "zip", test: (b) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06]) || startsWith(b, [0x50, 0x4b, 0x07, 0x08]) },
  { format: "7z", test: (b) => startsWith(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) },
  { format: "rar", test: (b) => startsWith(b, ascii("Rar!")) && b.length >= 6 && b[4] === 0x1a && b[5] === 0x07 },
  { format: "tar", test: (b) => startsWith(b, ascii("ustar"), 257) },
]);
const TARBALL_NAME = /\.(?:tgz|tbz2?|txz|tar\.(?:gz|bz2|xz|zst))$/i;
const MAX_CONTROL_RATIO = 0.01;

/**
 * True when bytes are readable text: valid UTF-8 (an optional BOM is allowed),
 * no NUL byte, and at most 1% C0 control characters other than tab, line feed,
 * vertical tab, form feed, carriage return and escape. Empty content is text.
 */
export function isReadableText(bytes) {
  if (!(bytes instanceof Uint8Array)) return false;
  if (bytes.length === 0) return true;
  if (bytes.includes(0)) return false;
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return false;
  }
  let controls = 0;
  let characters = 0;
  for (const character of text) {
    characters += 1;
    const code = character.codePointAt(0);
    if ((code < 0x20 && ![0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1b].includes(code)) || code === 0x7f) controls += 1;
  }
  return characters === 0 || controls / characters <= MAX_CONTROL_RATIO;
}

/**
 * Classifies a candidate file from bytes that have ALREADY passed
 * verifyReadResult (size and on-chain fingerprint). Pure: no I/O.
 * Returns { contentClass, format } where contentClass is one of
 * "text", "passive-binary", "executable", "compressed", "archive", "ambiguous".
 * Readable text is decided first and is never treated as passive binary.
 */
export function classifyVerifiedContent(filePath, bytes, { declaredFormat = null } = {}) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("classifyVerifiedContent requires verified bytes");
  if (isReadableText(bytes)) return { contentClass: "text", format: bytes.length === 0 ? "empty" : "utf-8" };
  // UTF-16/UTF-32 byte-order marks: text in an encoding no check reads. Decided
  // before any signature, because FF FE also satisfies the MPEG frame-sync test.
  if (startsWith(bytes, [0xff, 0xfe]) || startsWith(bytes, [0xfe, 0xff]) || startsWith(bytes, [0, 0, 0xfe, 0xff])) {
    return { contentClass: "ambiguous", format: "utf-16/32" };
  }
  const match = (list) => list.find((entry) => entry.test(bytes));
  const executable = match(EXECUTABLE_SIGNATURES);
  if (executable) return { contentClass: "executable", format: executable.format };
  const archive = match(ARCHIVE_SIGNATURES);
  if (archive) return { contentClass: "archive", format: archive.format };
  const compressed = match(COMPRESSED_SIGNATURES);
  if (compressed) {
    return TARBALL_NAME.test(String(filePath))
      ? { contentClass: "archive", format: `tar+${compressed.format}` }
      : { contentClass: "compressed", format: compressed.format };
  }
  // A zlib stream header is only two bytes, so it is trusted only for a file
  // declared as deflate/zlib (otherwise random data could look like zlib).
  // Raw deflate and Brotli have no signature: without decoding (stage S2)
  // their bytes stay ambiguous, which is incomplete, never harmless.
  if (declaredFormat === "deflate" && isZlibHeader(bytes)) return { contentClass: "compressed", format: "zlib" };
  const passive = match(PASSIVE_SIGNATURES);
  if (passive) return { contentClass: "passive-binary", format: passive.format };
  return { contentClass: "ambiguous", format: null };
}

function isZlibHeader(b) {
  if (b.length < 2) return false;
  const method = b[0] & 0x0f;
  const windowBits = (b[0] >> 4) + 8;
  return method === 8 && windowBits <= 15 && ((b[0] << 8) | b[1]) % 31 === 0;
}

// The format a verified content class corresponds to, for comparison with a
// declared format. "tar+gzip" from a tarball name counts as gzip and tar.
const DECLARED_FAMILY = Object.freeze({
  gzip: ["compressed:gzip", "archive:tar+gzip"], "tar+gzip": ["archive:tar+gzip", "compressed:gzip"],
  deflate: ["compressed:zlib"], brotli: [], zstd: ["compressed:zstd", "archive:tar+zstd"], xz: ["compressed:xz", "archive:tar+xz"],
  bzip2: ["compressed:bzip2", "archive:tar+bzip2"], zip: ["archive:zip"], tar: ["archive:tar"], "7z": ["archive:7z"], rar: ["archive:rar"],
  wasm: ["executable:wasm"],
});

/**
 * A note when a candidate's declared format (MIME type or extension) differs
 * from what its verified bytes are. Null when they agree or nothing was declared.
 */
export function declaredFormatNote(declaredFormat, content) {
  if (!declaredFormat || !Object.hasOwn(DECLARED_FAMILY, declaredFormat)) return null;
  const actual = `${content.contentClass}:${content.format}`;
  if (DECLARED_FAMILY[declaredFormat].includes(actual)) return null;
  if (declaredFormat === "brotli" || (declaredFormat === "deflate" && content.contentClass === "ambiguous")) {
    return `declared ${declaredFormat}; this format has no reliable signature and cannot be identified without decoding`;
  }
  return `declared ${declaredFormat} but the verified bytes are ${content.contentClass}${content.format ? ` (${content.format})` : ""}`;
}

// Decoding machinery that, together with a reference to the payload, shows the
// site's own verified code consuming it. Matching is deliberately broad: a
// false match makes the inspection incomplete (GREY), never GREEN.
const DECOMPRESSION_MACHINERY = /\bDecompressionStream\s*\(|\bpako\b|\bfflate\b|\b(?:inflate|inflateSync|inflateRaw|inflateRawSync|gunzip|gunzipSync|ungzip|decompress|decompressSync|unzlibSync|brotliDecompress|ZstdCodec|ZSTDDecoder|XzReadableStream|bunzip2?)\s*\(/;
const ARCHIVE_MACHINERY = /\bJSZip\b|\bfflate\b|\bAdmZip\b|\bZipReader\b|\b(?:unzip|unzipSync|untar|extract|loadAsync)\s*\(|\bustar\b|\blibarchive\b/;
const EXECUTABLE_MACHINERY = /\bWebAssembly\s*\.\s*(?:instantiate|instantiateStreaming|compile|compileStreaming|Module|Instance)\b/;
const CODE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".html", ".htm", ".svg"]);
const REFERENCE_EXTENSIONS = new Set([...CODE_EXTENSIONS, ".json", ".webmanifest", ".css"]);
const MIN_REFERENCE_LENGTH = 4;

function machineryFor(contentClass, format) {
  if (contentClass === "executable") return [EXECUTABLE_MACHINERY];
  if (contentClass === "compressed") return [DECOMPRESSION_MACHINERY];
  if (contentClass === "archive") return String(format).startsWith("tar+") ? [ARCHIVE_MACHINERY, DECOMPRESSION_MACHINERY] : [ARCHIVE_MACHINERY];
  return [];
}

/**
 * Decides, from the site's verified text files only, whether its own code
 * consumes a compressed, archive or executable payload. Evidence requires BOTH
 * a reference to the payload (its path or file name, in a verified HTML,
 * JavaScript, SVG, JSON or CSS file) AND decoding machinery for that kind of
 * content (in a verified HTML, JavaScript or SVG file). Never inferred from the
 * payload's name or extension alone. codeTexts: Map(path -> decoded text).
 */
export function assessPayloadConsumption({ filePath, contentClass, format, codeTexts }) {
  const patterns = machineryFor(contentClass, format);
  if (!patterns.length || !(codeTexts instanceof Map)) return { used: false, evidence: null };
  const normalized = String(filePath).replace(/^\/+/, "");
  const name = normalized.split("/").pop();
  const needles = [...new Set([normalized, name])].filter((needle) => needle.length >= MIN_REFERENCE_LENGTH);
  let reference = null;
  let machinery = null;
  for (const [path, text] of codeTexts) {
    if (typeof text !== "string" || path === normalized) continue;
    const extension = (path.match(/\.[^./]+$/)?.[0] ?? "").toLowerCase();
    if (!reference && REFERENCE_EXTENSIONS.has(extension)) {
      const needle = needles.find((value) => text.includes(value));
      if (needle) reference = { path, needle };
    }
    if (!machinery && CODE_EXTENSIONS.has(extension)) {
      const found = patterns.map((pattern) => text.match(pattern)).find(Boolean);
      if (found) machinery = { path, match: found[0].replace(/\s+/g, "").slice(0, 40) };
    }
    if (reference && machinery) break;
  }
  if (!reference || !machinery) return { used: false, evidence: null };
  return {
    used: true,
    evidence: `${reference.path} references "${reference.needle}"; ${machinery.path} contains ${machinery.match}`.slice(0, 500),
  };
}

/**
 * Which kinds of decoding machinery appear in the site's verified HTML,
 * JavaScript or SVG text (the same patterns assessPayloadConsumption uses).
 * The payload graph requires this before a plain string literal in such a
 * file counts as a reference to a payload of that kind.
 */
/** The same machinery patterns, for one verified text regardless of its name. */
export function decodingMachineryIn(text) {
  const source = typeof text === "string" ? text : "";
  return {
    compressed: DECOMPRESSION_MACHINERY.test(source),
    archive: ARCHIVE_MACHINERY.test(source),
    executable: EXECUTABLE_MACHINERY.test(source),
  };
}

export function siteDecodingMachinery(codeTexts) {
  const found = { compressed: false, archive: false, executable: false };
  if (!(codeTexts instanceof Map)) return found;
  for (const [filePath, text] of codeTexts) {
    if (typeof text !== "string") continue;
    const extension = (String(filePath).match(/\.[^./]+$/)?.[0] ?? "").toLowerCase();
    if (!CODE_EXTENSIONS.has(extension)) continue;
    found.compressed ||= DECOMPRESSION_MACHINERY.test(text);
    found.archive ||= ARCHIVE_MACHINERY.test(text);
    found.executable ||= EXECUTABLE_MACHINERY.test(text);
    if (found.compressed && found.archive && found.executable) break;
  }
  return found;
}

/** The persisted status for a content-classified candidate file. */
export function candidateStatus(contentClass, used = false) {
  switch (contentClass) {
    case "passive-binary": return FILE_DOWNLOAD_STATUS.SKIPPED_BINARY_VERIFIED;
    case "executable": return used ? FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE_USED : FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE;
    case "archive": return used ? FILE_DOWNLOAD_STATUS.SKIPPED_ARCHIVE_USED : FILE_DOWNLOAD_STATUS.SKIPPED_ARCHIVE;
    case "compressed": return used ? FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_USED : FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED;
    case "text": return FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED_TEXT;
    default: return FILE_DOWNLOAD_STATUS.SKIPPED_AMBIGUOUS;
  }
}

function safeMetadataValue(value, maxLength) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return cleaned ? cleaned.slice(0, maxLength) : null;
}

export function sanitizeSiteMetadata(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const metadata = {};
  for (const [field, maxLength] of Object.entries(MAX_METADATA_LENGTHS)) {
    const safeValue = safeMetadataValue(value[field], maxLength);
    if (safeValue) metadata[field] = safeValue;
  }
  return Object.keys(metadata).length ? metadata : null;
}

export function parseDewebJson(text) {
  try {
    return sanitizeSiteMetadata(JSON.parse(text));
  } catch {
    return null;
  }
}

export function extractEmbeddedDeweb(html) {
  const scripts = String(html).matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi);
  for (const [, attributes, content] of scripts) {
    const type = attributes.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const value = (type?.[1] ?? type?.[2] ?? type?.[3] ?? "").trim().toLowerCase();
    if (value !== "application/deweb+json") continue;
    const metadata = parseDewebJson(content.trim());
    if (metadata) return metadata;
  }
  return null;
}

export function extractHtmlTitle(html) {
  const match = String(html).match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  if (!match) return null;
  const decodeCodePoint = (value, radix) => {
    const codePoint = Number.parseInt(value, radix);
    return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
      ? String.fromCodePoint(codePoint)
      : " ";
  };
  const title = match[1]
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, decimal) => decodeCodePoint(decimal, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => decodeCodePoint(hex, 16));
  return safeMetadataValue(title.replace(/\s+/g, " "), MAX_METADATA_LENGTHS.name);
}

export function getRemovedFiles(manifestPaths, existingFiles) {
  const currentPaths = new Set(manifestPaths.map(normalizePath).filter(Boolean));
  return existingFiles
    .filter((file) => {
      if (file.changeStatus === "REMOVED") return false;
      const normalizedPath = normalizePath(file.path);
      return normalizedPath === null || file.path !== normalizedPath || !currentPaths.has(normalizedPath);
    })
    .map((file) => file.path);
}
