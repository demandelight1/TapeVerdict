import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  assessPayloadConsumption,
  CANDIDATE_OUTCOMES,
  candidateStatus,
  classifyFile,
  classifyVerifiedContent,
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
    return { siteId: siteRecord.id, address: siteRecord.address, active, changed, grey, stats, inventory };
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
      if (!dryRun) {
        const changeStatus = previous ? "UNCHANGED" : "NEW";
        const updateData = {
          lastSeen: now(),
          downloadStatus: FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL,
          integrityStatus: "FAILED",
          downloadError: shortError(error),
          changeStatus,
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
      const content = classifyVerifiedContent(filePath, verifiedBytes);
      const consumption = ["executable", "archive", "compressed"].includes(content.contentClass)
        ? assessPayloadConsumption({ filePath, contentClass: content.contentClass, format: content.format, codeTexts })
        : { used: false, evidence: null };
      const result = candidateStatus(content.contentClass, consumption.used);
      const outcome = CANDIDATE_OUTCOMES[result];
      stats.candidateFilesClassified += 1;
      contentNote = `Content: ${content.contentClass}${content.format ? ` (${content.format})` : ""}`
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
    };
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
  return { siteId: siteRecord.id, address: siteRecord.address, active, changed, grey, metadata, stats, inventory };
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
