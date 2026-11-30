import { maxTextFileBytes as configuredMaxTextFileBytes, xlayerSettings } from "../config/settings.js";
import { DISCOVERY_STATUS, runDiscovery, verifyScanTrust } from "./phase2-run.js";
import { isTrustError, processorIndexOf, trustFailureOf } from "./phase2-trust.js";
import { FILE_DOWNLOAD_STATUS } from "./phase3-files.js";
import { processSiteFiles, processSites } from "./phase3-reader.js";
import { INVENTORY_STATUS, inventoryFromPhase3Result, isSafelyUnchanged, loadDerivedContents, rateSite } from "./phase4-site-rating.js";
import { applyOverrideContentCheck } from "./phase8-overrides.js";
import { ErrorSamples, errorMessage, sanitizeText } from "./phase5-errors.js";
import { LOCK_HELD_ELSEWHERE, LOCK_LOST, ScanLockError } from "./phase5-lock.js";

// Phase 5: one scan that runs discovery (Phase 2), file retrieval (Phase 3)
// and checking/rating (Phase 4) in order, under the global scan lock.
// It reuses the existing phase functions; it does not reimplement them.

export const SCAN_STATUS = Object.freeze({
  RUNNING: "RUNNING",
  COMPLETE: "COMPLETE",
  PARTIAL: "PARTIAL",
  FAILED: "FAILED",
  ABANDONED: "ABANDONED",
});
// Scan.scanType for Phase 5 runs: FULL only when the whole known inventory is
// in scope (no --site or --limit); SCOPED for a single-site or limited run.
// --no-skip does not change the scope. Phase 2 records DISCOVERY (the schema
// default) and Phase 3 records FILE_READ; those meanings are unchanged.
export const SCAN_TYPE_FULL = "FULL";
export const SCAN_TYPE_SCOPED = "SCOPED";
export const scanTypeForScope = (scope) => (scope.fullInventory ? SCAN_TYPE_FULL : SCAN_TYPE_SCOPED);
export const DEFAULT_SITE_CONCURRENCY = 2;
export const MAX_SITE_CONCURRENCY = 5;
const PROGRESS_EVERY_SITES = 5;

// Per-file outcomes recorded by Phase 3, classified for scan accounting.
// Content outcomes are deterministic results of a check that ran correctly:
// they make the site's inspection incomplete (GREY) but are not pipeline
// failures. FAILED_RETRIEVAL means the file could not be fetched at all,
// which is an operational failure of this run.
export const CONTENT_OUTCOME_STATUSES = Object.freeze(new Set([
  FILE_DOWNLOAD_STATUS.INTEGRITY_FAILED,
  FILE_DOWNLOAD_STATUS.INCOMPLETE,
  FILE_DOWNLOAD_STATUS.MISSING_FINGERPRINT,
  FILE_DOWNLOAD_STATUS.INVALID_UTF8,
  FILE_DOWNLOAD_STATUS.SKIPPED_TOO_LARGE,
  FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED,
  // Untyped (octet-stream) files whose verified content cannot be inspected.
  FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED_TEXT,
  FILE_DOWNLOAD_STATUS.SKIPPED_AMBIGUOUS,
  FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_USED,
  FILE_DOWNLOAD_STATUS.SKIPPED_ARCHIVE_USED,
  FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE_USED,
  // Phase 9 S3 payload-graph outcomes that keep a site incomplete.
  FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_APP,
  FILE_DOWNLOAD_STATUS.PAYLOAD_FAMILY_UNRESOLVED,
  FILE_DOWNLOAD_STATUS.PAYLOAD_UNRESOLVED,
  FILE_DOWNLOAD_STATUS.MANIFEST_HASH_MISMATCH,
  FILE_DOWNLOAD_STATUS.DECOMPRESSION_FAILED,
  FILE_DOWNLOAD_STATUS.DECOMPRESSED_TOO_LARGE,
  FILE_DOWNLOAD_STATUS.DECODER_UNSUPPORTED,
  FILE_DOWNLOAD_STATUS.GRAPH_LIMIT_REACHED,
]));
// INSPECTED_DECOMPRESSED (S4) is not a content outcome: it is complete when
// Phase 4 verifies its persisted derived results, otherwise Phase 4 reports
// DERIVED_INSPECTION_INCOMPLETE.
export const RETRIEVAL_FAILURE_STATUSES = Object.freeze(new Set([FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL]));

