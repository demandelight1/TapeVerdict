import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRpc } from "../TapeKit/kernel/src/index.js";
import { IMPL_SLOT, rpcOptionsFor, XLAYER_MAINNET } from "../TapeKit/kernel/src/config.js";
import { runDiscovery, verifyScanTrust } from "../lib/phase2-run.js";
import { createAddress, pushedSelectors, writeReviewFile } from "../lib/phase2-review.js";
import {
  baselineDigest,
  buildTrustPolicy,
  canonicalJson,
  classifyContract,
  codeKeccak,
  executableKeccak,
  isTrustError,
  keccakUtf8,
  loadTrustForReview,
  loadTrustPolicy,
  processorIndexOf,
  TRUST_SELECTORS,
  verifyFactory,
  verifyProcessorTable,
  verifyTargetProcessors,
} from "../lib/phase2-trust.js";
import { codeWith, directReader, makeTrustChain, SYN, syntheticTrust } from "./phase2-trust-fixture.js";

// Everything here is synthetic: an in-memory reader or TapeKit's real
// createRpc against a fake chain served through an injected fetch. No network,
// RPC endpoint or database is contacted. The committed configuration files
// are read (never written).

const ROOT = new URL("..", import.meta.url);
const committed = (file) => JSON.parse(readFileSync(new URL(`config/${file}`, ROOT), "utf8"));
const COMMITTED_BASELINE = committed("processor-baseline.json");
const COMMITTED_TRUST = committed("factory-trust.json");
// Synthetic scenarios model the earlier state: 453 approved processors (the
// first 453 committed entries) with 453/454 pending.
const REAL = COMMITTED_BASELINE.processors.slice(0, 453).map((entry) => entry.address);
const ALL = COMMITTED_BASELINE.processors.map((entry) => entry.address);
const HISTORY = JSON.parse(readFileSync(new URL("config/history/processor-baselines.json", ROOT), "utf8"));
const P453 = "0x215a67c3495bdaaaa9d7294399c9635582d6ffcb";
const P454 = "0x3a49e01c0080ff9f99b5df164e7ac27941836603";
const BLOCK = "0x4000";

/** A policy and chain over the 453 real baseline addresses (synthetic everything else). */
function world({ extra = [], mutate } = {}) {
  const documents = syntheticTrust({ processors: REAL, pendingIndices: [453, 454], mutate });
  const policy = buildTrustPolicy(documents);
  const chain = makeTrustChain({ processors: REAL, extra });
  return { documents, policy, chain, ...directReader(chain) };
}
async function rejects(promise, code, kind = "violation") {
  await assert.rejects(promise, (error) => {
    assert.ok(isTrustError(error), `expected a TrustError, got ${error?.stack ?? error}`);
    assert.equal(error.code, code, error.message);
    assert.equal(error.kind, kind);
    return true;
  });
}
const throwsTrust = (fn, code, kind = "configuration") => assert.throws(fn, (error) => isTrustError(error) && error.code === code && error.kind === kind);

// ---------------------------------------------------------------- hashing

test("Keccak-256 known vectors (not NIST SHA3-256)", () => {
  assert.equal(keccakUtf8(""), "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  assert.equal(keccakUtf8("abc"), "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45");
  assert.notEqual(keccakUtf8(""), "0xa7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a", "SHA3-256('') must not match");
  assert.equal(keccakUtf8("transfer(address,uint256)").slice(0, 10), "0xa9059cbb");
  assert.equal(codeKeccak("0x"), keccakUtf8(""));
  assert.equal(TRUST_SELECTORS.cpuCount, "0xa94da8a7", "matches TapeKit's cpuCount selector");
});

test("executable fingerprint strips only plausible trailing metadata; canonical JSON sorts keys", () => {
  const a = codeWith("6080aa", "a1".repeat(5));
  const b = codeWith("6080aa", "b2".repeat(5));
  assert.notEqual(codeKeccak(a), codeKeccak(b));
  assert.equal(executableKeccak(a), executableKeccak(b));
  assert.equal(executableKeccak(a), codeKeccak("0x6080aa"));
  assert.equal(executableKeccak("0x6080ffff"), codeKeccak("0x6080ffff"), "implausible length keeps the whole code");
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), '{"a":[{"c":3,"d":2}],"b":1}');
  assert.equal(createAddress("0x6ac7ea33f8831ea9dcc53393aaa88b25a785dbf0", 0), "0xcd234a471b72ba2f1ccf0a70fcaba648a5eecd8d", "CREATE address known vector");
  assert.deepEqual(pushedSelectors("0x63a94da8a71460"), ["0xa94da8a7"]);
});

// ---------------------------------------------------------------- committed configuration

