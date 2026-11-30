import "dotenv/config";

import { createKernel } from "../TapeKit/kernel/src/index.js";
import { xlayerSettings } from "../config/settings.js";
import { prisma } from "../lib/prisma.js";
import { createDiscoveryRpc, createTrustRpc } from "../lib/phase2-run.js";
import { errorMessage } from "../lib/phase5-errors.js";
import { createScanLockFromEnv } from "../lib/phase5-lock.js";
import { DEFAULT_SITE_CONCURRENCY, MAX_SITE_CONCURRENCY, runScan, SCAN_STATUS } from "../lib/phase5-scan.js";

// Phase 5 scan CLI: `npm run scan`. Discovery, file retrieval and
// checking/rating in one run under the global scan lock. A run with --site or
// --limit is recorded as a scoped run and skips discovery; it never claims to
// be a full inventory scan.

function usage() {
  console.log([
    "Usage: npm run scan -- [options]",
    "",
    "Options:",
    "  --site=<canonical-name>  Scan one known site only (no discovery), e.g. 1.2.344.tape",
    "  --limit=<number>         Scan at most this many known sites (no discovery)",
    `  --concurrency=<number>   Concurrent sites (1-${MAX_SITE_CONCURRENCY}, default ${DEFAULT_SITE_CONCURRENCY})`,
    "  --no-skip                Re-inspect every site, even if safely unchanged",
    "  --help                   Show this help",
  ].join("\n"));
}

function parseArgs(args) {
  const options = { site: null, limit: null, concurrency: DEFAULT_SITE_CONCURRENCY, skip: true };
  for (const arg of args) {
    if (arg === "--help") options.help = true;
    else if (arg === "--no-skip") options.skip = false;
    else if (arg.startsWith("--site=")) options.site = arg.slice("--site=".length).trim() || null;
    else if (arg.startsWith("--limit=")) options.limit = Number(arg.slice("--limit=".length));
    else if (arg.startsWith("--concurrency=")) options.concurrency = Number(arg.slice("--concurrency=".length));
    else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(errorMessage(error));
  usage();
  process.exit(2);
}
if (options.help) {
  usage();
  process.exit(0);
}

let interrupted = false;
process.once("SIGINT", () => {
  interrupted = true;
  console.error("Interrupt received: finishing the current sites, then recording the scan as PARTIAL.");
});
process.once("SIGTERM", () => {
  interrupted = true;
  console.error("Termination requested: finishing the current sites, then recording the scan as PARTIAL.");
});

let exitCode = 1;
try {
  const lock = createScanLockFromEnv();
  const result = await runScan({
    prisma,
    kernel: createKernel({ rpcUrls: { [xlayerSettings.chainId]: xlayerSettings.rpcUrls } }),
    rpc: createDiscoveryRpc(),
    trustRpc: createTrustRpc(),
    projectRoot: process.cwd(),
    lock,
    log: (message) => console.log(message),
    options,
    isInterrupted: () => interrupted,
  });
  if (result.status === "NOT_STARTED") {
    console.error(`Scan not started: ${result.reason}`);
  } else {
    const scope = result.scope.fullInventory ? "full scan" : `scoped scan (${result.scope.type.toLowerCase()}; not a full inventory scan)`;
    console.log(`Scan #${result.scanId} ${result.status.toLowerCase()}: ${scope}`);
    console.log(JSON.stringify({ counters: result.counters, discovery: result.discovery, trust: result.trust, abort: result.abort, errors: result.errors }, null, 2));
    exitCode = result.status === SCAN_STATUS.COMPLETE ? 0 : interrupted ? 130 : 1;
    if (result.trustFailure) {
      // Distinct from an ordinary failure: a person must review the factory.
      console.error(`FACTORY TRUST FAILURE (${result.trustFailure.kind}, ${result.trustFailure.code}): ${result.trustFailure.message}`);
      console.error("No files were retrieved, no site was rated and no Site record was updated. Run `npm run factory:review` and `npm run processors:review`.");
      exitCode = 3;
    }
  }
} catch (error) {
  console.error(`Scan failed: ${errorMessage(error)}`);
} finally {
  await prisma.$disconnect();
}
process.exitCode = exitCode;
