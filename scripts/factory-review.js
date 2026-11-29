import { createDualReader, pinReviewBlock, reviewFactory, reviewStamp, writeReviewFile } from "../lib/phase2-review.js";
import { loadTrustForReview } from "../lib/phase2-trust.js";

// `npm run factory:review [-- --no-history] [--no-write]`
//
// READ-ONLY comparison of the factory, its implementation, owner Safe,
// beacons, enumeration behaviour and newly created contracts with
// config/factory-trust.json. Values are read from two independent operators
// and used only when they agree. It never approves anything and never changes
// config/: any proposed change is written to .tapeverdict-data/reviews/ for a
// person to examine.

const args = process.argv.slice(2);
for (const arg of args) {
  if (!["--no-history", "--no-write", "--help"].includes(arg)) {
    console.error(`Unknown option: ${arg}`);
    process.exit(2);
  }
}
if (args.includes("--help")) {
  console.log("Usage: npm run factory:review [-- --no-history] [--no-write]");
  process.exit(0);
}

try {
  const review = loadTrustForReview();
  const reader = createDualReader();
  const pin = await pinReviewBlock(reader);
  console.log(`Pinned block ${pin.block} (${pin.hash}, ${pin.time}); both operators agreed on its hash.`);
  const result = await reviewFactory({ reader, review, pin, history: !args.includes("--no-history"), log: (line) => console.log(line) });
  const f = result.factory;
  console.log("");
  console.log(`Factory ${f.proxy}: implementation ${f.implementation} (code ${f.implementationCodeKeccak256}); approved in config: ${f.implementationApproved}; human approval recorded: ${f.approvalRecorded}`);
  console.log(`  admin slot ${f.admin}; beacon slot ${f.beacon}; owner ${f.owner}; isSealed ${f.isSealed}`);
  if (result.upgrade) {
    console.log(`  installed at block ${result.upgrade.block} (previous implementation ${result.upgrade.previousImplementation}); matches the approved record: ${result.upgrade.matchesApprovedRecord}`);
    for (const tx of result.upgrade.transactions) console.log(`  upgrade tx ${tx.hash} from ${tx.from} to ${tx.to} call ${tx.selector}; executed through the owner Safe: ${tx.safeExecution}`);
  }
  console.log(`Safe ${result.safe.address}: version ${result.safe.version}, threshold ${result.safe.threshold} of ${result.safe.owners.length}, singleton ${result.safe.singleton}, modules ${result.safe.modules.length}, guard ${result.safe.guard}, nonce ${result.safe.nonce}`);
  console.log(`Selectors (${result.selectors.method}): ${result.selectors.note ?? `added ${result.selectors.added.length}, removed ${result.selectors.removed.length} vs ${result.selectors.comparedWith}`}; discovery interface present: ${JSON.stringify(result.selectors.discoveryInterface)}`);
  console.log(`Enumeration: cpuCount ${result.enumeration.cpuCount} (approved ${result.enumeration.approvedCount}, ${result.enumeration.newSinceBaseline} beyond the baseline); cpuAt(0) matches baseline: ${result.enumeration.cpuAtFirstMatchesBaseline}; cpuAt(cpuCount) reverts: ${result.enumeration.cpuAtBeyondEndReverts}; isCPU(cpuAt(0)): ${result.enumeration.isCPUOfFirst}`);
  console.log(`Created since the baseline evidence (nonces ${result.createdSinceEvidence.fromNonce}..${result.createdSinceEvidence.toNonceExclusive - 1}): ${JSON.stringify(result.createdSinceEvidence.byKind)}; new beacons ${JSON.stringify(result.createdSinceEvidence.newBeacons)}; unknown types ${result.createdSinceEvidence.unknownTypes.length}`);
  for (const beacon of result.beacons) console.log(`Beacon ${beacon.address} (${beacon.role}): implementation ${beacon.implementation}, owner ${beacon.owner}`);
  console.log("");
  if (!result.differences.length) console.log("No differences from config/factory-trust.json.");
  else {
    console.log(`${result.differences.length} difference(s) from config/factory-trust.json:`);
    for (const d of result.differences) console.log(`  ${d.field}: expected ${JSON.stringify(d.expected)}, found ${JSON.stringify(d.actual)}`);
  }
  if (!review.runtimeReady) console.log(`Runtime discovery is blocked until a person records approval for: ${review.missingApprovals.join("; ")}`);
  console.log(`Reads: ${reader.stats.requests} requests, ${reader.stats.retries} retries, ${reader.stats.disagreements} disagreements, ${reader.stats.unagreed} unagreed, ${reader.stats.agreedReverts} reverts agreed by both operators.`);

  if (!args.includes("--no-write")) {
    const proposal = {
      kind: "tapeverdict.factory-review/1",
      readOnly: true,
      notice: "PROPOSAL ONLY. Nothing here is approved and config/ is unchanged. A person must review every difference, edit config/factory-trust.json by hand and fill in approvedBy/approvedAt themselves.",
      generatedAt: new Date().toISOString(),
      pinnedBlock: { number: pin.block.toString(), hash: pin.hash, time: pin.time },
      operators: reader.nodes,
      configuration: { runtimeReady: review.runtimeReady, missingApprovals: review.missingApprovals, baselineDigest: review.digest },
      observed: result,
      proposedChanges: result.differences.map((d) => ({ field: d.field, current: d.expected, observed: d.actual, approval: { approvedBy: null, approvedAt: null, note: null } })),
      readStats: reader.stats,
    };
    console.log(`Review written to ${writeReviewFile(`factory-review-${reviewStamp()}.json`, proposal)}`);
  }
  console.log("No configuration was changed.");
  if (result.differences.length) process.exitCode = 4;
} catch (error) {
  console.error(`Factory review failed: ${error.message}`);
  process.exitCode = 1;
}
