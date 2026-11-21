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
  ".gz", ".mp4", ".ogg", ".otf", ".pdf", ".png", ".svgz", ".ttf", ".wav",
  ".webm", ".webp", ".woff", ".woff2",
]);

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
});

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
  if (BINARY_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) {
    return { kind: "binary" };
  }
  if (mime === "application/pdf" || mime === "application/wasm") {
    return { kind: "binary" };
  }
  if (mime === "application/gzip") return { kind: "binary" };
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
  if (extensionType && mime?.kind === "binary") {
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
  if (extensionIsBinary || mime?.kind === "binary" || mime?.kind === "generic-binary") {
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
