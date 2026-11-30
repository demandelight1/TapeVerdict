// Derived-content integrity snapshots (Phase 9, S5 Part A).
//
// Phase 4 records, per original inventory file, EXACTLY which derived units,
// derived check runs and derived findings it counted, as canonical digests in
// Site.reportFacts.facts.derivedIntegrity. The website and API recompute the
// same digests from the rows they read and present a derived detail only when
// it reproduces what Phase 4 counted. This module is the single definition of
// the canonical form; both sides import it, so they cannot drift apart.
// Pure apart from node:crypto. It never decides a rating.
//
// Canonical form, format "tapeverdict.derived-integrity.v1":
//   - A unit's identity is the tuple
//       [fileFingerprint, logicalPath, format, derivedSha256]
//     with both hashes lower-cased and the two strings exactly as stored.
//   - Each member of a set is one LINE: JSON.stringify of an array whose
//     first element names the kind:
//       unit    ["unit",    ...identity]
//       run     ["run",     ...identity, checkId, rulesetVersion, status, findingCount]
//       finding ["finding", ...identity, checkId, level, contentSha256, shortEvidence]
//     (contentSha256 lower-cased; findingCount as a JSON number; every other
//     value as a JSON string). JSON.stringify gives unambiguous escaping.
//   - Lines are sorted with JavaScript's default sort (UTF-16 code units).
//     Duplicates are KEPT: two distinct findings with identical text are two
//     lines, so multiplicity is part of the count and the digest.
//   - count = number of lines.
//     digest = "sha256:" + hex(SHA-256 over UTF-8 of
//       FORMAT + "\n" + kind + "\n" + sortedLines.join("\n")).
//     An empty set therefore has a fixed, non-empty digest per kind.
//   - The RED set is the finding lines whose level is "RED", digested with
//     kind "red", so it can be verified without the full finding set.
import { createHash } from "node:crypto";

export const DERIVED_INTEGRITY_FORMAT = "tapeverdict.derived-integrity.v1";
// More files than a payload graph can reach (1,024 nodes per site); beyond it
// the snapshot says truncated and the presentation fails closed for the rest.
export const MAX_INTEGRITY_FILES = 1024;
export const SET_KINDS = Object.freeze(["unit", "run", "finding", "red"]);
const DIGEST = /^sha256:[0-9a-f]{64}$/;

const lower = (value) => (typeof value === "string" ? value.toLowerCase() : "");
const text = (value) => (value === null || value === undefined ? "" : String(value));

export function unitIdentity(row) {
  return [lower(row.fileFingerprint), text(row.logicalPath), text(row.format), lower(row.derivedSha256)];
}

export const unitLine = (row) => JSON.stringify(["unit", ...unitIdentity(row)]);
export const runLine = (row, run) => JSON.stringify(["run", ...unitIdentity(row), text(run.checkId), text(run.rulesetVersion), text(run.status), Number.isFinite(Number(run.findingCount)) ? Number(run.findingCount) : 0]);
export const findingLine = (row, sign) => JSON.stringify(["finding", ...unitIdentity(row), text(sign.checkId), text(sign.level), lower(sign.contentSha256), text(sign.shortEvidence)]);

/** { count, digest } of one set of canonical lines (multiplicity kept). */
export function setSummary(kind, lines) {
  const sorted = [...lines].sort();
  const digest = createHash("sha256").update(`${DERIVED_INTEGRITY_FORMAT}\n${kind}\n${sorted.join("\n")}`, "utf8").digest("hex");
  return { count: sorted.length, digest: `sha256:${digest}` };
}

/**
 * The four set summaries of one file, from its counted rows, the derived
 * check runs of those rows under `rulesetVersion`, and its counted derived
 * signs (each sign's derivedContentId must name one of `rows`).
 */
export function fileSets({ rows, signs, rulesetVersion }) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const runs = [];
  for (const row of rows) for (const run of row.checkRuns ?? []) if (run.rulesetVersion === rulesetVersion) runs.push(runLine(row, run));
  const findings = [];
  const red = [];
  for (const sign of signs) {
    const row = byId.get(sign.derivedContentId);
    if (!row) continue;
    const line = findingLine(row, sign);
    findings.push(line);
    if (sign.level === "RED") red.push(line);
  }
  return {
    units: setSummary("unit", rows.map(unitLine)),
    checkRuns: setSummary("run", runs),
    findings: setSummary("finding", findings),
    red: setSummary("red", red),
  };
}

const sameSet = (a, b) => Boolean(a && b) && a.count === b.count && a.digest === b.digest;
export const setsEqual = sameSet;