const STAGE = Object.freeze({ DISCOVERY: "DISCOVERY", TRUST: "TRUST", INVENTORY: "INVENTORY", RETRIEVAL: "RETRIEVAL", RATING: "RATING", SCAN: "SCAN" });
export const TRUST_FAILURE = "TRUST_FAILURE";

// Thrown inside runScan when the factory trust boundary is not satisfied. The
// scan is finalised as FAILED before any Phase 3 retrieval or Phase 4 rating,
// and no Site record is updated.
class TrustBoundaryError extends Error {
  constructor(failure, source) {
    super(`Factory trust ${failure.kind}: ${failure.code}: ${failure.message}`);
    this.name = "TrustBoundaryError";
    this.code = TRUST_FAILURE;
    this.failure = failure;
    this.source = source;
  }
}

function validateOptions(options = {}) {
  const site = options.site ?? null;
  if (site !== null && (typeof site !== "string" || !/^\d+\.2\.\d+\.tape$/i.test(site))) {
    throw new TypeError("site must use the canonical X Layer format <circuitId>.2.<processorNumber>.tape");
  }
  const limit = options.limit ?? null;
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) throw new TypeError("limit must be a positive safe integer");
  const concurrency = options.concurrency ?? DEFAULT_SITE_CONCURRENCY;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_SITE_CONCURRENCY) {
    throw new TypeError(`concurrency must be an integer from 1 to ${MAX_SITE_CONCURRENCY}`);
  }
  const skip = options.skip !== false;
  const full = site === null && limit === null;
  return {
    site,
    limit,
    concurrency,
    skip,
    scope: { type: site !== null ? "SITE" : limit !== null ? "LIMIT" : "FULL", fullInventory: full, site, limit, skipUnchanged: skip },
  };
}

/** Stable view of a stored rating, ignoring timestamps that change every run. */
export function ratingSignature(site) {
  const facts = site?.reportFacts && typeof site.reportFacts === "object" ? site.reportFacts : {};
  return JSON.stringify([
    site?.colour ?? null,
    site?.autoColour ?? null,
    site?.inventoryStatus ?? null,
    facts.version ?? null,
    facts.automaticColour ?? null,
    facts.colourReason ?? null,
    facts.inspection?.status ?? null,
    (facts.inspection?.incompleteReasons ?? []).map((entry) => `${entry.code}:${entry.path ?? ""}:${entry.checkId ?? ""}`),
    facts.signCount ?? null,
    facts.historicalSignCount ?? null,
    facts.facts?.usesWallet?.status ?? null,
    facts.facts?.staticReferences?.status ?? null,
    facts.facts?.fullyOnChain?.status ?? null,
    facts.facts?.files ?? null,
    facts.inventoryDigest ?? null,
    facts.rulesetVersion ?? null,
  ]);
}

function newCounters() {
  return {
    sitesDiscovered: null,
    sitesSelected: 0,
    sitesProcessed: 0,
    sitesRated: 0,
    sitesSkippedUnchanged: 0,
    sitesInventoryChanged: 0,
    sitesRatingChanged: 0,
    overridesInvalidated: 0,
    sitesIncomplete: 0,
    sitesWithContentIssues: 0,
    filesWithContentIssues: 0,
    // Phase 9 S3: sites whose payload graph was not COMPLETE in this read
    // (PARTIAL or NOT_RUN). A content outcome, not a pipeline failure.
    sitesWithGraphIncomplete: 0,
    // Phase 9 S4: derived units inspected by Phase 3 in this scan, and how many completed all nine checks.
    derivedUnitsInspected: 0,
    derivedUnitsComplete: 0,
    sitesWithRetrievalIssues: 0,
    filesWithRetrievalFailures: 0,
    siteErrors: 0,
    discoveryErrors: 0,
    fatalErrors: 0,
    abandonedScans: 0,
  };
}

/**
 * Runs one scan. Never throws for site-level problems; returns
 * { status, scanId, counters, scope, errors, discovery }. When the lock is
 * held elsewhere or not configured, returns { status: "NOT_STARTED" } and
 * records nothing.
 */
