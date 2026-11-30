// Presentation of derived-content inspection (Phase 9, stage S5). Server-side
// only (uses node:crypto); pure apart from that: inputs are persisted rows.
//
// A derived unit is a decompressed payload or a TapePack entry that Phase 3
// inspected with the nine checks (S4). Its bytes are NOT on-chain: they derive
// from an original inventory file whose own fingerprint TapeOut verified.
// This module never re-derives a rating or decides currency itself. Phase 4
// stores, per original file, exactly which derived units, check runs and
// findings it counted (Site.reportFacts.facts.derivedIntegrity, see
// lib/derived-integrity.js). A derived detail is shown only when the rows read
// here reproduce those sets exactly, compared over the COMPLETE sets before
// any display limit. Otherwise the file's details are suppressed and counted
// as omitted; a RED finding is still shown when the RED set alone verifies,
// and a RED count that cannot be shown in detail is always reported.
// Reports without a snapshot fail closed: no derived detail is shown.
import { createHash } from "node:crypto";
import { fileSets, parseDerivedIntegritySnapshot, setsEqual } from "../derived-integrity.js";
import { DANGER_CHECKS } from "../phase4-checks.js";
import { cleanText } from "./present.js";

export const DERIVED_DISPLAY_LIMITS = Object.freeze({ units: 50, findingsPerUnit: 20, parents: 8, rootPaths: 8, rootPathSteps: 6, evidence: 400 });
const REQUIRED_CHECKS = DANGER_CHECKS.map((check) => check.id);
const CHECK_STATUSES = new Set(["COMPLETE", "LIMITED", "FAILED", "NOT_RUN"]);
// Derivation steps as stored (lib/phase3-graph.js) -> stable public names.
export const DERIVATION_STEPS = Object.freeze({
  gzip: "gzip", zlib: "zlib", "deflate-raw": "raw-deflate", brotli: "brotli", "tpk-entry": "tapepack-entry", none: "none",
});
// verificationBasis as stored -> stable public names.
export const VERIFICATION_BASES = Object.freeze({
  "on-chain-fingerprint+decode": "decoded-from-verified-file",
  "parent-container": "entry-of-verified-container",
});
// Integrity outcome for the whole report.
//   NONE         the rating counted no derived content (nothing to show)
//   VERIFIED     every counted derived detail was reproduced exactly
//   PARTIAL      some details verified and shown, others suppressed
//   UNVERIFIED   derived content was counted but none of it could be verified
//   UNAVAILABLE  no usable integrity snapshot (older report): fail closed
export const INTEGRITY_STATUSES = Object.freeze(["NONE", "VERIFIED", "PARTIAL", "UNVERIFIED", "UNAVAILABLE"]);

const lower = (value) => (typeof value === "string" ? value.toLowerCase() : "");

const count = (value) => (Number.isInteger(value) && value >= 0 ? value : null);

function unitComplete(row, ruleset) {
  if (row.rulesetVersion !== ruleset || row.inspectionStatus !== "COMPLETE") return false;
  if (!(row.walletEvidence?.analysed === true && row.outsideReferences?.analysed === true)) return false;
  const runs = (row.checkRuns ?? []).filter((run) => run.rulesetVersion === ruleset);
  return REQUIRED_CHECKS.every((checkId) => runs.some((run) => run.checkId === checkId && run.status === "COMPLETE"));
}

/**
 * Validates what this request read against Phase 4's snapshot. Returns
 *   { status, reason, ruleset, units: [{ row, file }], findings: [{ sign, row, file, unitListed }],
 *     filesVerified, filesFailed, snapshotTruncated,
 *     omitted: { units, findings }       counted by the rating, not shown
 *     notCounted: { units, findings }    read here, not counted by the rating, not shown
 *     visible: { units, findings }       derived rows and signs read for current files
 *     red: { counted, shown, detailsSuppressed } }
 * Without a usable snapshot every count the rating did not record is null
 * (unknown, never zero); omitted.units uses the rating's stored unit total
 * when there is one.
 */