test("committed baseline: the approved 456 entries (0-455), evidence block 77005955, digest recorded in both files", () => {
  const b = COMMITTED_BASELINE;
  assert.equal(b.chainId, 196);
  assert.equal(b.factory, "0x1f09daefa827f02cbb40967cc91b259763760761");
  assert.equal(b.approvedCount, 456);
  assert.equal(b.processors.length, 456);
  b.processors.forEach((entry, i) => assert.equal(entry.index, i));
  assert.deepEqual(b.pendingIndices, []);
  assert.equal(b.evidence.observedCpuCountAtEvidenceBlock, 456);
  assert.equal(b.evidence.factoryNonceAtEvidenceBlock, 916);
  assert.equal(b.evidence.block, 77005955);
  assert.equal(b.evidence.blockHash, "0x3c3a854bc6f0f3affb45265be760c616c84ed6ed81ba02f5969af77e748ce7e9");
  assert.deepEqual(b.evidence.operators.map((entry) => entry.operator), ["okx", "drpc"]);
  assert.equal(b.processors[453].address, P453);
  assert.equal(b.processors[454].address, P454);
  assert.equal(b.processors[455].address, "0xdfd3a2bb3a0b8bcdebcd2230671c0af335b6a322");
  const digest = baselineDigest(b);
  assert.equal(digest, "0xb6f5d753cf2ee30e3cfdc3ae524417e8f3cd6cf9c6d049e7bf064461beb33dda");
  assert.equal(b.integrity.digest, digest);
  assert.equal(COMMITTED_TRUST.processorBaseline.digest, digest);
  assert.equal(b.integrity.supersedes.digest, "0x25a9001fe72d292b02257e82767fe915cfd55f83ae6391beb215220cd31d53a3");
  assert.equal(COMMITTED_TRUST.processorBaseline.supersedes.digest, b.integrity.supersedes.digest);
});

test("history: the superseded 453-entry baseline is kept verbatim with structured evidence", () => {
  assert.equal(HISTORY.schema, "tapeverdict.processor-baseline-history/1");
  assert.equal(HISTORY.current.digest, COMMITTED_BASELINE.integrity.digest);
  assert.equal(HISTORY.superseded.length, 1);
  const old = HISTORY.superseded[0];
  const file = readFileSync(new URL(old.file, ROOT));
  const oldBaseline = JSON.parse(file.toString("utf8"));
  assert.equal(baselineDigest(oldBaseline), "0x25a9001fe72d292b02257e82767fe915cfd55f83ae6391beb215220cd31d53a3");
  assert.equal(old.digest, oldBaseline.integrity.digest);
  assert.equal(oldBaseline.approvedCount, 453);
  assert.deepEqual(oldBaseline.pendingIndices, [453, 454]);
  assert.equal(oldBaseline.evidence.block, 76967411);
  assert.deepEqual(old.evidence, oldBaseline.evidence);
  assert.equal(old.supersededBy, COMMITTED_BASELINE.integrity.digest);
  assert.equal(old.supersededAt, HISTORY.current.approvedAt);
  oldBaseline.processors.forEach((entry, i) => {
    assert.equal(COMMITTED_BASELINE.processors[i].address, entry.address, `index ${i} unchanged`);
    assert.equal(COMMITTED_BASELINE.processors[i].codeKeccak256, entry.codeKeccak256);
  });
});

