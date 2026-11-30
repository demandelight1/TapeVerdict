// Phase 9, stage S4 (R-13b): the nine existing danger checks applied to
// verified DERIVED content (a decompressed payload or a TapePack entry).
//
// This module is the detector adapter only. It never decodes, fetches,
// executes, imports or renders anything: Phase 3's payload graph hands it the
// decoded text inside the S2 `withDecodedPayload` callback, under the shared
// site budget, and Phase 4 later rates from the persisted results.
//
// Rules:
// - The detectors are the existing ones, called exactly as the ordinary path
//   calls them (`detector({ filePath, content, readVerifiedFile, ...options })`),
//   with the unit's LOGICAL path so extension-driven behaviour is unchanged.
// - The formats are the existing scannable ones (HTML, SVG, JavaScript, CSS,
//   JSON); anything else is unsupported and therefore incomplete.
// - A check that throws is FAILED, one that reports a work limit is LIMITED,
//   one that never ran (time or site deadline) is NOT_RUN. Only COMPLETE counts.
// - Wallet and outside-reference evidence uses the existing functions with
//   the existing semantics, kept bounded with true totals; a truncated list
//   never proves absence.
import { createHash } from "node:crypto";
import { DANGER_CHECKS } from "./phase4-checks.js";
import { findOutsideReferences } from "./phase4-outside-references.js";
import { classifyWalletUse } from "./phase4-wallet-use.js";

export const DERIVED_CHECK_STATUS = Object.freeze({ COMPLETE: "COMPLETE", LIMITED: "LIMITED", FAILED: "FAILED", NOT_RUN: "NOT_RUN" });
export const DERIVED_INSPECTION_STATUS = Object.freeze({ COMPLETE: "COMPLETE", INCOMPLETE: "INCOMPLETE" });
export const DERIVED_REQUIRED_CHECK_IDS = Object.freeze(DANGER_CHECKS.map((check) => check.id));
// The existing scannable formats (lib/phase4-verified-files.js SCANNABLE_EXTENSIONS).
export const DERIVED_FORMAT_EXTENSIONS = Object.freeze({ html: ".html", svg: ".svg", javascript: ".js", css: ".css", json: ".json" });
const EXTENSION_FORMATS = Object.freeze({
  ".html": "html", ".htm": "html", ".svg": "svg", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript",
  ".css": "css", ".json": "json", ".webmanifest": "json",
});
export const DERIVED_EVIDENCE_LIMITS = Object.freeze({ maxItems: 20, maxFindingsPerCheck: 200 });
const WALLET_EXTENSIONS = /\.(?:html?|svg|m?js|cjs)$/i;