export function validateDerived({ site, files, signs, derivedContents = [] }) {
  const facts = site?.reportFacts && typeof site.reportFacts === "object" ? site.reportFacts : null;
  const ruleset = typeof facts?.rulesetVersion === "string" ? facts.rulesetVersion : null;
  const live = new Map((files ?? []).filter((file) => file.changeStatus !== "REMOVED").map((file) => [file.id, file]));
  const derivedSigns = (signs ?? []).filter((sign) => sign.derivedContentId !== null && sign.derivedContentId !== undefined);
  // Rows and signs this request can see for current files (for omitted counts).
  const visibleRows = derivedContents.filter((row) => row.rulesetVersion === ruleset && live.has(row.fileId) && lower(row.fileFingerprint) === lower(live.get(row.fileId).fingerprint));
  const visibleSigns = derivedSigns.filter((sign) => live.has(sign.fileId));
  const out = {
    status: "UNAVAILABLE", reason: null, ruleset, units: [], findings: [], filesVerified: 0, filesFailed: 0, snapshotTruncated: false,
    omitted: { units: 0, findings: 0 }, notCounted: { units: 0, findings: 0 }, visible: { units: visibleRows.length, findings: visibleSigns.length },
    red: { counted: null, shown: 0, detailsSuppressed: 0 },
  };
  const parsed = parseDerivedIntegritySnapshot(facts?.facts?.derivedIntegrity);
  if (!parsed.ok || !ruleset || parsed.snapshot.rulesetVersion !== ruleset) {
    out.reason = !parsed.ok ? parsed.reason : "ruleset-mismatch";
    // Unknown is never zero. The rating's stored unit total is authoritative
    // when present; how many derived findings it counted is not recorded.
    out.omitted = { units: count(facts?.facts?.graph?.derivedInspection?.currentUnits), findings: null };
    out.notCounted = { units: null, findings: null };
    return out;
  }
  const snapshot = parsed.snapshot;
  const handled = new Set();
  const listed = { units: 0, findings: 0, red: 0 };
  for (const entry of snapshot.files) {
    handled.add(entry.fileId);
    listed.units += entry.units.count;
    listed.findings += entry.findings.count;
    listed.red += entry.red.count;
    const file = live.get(entry.fileId);
    const sameFile = Boolean(file) && file.path === entry.path && lower(file.fingerprint) === lower(entry.fileFingerprint);
    const rows = sameFile ? visibleRows.filter((row) => row.fileId === file.id) : [];
    const rowIds = new Set(rows.map((row) => row.id));
    const candidates = sameFile ? visibleSigns.filter((sign) => sign.fileId === file.id && rowIds.has(sign.derivedContentId) && lower(sign.contentSha256) === lower(entry.fileFingerprint)) : [];
    if (entry.state !== "counted") {
      // The rating counted nothing here; whatever is visible is not shown.
      out.notCounted.units += rows.length;
      out.notCounted.findings += candidates.length;
      continue;
    }
    const sets = fileSets({ rows, signs: candidates, rulesetVersion: ruleset });
    const verified = sameFile && entry.provenance === "valid"
      && setsEqual(sets.units, entry.units) && setsEqual(sets.checkRuns, entry.checkRuns) && setsEqual(sets.findings, entry.findings) && setsEqual(sets.red, entry.red);
    const rowById = new Map(rows.map((row) => [row.id, row]));
    if (verified) {
      out.filesVerified += 1;
      for (const row of rows) out.units.push({ row, file });
      for (const sign of candidates) out.findings.push({ sign, row: rowById.get(sign.derivedContentId), file, unitListed: true });
      out.red.shown += entry.red.count;
      continue;
    }
    out.filesFailed += 1;
    out.omitted.units += entry.units.count;
    // RED survives on its own digest, independent of every other set.
    const redSigns = candidates.filter((sign) => sign.level === "RED");
    const redVerified = sameFile && entry.provenance === "valid" && entry.red.count > 0
      && setsEqual(fileSets({ rows, signs: redSigns, rulesetVersion: ruleset }).red, entry.red);
    if (redVerified) {
      for (const sign of redSigns) out.findings.push({ sign, row: rowById.get(sign.derivedContentId), file, unitListed: false });
      out.red.shown += entry.red.count;
      out.omitted.findings += entry.findings.count - entry.red.count;
    } else {
      out.red.detailsSuppressed += entry.red.count;
      out.omitted.findings += entry.findings.count;
    }
  }
  // Files beyond a truncated snapshot: nothing can be verified there.
  const remainder = {
    units: Math.max(0, snapshot.totals.units - listed.units),
    findings: Math.max(0, snapshot.totals.findings - listed.findings),
    red: Math.max(0, snapshot.totals.red - listed.red),
  };
  out.snapshotTruncated = snapshot.truncated === true;
  out.omitted.units += remainder.units;
  out.omitted.findings += remainder.findings;
  out.red.detailsSuppressed += remainder.red;
  if (!out.snapshotTruncated) {
    for (const row of visibleRows) if (!handled.has(row.fileId)) out.notCounted.units += 1;
    for (const sign of visibleSigns) if (!handled.has(sign.fileId)) out.notCounted.findings += 1;
  }
  out.red.counted = snapshot.totals.red;
  const anyCounted = snapshot.totals.units + snapshot.totals.findings > 0;
  const failed = out.filesFailed > 0 || remainder.units + remainder.findings + remainder.red > 0;
  out.status = !anyCounted && !failed ? "NONE" : !failed ? "VERIFIED" : (out.filesVerified > 0 || out.red.shown > 0 ? "PARTIAL" : "UNVERIFIED");
  return out;
}

