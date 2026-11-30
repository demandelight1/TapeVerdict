// Static, bounded parser for TapePack (".tpk") containers (Phase 9, stage S2
// of the R-13/R-23 design). Infrastructure only: no stage uses it yet (S3).
//
// Format attribution: the TapePack container layout parsed here was taken
// from the format as implemented by @tapepack/core 0.2.4 (MIT License,
// Copyright (c) 2026 thewho), observed in a verified tpk-loader.js stored for
// a TapeOut site. This parser is an independent implementation written from
// that layout; no TapePack code is copied, imported or executed.
//
// Evidenced layout (all integers big-endian):
//   u32 magic 0x54504B31 ("TPK1") | u16 version (must be 1) | u16 count (1-5000)
//   count x { u16 pathLength | path bytes (UTF-8) | u32 offset | u32 length }
//   data area: an entry's bytes are [dataStart + offset, dataStart + offset + length)
// A volume file is either that container gzip-compressed (loader flag bit 1;
// it checks 1F 8B) or the raw container (it checks "TPK1").
// Loader semantics also evidenced: within a volume a later entry with the same
// path replaces an earlier one; ".tpk-boot.js" is the boot script the loader
// executes, ".tpk-del.txt" lists deletions, ".tpk-index.json" is ignored.
//
// This parser is stricter than the loader: entry ranges must lie inside the
// data area, non-empty ranges must not overlap, and paths must be safe
// relative paths. Nothing is extracted to disk and no path is ever used to
// build a filesystem location.

export const TAPEPACK_MAGIC = 0x54504b31;
export const TAPEPACK_LIMITS = Object.freeze({ maxEntries: 5000, maxPathBytes: 1024 });
const SPECIAL_ENTRIES = Object.freeze({ ".tpk-boot.js": "boot-script", ".tpk-del.txt": "deletions", ".tpk-index.json": "index" });

const fail = (reason, extra = {}) => Object.freeze({ ok: false, reason, ...extra });

/** How a .tpk volume file is stored, using the loader's own checks: "gzip", "raw" or null. */
export function tapePackVolumeEncoding(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("tapePackVolumeEncoding requires bytes");
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) return "gzip";
  if (bytes.length >= 4 && bytes[0] === 0x54 && bytes[1] === 0x50 && bytes[2] === 0x4b && bytes[3] === 0x31) return "raw";
  return null;
}

/** Null when the entry path is a safe relative path, otherwise the reason it is not. */
export function unsafeEntryPath(path) {
  if (path.length === 0) return "empty";
  if (/[\u0000-\u001f\u007f]/.test(path)) return "control-character";
  if (path.includes("\\")) return "backslash";
  if (path.startsWith("/")) return "absolute";
  if (/^[a-z]:/i.test(path)) return "drive-qualified";
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return "url";
  const segments = path.split("/");
  if (segments.some((segment) => segment === "")) return "empty-segment";
  if (segments.some((segment) => segment === "." || segment === "..")) return "traversal";
  return null;
}

/**
 * Parses a raw (already decoded) TapePack container from verified bytes.
 * Returns { ok: true, version, dataStart, entries, effective, duplicates,
 * unreferencedBytes } or a structured failure { ok: false, reason }.
 * entries: every table entry in order { index, path, role, offset, length,
 *   start, end } (start/end are absolute byte positions in `bytes`).
 * effective: indices of the entries that apply (a later duplicate path wins).
 * When a site budget is given, the entries are charged to its payload count.
 */
export function parseTapePack(bytes, { budget = null, limits = TAPEPACK_LIMITS } = {}) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("parseTapePack requires bytes");
  if (bytes.length < 8) return fail("TAPEPACK_INVALID:truncated-header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== TAPEPACK_MAGIC) return fail("TAPEPACK_INVALID:magic");
  const version = view.getUint16(4);
  if (version !== 1) return fail("TAPEPACK_UNSUPPORTED:version", { version });
  const count = view.getUint16(6);
  if (count === 0 || count > limits.maxEntries) return fail("TAPEPACK_INVALID:count", { count });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const raw = [];
  let cursor = 8;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 2 > bytes.length) return fail("TAPEPACK_INVALID:truncated-table", { index });
    const pathLength = view.getUint16(cursor);
    cursor += 2;
    if (pathLength === 0 || pathLength > limits.maxPathBytes) return fail("TAPEPACK_INVALID:path-length", { index, pathLength });
    if (cursor + pathLength + 8 > bytes.length) return fail("TAPEPACK_INVALID:truncated-table", { index });
    let path;
    try {
      path = decoder.decode(bytes.subarray(cursor, cursor + pathLength));
    } catch {
      return fail("TAPEPACK_INVALID:path-encoding", { index });
    }
    cursor += pathLength;
    const offset = view.getUint32(cursor);
    const length = view.getUint32(cursor + 4);
    cursor += 8;
    const unsafe = unsafeEntryPath(path);
    if (unsafe) return fail("TAPEPACK_INVALID:unsafe-path", { index, why: unsafe });
    raw.push({ index, path, offset, length });
  }
  const dataStart = cursor;
  const dataLength = bytes.length - dataStart;
  const entries = [];
  for (const entry of raw) {
    if (entry.offset > dataLength || entry.length > dataLength - entry.offset) {
      return fail("TAPEPACK_INVALID:out-of-range", { index: entry.index });
    }
    const start = dataStart + entry.offset;
    entries.push(Object.freeze({ ...entry, role: SPECIAL_ENTRIES[entry.path] ?? "file", start, end: start + entry.length }));
  }
  // Non-empty byte ranges may not overlap (the format does not say they may).
  const ranges = entries.filter((entry) => entry.length > 0).sort((a, b) => a.start - b.start || a.index - b.index);
  let covered = 0;
  for (let i = 0; i < ranges.length; i += 1) {
    if (i > 0 && ranges[i].start < ranges[i - 1].end) return fail("TAPEPACK_INVALID:overlap", { index: ranges[i].index, overlaps: ranges[i - 1].index });
    covered += ranges[i].length;
  }
  // Duplicate paths: the later entry applies, as the loader's Map does.
  const lastByPath = new Map();
  const duplicates = [];
  for (const entry of entries) {
    if (lastByPath.has(entry.path)) duplicates.push(Object.freeze({ path: entry.path, replaced: lastByPath.get(entry.path), by: entry.index }));
    lastByPath.set(entry.path, entry.index);
  }
  if (budget && !budget.registerPayloads(entries.length)) return fail("LIMIT:payload-count", { entries: entries.length });
  return Object.freeze({
    ok: true,
    version,
    dataStart,
    entries: Object.freeze(entries),
    effective: Object.freeze([...lastByPath.values()].sort((a, b) => a - b)),
    duplicates: Object.freeze(duplicates),
    unreferencedBytes: dataLength - covered,
  });
}

/** A read-only view of one entry's bytes (no copy, nothing written anywhere). */
export function tapePackEntryBytes(bytes, entry) {
  return bytes.subarray(entry.start, entry.end);
}