test("committed factory trust: pinned identities, explicit human approvals, 0x336e has no verified source", () => {
  const t = COMMITTED_TRUST;
  assert.equal(t.chainId, 196);
  assert.equal(t.factory.proxy, "0x1f09daefa827f02cbb40967cc91b259763760761");
  assert.equal(t.factory.eip1967.expectedAdmin, "0x0000000000000000000000000000000000000000");
  assert.equal(t.factory.eip1967.expectedBeacon, "0x0000000000000000000000000000000000000000");
  assert.equal(t.factory.expectedIsSealed, false);
  assert.equal(t.factory.approvedImplementations.length, 1);
  const impl = t.factory.approvedImplementations[0];
  assert.equal(impl.address, "0x336e9f0f4c3fee7c8c803377e4dea00293f4ae2a");
  assert.equal(impl.codeKeccak256, "0x8310648246b9825d2861cd4a5a980eed1d3b7165b2aed247b1c55abe049b7f60");
  assert.equal(impl.sourceVerified, false);
  assert.match(impl.limitation, /not code safety|No verified source/);
  assert.match(t.description, /not proof that the code is safe/);
  for (const approval of [impl.approval, t.processorBaseline.approval]) {
    assert.equal(approval.approvedBy, "TapeVerdict Project Owner");
    assert.match(approval.approvedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.ok(!Number.isNaN(Date.parse(approval.approvedAt)));
  }
  assert.equal(impl.approval.note, "Approved as an operational identity for X Layer discovery. Runtime address and bytecode hash verified against the complete 456-processor census at block 77,005,955 through independent OKX and dRPC agreement. Source code remains unverified. This approval does not certify the implementation as safe.");
  assert.equal(t.processorBaseline.approval.note, "Approved ordered baseline of 456 processor identities, indexes 0–455, verified at block 77,005,955 through independent OKX and dRPC agreement. New processors and changes to existing entries require explicit human review before inclusion.");
  assert.equal(t.owner.address, "0xb3d85b42a045c1a88d800cad0f55d2566a4d3138");
  assert.equal(t.owner.safe.threshold, 3);
  assert.equal(t.owner.safe.owners.length, 5);
  assert.equal(t.processors.beacon.address, "0xf70d1ed4f62cf3780157b0b421b7e2f45bd0991c");
  assert.equal(t.processors.beacon.implementation, "0x977f217887e085d298cb3819cdad5a0ee35f29b2");
  assert.equal(new Set(t.processors.proxy.allowedCode.map((entry) => entry.executableKeccak256)).size, 1);
  assert.deepEqual(t.companions.beacons.map((entry) => entry.address), ["0x1059ad62cabb6a6925bb65aa617300556c60a51b", "0x41cb2bfd1ccca8f505eedad0181eef44f1b9ce65"]);
});

test("runtime loads the approved files; removing any approval or editing the baseline still fails closed", () => {
  const policy = loadTrustPolicy();
  assert.equal(policy.digest, "0xb6f5d753cf2ee30e3cfdc3ae524417e8f3cd6cf9c6d049e7bf064461beb33dda");
  assert.equal(policy.baseline.approvedCount, 456);
  const review = loadTrustForReview();
  assert.equal(review.runtimeReady, true);
  assert.deepEqual(review.missingApprovals, []);
  for (const strip of [(t) => { t.factory.approvedImplementations[0].approval.approvedBy = null; }, (t) => { t.processorBaseline.approval.approvedAt = null; }, (t) => { t.processorBaseline.approval.approvedBy = "  "; }]) {
    const factoryTrust = structuredClone(COMMITTED_TRUST);
    strip(factoryTrust);
    throwsTrust(() => buildTrustPolicy({ factoryTrust, processorBaseline: COMMITTED_BASELINE }), "trust-approval-missing");
  }
  const edited = structuredClone(COMMITTED_BASELINE);
  edited.processors[455].address = `0x${"77".repeat(20)}`;
  throwsTrust(() => buildTrustPolicy({ factoryTrust: COMMITTED_TRUST, processorBaseline: edited }), "baseline-digest-mismatch");
});

test("a 457th processor beyond the approved 456 is a hard stop", async () => {
  const policy = buildTrustPolicy(syntheticTrust({ processors: ALL }));
  const chain = makeTrustChain({ processors: ALL, extra: [`0x${"45".repeat(20)}`] });
  const { read } = directReader(chain);
  await assert.rejects(verifyProcessorTable({ read, block: BLOCK, policy }), (error) => error.code === "processor-unapproved" && error.details.unapproved[0].index === 456);
  const exact = makeTrustChain({ processors: ALL });
  assert.equal((await verifyProcessorTable({ read: directReader(exact).read, block: BLOCK, policy })).length, 456);
});

test("the TapeKit factory-seal reference and its mismatch warning are unchanged", () => {
  assert.equal(XLAYER_MAINNET.factorySeal.implementation, "0xb41c1e7602eb5734be2430b72178ccb814a5293d");
  const source = readFileSync(new URL("lib/phase2-run.js", ROOT), "utf8");
  assert.ok(source.includes("differs from TapeKit's factory-seal reference ${XLAYER_MAINNET.factorySeal.implementation}"));
  assert.ok(source.includes('"factory implementation pin"'));
});

test("missing, corrupt and modified configuration files are hard stops", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tv-trust-"));
  try {
    mkdirSync(path.join(dir, "config"));
    throwsTrust(() => loadTrustPolicy(dir), "trust-config-missing");
    const { factoryTrust, processorBaseline } = syntheticTrust({ processors: REAL.slice(0, 5) });
    const write = (ft, pb) => {
      writeFileSync(path.join(dir, "config/factory-trust.json"), typeof ft === "string" ? ft : JSON.stringify(ft));
      writeFileSync(path.join(dir, "config/processor-baseline.json"), typeof pb === "string" ? pb : JSON.stringify(pb));
    };
    write(factoryTrust, processorBaseline);
    assert.equal(loadTrustPolicy(dir).baseline.approvedCount, 5, "a valid approved pair loads");
    write(factoryTrust, "{ not json");
    throwsTrust(() => loadTrustPolicy(dir), "trust-config-invalid");
    rmSync(path.join(dir, "config/processor-baseline.json"));
    throwsTrust(() => loadTrustPolicy(dir), "trust-config-missing");

    const edited = structuredClone(processorBaseline);
    edited.processors[2].address = `0x${"77".repeat(20)}`;
    write(factoryTrust, edited);
    throwsTrust(() => loadTrustPolicy(dir), "baseline-digest-mismatch");
    edited.integrity.digest = baselineDigest(edited);
    write(factoryTrust, edited);
    throwsTrust(() => loadTrustPolicy(dir), "baseline-digest-unapproved", "configuration");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("schema validation: unknown keys, inexact values, bad ordering and empty approvals are rejected", () => {
  const cases = {
    "unknown key": ({ factoryTrust }) => { factoryTrust.extra = 1; },
    "uppercase address": ({ factoryTrust }) => { factoryTrust.owner.address = factoryTrust.owner.address.toUpperCase().replace("0X", "0x"); },
    "short hash": ({ factoryTrust }) => { factoryTrust.factory.proxyCodeKeccak256 = "0x1234"; },
    "missing companion list": ({ factoryTrust }) => { delete factoryTrust.companions.beacons; },
    "reordered baseline": ({ processorBaseline }) => { [processorBaseline.processors[0], processorBaseline.processors[1]] = [processorBaseline.processors[1], processorBaseline.processors[0]]; },
    "duplicate baseline address": ({ processorBaseline }) => { processorBaseline.processors[3].address = processorBaseline.processors[2].address; },
    "baseline code not allowed": ({ processorBaseline }) => { processorBaseline.processors[1].codeKeccak256 = `0x${"ab".repeat(32)}`; },
    "pending not contiguous": ({ processorBaseline }) => { processorBaseline.pendingIndices = [processorBaseline.approvedCount + 1]; processorBaseline.evidence.observedCpuCountAtEvidenceBlock = processorBaseline.approvedCount + 1; },
    "observed count inconsistent": ({ processorBaseline }) => { processorBaseline.evidence.observedCpuCountAtEvidenceBlock += 1; },
    "wrong chain": ({ processorBaseline }) => { processorBaseline.chainId = 1; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    assert.throws(() => buildTrustPolicy(syntheticTrust({ processors: REAL.slice(0, 6), mutate })), (error) => isTrustError(error) && error.kind === "configuration", name);
  }
  throwsTrust(() => buildTrustPolicy(syntheticTrust({ processors: REAL.slice(0, 6), approve: false })), "trust-approval-missing");
  const halfApproved = syntheticTrust({ processors: REAL.slice(0, 6) });
  halfApproved.factoryTrust.factory.approvedImplementations[0].approval.approvedAt = null;
  throwsTrust(() => buildTrustPolicy(halfApproved), "trust-approval-missing");
});

// ---------------------------------------------------------------- factory identity

test("an approved implementation with matching identity passes", async () => {
  const { policy, read, chain } = world();
  const result = await verifyFactory({ read, block: BLOCK, policy });
  assert.equal(result.implementation, SYN.implementation);
  assert.equal(result.sealed, false);
  assert.deepEqual([...chain.state.blocks], [BLOCK]);
});

test("factory identity changes stop discovery", async () => {
  const cases = [
    ["unapproved implementation", (s) => { s.implementation = SYN.otherImplementation; }, "implementation-not-approved"],
    ["wrong code at the approved address", (s) => { s.codes.set(SYN.implementation, "0x6080dead"); }, "implementation-code-changed"],
    ["owner changed", (s) => { s.owner = SYN.signers[0]; }, "owner-changed"],
    ["isSealed became true", (s) => { s.sealed = true; }, "sealed-state-changed"],
    ["factory proxy code", (s) => { s.codes.set(SYN.factory, "0x6080beef"); }, "factory-proxy-code"],
    ["factory admin slot", (s) => { s.adminSlot = SYN.signers[1]; }, "factory-proxy-slots"],
    ["factory beacon slot", (s) => { s.beaconSlot = SYN.processorBeacon; }, "factory-proxy-slots"],
    ["Safe threshold", (s) => { s.threshold = 2; }, "safe-changed"],
    ["Safe signer replaced", (s) => { s.signers[4] = `0x${"99".repeat(20)}`; }, "safe-changed"],
    ["Safe signer added", (s) => { s.signers.push(`0x${"98".repeat(20)}`); }, "safe-changed"],
    ["Safe singleton (implementation)", (s) => { s.singleton = SYN.otherImplementation; }, "safe-changed"],
    ["Safe singleton code", (s) => { s.codes.set(SYN.singleton, "0x6080cafe"); }, "safe-changed"],
    ["Safe proxy code", (s) => { s.codes.set(SYN.owner, "0x6080f00d"); }, "safe-changed"],
    ["Safe module enabled", (s) => { s.modules = [`0x${"97".repeat(20)}`]; }, "safe-changed"],
    ["Safe guard set", (s) => { s.guard = `0x${"96".repeat(20)}`; }, "safe-changed"],
    ["Safe fallback handler", (s) => { s.fallbackHandler = `0x${"95".repeat(20)}`; }, "safe-changed"],
    ["processor beacon implementation", (s) => { s.beacons[SYN.processorBeacon].implementation = SYN.otherImplementation; }, "processor-beacon-changed"],
    ["processor beacon owner", (s) => { s.beacons[SYN.processorBeacon].owner = SYN.signers[0]; }, "processor-beacon-changed"],
    ["processor implementation code", (s) => { s.codes.set(SYN.processorImplementation, "0x60800bad"); }, "processor-beacon-changed"],
    ["companion beacon implementation", (s) => { s.beacons[SYN.companionBeaconB].implementation = SYN.otherImplementation; }, "companion-beacon-changed"],
  ];
  for (const [name, change, code] of cases) {
    const { policy, read, chain } = world();
    change(chain.state);
    await rejects(verifyFactory({ read, block: BLOCK, policy }), code).catch((error) => { throw new Error(`${name}: ${error.message}`); });
  }
});

test("a second approved implementation is accepted only with its own explicit approval", async () => {
  const add = (approval) => ({ factoryTrust }) => {
    factoryTrust.factory.approvedImplementations.push({ ...factoryTrust.factory.approvedImplementations[0], address: SYN.otherImplementation, codeKeccak256: codeKeccak(SYN.code.otherImplementation), approval });
  };
  throwsTrust(() => buildTrustPolicy(syntheticTrust({ processors: REAL, pendingIndices: [453, 454], mutate: add({ approvedBy: null, approvedAt: null, note: null }) })), "trust-approval-missing");
  const policy = buildTrustPolicy(syntheticTrust({ processors: REAL, pendingIndices: [453, 454], mutate: add({ approvedBy: "synthetic-reviewer-2", approvedAt: "2026-11-28", note: null }) }));
  const chain = makeTrustChain({ processors: REAL });
  chain.state.implementation = SYN.otherImplementation;
  const { read } = directReader(chain);
  assert.equal((await verifyFactory({ read, block: BLOCK, policy })).implementation, SYN.otherImplementation);
});

// ---------------------------------------------------------------- processor table

test("the full table verifies every one of the 453 baseline entries at one pinned block", async () => {
  const { policy, read, chain, log } = world();
  const list = await verifyProcessorTable({ read, block: BLOCK, policy });
  assert.equal(list.length, 453);
  list.forEach((entry, i) => assert.deepEqual(entry, { index: i, address: REAL[i] }));
  assert.deepEqual([...chain.state.blocks], [BLOCK], "every read used the same pinned block");
  for (const address of REAL) {
    for (const kind of ["isCPU", "beacon slot", "implementation slot", "admin slot", "code"]) {
      assert.ok(log.some((request) => request.context.includes(kind === "isCPU" ? `isCPU(${address})` : `${kind}`)), `${kind} read for ${address}`);
    }
  }
  assert.equal(log.filter((request) => request.context.startsWith("factory cpuAt(")).length, 453);
});

test("a changed entry at ANY baseline index stops discovery", async () => {
  const { policy, chain, read } = world();
  for (let index = 0; index < REAL.length; index += 1) {
    chain.state.table[index] = `0x${"ee".repeat(20)}`;
    await rejects(verifyProcessorTable({ read, block: BLOCK, policy }), "processor-mismatch");
    chain.state.table[index] = REAL[index];
  }
});

test("unexpected code at ANY baseline index stops discovery", async () => {
  const { policy, chain, read } = world();
  for (let index = 0; index < REAL.length; index += 1) {
    const original = chain.state.codes.get(REAL[index]);
    chain.state.codes.set(REAL[index], SYN.code.processorTampered);
    await rejects(verifyProcessorTable({ read, block: BLOCK, policy }), "processor-code");
    chain.state.codes.set(REAL[index], original);
  }
});

test("reordered, removed, duplicated and reduced tables stop discovery", async () => {
  const cases = [
    ["reordered", (s) => { [s.table[10], s.table[11]] = [s.table[11], s.table[10]]; }, "processor-mismatch"],
    ["removed from the end (count 452)", (s) => { s.table.pop(); }, "processor-count"],
    ["removed from the middle", (s) => { s.table.splice(200, 1); }, "processor-count"],
    ["duplicated", (s) => { s.table[6] = s.table[5]; }, "processor-duplicate"],
    ["emptied", (s) => { s.table.length = 0; }, "processor-count"],
  ];
  for (const [name, change, code] of cases) {
    const { policy, read, chain } = world();
    change(chain.state);
    await rejects(verifyProcessorTable({ read, block: BLOCK, policy }), code).catch((error) => { throw new Error(`${name}: ${error.message}`); });
  }
});

test("processors 453 and 454 cause a hard stop and are reported, not accepted", async () => {
  const { policy, read } = world({ extra: [P453, P454] });
  await assert.rejects(verifyProcessorTable({ read, block: BLOCK, policy }), (error) => {
    assert.equal(error.code, "processor-unapproved");
    assert.equal(error.kind, "violation");
    assert.deepEqual(error.details.unapproved, [{ index: 453, address: P453 }, { index: 454, address: P454 }]);
    assert.match(error.message, /processors:review -- --from 453/);
    return true;
  });
  const one = world({ extra: [P453] });
  await rejects(verifyProcessorTable({ read: one.read, block: BLOCK, policy: one.policy }), "processor-unapproved");
});

test("isCPU false, an unknown beacon, non-zero proxy slots and a wrong executable fingerprint stop discovery", async () => {
  const cases = [
    ["isCPU false", (s) => { s.notCpu.add(REAL[17]); }, "processor-not-cpu"],
    ["unknown beacon", (s) => { s.processorBeacon.set(REAL[18], SYN.unknownBeacon); }, "processor-beacon"],
    ["implementation slot set", (s) => { s.processorSlots.set(`${REAL[19]}:impl`, SYN.otherImplementation); }, "processor-slots"],
    ["admin slot set", (s) => { s.processorSlots.set(`${REAL[20]}:admin`, SYN.signers[0]); }, "processor-slots"],
    ["no code", (s) => { s.codes.set(REAL[21], "0x"); }, "contract-missing"],
  ];
  for (const [name, change, code] of cases) {
    const { policy, read, chain } = world();
    change(chain.state);
    await rejects(verifyProcessorTable({ read, block: BLOCK, policy }), code).catch((error) => { throw new Error(`${name}: ${error.message}`); });
  }
  const wrongFingerprint = world({ mutate: ({ factoryTrust }) => { factoryTrust.processors.proxy.allowedCode[0].executableKeccak256 = `0x${"cd".repeat(32)}`; } });
  await rejects(verifyProcessorTable({ read: wrongFingerprint.read, block: BLOCK, policy: wrongFingerprint.policy }), "processor-code");
});

test("companions are classified separately and never accepted as processors", async () => {
  const { policy } = world();
  assert.deepEqual(classifyContract(policy, { beacon: SYN.processorBeacon, codeKeccak256: codeKeccak(SYN.code.processorA) }), { kind: "processor" });
  assert.deepEqual(classifyContract(policy, { beacon: SYN.companionBeaconA, codeKeccak256: codeKeccak(SYN.code.companionA) }), { kind: "companion", beacon: SYN.companionBeaconA });
  assert.deepEqual(classifyContract(policy, { beacon: SYN.unknownBeacon, codeKeccak256: codeKeccak(SYN.code.companionB) }), { kind: "companion", beacon: SYN.companionBeaconB }, "companion code is recognised even on another beacon");
  assert.deepEqual(classifyContract(policy, { beacon: SYN.unknownBeacon, codeKeccak256: codeKeccak("0x6080") }), { kind: "unknown" });
  assert.deepEqual(classifyContract(policy, { beacon: SYN.processorBeacon, codeKeccak256: codeKeccak(SYN.code.companionA) }), { kind: "companion", beacon: SYN.companionBeaconA }, "processor beacon with companion code is not a processor");

  // A baseline that (wrongly) lists a companion: the chain identifies it and discovery stops.
  const companionListed = world({ mutate: ({ processorBaseline }) => { processorBaseline.processors[7].address = SYN.companion; } });
  companionListed.chain.state.table[7] = SYN.companion;
  await rejects(verifyProcessorTable({ read: companionListed.read, block: BLOCK, policy: companionListed.policy }), "companion-enumerated");

  // cpuAt returning a companion where a processor is expected.
  const swapped = world();
  swapped.chain.state.table[7] = SYN.companion;
  await rejects(verifyProcessorTable({ read: swapped.read, block: BLOCK, policy: swapped.policy }), "processor-mismatch");
});

test("unreadable, reverted and malformed reads fail closed as unverified", async () => {
  const fail = (match, outcome) => (request) => (request.context.includes(match) ? outcome : null);
  const cases = [
    [fail("factory owner()", { err: "rpc.short: one operator" }), "trust-read-unverified", verifyFactory],
    [fail("Safe getOwners()", { err: "rpc.conflict: operators disagree" }), "trust-read-unverified", verifyFactory],
    [fail("factory isSealed()", { revert: true }), "trust-read-reverted", verifyFactory],
    [fail("factory cpuCount()", { ok: true, value: "0xzz" }), "trust-read-malformed", verifyProcessorTable],
    [fail("processor 300 code", { err: "timeout" }), "trust-read-unverified", verifyProcessorTable],
    [fail("factory cpuAt(12)", { ok: true, value: `0x${"ff".repeat(32)}` }), "trust-read-malformed", verifyProcessorTable],
  ];
  for (const [failure, code, verify] of cases) {
    const { policy, chain } = world();
    const { read } = directReader(chain, { fail: failure });
    await rejects(verify({ read, block: BLOCK, policy }), code, "unverified");
  }
  const { policy } = world();
  await rejects(verifyFactory({ read: async () => [], block: BLOCK, policy }), "trust-read-unverified", "unverified");
});

test("scoped verification checks the exact target processors and refuses pending ones", async () => {
  const { policy, read, chain } = world({ extra: [P453, P454] });
  assert.deepEqual(await verifyTargetProcessors({ read, block: BLOCK, policy, indexes: [344, 10, 344] }), [{ index: 10, address: REAL[10] }, { index: 344, address: REAL[344] }]);
  await rejects(verifyTargetProcessors({ read, block: BLOCK, policy, indexes: [453] }), "target-not-approved");
  await rejects(verifyTargetProcessors({ read, block: BLOCK, policy, indexes: [454] }), "target-not-approved");
  await rejects(verifyTargetProcessors({ read, block: BLOCK, policy, indexes: [Number.NaN] }), "target-not-approved");
  chain.state.table[344] = `0x${"ee".repeat(20)}`;
  await rejects(verifyTargetProcessors({ read, block: BLOCK, policy, indexes: [344] }), "processor-mismatch");
  chain.state.table[344] = REAL[344];
  chain.state.processorBeacon.set(REAL[344], SYN.unknownBeacon);
  await rejects(verifyTargetProcessors({ read, block: BLOCK, policy, indexes: [344] }), "processor-beacon");
  const reduced = world();
  reduced.chain.state.table.pop();
  await rejects(verifyTargetProcessors({ read: reduced.read, block: BLOCK, policy: reduced.policy, indexes: [3] }), "processor-count");
  assert.equal(processorIndexOf("1.2.344.tape"), 344);
  assert.equal(processorIndexOf("not-a-site"), null);
});

// ---------------------------------------------------------------- through the real RPC client

const URLS = [...XLAYER_MAINNET.rpcs];
const DRPC = URLS.find((url) => url.includes("drpc"));
const HEAD = 0x1000n;

/** A minimal fake X Layer served to TapeKit's real createRpc (two-operator quorum). */
function fakeXLayer({ processors = REAL, extra = [], hook } = {}) {
  const chain = makeTrustChain({ processors, extra });
  const state = { requests: [], clock: Date.now(), sleeps: [] };
  const word = (value) => `0x${BigInt(value).toString(16).padStart(64, "0")}`;
  const respond = (url, request) => {
    const custom = hook?.(url, request, state);
    if (custom) return custom;
    const trusted = chain.respond(request);
    if (trusted) return trusted;
    switch (request.method) {
      case "eth_chainId": return { result: "0xc4" };
      case "eth_blockNumber": return { result: `0x${HEAD.toString(16)}` };
      case "eth_getCode": return { result: "0x6080" };
      case "eth_getStorageAt": {
        const impl = XLAYER_MAINNET.expectedImpl[String(request.params[0]).toLowerCase()]?.[0];
        return { result: impl && request.params[1] === IMPL_SLOT ? `0x${impl.slice(2).padStart(64, "0")}` : word(0) };
      }
      default: return { error: { code: -32000, message: `not served: ${request.method}` } };
    }
  };
  state.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const list = Array.isArray(body) ? body : [body];
    list.forEach((request) => state.requests.push({ url, method: request.method, params: request.params }));
    const responses = list.map((request) => ({ jsonrpc: "2.0", id: request.id, ...respond(url, request) }));
    return { ok: true, status: 200, json: async () => (Array.isArray(body) ? responses : responses[0]) };
  };
  state.sleep = async (ms) => { state.sleeps.push(ms); state.clock += ms; };
  state.now = () => state.clock;
  state.rpc = createRpc({ ...rpcOptionsFor(XLAYER_MAINNET, URLS), fetchImpl: state.fetch, timeoutMs: 2_000, retries: 0, backoffMs: 1, hedgeMs: 1, headGraceMs: 1, cooldownMs: 50, shuffle: false });
  return { chain, state };
}
function recordingPrisma() {
  const writes = [];
  const forbid = (name) => async () => { writes.push(name); throw new Error(`unexpected ${name}`); };
  return { writes, site: { upsert: forbid("site.upsert"), create: forbid("site.create"), update: forbid("site.update"), updateMany: forbid("site.updateMany"), findUnique: async () => null, findMany: async () => [] } };
}
const trustDocs = (extra = {}) => syntheticTrust({ processors: REAL, pendingIndices: [453, 454], ...extra });
const discover = (fake, prisma, trust) => runDiscovery({ prisma, rpc: fake.state.rpc, sleep: fake.state.sleep, now: fake.state.now, connectivity: null, trust });

test("discovery: a trust violation is distinguishable, stops before the registry search and writes nothing", async () => {
  const fake = fakeXLayer({ extra: [P453, P454] });
  const prisma = recordingPrisma();
  const result = await discover(fake, prisma, trustDocs());
  assert.equal(result.status, "FAILED");
  assert.equal(result.trustFailure.kind, "violation");
  assert.equal(result.trustFailure.code, "processor-unapproved");
  assert.equal(result.trust, null);
  assert.deepEqual(prisma.writes, [], "no Site write after a trust failure");
  assert.equal(result.added + result.updated, 0);
  assert.match(JSON.stringify(result.errors), /factory trust \(violation\)/);
  assert.ok(!fake.state.requests.some((request) => request.method === "eth_getLogs"), "no FileSet/event discovery");
  assert.ok(!fake.state.requests.some((request) => request.method === "eth_call" && request.params[0].to.toLowerCase() === XLAYER_MAINNET.opener), "no site enumeration through the opener");
  const blocks = new Set(fake.state.requests.filter((r) => ["eth_call", "eth_getCode", "eth_getStorageAt"].includes(r.method)).map((r) => r.params.at(-1)));
  assert.equal(blocks.size, 1, `all reads used the pinned block: ${[...blocks]}`);
});

test("discovery: an ordinary (non-trust) failure keeps its existing shape", async () => {
  const fake = fakeXLayer({ hook: (url, request) => (request.method === "eth_chainId" ? { result: "0x1" } : null) });
  const result = await discover(fake, recordingPrisma(), trustDocs());
  assert.equal(result.status, "FAILED");
  assert.equal(result.trustFailure, null);
  assert.match(result.fatalError, /Expected X Layer chain ID 196/);
});

test("discovery: an invalid injected policy is a configuration failure; the approved committed files are enforced against the chain", async () => {
  for (const trust of [{ factoryTrust: {} , processorBaseline: {} }, { nope: true }]) {
    const fake = fakeXLayer();
    const prisma = recordingPrisma();
    const result = await discover(fake, prisma, trust);
    assert.equal(result.status, "FAILED");
    assert.equal(result.trustFailure.kind, "configuration", JSON.stringify(result.trustFailure));
    assert.deepEqual(prisma.writes, []);
  }
  // The committed (approved) files load; the synthetic chain does not match the real factory identity.
  const prisma = recordingPrisma();
  const committedRun = await discover(fakeXLayer(), prisma, undefined);
  assert.equal(committedRun.trustFailure.kind, "violation");
  assert.equal(committedRun.trustFailure.code, "factory-proxy-code");
  assert.deepEqual(prisma.writes, []);
});

test("discovery: operator disagreement on a trust read is never accepted", async () => {
  const fake = fakeXLayer({
    hook: (url, request) => (url === DRPC && request.method === "eth_call" && request.params[0].data === TRUST_SELECTORS.owner && request.params[0].to.toLowerCase() === SYN.factory
      ? { result: `0x${SYN.signers[0].slice(2).padStart(64, "0")}` } : null),
  });
  const prisma = recordingPrisma();
  const result = await discover(fake, prisma, trustDocs());
  assert.equal(result.trustFailure.kind, "unverified");
  assert.equal(result.trustFailure.code, "trust-read-unverified");
  assert.deepEqual(prisma.writes, []);
});

test("discovery: a persistent outage on a trust read stops as unverified after the recovery passes", async () => {
  const fake = fakeXLayer({
    hook: (url, request) => (url === DRPC && request.method === "eth_getStorageAt" && String(request.params[1]).toLowerCase() === COMMITTED_TRUST.owner.safe.guardSlot ? { error: { code: -32603, message: "internal error" } } : null),
  });
  const prisma = recordingPrisma();
  const result = await discover(fake, prisma, trustDocs());
  assert.equal(result.trustFailure?.code, "trust-read-unverified", JSON.stringify(result.trustFailure));
  assert.ok(fake.state.sleeps.includes(30_000) && fake.state.sleeps.includes(120_000), "the existing 30 s and 120 s recovery passes ran");
  assert.deepEqual(prisma.writes, []);
});

test("discovery: transient rate limits on trust reads recover and verification passes", async () => {
  let limited = 0;
  const fake = fakeXLayer({
    hook: (url, request, state) => {
      if (url === DRPC && request.method === "eth_call" && request.params[0].data === TRUST_SELECTORS.isSealed && state.clock < fakeStart + 20_000) {
        limited += 1;
        return { error: { code: -32005, message: "rate limit exceeded" } };
      }
      return null;
    },
  });
  const fakeStart = fake.state.clock;
  const result = await discover(fake, recordingPrisma(), trustDocs());
  assert.ok(limited > 0, "the rate limit was hit");
  assert.equal(result.trustFailure, null, JSON.stringify(result.trustFailure));
  assert.equal(result.trust?.verified, true);
  assert.equal(result.trust.approvedProcessors, 453);
});

test("scoped scans: verifyScanTrust checks the factory and the exact target processor", async () => {
  const site = (address) => ({ address });
  const ok = await verifyScanTrust({ rpc: fakeXLayer().state.rpc, sites: [site("1.2.344.tape"), site("2.2.10.tape")], trust: trustDocs(), connectivity: null, sleep: async () => {} });
  assert.equal(ok.verified, true, JSON.stringify(ok.trustFailure));
  assert.deepEqual(ok.processors, [{ index: 10, address: REAL[10] }, { index: 344, address: REAL[344] }]);

  const pending = await verifyScanTrust({ rpc: fakeXLayer({ extra: [P453] }).state.rpc, sites: [site("1.2.453.tape")], trust: trustDocs(), connectivity: null, sleep: async () => {} });
  assert.equal(pending.verified, false);
  assert.equal(pending.trustFailure.code, "target-not-approved");

  const swapped = fakeXLayer();
  swapped.chain.state.processorBeacon.set(REAL[344], SYN.unknownBeacon);
  const wrongBeacon = await verifyScanTrust({ rpc: swapped.state.rpc, sites: [site("1.2.344.tape")], trust: trustDocs(), connectivity: null, sleep: async () => {} });
  assert.equal(wrongBeacon.trustFailure.code, "processor-beacon");

  const factoryChanged = fakeXLayer();
  factoryChanged.chain.state.implementation = SYN.otherImplementation;
  const changed = await verifyScanTrust({ rpc: factoryChanged.state.rpc, sites: [site("1.2.344.tape")], trust: trustDocs(), connectivity: null, sleep: async () => {} });
  assert.equal(changed.trustFailure.code, "implementation-not-approved");

  const unparseable = await verifyScanTrust({ rpc: fakeXLayer().state.rpc, sites: [site("weird")], trust: trustDocs(), connectivity: null, sleep: async () => {} });
  assert.equal(unparseable.trustFailure.code, "target-unparseable");

  const committedFiles = await verifyScanTrust({ rpc: fakeXLayer().state.rpc, sites: [site("1.2.344.tape")], connectivity: null, sleep: async () => {} });
  assert.equal(committedFiles.trustFailure.code, "factory-proxy-code", "never throws; the approved committed files are enforced");
});

// ---------------------------------------------------------------- review tools never touch config/

test("review files can only be written under .tapeverdict-data/reviews", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tv-review-"));
  try {
    const written = writeReviewFile("r.json", { ok: true }, dir);
    assert.ok(written.startsWith(path.join(dir, ".tapeverdict-data", "reviews")));
    assert.throws(() => writeReviewFile("../../config/factory-trust.json", {}, dir), /Refusing/);
    assert.throws(() => writeReviewFile("../x.json", {}, dir), /Refusing/);
    assert.throws(() => writeReviewFile("r.json", {}, dir), /EEXIST/, "never overwrites");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  for (const file of ["scripts/processors-review.js", "scripts/factory-review.js", "scripts/processors-digest.js", "lib/phase2-review.js"]) {
    const source = readFileSync(new URL(file, ROOT), "utf8");
    assert.ok(!/writeFileSync\([^)]*config/.test(source), `${file} never writes config/`);
  }
});
