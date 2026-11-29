import "dotenv/config";

import { createKernel } from "../TapeKit/kernel/src/index.js";
import { prisma } from "../lib/prisma.js";
import { maxTextFileBytes, siteFilesDirectory, xlayerSettings } from "../config/settings.js";
import { processSiteFiles, processSites } from "../lib/phase3-reader.js";
import { createScanLockFromEnv, LOCK_HELD_ELSEWHERE } from "../lib/phase5-lock.js";
import { errorMessage } from "../lib/phase5-errors.js";

const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 5;
const ERROR_SAMPLE_LIMIT = 100;

function usage() {
  console.log([
    "Usage: npm run phase3:read -- [options]",
    "",
    "Options:",
    "  --site=<canonical-name>  Process one site, e.g. 1.2.344.tape",
    "  --limit=<number>         Process at most this many sites",
    "  --concurrency=<number>   Concurrent sites (1-5, default 2)",
    "  --dry-run                Read manifests and metadata without database or file writes",
    "  --help                   Show this help",
  ].join("\n"));
}

function parseArgs(args) {
  const options = {
    site: null,
    limit: null,
    concurrency: DEFAULT_CONCURRENCY,
    dryRun: false,
  };
  for (const arg of args) {
    if (arg === "--help") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg.startsWith("--site=")) {
      options.site = arg.slice("--site=".length).trim();
      if (!options.site) throw new Error("--site requires a canonical site address");
    } else if (arg.startsWith("--limit=")) {
      options.limit = Number(arg.slice("--limit=".length));
      if (!Number.isSafeInteger(options.limit) || options.limit < 1) {
        throw new Error("--limit must be a positive safe integer");
      }
    } else if (arg.startsWith("--concurrency=")) {
      options.concurrency = Number(arg.slice("--concurrency=".length));
      if (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > MAX_CONCURRENCY) {
        throw new Error(`--concurrency must be an integer from 1 to ${MAX_CONCURRENCY}`);
      }
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function aggregateResults(results, selectedCount) {
  const stats = {
    sitesSelected: selectedCount,
    sitesProcessed: results.filter(Boolean).length,
    sitesChanged: 0,
    activeSites: 0,
    inactiveSites: 0,
    greySites: 0,
    filesDiscovered: 0,
    manifestAliases: 0,
    invalidManifestPaths: 0,
    filesNew: 0,
    filesChanged: 0,
    filesUnchanged: 0,
    filesRemoved: 0,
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
    errorCount: 0,
    warningCount: 0,
  };
  const errors = [];
  const warnings = [];
  for (const result of results) {
    if (!result) continue;
    if (result.changed) stats.sitesChanged += 1;
    if (result.active === true) stats.activeSites += 1;
    if (result.active === false) stats.inactiveSites += 1;
    if (result.grey) stats.greySites += 1;
    for (const key of Object.keys(stats)) {
      if (
        key in result.stats &&
        key !== "errors" &&
        key !== "warnings" &&
        key !== "errorCount" &&
        key !== "warningCount"
      ) {
        stats[key] += result.stats[key];
      }
    }
    errors.push(...result.stats.errors);
    warnings.push(...result.stats.warnings);
    stats.errorCount += result.stats.errorCount || 0;
    stats.warningCount += result.stats.warningCount || 0;
  }
  return {
    stats,
    errors: errors.slice(0, ERROR_SAMPLE_LIMIT),
    warnings: warnings.slice(0, ERROR_SAMPLE_LIMIT),
    errorCount: stats.errorCount,
    warningCount: stats.warningCount,
  };
}

function printSummary({ stats, errors, warnings, scanId, status, dryRun }) {
  console.log(`${dryRun ? "Dry run" : `Phase 3 scan #${scanId}`} ${status.toLowerCase()}`);
  console.log(JSON.stringify({ ...stats, errorSamples: errors, warningSamples: warnings }, null, 2));
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  usage();
  await prisma.$disconnect();
  process.exit(0);
}

const chain = xlayerSettings.chainId;
const where = { chain, ...(options.site ? { address: options.site } : {}) };
if (options.site && !/^\d+\.2\.\d+\.tape$/i.test(options.site)) {
  throw new Error("--site must use the canonical X Layer format <circuitId>.2.<processorNumber>.tape");
}

let scan;
let interrupted = false;
let fatalError = null;
process.once("SIGINT", () => { interrupted = true; });
process.once("SIGTERM", () => { interrupted = true; });

// Dry runs write nothing and take no lock; real runs share the global scan
// lock with the full scan and Phase 2, and are refused if it is held.
let lock = null;
if (!options.dryRun) {
  try {
    lock = createScanLockFromEnv();
    await lock.acquire();
  } catch (error) {
    console.error(error.code === LOCK_HELD_ELSEWHERE
      ? "Phase 3 not started: another scan is already running."
      : `Phase 3 not started: ${errorMessage(error)}`);
    await prisma.$disconnect();
    process.exit(1);
  }
}
const lockLost = () => Boolean(lock?.isLost());

try {
  const sites = await prisma.site.findMany({
    where,
    orderBy: { id: "asc" },
    take: options.limit ?? undefined,
    select: { id: true, address: true, chain: true, containerAddress: true, active: true, name: true },
  });
  if (options.site && sites.length === 0) {
    throw new Error(`No X Layer site found for ${options.site}`);
  }
  if (!sites.length) throw new Error("No X Layer sites are available to process");

  if (!options.dryRun) {
    scan = await prisma.scan.create({
      data: {
        startedAt: new Date(),
        status: "RUNNING",
        scanType: "FILE_READ",
        sitesFound: sites.length,
      },
    });
  }

  const kernel = createKernel({ rpcUrls: { [chain]: xlayerSettings.rpcUrls } });
  const results = await processSites({
    sites,
    concurrency: options.concurrency,
    shouldStop: () => interrupted || lockLost(),
    processSite: async (siteRecord) => {
      // Never read or write a site without the lock; a lost lock stops the run.
      if (lock) await lock.assertHeld();
      return processSiteFiles({
        siteRecord,
        kernel,
        prisma,
        projectRoot: process.cwd(),
        maxTextFileBytes,
        dryRun: options.dryRun,
      });
    },
    onSiteResult: (result) => {
      console.log(
        `${result.address}: ${result.stats.filesDiscovered} files, ` +
        `${result.changed ? "changed" : "unchanged"}, ${result.grey ? "GREY" : "complete"}`,
      );
    },
  });
  if (lock) {
    try {
      await lock.assertHeld();
    } catch (error) {
      throw new Error(`The scan lock was lost: ${errorMessage(error)}`);
    }
  }
  const { stats, errors, warnings, errorCount, warningCount } = aggregateResults(results, sites.length);
  if (interrupted) {
    errors.push({ context: "scan", reason: "Process received an interrupt signal" });
    stats.sitesSelected = sites.length;
  }
  const status = interrupted || errorCount || stats.greySites || stats.sitesProcessed !== sites.length
    ? "PARTIAL"
    : "COMPLETE";

  if (scan) {
    await prisma.scan.update({
      where: { id: scan.id },
      data: {
        endedAt: new Date(),
        sitesChecked: stats.sitesProcessed,
        sitesChanged: stats.sitesChanged,
        status,
        details: {
          maxTextFileBytes,
          storageDirectory: ".tapeverdict-data/site-files",
          concurrency: options.concurrency,
          stats,
          errorCount,
          warningCount,
          errorSamples: errors,
          warningSamples: warnings,
        },
        errors: errorCount || warningCount
          ? { failureCount: errorCount, warningCount, samples: [...errors, ...warnings].slice(0, ERROR_SAMPLE_LIMIT) }
          : null,
      },
    });
  }

  printSummary({
    stats,
    errors,
    warnings,
    scanId: scan?.id ?? "not-recorded",
    status,
    dryRun: options.dryRun,
  });
  if (status !== "COMPLETE") process.exitCode = interrupted ? 130 : 1;
} catch (error) {
  fatalError = error;
  console.error(`Phase 3 scan failed: ${errorMessage(error)}`);
  process.exitCode = 1;
} finally {
  if (scan && fatalError) {
    await prisma.scan.update({
      where: { id: scan.id },
      data: {
        endedAt: new Date(),
        status: "FAILED",
        errors: { failureCount: 1, warningCount: 0, samples: [{ context: "scan", reason: errorMessage(fatalError) }] },
      },
    });
  }
  await lock?.release();
  await prisma.$disconnect();
}
