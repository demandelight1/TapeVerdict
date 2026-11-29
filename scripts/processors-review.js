import "dotenv/config";
import pg from "pg";
import { getDatabaseUrl } from "../config/settings.js";
import { createDualReader, pinReviewBlock, reviewProcessors, reviewStamp, writeReviewFile } from "../lib/phase2-review.js";
import { loadTrustForReview } from "../lib/phase2-trust.js";

// `npm run processors:review -- --from <index> [--to <index>] [--no-db] [--no-write]`
//
// READ-ONLY review of processors that are not (yet) in the approved baseline.
// Chain values are read from two independent operators and used only when
// they agree. Database references are read in a read-only transaction. It
// never changes config/, never approves anything and never writes to the
// chain or the database. A JSON report is written to .tapeverdict-data/reviews/.

function parseArgs(argv) {
  const options = { from: null, to: null, db: true, write: true, maxTokens: 25 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = arg.includes("=") ? arg.split("=")[1] : argv[++i];
      if (!/^\d+$/.test(String(next))) throw new Error(`${arg} needs a non-negative integer`);
      return Number(next);
    };
    if (arg.startsWith("--from")) options.from = value();
    else if (arg.startsWith("--to")) options.to = value();
    else if (arg.startsWith("--max-tokens")) options.maxTokens = value();
    else if (arg === "--no-db") options.db = false;
    else if (arg === "--no-write") options.write = false;
    else if (arg === "--help") options.help = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

async function databaseReferences(indexes) {
  // Read-only session: any write is refused by PostgreSQL itself.
  const client = new pg.Client({ connectionString: getDatabaseUrl(), options: "-c default_transaction_read_only=on" });
  await client.connect();
  try {
    const out = {};
    for (const index of indexes) {
      const sites = await client.query(
        `SELECT s.id, s.address, s.active, s.colour::text AS colour, s."containerAddress", (SELECT count(*)::int FROM "File" f WHERE f."siteId" = s.id) AS files
           FROM "Site" s WHERE s.chain = 196 AND s.address LIKE $1 ORDER BY s.id`,
        [`%.2.${index}.tape`],
      );
      out[index] = { sites: sites.rows };
    }
    const highest = await client.query(`SELECT max(split_part(address, '.', 3)::int) AS highest FROM "Site" WHERE chain = 196 AND address ~ '^[0-9]+\\.2\\.[0-9]+\\.tape$'`);
    return { readOnly: true, highestProcessorIndexReferenced: highest.rows[0]?.highest ?? null, byIndex: out };
  } finally {
    await client.end();
  }
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  options = { help: true, invalid: true };
}
if (options.help || options.from === null) {
  console.log("Usage: npm run processors:review -- --from <index> [--to <index>] [--max-tokens <n>] [--no-db] [--no-write]");
  process.exit(options.help && !options.invalid ? 0 : 2);
}

try {
  const review = loadTrustForReview();
  const reader = createDualReader();
  const pin = await pinReviewBlock(reader);
  console.log(`Pinned block ${pin.block} (${pin.hash}, ${pin.time}); both operators agreed on its hash.`);
  const result = await reviewProcessors({ reader, review, pin, from: options.from, to: options.to, maxTokens: options.maxTokens, log: (line) => console.log(line) });
  let db = null;
  if (options.db) {
    try {
      db = await databaseReferences(result.processors.map((entry) => entry.index));
    } catch (error) {
      db = { error: `database references unavailable: ${String(error.message).replace(/postgres(ql)?:\/\/\S+/gi, "[database-url]").slice(0, 200)}` };
    }
  }
  const report = {
    kind: "tapeverdict.processors-review/1",
    readOnly: true,
    notice: "Review evidence only. Nothing here approves a processor; config/processor-baseline.json is unchanged. A site candidate is not called active unless the activity check says so.",
    generatedAt: new Date().toISOString(),
    pinnedBlock: { number: pin.block.toString(), hash: pin.hash, time: pin.time },
    operators: reader.nodes,
    baseline: { approvedCount: review.baseline.approvedCount, pendingIndices: review.baseline.pendingIndices, digest: review.digest, runtimeReady: review.runtimeReady, missingApprovals: review.missingApprovals },
    cpuCount: result.cpuCount,
    factoryNonce: result.factoryNonce,
    processors: result.processors,
    database: db,
    readStats: reader.stats,
  };
  for (const p of result.processors) {
    console.log("");
    console.log(`Processor ${p.index}  ${p.address}  [${p.status}]`);
    console.log(`  isCPU ${p.isCPU}; beacon ${p.beacon}; implementation slot ${p.implementationSlot}; admin slot ${p.adminSlot}; classification ${p.classification.kind}`);
    console.log(`  code ${p.codeKeccak256} (${p.codeBytes} bytes); executable ${p.executableKeccak256}; factory nonce ${p.factoryNonce}`);
    if (p.deployment) {
      console.log(`  first present at block ${p.deployment.block} (${p.deployment.blockHash}, ${p.deployment.blockTime}); cpuAt one block earlier: ${p.deployment.cpuAtOneBlockEarlier}`);
      for (const tx of p.deployment.transactions) console.log(`  tx ${tx.hash} from ${tx.from} to ${tx.to} call ${tx.selector} status ${tx.status}`);
    }
    if (p.companion) console.log(`  companion ${p.companion.address} (nonce ${p.companion.factoryNonce}): beacon ${p.companion.beacon}, classification ${p.companion.classification.kind}${p.companion.classification.beacon ? ` (${p.companion.classification.beacon})` : ""}, isCPU ${p.companion.isCPU}`);
    console.log(`  name ${JSON.stringify(p.name)}; nextId ${p.nextId}`);
    for (const token of p.tokens) {
      console.log(`  token ${token.tokenId}: ${token.opened ? `opened, container ${token.container}, ${token.registeredFileCount} registered files, activity check: ${token.activityCheck.result}` : "not opened"}`);
    }
    if (!p.siteCandidates.length) console.log("  no opened site");
    const refs = db?.byIndex?.[p.index]?.sites;
    console.log(`  database references: ${db?.error ?? (refs ? (refs.length ? JSON.stringify(refs) : "none") : "not read")}`);
  }
  console.log("");
  console.log(`Reads: ${reader.stats.requests} requests, ${reader.stats.retries} retries, ${reader.stats.disagreements} disagreements, ${reader.stats.unagreed} unagreed, ${reader.stats.agreedReverts} reverts agreed by both operators.`);
  if (options.write) console.log(`Report written to ${writeReviewFile(`processors-review-from-${options.from}-${reviewStamp()}.json`, report)}`);
  console.log("No configuration was changed. Approving a processor requires a person to edit config/processor-baseline.json, recompute its digest (npm run processors:digest) and record the approval in config/factory-trust.json.");
} catch (error) {
  console.error(`Processor review failed: ${error.message}`);
  process.exitCode = 1;
}