/**
 * Phase 4: the snapshot of what it counted. Inputs:
 *   files            current inventory files (REMOVED ones are ignored)
 *   derivedContents  every DerivedContent row of the site (with checkRuns)
 *   currentSigns     the signs Phase 4 counted (ordinary ones are ignored)
 *   signs            every Sign row (to list files that have derived signs)
 *   byFile           Map(fileId -> { currentIds: Set, complete, reason })
 *   provenanceOf     (file) -> "valid" | "invalid" | "stale" | "none"
 *   rulesetVersion   the ruleset the counted results are under
 * Every file associated with derived content is listed: a provenance record
 * with an inspection section, a DerivedContent row, or a derived sign. The
 * provenance state of EVERY current file is counted in `provenance`, so the
 * snapshot never relies on a bounded list of explanations.
 */
export function buildDerivedIntegritySnapshot({ files, derivedContents = [], currentSigns = [], signs = [], byFile, provenanceOf, rulesetVersion, maxFiles = MAX_INTEGRITY_FILES }) {
  const current = (files ?? []).filter((file) => file.changeStatus !== "REMOVED");
  const provenance = { records: 0, valid: 0, invalid: 0, stale: 0 };
  const stateById = new Map();
  for (const file of current) {
    const state = provenanceOf(file);
    stateById.set(file.id, state);
    if (state === "none") continue;
    provenance.records += 1;
    if (state === "valid" || state === "invalid" || state === "stale") provenance[state] += 1;
  }
  const rowsByFile = new Map();
  for (const row of derivedContents) rowsByFile.set(row.fileId, [...(rowsByFile.get(row.fileId) ?? []), row]);
  const derivedSignFiles = new Set(signs.filter((sign) => sign.derivedContentId != null).map((sign) => sign.fileId));
  const countedByFile = new Map();
  for (const sign of currentSigns) {
    if (sign.derivedContentId === null || sign.derivedContentId === undefined) continue;
    countedByFile.set(sign.fileId, [...(countedByFile.get(sign.fileId) ?? []), sign]);
  }
  const entries = [];
  for (const file of current) {
    const entry = byFile?.get(file.id);
    if (!entry && !rowsByFile.has(file.id) && !derivedSignFiles.has(file.id)) continue;
    const ids = entry?.currentIds ?? new Set();
    const rows = (rowsByFile.get(file.id) ?? []).filter((row) => ids.has(row.id));
    const sets = fileSets({ rows, signs: countedByFile.get(file.id) ?? [], rulesetVersion });
    entries.push({
      fileId: file.id,
      path: file.path,
      fileFingerprint: lower(file.fingerprint),
      provenance: stateById.get(file.id) ?? "none",
      state: rows.length > 0 ? "counted" : "not-counted",
      complete: Boolean(entry?.complete) && rows.length > 0,
      reason: rows.length > 0 ? null : (entry?.reason ?? (stateById.get(file.id) === "valid" ? "no current derived results" : `provenance ${stateById.get(file.id) ?? "none"}`)),
      ...sets,
    });
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.fileId - b.fileId));
  const sum = (key) => entries.reduce((total, entry) => total + entry[key].count, 0);
  const listed = entries.slice(0, maxFiles);
  return {
    format: DERIVED_INTEGRITY_FORMAT,
    rulesetVersion,
    provenance,
    fileCount: entries.length,
    truncated: entries.length > listed.length,
    // Totals over EVERY file, listed or not: a truncated snapshot still says
    // how many RED findings the rating counted.
    totals: { units: sum("units"), checkRuns: sum("checkRuns"), findings: sum("findings"), red: sum("red") },
    files: listed,
  };
}

const isSet = (value) => value && typeof value === "object" && Number.isInteger(value.count) && value.count >= 0 && DIGEST.test(String(value.digest));

/** Whether a stored snapshot is well formed (shape only; trust comes from matching). */
export function parseDerivedIntegritySnapshot(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "missing" };
  if (value.format !== DERIVED_INTEGRITY_FORMAT) return { ok: false, reason: "unsupported-format" };
  if (typeof value.rulesetVersion !== "string" || !Array.isArray(value.files) || !Number.isInteger(value.fileCount) || value.files.length > value.fileCount) return { ok: false, reason: "malformed" };
  if (value.fileCount > value.files.length && value.truncated !== true) return { ok: false, reason: "undeclared-truncation" };
  const totals = value.totals;
  if (!totals || !["units", "checkRuns", "findings", "red"].every((key) => Number.isInteger(totals[key]) && totals[key] >= 0)) return { ok: false, reason: "malformed-totals" };
  for (const entry of value.files) {
    if (!entry || typeof entry !== "object" || !Number.isInteger(entry.fileId) || typeof entry.path !== "string" || typeof entry.fileFingerprint !== "string"
      || !["counted", "not-counted"].includes(entry.state) || !["units", "checkRuns", "findings", "red"].every((key) => isSet(entry[key]))) {
      return { ok: false, reason: "malformed-file" };
    }
  }
  return { ok: true, snapshot: value };
}