/** The inspection format of a logical path from its extension, or null. */
export function derivedFormatForPath(logicalPath) {
  const extension = (String(logicalPath).toLowerCase().match(/\.[^./#]+$/)?.[0]) ?? "";
  return EXTENSION_FORMATS[extension] ?? null;
}

export const sha256Hex = (bytes) => `0x${createHash("sha256").update(bytes).digest("hex")}`;

// One implementation of the unit identity and set digest, shared with Phase 3.
export { derivedUnitKey, derivedUnitsDigest } from "./phase3-provenance.js";

function boundedList(items, limit = DERIVED_EVIDENCE_LIMITS.maxItems) {
  return { items: items.slice(0, limit), total: items.length, truncated: items.length > limit };
}

/**
 * Runs the nine checks on one unit of verified derived text.
 * scanners: the existing DEFAULT_CHECK_SCANNERS map (checkId -> (siteRecord) => { detector, detectorOptions }).
 * shouldStop(): true when the site deadline or cancellation has fired.
 * Returns { status, checks, findings, walletEvidence, outsideReferences }.
 */
export async function inspectDerivedUnit({
  logicalPath,
  format,
  text,
  siteRecord,
  scanners,
  readVerifiedFile = async () => null,
  requiredChecks = DERIVED_REQUIRED_CHECK_IDS,
  clock = () => Date.now(),
  started = clock(),
  timeoutMs = Infinity,
  shouldStop = () => false,
}) {
  const checks = [];
  const findings = [];
  const supported = DERIVED_FORMAT_EXTENSIONS[format] !== undefined && derivedFormatForPath(logicalPath) === format && typeof text === "string";
  for (const checkId of requiredChecks) {
    if (!supported) {
      checks.push({ checkId, status: DERIVED_CHECK_STATUS.NOT_RUN, findingCount: 0, detail: { reason: "unsupported-format", format } });
      continue;
    }
    if (shouldStop()) {
      checks.push({ checkId, status: DERIVED_CHECK_STATUS.NOT_RUN, findingCount: 0, detail: { reason: "LIMIT:site-deadline" } });
      continue;
    }
    if (clock() - started > timeoutMs) {
      checks.push({ checkId, status: DERIVED_CHECK_STATUS.NOT_RUN, findingCount: 0, detail: { reason: "LIMIT:timeout" } });
      continue;
    }
    const scanner = scanners?.[checkId];
    if (!scanner) {
      checks.push({ checkId, status: DERIVED_CHECK_STATUS.FAILED, findingCount: 0, detail: { reason: "check not available" } });
      continue;
    }
    try {
      const { detector, detectorOptions = {} } = scanner(siteRecord);
      const result = await detector({ filePath: logicalPath, content: text, ...detectorOptions, readVerifiedFile });
      const list = Array.isArray(result) ? result : [];
      for (const finding of list.slice(0, DERIVED_EVIDENCE_LIMITS.maxFindingsPerCheck)) findings.push({ ...finding, checkId: finding.checkId ?? checkId });
      checks.push({
        checkId,
        status: result?.limitReached || list.length > DERIVED_EVIDENCE_LIMITS.maxFindingsPerCheck ? DERIVED_CHECK_STATUS.LIMITED : DERIVED_CHECK_STATUS.COMPLETE,
        findingCount: list.length,
        detail: result?.limitReached ? { reason: "A work budget or cap was reached; a sign may have been suppressed" } : null,
      });
    } catch (error) {
      checks.push({ checkId, status: DERIVED_CHECK_STATUS.FAILED, findingCount: 0, detail: { reason: `Detector failed: ${String(error?.message ?? error).slice(0, 200)}` } });
    }
  }
  if (supported && clock() - started > timeoutMs) {
    // The per-payload time ceiling covers decode, parse and inspection.
    for (const check of checks) {
      if (check.status === DERIVED_CHECK_STATUS.COMPLETE) {
        check.status = DERIVED_CHECK_STATUS.LIMITED;
        check.detail = { reason: "LIMIT:timeout" };
      }
    }
  }
  let walletEvidence = { items: [], total: 0, truncated: false, analysed: false };
  let outsideReferences = { references: boundedList([]), unclassified: boundedList([]), configuredNodeReads: boundedList([]), analysed: false };
  if (supported) {
    try {
      if (WALLET_EXTENSIONS.test(logicalPath)) {
        // Application wallet use (establishes usesWallet) and capability
        // (SDK / provider presence, read-only queries) are kept apart.
        const classified = classifyWalletUse({ filePath: logicalPath, content: text });
        const shape = (use) => ({ path: logicalPath, kind: use.kind, detail: use.detail, line: use.line, column: use.column });
        walletEvidence = {
          ...boundedList(classified.application.map(shape)),
          capability: boundedList(classified.capability.map(shape)),
          unresolved: boundedList(classified.unresolved.map(shape)),
          analysed: true,
        };
      } else {
        walletEvidence = { ...boundedList([]), capability: boundedList([]), unresolved: boundedList([]), analysed: true };
      }
      const outside = findOutsideReferences({ filePath: logicalPath, content: text, siteAddress: siteRecord?.address });
      const unclassified = outside.unclassified.map((reference) => ({ path: logicalPath, ...reference }));
      if (outside.malformed) unclassified.push({ path: logicalPath, kind: "malformed JSON", url: null, line: 1, column: 1 });
      outsideReferences = {
        references: boundedList(outside.references.map((reference) => ({ path: logicalPath, ...reference }))),
        unclassified: boundedList(unclassified),
        configuredNodeReads: boundedList(outside.allowedNodes.map((read) => ({ path: logicalPath, ...read }))),
        analysed: true,
      };
    } catch (error) {
      // Evidence that could not be gathered is never treated as absence.
      walletEvidence = { items: [], total: 0, truncated: true, analysed: false, error: String(error?.message ?? error).slice(0, 200) };
      outsideReferences = { references: boundedList([]), unclassified: boundedList([]), configuredNodeReads: boundedList([]), analysed: false };
    }
  }
  const complete = supported
    && requiredChecks.every((checkId) => checks.find((check) => check.checkId === checkId)?.status === DERIVED_CHECK_STATUS.COMPLETE)
    && walletEvidence.analysed && outsideReferences.analysed;
  return {
    status: complete ? DERIVED_INSPECTION_STATUS.COMPLETE : DERIVED_INSPECTION_STATUS.INCOMPLETE,
    checks,
    findings,
    walletEvidence,
    outsideReferences,
  };
}

/**
 * Whether a persisted DerivedContent row (with its checkRuns) is a complete,
 * current inspection under rulesetVersion: COMPLETE status and a COMPLETE run
 * of every required check for that ruleset.
 */
export function derivedRowComplete(row, rulesetVersion, requiredChecks = DERIVED_REQUIRED_CHECK_IDS) {
  if (!row || row.rulesetVersion !== rulesetVersion || row.inspectionStatus !== DERIVED_INSPECTION_STATUS.COMPLETE) return false;
  if (!(row.walletEvidence?.analysed === true && row.outsideReferences?.analysed === true)) return false;
  const runs = (row.checkRuns ?? []).filter((run) => run.rulesetVersion === rulesetVersion);
  return requiredChecks.every((checkId) => runs.some((run) => run.checkId === checkId && run.status === DERIVED_CHECK_STATUS.COMPLETE));
}
