import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  assessPayloadConsumption,
  CANDIDATE_OUTCOMES,
  candidateStatus,
  classifyFile,
  classifyVerifiedContent,
  declaredFormatNote,
  compareFingerprint,
  decodeUtf8,
  expectedStoragePath,
  extractEmbeddedDeweb,
  extractHtmlTitle,
  FILE_DOWNLOAD_STATUS,
  getRemovedFiles,
  normalizeFingerprint,
  parseDewebJson,
  resolveStoredFilePath,
  sha256,
  verifyReadResult,
} from "./phase3-files.js";
import { buildPayloadGraph, GRAPH_REASON, GRAPH_STATUS } from "./phase3-graph.js";
import { inspectDerivedUnit } from "./phase4-derived.js";
import { currentRulesetVersion, DEFAULT_CHECK_SCANNERS } from "./phase4-site-rating.js";
import { normalizePath } from "../TapeKit/kernel/src/index.js";

const ERROR_SAMPLE_LIMIT = 100;

/**
 * Explicit inventory outcome returned by processSiteFiles.
 *
 * enumeration — whether TapeKit's manifest was fully listed:
 *   COMPLETE  every reported path was valid and the list was not truncated;
 *   PARTIAL   the list was truncated or contained invalid paths;
 *   EMPTY     the manifest listed no files;
 *   FAILED    the site could not be resolved, opened or its manifest read.
 * reconciliation — whether the database File records now match that manifest:
 *   COMPLETE  existing records were read, a record was written for every
 *             listed path (including failed retrievals) and removed paths
 *             were marked REMOVED, with no database error;
 *   FAILED    any of those database reads or writes failed;
 *   NOT_RUN   enumeration failed first, or this was a dry run.
 * Enumeration says nothing about content verification: a COMPLETE inventory
 * may still contain files that failed retrieval or integrity checks, which
 * are recorded per file.
 */
export const INVENTORY_ENUMERATION = Object.freeze({ COMPLETE: "COMPLETE", PARTIAL: "PARTIAL", EMPTY: "EMPTY", FAILED: "FAILED" });
export const INVENTORY_RECONCILIATION = Object.freeze({ COMPLETE: "COMPLETE", FAILED: "FAILED", NOT_RUN: "NOT_RUN" });
const MAX_FILE_INFO_CONCURRENCY = 2;
const READ_RETRY_COUNT = 3;
const READ_RETRY_BASE_MS = 500;