/**
 * A stable public identifier for a derived unit, derived from its identity
 * (original file fingerprint, logical path, format, derived hash). Internal
 * row ids are never published.
 */
export function publicUnitId(row) {
  const identity = [lower(row.fileFingerprint), row.logicalPath, row.format, lower(row.derivedSha256)].join("|");
  return `dc_${createHash("sha256").update(identity, "utf8").digest("hex").slice(0, 20)}`;
}

/** Splits a stored sign's "logicalPath:line:column evidence" text into its parts. */
export function parseEvidence(shortEvidence, logicalPath = null) {
  const text = String(shortEvidence ?? "");
  const prefix = logicalPath && text.startsWith(`${logicalPath}:`) ? `${logicalPath}:` : null;
  const rest = prefix ? text.slice(prefix.length) : text;
  const match = rest.match(/^(\d+):(\d+)\s([\s\S]*)$/) ?? (prefix ? null : text.match(/:(\d+):(\d+)\s([\s\S]*)$/));
  if (!match) return { line: null, column: null, excerpt: cleanText(text, DERIVED_DISPLAY_LIMITS.evidence) };
  return { line: Number(match[1]), column: Number(match[2]), excerpt: cleanText(match[3], DERIVED_DISPLAY_LIMITS.evidence) };
}

const derivationSteps = (value) => String(value ?? "").split(">").map((step) => step.trim()).filter(Boolean).map((step) => DERIVATION_STEPS[step] ?? "other");

function provenanceSummary(stored) {
  const value = stored && typeof stored === "object" ? stored : {};
  const parents = (Array.isArray(value.parents) ? value.parents : []).slice(0, DERIVED_DISPLAY_LIMITS.parents)
    .map((parent) => cleanText(parent?.innerPath ? `${parent.path}#${parent.innerPath}` : parent?.path, 300)).filter(Boolean);
  const rootPaths = (Array.isArray(value.rootPaths) ? value.rootPaths : []).slice(0, DERIVED_DISPLAY_LIMITS.rootPaths)
    .map((steps) => (Array.isArray(steps) ? steps : []).slice(0, DERIVED_DISPLAY_LIMITS.rootPathSteps).map((step) => cleanText(step, 200)));
  const parentCount = Number.isInteger(value.parentCount) ? value.parentCount : parents.length;
  const rootPathCount = Number.isInteger(value.rootPathCount) ? value.rootPathCount : rootPaths.length;
  return {
    container: cleanText(value.containerPath, 300) || null,
    entry: cleanText(value.entryPath, 300) || null,
    parents,
    parentCount,
    rootPaths,
    rootPathCount,
    truncated: Boolean(value.truncated) || parentCount > parents.length || rootPathCount > rootPaths.length,
  };
}

