import "dotenv/config";

import { prisma } from "../lib/prisma.js";
import { createDiscoveryRpc, createTrustRpc, DISCOVERY_STATUS, runDiscovery } from "../lib/phase2-run.js";
import { createScanLockFromEnv, LOCK_HELD_ELSEWHERE } from "../lib/phase5-lock.js";
import { errorMessage } from "../lib/phase5-errors.js";

// Standalone Phase 2 discovery CLI. The discovery itself lives in
// lib/phase2-run.js; this wrapper takes the global scan lock, records one
// Scan row and finalizes it, exactly as before the extraction.

let lock;
try {
  lock = createScanLockFromEnv();
  await lock.acquire();
} catch (error) {
  console.error(error.code === LOCK_HELD_ELSEWHERE
    ? "Discovery not started: another scan is already running."
    : `Discovery not started: ${errorMessage(error)}`);
  await prisma.$disconnect();
  process.exit(1);
}

const scan = await prisma.scan.create({
  data: { startedAt: new Date(), status: "RUNNING" },
});

let interrupted = false;
async function markInterrupted(signal) {
  if (interrupted) return;
  interrupted = true;
  try {
    await prisma.scan.update({
      where: { id: scan.id },
      data: {
        endedAt: new Date(),
        status: "PARTIAL",
        errors: {
          method: "interrupted",
          failureCount: 1,
          warningCount: 0,
          samples: [{
            kind: "failure",
            context: "discovery run",
            reason: `Process received ${signal} before discovery completed`,
          }],
        },
      },
    });
  } catch (error) {
    console.error(`Could not record interrupted Scan #${scan.id}: ${errorMessage(error)}`);
  } finally {
    await lock.release();
    await prisma.$disconnect();
    process.exit(signal === "SIGINT" ? 130 : 143);
  }
}

process.once("SIGINT", () => void markInterrupted("SIGINT"));
process.once("SIGTERM", () => void markInterrupted("SIGTERM"));

try {
  const result = await runDiscovery({
    prisma,
    rpc: createDiscoveryRpc(),
    trustRpc: createTrustRpc(),
    log: (message) => console.log(message),
    assertCanWrite: () => lock.assertHeld(),
  });
  if (!interrupted) {
    await prisma.scan.update({
      where: { id: scan.id },
      data: {
        endedAt: new Date(),
        sitesChecked: result.sitesChecked,
        sitesFound: result.sitesFound,
        sitesAdded: result.added,
        sitesUpdated: result.updated,
        status: result.status,
        errors: result.errors,
      },
    });
  }
  if (result.trustFailure) {
    console.error(`FACTORY TRUST FAILURE (${result.trustFailure.kind}, ${result.trustFailure.code}): ${result.trustFailure.message} (Scan #${scan.id})`);
    console.error("Discovery stopped before any Site write. Run `npm run factory:review` and `npm run processors:review`.");
    process.exitCode = 3;
  } else if (result.status === DISCOVERY_STATUS.FAILED) {
    console.error(`Discovery failed: ${result.fatalError} (Scan #${scan.id})`);
    process.exitCode = 1;
  } else {
    console.log(
      `Discovery ${result.failureCount ? "finished with errors" : "complete"}: ` +
        `${result.sitesFound} sites found, ${result.added} added, ${result.updated} updated.`,
    );
    if (result.errors) {
      console.log(
        `Warnings: ${result.warningCount}; failures: ${result.failureCount}. ` +
          `See Scan #${scan.id} for bounded error samples.`,
      );
    }
    if (result.failureCount) process.exitCode = 1;
  }
} catch (error) {
  console.error(`Discovery failed: ${errorMessage(error)} (Scan #${scan.id})`);
  process.exitCode = 1;
} finally {
  if (!interrupted) {
    await lock.release();
    await prisma.$disconnect();
  }
}