function shortError(error) {
  return String(error?.message || error).slice(0, 400);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function retryRead(operation, shouldRetryResult = () => false) {
  let lastError;
  for (let attempt = 0; attempt <= READ_RETRY_COUNT; attempt += 1) {
    try {
      const result = await operation();
      if (!shouldRetryResult(result) || attempt === READ_RETRY_COUNT) return result;
      const delay = READ_RETRY_BASE_MS * 2 ** attempt;
      await sleep(delay + Math.round(Math.random() * delay * 0.2));
    } catch (error) {
      lastError = error;
      if (attempt < READ_RETRY_COUNT) {
        const delay = READ_RETRY_BASE_MS * 2 ** attempt;
        await sleep(delay + Math.round(Math.random() * delay * 0.2));
      }
    }
  }
  throw lastError;
}

function assertFileMetadata(info, filePath) {
  if (!info || !Number.isSafeInteger(info.size) || info.size < 0) {
    throw new Error(`Invalid size metadata for ${filePath}`);
  }
  if (typeof info.contentType !== "string") {
    throw new Error(`Invalid content type metadata for ${filePath}`);
  }
  return {
    size: info.size,
    type: info.contentType,
    fingerprint: normalizeFingerprint(info.sha),
    chunkCount: info.chunkCount,
  };
}

async function mapLimit(values, limit, callback) {
  const results = new Array(values.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next++;
      if (index >= values.length) return;
      results[index] = await callback(values[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
  return results.filter(Boolean);
}

async function writeVerifiedFile(projectRoot, siteId, filePath, bytes) {
  const relativePath = expectedStoragePath(siteId, filePath);
  const absolutePath = path.resolve(projectRoot, relativePath);
  const relative = path.relative(path.resolve(projectRoot), absolutePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Resolved storage path escaped the project directory");
  }

  const directory = path.dirname(absolutePath);
  await mkdir(directory, { recursive: true });
  const temporaryPath = `${absolutePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, bytes, { flag: "wx" });
    await rename(temporaryPath, absolutePath);
  } catch (error) {
    await rm(temporaryPath, { force: true });
    throw error;
  }
  return relativePath;
}

async function loadStoredContent({
  projectRoot,
  siteId,
  filePath,
  existing,
  fingerprint,
  size,
}) {
  if (!existing || existing.fingerprint !== fingerprint || !existing.storagePath) return null;
  const absolutePath = resolveStoredFilePath(projectRoot, siteId, filePath, existing.storagePath);
  if (!absolutePath) return null;
  try {
    const bytes = await readFile(absolutePath);
    if (bytes.length !== size || sha256(bytes) !== fingerprint) return null;
    return bytes;
  } catch {
    return null;
  }
}

function buildFileUpsert({ siteId, filePath, createData, updateData }) {
  return {
    where: { siteId_path: { siteId, path: filePath } },
    create: { siteId, path: filePath, type: "application/octet-stream", ...createData },
    update: updateData,
  };
}

function metadataFromTexts(texts, homepagePath, existingName) {
  let metadata = {};
  for (const candidate of ["deweb.json", ".well-known/deweb.json"]) {
    const text = texts.get(candidate);
    if (text === undefined) continue;
    const parsed = parseDewebJson(text);
    if (!parsed) continue;
    metadata = { ...parsed, ...metadata };
  }

  const homepage = (homepagePath && texts.get(homepagePath)) ?? texts.get("index.html") ?? [...texts.entries()]
    .find(([filePath]) => filePath.toLowerCase().endsWith(".html"))?.[1];
  if (homepage !== undefined) {
    const embedded = extractEmbeddedDeweb(homepage);
    if (embedded) metadata = { ...embedded, ...metadata };
    if (!metadata?.name && !existingName?.trim()) {
      const title = extractHtmlTitle(homepage);
      if (title) metadata = { ...metadata, name: title };
    }
  }
  return Object.keys(metadata).length ? metadata : null;
}

function newSiteStats() {
  return {
    filesDiscovered: 0,
    manifestAliases: 0,
    invalidManifestPaths: 0,
    filesNew: 0,
    filesChanged: 0,
    filesUnchanged: 0,
    filesRemoved: 0,
    errorCount: 0,
    warningCount: 0,
    textFilesDownloaded: 0,
    textFilesUnchanged: 0,
    binaryFilesSkipped: 0,
    oversizedFilesSkipped: 0,
    inactiveFilesSkipped: 0,
    unsupportedFilesSkipped: 0,
    candidateFilesDownloaded: 0,
    candidateFilesClassified: 0,
    candidateFilesBinary: 0,
    candidateFilesNotInspected: 0,
    candidateFilesIncomplete: 0,
    graphNodes: 0,
    graphStatusChanges: 0,
    derivedUnitsInspected: 0,
    derivedUnitsComplete: 0,
    derivedPersistenceUnavailable: 0,
    integrityFailures: 0,
    failedFileRetrievals: 0,
    missingFingerprints: 0,
    invalidUtf8Files: 0,
    metadataFailures: 0,
    errors: [],
    warnings: [],
  };
}

function addIssue(stats, kind, context, reason) {
  const target = kind === "error" ? stats.errors : stats.warnings;
  if (kind === "error") stats.errorCount += 1;
  else stats.warningCount += 1;
  if (target.length < ERROR_SAMPLE_LIMIT) {
    target.push({ context: String(context).slice(0, 240), reason: String(reason).slice(0, 400) });
  }
}

export async function processSiteFiles({
  siteRecord,
  kernel,
  prisma,
  projectRoot,
  maxTextFileBytes,
  fileConcurrency = MAX_FILE_INFO_CONCURRENCY,
  dryRun = false,
  now = () => new Date(),
  graphLimits,
  // S4: the existing check scanners and ruleset identity for derived content.
  derivedScanners = DEFAULT_CHECK_SCANNERS,
  rulesetVersion = null,
}) {
  const stats = newSiteStats();
  let active = null;
  let grey = false;
  let changed = false;
  let resolution;
  let handle;
  let existingFiles = [];
  let manifestPaths = [];
  let homepagePath = null;
  const metadataTexts = new Map();
  let metadata = null;
  let enumeration = INVENTORY_ENUMERATION.FAILED;
  let enumerationReason = null;
  let reconciliationFailed = false;
  let reconciliationReason = null;
  let stage = "enumeration";
  const failReconciliation = (reason) => {
    reconciliationFailed = true;
    reconciliationReason ??= reason;
  };

  try {
    resolution = await retryRead(() => kernel.resolve(siteRecord.address, { fresh: true }));
    if (
      Number(resolution.chainId) !== siteRecord.chain ||
      resolution.container?.toLowerCase() !== siteRecord.containerAddress?.toLowerCase()
    ) {
      throw new Error("Fresh TapeKit identity did not match the stored chain and container");
    }
    if (resolution.status === "ok") {
      active = true;
    } else if (resolution.status === "unpaid") {
      active = false;
      grey = true;
    } else {
      throw new Error(`TapeKit site resolution returned ${resolution.status}`);
    }

    handle = await retryRead(() => kernel.openSite(resolution));
    if (!Array.isArray(handle.manifest?.paths)) {
      throw new Error("TapeKit returned no file manifest");
    }
    const reportedPaths = handle.manifest.paths;
    const canonicalPaths = new Map();
    for (const reportedPath of reportedPaths) {
      const canonicalPath = normalizePath(reportedPath);
      if (canonicalPath === null) {
        stats.invalidManifestPaths += 1;
        grey = true;
        addIssue(stats, "error", `${siteRecord.address}:${reportedPath}`, "TapeKit returned an invalid file path");
        continue;
      }
      if (canonicalPaths.has(canonicalPath)) {
        stats.manifestAliases += 1;
      } else {
        canonicalPaths.set(canonicalPath, canonicalPath);
      }
    }
    manifestPaths = [...canonicalPaths.values()];
    stats.filesDiscovered = manifestPaths.length;
    const declaredFallback = typeof handle.manifest.fallback === "string"
      ? normalizePath(handle.manifest.fallback)
      : null;
    homepagePath = declaredFallback && manifestPaths.includes(declaredFallback)
      ? declaredFallback
      : manifestPaths.includes("index.html")
        ? "index.html"
        : manifestPaths.find((filePath) => /\.html?$/i.test(filePath)) ?? null;
    if (stats.manifestAliases) {
      addIssue(stats, "warning", siteRecord.address, `${stats.manifestAliases} duplicate manifest path alias(es) normalized`);
    }
    if (handle.manifest.truncated) {
      grey = true;
      addIssue(stats, "error", siteRecord.address, "TapeKit manifest was truncated at its configured path limit");
    }
    if (manifestPaths.length === 0) {
      grey = true;
      addIssue(stats, "error", siteRecord.address, "TapeKit returned an empty file list");
    }
    if (handle.manifest.truncated || stats.invalidManifestPaths) {
      enumeration = INVENTORY_ENUMERATION.PARTIAL;
      enumerationReason = handle.manifest.truncated
        ? "The manifest was truncated at its configured path limit"
        : "The manifest contained invalid file paths";
    } else if (manifestPaths.length === 0) {
      enumeration = INVENTORY_ENUMERATION.EMPTY;
      enumerationReason = "The manifest listed no files";
    } else {
      enumeration = INVENTORY_ENUMERATION.COMPLETE;
    }

    stage = "reconciliation";
    existingFiles = await prisma.file.findMany({ where: { siteId: siteRecord.id } });
  } catch (error) {
    grey = true;
    addIssue(stats, "error", siteRecord.address, shortError(error));
    let inventory;
    if (stage === "reconciliation") {
      inventory = { enumeration, reconciliation: INVENTORY_RECONCILIATION.FAILED, reason: "Existing file records could not be read" };
    } else {
      enumeration = INVENTORY_ENUMERATION.FAILED;
      inventory = { enumeration, reconciliation: INVENTORY_RECONCILIATION.NOT_RUN, reason: "The site could not be resolved or its manifest could not be read" };
    }
    // Phase 3 never writes Site.colour or Site.lastChecked: Phase 4 owns both.
    if (!dryRun && active !== null) {
      await prisma.site.update({ where: { id: siteRecord.id }, data: { active } });
    }
    const graph = { status: GRAPH_STATUS.NOT_RUN, reason: "The file inventory was not read", reasons: [], reasonCount: 0, summary: null };
    return { siteId: siteRecord.id, address: siteRecord.address, active, changed, grey, stats, inventory, graph };
  }

  const existingByPath = new Map(existingFiles.map((file) => [file.path, file]));
  const metadataPathSet = new Set([
    "deweb.json",
    ".well-known/deweb.json",
    ...(homepagePath ? [homepagePath] : []),
  ]);

  // Verified text of supported files (HTML, JavaScript, SVG, JSON, CSS), used
  // only to decide whether the site's own code consumes a candidate payload.
  const codeTexts = new Map();
  // Candidate files (application/octet-stream without a supported text
  // extension) are processed after every other file, so that the consumption
  // evidence above is complete when their content is classified.
  const deferredCandidates = [];
  // Every current file's final pass 1-2 outcome, the input of the payload graph.
  const graphRecords = new Map();
  const fileLimit = Math.min(MAX_FILE_INFO_CONCURRENCY, Math.max(1, fileConcurrency));

  const processFile = async (filePath, deferred = null) => {
    let previous;
    let fileInfo;
    let changeStatus;
    let baseData;
    let classification;
    if (deferred) {
      ({ previous, fileInfo, changeStatus, baseData, classification } = deferred);
    } else {
    previous = existingByPath.get(filePath);
    let rawInfo;
    try {
      rawInfo = await retryRead(() => handle.info(filePath));
      if (rawInfo.chunkCount === 0) throw new Error("File was listed but fileInfo reports no chunks");
      fileInfo = assertFileMetadata(rawInfo, filePath);
    } catch (error) {
      grey = true;
      stats.failedFileRetrievals += 1;
      addIssue(stats, "error", `${siteRecord.address}:${filePath}`, shortError(error));
      graphRecords.set(filePath, {
        path: filePath, type: null, fingerprint: null, size: null,
        status: FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL, classification: { kind: "unknown", reason: "METADATA_FAILED" }, storagePath: null,
      });
      if (!dryRun) {
        const changeStatus = previous ? "UNCHANGED" : "NEW";
        const updateData = {
          lastSeen: now(),
          downloadStatus: FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL,
          integrityStatus: "FAILED",
          downloadError: shortError(error),
          changeStatus,
          // Provenance is rebuilt by every run's payload graph (pass 3).
          provenance: null,
        };
        try {
          await prisma.file.upsert(buildFileUpsert({
            siteId: siteRecord.id,
            filePath,
            createData: { size: null, fingerprint: null, ...updateData },
            updateData,
          }));
        } catch (dbError) {
          failReconciliation("A file record could not be written");
          addIssue(stats, "error", `${siteRecord.address}:${filePath}:database`, shortError(dbError));
        }
      }
      return;
    }

    changeStatus = compareFingerprint(previous?.fingerprint ?? null, fileInfo.fingerprint, !!previous);
    if (changeStatus === "NEW") {
      stats.filesNew += 1;
      changed = true;
    } else if (changeStatus === "CHANGED") {
      stats.filesChanged += 1;
      changed = true;
    } else {
      stats.filesUnchanged += 1;
    }

    baseData = {
      type: fileInfo.type,
      size: fileInfo.size,
      fingerprint: fileInfo.fingerprint,
      lastSeen: now(),
      changeStatus,
      downloadError: null,
    };
    classification = classifyFile(filePath, fileInfo.type);
    if (classification.kind === "candidate") {
      deferredCandidates.push({ filePath, previous, fileInfo, changeStatus, baseData, classification });
      return;
    }
    }
    const candidate = classification.kind === "candidate";
    let contentNote = null;
    // Called only with bytes that passed verifyReadResult (fresh download) or
    // the stored-content re-verification in loadStoredContent (size and
    // on-chain fingerprint), so unverified bytes are never classified.
    const classifyCandidate = (verifiedBytes) => {
      const content = classifyVerifiedContent(filePath, verifiedBytes, { declaredFormat: classification.declaredFormat ?? null });
      const consumption = ["executable", "archive", "compressed"].includes(content.contentClass)
        ? assessPayloadConsumption({ filePath, contentClass: content.contentClass, format: content.format, codeTexts })
        : { used: false, evidence: null };
      const result = candidateStatus(content.contentClass, consumption.used);
      const outcome = CANDIDATE_OUTCOMES[result];
      stats.candidateFilesClassified += 1;
      // R-23: a declared format that the verified bytes contradict is recorded;
      // classification always follows the bytes.
      const mismatch = declaredFormatNote(classification.declaredFormat ?? null, content);
      contentNote = `Content: ${content.contentClass}${content.format ? ` (${content.format})` : ""}`
        + (mismatch ? `; ${mismatch}` : "")
        + (consumption.used ? `; used by the site's code: ${consumption.evidence}` : "");
      if (outcome?.effect === "incomplete") {
        grey = true;
        stats.candidateFilesIncomplete += 1;
        addIssue(stats, "warning", `${siteRecord.address}:${filePath}`, `Not inspectable: ${contentNote}`);
      } else if (outcome?.effect === "fact") {
        stats.candidateFilesNotInspected += 1;
      } else {
        stats.candidateFilesBinary += 1;
      }
      return result;
    };
    let status = FILE_DOWNLOAD_STATUS.PENDING;
    let integrityStatus = "NOT_CHECKED";
    let fileError = null;
    let storagePath = previous?.storagePath ?? null;
    let contentSha256 = previous?.contentSha256 ?? null;
    let downloadedAt = previous?.downloadedAt ?? null;

    if (classification.kind === "binary") {
      status = FILE_DOWNLOAD_STATUS.SKIPPED_BINARY;
      stats.binaryFilesSkipped += 1;
    } else if (classification.kind === "unknown") {
      status = FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED;
      stats.unsupportedFilesSkipped += 1;
      grey = true;
      addIssue(stats, "warning", `${siteRecord.address}:${filePath}`, classification.reason);
    } else if (!fileInfo.fingerprint) {
      status = FILE_DOWNLOAD_STATUS.MISSING_FINGERPRINT;
      integrityStatus = "MISSING_FINGERPRINT";
      stats.missingFingerprints += 1;
      stats.integrityFailures += 1;
      grey = true;
    } else if (fileInfo.size > maxTextFileBytes) {
      status = FILE_DOWNLOAD_STATUS.SKIPPED_TOO_LARGE;
      integrityStatus = "NOT_CHECKED";
      stats.oversizedFilesSkipped += 1;
      grey = true;
      addIssue(stats, "warning", `${siteRecord.address}:${filePath}`, `${candidate ? "File" : "Text file"} exceeds the ${maxTextFileBytes}-byte limit`);
      storagePath = null;
      contentSha256 = null;
      downloadedAt = null;
    } else if (!active) {
      status = FILE_DOWNLOAD_STATUS.SKIPPED_INACTIVE;
      stats.inactiveFilesSkipped += 1;
      grey = true;
    } else if (dryRun) {
      status = FILE_DOWNLOAD_STATUS.DRY_RUN;
    } else {
      let bytes = null;
      if (changeStatus === "UNCHANGED") {
        bytes = await loadStoredContent({
          projectRoot,
          siteId: siteRecord.id,
          filePath,
          existing: previous,
          fingerprint: fileInfo.fingerprint,
          size: fileInfo.size,
        });
      }
      if (bytes) {
        integrityStatus = "VERIFIED";
        contentSha256 = sha256(bytes);
        if (candidate) {
          status = classifyCandidate(bytes);
        } else {
        status = FILE_DOWNLOAD_STATUS.UNCHANGED_VERIFIED;
        stats.textFilesUnchanged += 1;
        const decoded = decodeUtf8(bytes);
        if (decoded.ok) codeTexts.set(filePath, decoded.text);
        if (decoded.ok && metadataPathSet.has(filePath)) metadataTexts.set(filePath, decoded.text);
        if (!decoded.ok) {
          status = FILE_DOWNLOAD_STATUS.INVALID_UTF8;
          stats.invalidUtf8Files += 1;
          grey = true;
          addIssue(stats, "error", `${siteRecord.address}:${filePath}`, "Verified bytes are not valid UTF-8 text");
        }
        }
      } else {
        try {
          const file = await retryRead(async () => {
            const result = await handle.get(filePath);
            if (!result) throw new Error("TapeKit could not retrieve a listed file");
            return result;
          }, (result) => result?.status === "incomplete");
          if (file?.status === "too-large") {
            status = FILE_DOWNLOAD_STATUS.SKIPPED_TOO_LARGE;
            stats.oversizedFilesSkipped += 1;
            grey = true;
          } else {
            const verified = verifyReadResult(file, fileInfo);
            if (!verified.ok) {
              const reason = verified.status;
              if (reason === "no-hash") {
                status = FILE_DOWNLOAD_STATUS.MISSING_FINGERPRINT;
                integrityStatus = "MISSING_FINGERPRINT";
                stats.missingFingerprints += 1;
              } else if (reason === "incomplete") {
                status = FILE_DOWNLOAD_STATUS.INCOMPLETE;
                integrityStatus = "INCOMPLETE";
              } else if (reason === "integrity-failed") {
                status = FILE_DOWNLOAD_STATUS.INTEGRITY_FAILED;
                integrityStatus = "MISMATCH";
              } else {
                status = FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL;
                integrityStatus = "FAILED";
                stats.failedFileRetrievals += 1;
              }
              stats.integrityFailures += 1;
              grey = true;
              addIssue(stats, "error", `${siteRecord.address}:${filePath}`, `Content verification failed: ${reason}`);
              fileError = `Content verification failed: ${reason}`;
              storagePath = null;
              contentSha256 = null;
              downloadedAt = null;
            } else {
              const relativePath = await writeVerifiedFile(projectRoot, siteRecord.id, filePath, verified.bytes);
              storagePath = relativePath;
              contentSha256 = verified.contentSha256;
              downloadedAt = now();
              integrityStatus = "VERIFIED";
              if (candidate) {
                stats.candidateFilesDownloaded += 1;
                status = classifyCandidate(verified.bytes);
              } else {
              status = FILE_DOWNLOAD_STATUS.DOWNLOADED_VERIFIED;
              stats.textFilesDownloaded += 1;
              const decoded = decodeUtf8(verified.bytes);
              if (decoded.ok) codeTexts.set(filePath, decoded.text);
              if (decoded.ok && metadataPathSet.has(filePath)) metadataTexts.set(filePath, decoded.text);
              if (!decoded.ok) {
                status = FILE_DOWNLOAD_STATUS.INVALID_UTF8;
                stats.invalidUtf8Files += 1;
                grey = true;
                addIssue(stats, "error", `${siteRecord.address}:${filePath}`, "Verified bytes are not valid UTF-8 text");
              }
              }
            }
          }
        } catch (error) {
          status = FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL;
          integrityStatus = "FAILED";
          fileError = shortError(error);
          stats.failedFileRetrievals += 1;
          grey = true;
          addIssue(stats, "error", `${siteRecord.address}:${filePath}`, shortError(error));
          storagePath = null;
          contentSha256 = null;
          downloadedAt = null;
        }
      }
    }

    if (status === FILE_DOWNLOAD_STATUS.MISSING_FINGERPRINT) grey = true;
    const updateData = {
      ...baseData,
      storagePath,
      contentSha256,
      downloadedAt,
      downloadStatus: status,
      integrityStatus,
      downloadError: status === FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL
        ? fileError || "File retrieval or storage failed"
        : status === FILE_DOWNLOAD_STATUS.MISSING_FINGERPRINT
          ? "TapeOut did not provide a file fingerprint"
          : status === FILE_DOWNLOAD_STATUS.SKIPPED_TOO_LARGE
            ? `${candidate ? "File" : "Text file"} exceeds the ${maxTextFileBytes}-byte limit`
            : status === FILE_DOWNLOAD_STATUS.SKIPPED_INACTIVE
              ? "Site is inactive; content was not retrieved"
              : status === FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED
                ? classification.reason
                : status === FILE_DOWNLOAD_STATUS.INCOMPLETE
                  ? "TapeKit returned incomplete file contents"
                  : status === FILE_DOWNLOAD_STATUS.INTEGRITY_FAILED
                    ? "Retrieved content did not match the on-chain fingerprint"
                    : status === FILE_DOWNLOAD_STATUS.INVALID_UTF8
                      ? "Verified bytes are not valid UTF-8 text"
                      : contentNote,
      // Cleared here and rebuilt by this run's payload graph (pass 3), so a
      // record from an earlier run can never describe the current content.
      provenance: null,
    };
    graphRecords.set(filePath, {
      path: filePath,
      type: fileInfo.type,
      fingerprint: fileInfo.fingerprint,
      size: fileInfo.size,
      status,
      classification,
      storagePath,
    });
    if (!dryRun) {
      try {
        await prisma.file.upsert(buildFileUpsert({
          siteId: siteRecord.id,
          filePath,
          createData: updateData,
          updateData,
        }));
      } catch (error) {
        grey = true;
        failReconciliation("A file record could not be written");
        addIssue(stats, "error", `${siteRecord.address}:${filePath}:database`, shortError(error));
      }
    }
  };

  await mapLimit(manifestPaths, fileLimit, (filePath) => processFile(filePath));
  await mapLimit(deferredCandidates, fileLimit, (entry) => processFile(entry.filePath, entry));

  // Pass 3 (Phase 9 S3, R-13a): the static payload graph over this run's
  // verified evidence. It reads only stored bytes that re-verify against
  // their on-chain fingerprint, never retrieves anything new, runs no
  // detector on decoded content, and may only add incompleteness.
  let graph;
  if (dryRun) {
    graph = { status: GRAPH_STATUS.NOT_RUN, reason: "Dry run: no verified bytes were stored", reasons: [], reasonCount: 0, summary: null };
  } else if (!active) {
    graph = { status: GRAPH_STATUS.NOT_RUN, reason: "Site is inactive; content was not retrieved", reasons: [], reasonCount: 0, summary: null };
  } else {
    try {
      const ruleset = rulesetVersion ?? currentRulesetVersion();
      const result = await buildPayloadGraph({
        files: [...graphRecords.values()],
        texts: codeTexts,
        graphRun: now().toISOString(),
        limits: graphLimits,
        rulesetVersion: ruleset,
        // S4: the nine existing checks on each verified derived unit, inside
        // the decode callback and under the shared site budget.
        inspectUnit: (unit) => inspectDerivedUnit({ ...unit, siteRecord, scanners: derivedScanners }),
        loadVerifiedBytes: (file) => loadStoredContent({
          projectRoot,
          siteId: siteRecord.id,
          filePath: file.path,
          existing: { fingerprint: file.fingerprint, storagePath: file.storagePath },
          fingerprint: file.fingerprint,
          size: file.size,
        }),
      });
      graph = { status: result.status, reason: null, reasons: result.reasons, reasonCount: result.reasonCount, summary: result.summary };
      stats.graphNodes = result.summary.nodes;
      // S4: persist derived inspection results before the File rows, so a
      // file only claims INSPECTED_DECOMPRESSED when its results are stored.
      const withUnits = result.updates.filter((update) => update.units?.length);
      if (withUnits.length) {
        let idByPath = null;
        try {
          idByPath = new Map((await prisma.file.findMany({ where: { siteId: siteRecord.id } })).map((file) => [file.path, file.id]));
        } catch (error) {
          addIssue(stats, "error", `${siteRecord.address}:derived-content`, shortError(error));
        }
        for (const update of withUnits) {
          const record = graphRecords.get(update.path);
          stats.derivedUnitsInspected += update.units.length;
          stats.derivedUnitsComplete += update.units.filter((unit) => unit.status === "COMPLETE").length;
          const fileId = idByPath?.get(update.path);
          const persisted = fileId && record?.fingerprint
            ? await persistDerivedUnits({ prisma, siteRecord, fileId, fingerprint: record.fingerprint, update, rulesetVersion: ruleset, stats, failReconciliation })
            : false;
          if (!persisted && update.status !== update.statusWithoutInspection) {
            // Results that are not stored cannot support an inspected claim.
            update.status = update.statusWithoutInspection;
            update.provenance = { ...update.provenance, node: { ...update.provenance.node, status: update.status, inspection: "incomplete" } };
          }
        }
      }
      for (const update of result.updates) {
        const record = graphRecords.get(update.path);
        if (record && update.status !== record.status) {
          stats.graphStatusChanges += 1;
          if (CANDIDATE_OUTCOMES[update.status]?.effect === "incomplete") {
            grey = true;
            stats.candidateFilesIncomplete += 1;
          }
        }
        try {
          await prisma.file.upsert(buildFileUpsert({
            siteId: siteRecord.id,
            filePath: update.path,
            createData: { type: record?.type ?? "application/octet-stream", downloadStatus: update.status, provenance: update.provenance },
            updateData: { downloadStatus: update.status, provenance: update.provenance },
          }));
        } catch (error) {
          grey = true;
          failReconciliation("A payload graph record could not be written");
          addIssue(stats, "error", `${siteRecord.address}:${update.path}:provenance`, shortError(error));
        }
      }
    } catch (error) {
      graph = {
        status: GRAPH_STATUS.PARTIAL,
        reason: "The payload graph stopped with an error",
        reasons: [{ code: GRAPH_REASON.GRAPH_ERROR, path: null, detail: shortError(error) }],
        reasonCount: 1,
        summary: null,
      };
      addIssue(stats, "error", `${siteRecord.address}:payload-graph`, shortError(error));
    }
    if (graph.status !== GRAPH_STATUS.COMPLETE) {
      grey = true;
      addIssue(stats, "warning", `${siteRecord.address}:payload-graph`, `Payload graph ${graph.status.toLowerCase()}: ${graph.reasonCount} reason(s)${graph.reasons[0] ? `, first ${graph.reasons[0].code} ${graph.reasons[0].path ?? ""}` : ""}`);
    }
  }

  const removedFilePaths = getRemovedFiles(manifestPaths, existingFiles);
  stats.filesRemoved = removedFilePaths.length;
  if (removedFilePaths.length && !dryRun) {
    try {
      await prisma.file.updateMany({
        where: { siteId: siteRecord.id, path: { in: removedFilePaths } },
        data: { changeStatus: "REMOVED" },
      });
      changed = true;
    } catch (error) {
      grey = true;
      failReconciliation("Removed files could not be marked REMOVED");
      addIssue(stats, "error", `${siteRecord.address}:removed-files`, shortError(error));
    }
  }
  if (manifestPaths.length && active && !dryRun) {
    if (manifestPaths.includes("deweb.yml") || manifestPaths.includes(".well-known/deweb.yml")) {
      addIssue(stats, "warning", siteRecord.address, "YAML DeWEB metadata is not supported; JSON metadata locations are supported");
      stats.metadataFailures += 1;
    }
    for (const candidate of ["deweb.json", ".well-known/deweb.json"]) {
      const text = metadataTexts.get(candidate);
      if (text !== undefined && !parseDewebJson(text)) {
        addIssue(stats, "warning", `${siteRecord.address}:${candidate}`, "DeWEB JSON is malformed or contains no supported fields");
        stats.metadataFailures += 1;
      }
    }
    const homepage = metadataTexts.get("index.html") ?? [...metadataTexts.entries()]
      .find(([filePath]) => filePath.toLowerCase().endsWith(".html"))?.[1];
    if (
      homepage !== undefined &&
      /<script\b(?=[^>]*\btype\s*=\s*(?:"application\/deweb\+json"|'application\/deweb\+json'|application\/deweb\+json))[^>]*>/i.test(homepage) &&
      !extractEmbeddedDeweb(homepage)
    ) {
      addIssue(stats, "warning", `${siteRecord.address}:embedded-metadata`, "Embedded DeWEB JSON is malformed or contains no supported fields");
      stats.metadataFailures += 1;
    }
  }
  if (!dryRun) {
    metadata = metadataFromTexts(metadataTexts, homepagePath, siteRecord.name);
    if (!metadata?.name && !siteRecord.name?.trim()) {
      addIssue(
        stats,
        "warning",
        siteRecord.address,
        "No usable name was found in site metadata or verified homepage content",
      );
    }
    // Phase 3 never writes Site.colour or Site.lastChecked: Phase 4 owns both,
    // so a manual override can never be bypassed here.
    const siteUpdate = { active };
    if (changed) siteUpdate.lastChanged = now();
    if (metadata?.name) siteUpdate.name = metadata.name;
    if (metadata?.description) siteUpdate.description = metadata.description;
    if (metadata?.category) siteUpdate.category = metadata.category;
    try {
      await prisma.site.update({ where: { id: siteRecord.id }, data: siteUpdate });
    } catch (error) {
      grey = true;
      failReconciliation("The site record could not be updated");
      addIssue(stats, "error", `${siteRecord.address}:site-update`, shortError(error));
    }
  }

  const inventory = {
    enumeration,
    reconciliation: dryRun
      ? INVENTORY_RECONCILIATION.NOT_RUN
      : reconciliationFailed ? INVENTORY_RECONCILIATION.FAILED : INVENTORY_RECONCILIATION.COMPLETE,
    reason: dryRun ? "Dry run: file records were not written" : reconciliationReason ?? enumerationReason,
  };
  return { siteId: siteRecord.id, address: siteRecord.address, active, changed, grey, metadata, stats, inventory, graph };
}

/**
 * S4: stores one file's derived inspection results. Each unit is anchored to
 * its original inventory file (fileId) and that file's on-chain fingerprint;
 * the derived SHA-256 identifies the derived bytes only. Check runs are kept
 * per ruleset version. Derived signs keep the file's on-chain fingerprint in
 * contentSha256 and link the unit through derivedContentId; a failed check
 * leaves its earlier signs untouched (as the ordinary path does). Returns
 * false when the results could not be stored.
 */
async function persistDerivedUnits({ prisma, siteRecord, fileId, fingerprint, update, rulesetVersion, stats, failReconciliation }) {
  if (!prisma.derivedContent || !prisma.derivedCheckRun || !prisma.sign) {
    stats.derivedPersistenceUnavailable += 1;
    return false;
  }
  const record = update.provenance ?? {};
  const fileFingerprint = String(fingerprint).toLowerCase();
  try {
    for (const unit of update.units) {
      const data = {
        derivedBytes: unit.derivedBytes,
        derivation: unit.derivation,
        verificationBasis: unit.verificationBasis,
        rulesetVersion,
        inspectionStatus: unit.status,
        inspectedAt: new Date(),
        provenance: {
          node: update.path,
          containerPath: unit.containerPath,
          entryPath: unit.entryPath,
          logicalPathSynthesized: unit.synthesized,
          graphRun: record.graphRun ?? null,
          parents: (record.parents ?? []).slice(0, 8).map((parent) => ({ path: parent.path, innerPath: parent.innerPath, edge: parent.edge, via: parent.via })),
          parentCount: record.parentCount ?? 0,
          rootPaths: (record.rootPaths ?? []).slice(0, 8),
          rootPathCount: record.rootPathCount ?? 0,
          truncated: (record.parentCount ?? 0) > 8 || (record.rootPathCount ?? 0) > 8,
        },
        walletEvidence: unit.result.walletEvidence,
        outsideReferences: unit.result.outsideReferences,
      };
      const row = await prisma.derivedContent.upsert({
        where: { fileId_fileFingerprint_logicalPath_format_derivedSha256: { fileId, fileFingerprint, logicalPath: unit.logicalPath, format: unit.format, derivedSha256: unit.derivedSha256 } },
        create: { siteId: siteRecord.id, fileId, fileFingerprint, logicalPath: unit.logicalPath, format: unit.format, derivedSha256: unit.derivedSha256, ...data },
        update: data,
      });
      for (const check of unit.result.checks) {
        const runData = { status: check.status, findingCount: check.findingCount, detail: check.detail ?? null, ranAt: new Date() };
        await prisma.derivedCheckRun.upsert({
          where: { derivedContentId_checkId_rulesetVersion: { derivedContentId: row.id, checkId: check.checkId, rulesetVersion } },
          create: { derivedContentId: row.id, checkId: check.checkId, rulesetVersion, ...runData },
          update: runData,
        });
        if (check.status === "FAILED" || check.status === "NOT_RUN") continue;
        const signRows = unit.result.findings
          .filter((finding) => finding.checkId === check.checkId)
          .map((finding) => ({
            siteId: siteRecord.id,
            fileId,
            checkId: finding.checkId,
            level: finding.level,
            shortEvidence: `${finding.filePath}:${finding.line}:${finding.column} ${finding.evidence}`,
            // The ORIGINAL file's on-chain fingerprint; the derived identity
            // is the linked DerivedContent row.
            contentSha256: fileFingerprint,
            derivedContentId: row.id,
          }));
        await prisma.$transaction(async (transaction) => {
          await transaction.sign.deleteMany({ where: { derivedContentId: row.id, checkId: check.checkId } });
          if (signRows.length) await transaction.sign.createMany({ data: signRows });
        });
      }
    }
    return true;
  } catch (error) {
    failReconciliation("Derived inspection results could not be written");
    addIssue(stats, "error", `${siteRecord.address}:${update.path}:derived-content`, shortError(error));
    return false;
  }
}

export async function processSites({
  sites,
  concurrency,
  processSite,
  onSiteResult = () => {},
  shouldStop = () => false,
}) {
  const results = new Array(sites.length);
  let next = 0;
  async function worker() {
    while (true) {
      if (shouldStop()) return;
      const index = next++;
      if (index >= sites.length) return;
      const site = sites[index];
      try {
        results[index] = await processSite(site);
      } catch (error) {
        results[index] = {
          siteId: site.id,
          address: site.address,
          active: null,
          changed: false,
          grey: true,
          stats: {
            ...newSiteStats(),
            errors: [{ context: site.address, reason: shortError(error) }],
          },
          inventory: {
            enumeration: INVENTORY_ENUMERATION.FAILED,
            reconciliation: INVENTORY_RECONCILIATION.NOT_RUN,
            reason: "Site processing stopped with an error",
          },
        };
      }
      await onSiteResult(results[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, sites.length) }, worker));
  return results;
}