/**
 * Everything the report page and the API show about derived content, bounded.
 * Validation runs on the complete sets first; display limits apply after.
 * Returns { units, unitCount, unitsTruncated, findings, integrity }.
 *   findings: verified derived findings, ready to join the ordinary findings.
 */
export function presentDerived({ site, files, signs, derivedContents = [] }) {
  const validated = validateDerived({ site, files, signs, derivedContents });
  const ruleset = validated.ruleset;
  const checkRuns = (row) => {
    const runs = (row.checkRuns ?? []).filter((run) => run.rulesetVersion === ruleset);
    return REQUIRED_CHECKS.map((checkId) => {
      const run = runs.find((entry) => entry.checkId === checkId);
      return { checkId, status: run && CHECK_STATUSES.has(run.status) ? run.status : "NOT_RUN", findingCount: Number.isInteger(run?.findingCount) ? run.findingCount : 0 };
    });
  };
  const findingsByUnit = new Map();
  const findings = [];
  for (const { sign, row, file, unitListed } of validated.findings) {
    const evidence = parseEvidence(sign.shortEvidence, row.logicalPath);
    const finding = {
      id: sign.id,
      checkId: sign.checkId,
      level: sign.level,
      path: file.path,
      evidence: cleanText(sign.shortEvidence, DERIVED_DISPLAY_LIMITS.evidence),
      derived: { id: row.id, unitId: publicUnitId(row), unitListed, logicalPath: cleanText(row.logicalPath, 300), line: evidence.line, column: evidence.column, excerpt: evidence.excerpt },
    };
    findings.push(finding);
    if (unitListed) findingsByUnit.set(row.id, [...(findingsByUnit.get(row.id) ?? []), finding]);
  }
  const levelOrder = { RED: 0, YELLOW: 1 };
  const order = (a, b) => (levelOrder[a.level] ?? 2) - (levelOrder[b.level] ?? 2) || a.checkId.localeCompare(b.checkId) || a.id - b.id;
  findings.sort(order);
  const allUnits = [...validated.units]
    .sort((a, b) => a.file.path.localeCompare(b.file.path) || String(a.row.logicalPath).localeCompare(String(b.row.logicalPath)) || a.row.id - b.row.id);
  const units = allUnits.slice(0, DERIVED_DISPLAY_LIMITS.units).map(({ row, file }) => {
    const unitFindings = (findingsByUnit.get(row.id) ?? []).sort(order);
    const complete = unitComplete(row, ruleset);
    return {
      id: row.id,
      unitId: publicUnitId(row),
      originalFile: { id: file.id, path: cleanText(file.path, 300), onChainFingerprint: lower(file.fingerprint) || null },
      logicalPath: cleanText(row.logicalPath, 300),
      format: cleanText(row.format, 20),
      derivedSha256: lower(row.derivedSha256) || null,
      derivedBytes: Number.isInteger(row.derivedBytes) ? row.derivedBytes : null,
      derivation: derivationSteps(row.derivation),
      verificationBasis: VERIFICATION_BASES[row.verificationBasis] ?? "other",
      inspection: { status: complete ? "COMPLETE" : "INCOMPLETE", complete, checks: checkRuns(row) },
      provenance: provenanceSummary(row.provenance),
      findingCount: unitFindings.length,
      findings: unitFindings.slice(0, DERIVED_DISPLAY_LIMITS.findingsPerUnit),
      findingsTruncated: unitFindings.length > DERIVED_DISPLAY_LIMITS.findingsPerUnit,
    };
  });
  return {
    units,
    unitCount: allUnits.length,
    unitsTruncated: allUnits.length > units.length,
    findings,
    integrity: {
      status: validated.status,
      filesVerified: validated.filesVerified,
      filesFailed: validated.filesFailed,
      snapshotTruncated: validated.snapshotTruncated,
      omitted: validated.omitted,
      notCounted: validated.notCounted,
      visible: validated.visible,
      red: validated.red,
    },
  };
}