export async function runScan({
  prisma,
  kernel,
  rpc,
  projectRoot,
  lock,
  now = () => new Date(),
  log = () => {},
  options = {},
  isInterrupted = () => false,
  maxTextFileBytes = configuredMaxTextFileBytes,
  chain = xlayerSettings.chainId,
  discover = runDiscovery,
  readSite = processSiteFiles,
  rate = rateSite,
  verifyTrust = verifyScanTrust,
  // The approved trust-source client (lib/phase2-run.js createTrustRpc). The
  // general rpc is never used for a trust decision.
  trustRpc,
}) {
  if (!prisma || !kernel || !lock || !projectRoot) throw new TypeError("runScan requires prisma, kernel, lock and projectRoot");
  const config = validateOptions(options);

  // 1–2. The lock comes first: a refused run records nothing.
  try {
    await lock.acquire();
    await lock.assertHeld();
  } catch (error) {
    try { await lock.release(); } catch { /* nothing held */ }
    const reason = error?.code === LOCK_HELD_ELSEWHERE ? "Another scan is already running" : errorMessage(error);
    return { status: "NOT_STARTED", scanId: null, reason, code: error?.code ?? null };
  }

  const counters = newCounters();
  const errors = new ErrorSamples();
  let scan = null;
  let fatal = null;
  let discovery = { status: config.scope.fullInventory ? "NOT_RUN" : "SKIPPED_SCOPED" };
  let interrupted = false;
  let abort = null; // { code, message } once the run must stop processing sites
  let phase = "STARTING";
  let sitesHandled = 0; // sites whose handling finished, successfully or not
  let outcome;

  let trustCheck = { status: "NOT_RUN" };
  let discoveryTrust = null;
  const details = () => ({
    scope: config.scope,
    phase,
    discovery,
    trust: trustCheck,
    counters,
    interrupted,
    abort,
  });
  const errorJson = () => (errors.count ? { ...errors.toJson(), siteErrors: counters.siteErrors, discoveryErrors: counters.discoveryErrors, fatalErrors: counters.fatalErrors } : null);
  const saveProgress = async () => {
    try {
      await prisma.scan.update({ where: { id: scan.id }, data: { details: details(), errors: errorJson(), sitesChecked: counters.sitesProcessed, sitesChanged: counters.sitesInventoryChanged } });
    } catch (error) {
      log(`Could not save scan progress: ${errorMessage(error)}`);
    }
  };
  const lockHealthy = async () => {
    if (abort) return false;
    try {
      await lock.assertHeld();
      return true;
    } catch (error) {
      abort = { code: LOCK_LOST, message: errorMessage(error) };
      return false;
    }
  };
  const databaseHealthy = async () => {
    try {
      await prisma.scan.findUnique({ where: { id: scan.id } });
      return true;
    } catch (error) {
      abort ??= { code: "DATABASE_UNAVAILABLE", message: errorMessage(error) };
      return false;
    }
  };

  try {
    // 3. Stale RUNNING rows cannot belong to a live scan: every scan writer
    // holds this lock, so they were left by a process that died.
    phase = "STARTING";
    const abandoned = await prisma.scan.updateMany({
      where: { status: SCAN_STATUS.RUNNING },
      data: { status: SCAN_STATUS.ABANDONED, endedAt: now() },
    });
    counters.abandonedScans = abandoned?.count ?? 0;

    // 4. One Scan row for this run.
    scan = await prisma.scan.create({
      data: { startedAt: now(), status: SCAN_STATUS.RUNNING, scanType: scanTypeForScope(config.scope), details: details() },
    });
    log(`Scan #${scan.id} started (${config.scope.type.toLowerCase()} scope)`);

    // 5–6. Discovery, full scope only. A failure is recorded and the scan
    // continues with the sites already known, but can no longer be COMPLETE.
    if (config.scope.fullInventory) {
      phase = "DISCOVERY";
      if (!(await lockHealthy())) throw new ScanLockError(LOCK_LOST, abort.message);
      let result;
      try {
        result = await discover({ prisma, rpc, trustRpc, log, assertCanWrite: () => lock.assertHeld() });
      } catch (error) {
        result = { status: DISCOVERY_STATUS.FAILED, fatalError: errorMessage(error), failureCount: 1, warningCount: 0, sitesFound: 0, added: 0, updated: 0, errors: null };
        if (isTrustError(error)) result.trustFailure = trustFailureOf(error);
      }
      discovery = {
        status: result.status,
        sitesFound: result.sitesFound,
        sitesChecked: result.sitesChecked ?? null,
        added: result.added,
        updated: result.updated,
        failureCount: result.failureCount ?? 0,
        warningCount: result.warningCount ?? 0,
        fatalError: result.fatalError ? sanitizeText(result.fatalError) : null,
        // Phase 2 interface: complete failure counts, recovery and offline
        // diagnostics (bounded samples) from lib/phase2-recovery.js.
        unresolvedChecks: result.unresolvedChecks ?? null,
        diagnostics: result.diagnostics ?? null,
      };
      counters.sitesDiscovered = result.status === DISCOVERY_STATUS.FAILED ? null : result.sitesFound;
      counters.discoveryErrors = result.failureCount ?? (result.status === DISCOVERY_STATUS.FAILED ? 1 : 0);
      for (const sample of result.errors?.samples ?? []) {
        if (sample.kind !== "failure") continue;
        errors.add({ stage: STAGE.DISCOVERY, context: sample.context, message: sample.reason });
      }
      if (result.status === DISCOVERY_STATUS.FAILED && !(result.errors?.samples ?? []).length) {
        errors.add({ stage: STAGE.DISCOVERY, message: result.fatalError ?? "Discovery failed" });
      }
      // The verified processor list stays in memory; only a summary is stored.
      discovery.trust = result.trust
        ? { verified: true, block: result.trust.block, blockHash: result.trust.blockHash ?? null, implementation: result.trust.implementation, baselineDigest: result.trust.baselineDigest, approvedProcessors: result.trust.approvedProcessors, sources: result.trust.sources ?? null }
        : { verified: false, failure: result.trustFailure ?? null };
      if (result.trustFailure) {
        trustCheck = { status: "FAILED", source: "discovery", ...result.trustFailure };
        errors.add({ stage: STAGE.TRUST, code: result.trustFailure.code, message: `${result.trustFailure.kind}: ${result.trustFailure.message}` });
      } else if (result.trust?.verified) {
        trustCheck = { status: "VERIFIED", source: "discovery", block: result.trust.block, blockHash: result.trust.blockHash ?? null, implementation: result.trust.implementation, baselineDigest: result.trust.baselineDigest, sources: result.trust.sources ?? null };
        discoveryTrust = result.trust;
      }
      await prisma.scan.update({
        where: { id: scan.id },
        data: { sitesFound: result.sitesFound ?? 0, sitesAdded: result.added ?? 0, sitesUpdated: result.updated ?? 0, details: details(), errors: errorJson() },
      });
      log(`Discovery ${result.status.toLowerCase()}: ${result.sitesFound ?? 0} sites found`);
      // A trust violation stops the whole scan: no retrieval, no rating.
      if (result.trustFailure) throw new TrustBoundaryError(result.trustFailure, "discovery");
    }

    // 7. The known X Layer sites in scope.
    phase = "SITES";
    if (!(await lockHealthy())) throw new ScanLockError(LOCK_LOST, abort.message);
    const sites = await prisma.site.findMany({
      where: { chain, ...(config.site ? { address: config.site } : {}) },
      orderBy: { id: "asc" },
      take: config.limit ?? undefined,
      select: { id: true, address: true, chain: true, containerAddress: true, active: true, name: true },
    });
    counters.sitesSelected = sites.length;
    if (config.site && !sites.length) throw new Error(`No X Layer site found for ${config.site}`);

    // Factory trust boundary before Phase 3. A full scan whose discovery
    // verified the complete processor list checks each site against that
    // list; any other run (scoped scans, or a discovery that stopped before
    // verifying trust) verifies the factory and every target processor now.
    if (sites.length) {
      phase = "TRUST";
      if (discoveryTrust) {
        const verifiedByIndex = new Map(discoveryTrust.processors.map((entry) => [entry.index, entry.address]));
        const outside = sites.find((site) => !verifiedByIndex.has(processorIndexOf(site.address)));
        if (outside) {
          const failure = { kind: "violation", code: "target-not-approved", message: `Site ${outside.address} is on a processor outside the verified approved list`, details: { address: outside.address } };
          trustCheck = { status: "FAILED", source: "discovery", ...failure };
          errors.add({ stage: STAGE.TRUST, code: failure.code, message: failure.message });
          throw new TrustBoundaryError(failure, "discovery");
        }
      } else {
        const checked = await verifyTrust({ rpc, trustRpc, sites, log });
        if (!checked?.verified) {
          const failure = checked?.trustFailure ?? { kind: "unverified", code: "trust-check-error", message: "The trust check returned no result", details: {} };
          trustCheck = { status: "FAILED", source: "targets", ...failure };
          errors.add({ stage: STAGE.TRUST, code: failure.code, message: `${failure.kind}: ${failure.message}` });
          throw new TrustBoundaryError(failure, "targets");
        }
        trustCheck = { status: "VERIFIED", source: "targets", block: checked.block, blockHash: checked.blockHash ?? null, implementation: checked.implementation, baselineDigest: checked.baselineDigest, processors: checked.processors.length, sources: checked.sources ?? null };
      }
      await saveProgress();
    }

    // siteErrors counts sites with at least one operational failure; each
    // failure event is still sampled.
    const failedSites = new Set();
    const siteError = (stage, siteRecord, error, code = null, context = null) => {
      failedSites.add(siteRecord.id);
      counters.siteErrors = failedSites.size;
      errors.add({ stage, siteId: siteRecord.id, address: siteRecord.address, code, context, message: errorMessage(error) });
    };

    // 8–15. One site at a time per worker: Phase 3, reload, skip check,
    // Phase 4. Every failure is contained to its site.
    const handleSite = async (siteRecord) => {
      if (!(await lockHealthy())) return;
      let phase3;
      let phase3Threw = false;
      try {
        // Phase 3 never writes Site.colour, so it cannot bypass an override.
        phase3 = await readSite({ siteRecord, kernel, prisma, projectRoot, maxTextFileBytes });
        counters.sitesProcessed += 1;
      } catch (error) {
        phase3Threw = true;
        siteError(STAGE.INVENTORY, siteRecord, error, "PHASE3_ERROR");
        if (!(await databaseHealthy())) return;
        phase3 = { siteId: siteRecord.id, address: siteRecord.address, active: null, changed: false, grey: true, stats: { errorCount: 1 }, inventory: { enumeration: "FAILED", reconciliation: "NOT_RUN", reason: "File retrieval stopped with an error" } };
      }
      if (phase3.changed) counters.sitesInventoryChanged += 1;
      // Failing to reach the site or to reconcile its records is an
      // operational failure. The site is still rated below, so it becomes GREY.
      // EMPTY and PARTIAL (truncated) inventories are site outcomes, not failures.
      const inventory = inventoryFromPhase3Result(phase3);
      if (inventory.graph.status !== "COMPLETE") counters.sitesWithGraphIncomplete += 1;
      counters.derivedUnitsInspected += phase3.stats?.derivedUnitsInspected ?? 0;
      counters.derivedUnitsComplete += phase3.stats?.derivedUnitsComplete ?? 0;
      if (inventory.graph.reasons.some((entry) => entry.code === "GRAPH_ERROR")) {
        siteError(STAGE.INVENTORY, siteRecord, inventory.graph.reasons.find((entry) => entry.code === "GRAPH_ERROR").detail ?? "The payload graph stopped with an error", "PAYLOAD_GRAPH_ERROR");
      }
      if (!phase3Threw && (inventory.status === INVENTORY_STATUS.FAILED || inventory.status === INVENTORY_STATUS.RECONCILIATION_FAILED)) {
        siteError(STAGE.INVENTORY, siteRecord, inventory.reason ?? inventory.status, inventory.status);
      }

      try {
        if (!(await lockHealthy())) return;
        let site = await prisma.site.findUnique({ where: { id: siteRecord.id }, include: { files: true } });
        if (!site) throw new Error("The site record disappeared during the scan");
        // Phase 8: a hand review stands until this scan proves the reviewed
        // content changed (complete inventory of an active site with a
        // different path/fingerprint digest). Then it is cleared and the site
        // is rated automatically below.
        const overrideCheck = await applyOverrideContentCheck({ prisma, site, files: site.files ?? [], phase3Result: phase3 });
        if (overrideCheck.action === "INVALIDATE") {
          counters.overridesInvalidated += 1;
          log(`Hand review cleared for ${site.address}: ${overrideCheck.reason}`);
          site = await prisma.site.findUnique({ where: { id: siteRecord.id }, include: { files: true } });
          if (!site) throw new Error("The site record disappeared during the scan");
        }
        const files = site.files ?? [];
        // File outcomes are read from the rows Phase 3 just reconciled; when
        // reconciliation did not complete they may be stale and are not used.
        if (phase3.inventory?.reconciliation === "COMPLETE") {
          const current = files.filter((file) => file.changeStatus !== "REMOVED");
          const content = current.filter((file) => CONTENT_OUTCOME_STATUSES.has(file.downloadStatus));
          const retrieval = current.filter((file) => RETRIEVAL_FAILURE_STATUSES.has(file.downloadStatus));
          if (content.length) {
            counters.sitesWithContentIssues += 1;
            counters.filesWithContentIssues += content.length;
          }
          if (retrieval.length) {
            counters.sitesWithRetrievalIssues += 1;
            counters.filesWithRetrievalFailures += retrieval.length;
            for (const file of retrieval.slice(0, 3)) {
              siteError(STAGE.RETRIEVAL, siteRecord, file.downloadError ?? "File retrieval failed", FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL, file.path);
            }
          }
        }
        const [signs, checkRuns] = await Promise.all([
          prisma.sign.findMany({ where: { siteId: site.id } }),
          prisma.fileCheckRun.findMany({ where: { siteId: site.id } }),
        ]);
        if (config.skip) {
          // S4: persisted derived inspections take part in the skip decision.
          const derivedContents = await loadDerivedContents(prisma, site.id);
          const decision = isSafelyUnchanged({ site, files, signs, checkRuns, phase3Result: phase3, derivedContents });
          if (decision.safe) {
            counters.sitesSkippedUnchanged += 1;
            return;
          }
        }
        const before = ratingSignature(site);
        if (!(await lockHealthy())) return;
        const { report } = await rate({ siteRecord: { ...site, files }, prisma, projectRoot, inventory });
        counters.sitesRated += 1;
        if (!report.inspection.complete) counters.sitesIncomplete += 1;
        const after = await prisma.site.findUnique({ where: { id: site.id } });
        if (ratingSignature(after) !== before) counters.sitesRatingChanged += 1;
      } catch (error) {
        siteError(STAGE.RATING, siteRecord, error);
        await databaseHealthy();
      }
    };

    phase = "SITES";
    await processSites({
      sites,
      concurrency: config.concurrency,
      shouldStop: () => {
        if (isInterrupted()) interrupted = true;
        return interrupted || Boolean(abort) || Boolean(lock.isLost?.());
      },
      processSite: async (siteRecord) => {
        await handleSite(siteRecord);
        return { siteId: siteRecord.id };
      },
      onSiteResult: async () => {
        sitesHandled += 1;
        if (sitesHandled % PROGRESS_EVERY_SITES === 0) await saveProgress();
      },
    });
    if (isInterrupted()) interrupted = true;

    // Never finish as though the lock were still held.
    if (!abort) await lockHealthy();
    if (abort) {
      const error = abort.code === LOCK_LOST ? new ScanLockError(LOCK_LOST, abort.message) : new Error(abort.message);
      error.code = abort.code;
      throw error;
    }
    phase = "FINISHED";
  } catch (error) {
    fatal = error;
    counters.fatalErrors = 1;
    errors.add({ stage: STAGE.SCAN, code: error?.code ?? null, message: errorMessage(error) });
    log(`Scan stopped: ${errorMessage(error)}`);
  } finally {
    let status;
    if (fatal) status = SCAN_STATUS.FAILED;
    else if (
      interrupted ||
      counters.siteErrors > 0 ||
      (config.scope.fullInventory && discovery.status !== DISCOVERY_STATUS.COMPLETE) ||
      sitesHandled < counters.sitesSelected
    ) status = SCAN_STATUS.PARTIAL;
    else status = SCAN_STATUS.COMPLETE;
    if (scan) {
      try {
        await prisma.scan.update({
          where: { id: scan.id },
          data: {
            endedAt: now(),
            status,
            sitesChecked: counters.sitesProcessed,
            sitesChanged: counters.sitesInventoryChanged,
            details: details(),
            errors: errorJson(),
          },
        });
      } catch (error) {
        log(`Could not finalize Scan #${scan.id}: ${errorMessage(error)}`);
      }
    }
    try {
      await lock.release();
    } catch (error) {
      log(`Could not release the scan lock cleanly: ${errorMessage(error)}`);
    }
    const trustFailure = fatal instanceof TrustBoundaryError ? { source: fatal.source, ...fatal.failure } : null;
    outcome = { status, scanId: scan?.id ?? null, scanType: scanTypeForScope(config.scope), counters, scope: config.scope, discovery, trust: trustCheck, trustFailure, errors: errorJson(), interrupted, abort };
  }
  return outcome;
}
