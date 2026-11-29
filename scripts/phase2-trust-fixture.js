import { readFileSync } from "node:fs";
import { XLAYER_MAINNET } from "../TapeKit/kernel/src/config.js";
import { baselineDigest, codeKeccak, executableKeccak, TRUST_SELECTORS as S } from "../lib/phase2-trust.js";

// Synthetic factory-trust world for tests. Nothing here is real chain data
// except the shape of the committed configuration files, which the synthetic
// policy is derived from (so every schema field stays covered). The synthetic
// approvals are test values; the committed files keep their approvals empty.

const ZERO = "0x0000000000000000000000000000000000000000";
const address = (n) => `0x${n.toString(16).padStart(40, "0")}`;
const word = (value) => `0x${BigInt(value).toString(16).padStart(64, "0")}`;
const addressWord = (value) => `0x${value.slice(2).toLowerCase().padStart(64, "0")}`;
const addressArray = (list) => `0x${[word(32), word(list.length), ...list.map(addressWord)].map((w) => w.slice(2)).join("")}`;

/** Runtime code with a Solidity-style trailing metadata block (length in the last two bytes). */
export const codeWith = (body, metadata) => `0x${body}${metadata}${(metadata.length / 2).toString(16).padStart(4, "0")}`;

export const SYN = Object.freeze({
  factory: XLAYER_MAINNET.factory,
  implementation: XLAYER_MAINNET.factorySeal.implementation,
  otherImplementation: address(0xe0ff),
  owner: address(0xe001),
  singleton: address(0xe002),
  fallbackHandler: address(0xe003),
  signers: [address(0xe101), address(0xe102), address(0xe103), address(0xe104), address(0xe105)],
  processorBeacon: address(0xe010),
  processorImplementation: address(0xe011),
  companionBeaconA: address(0xe020),
  companionImplementationA: address(0xe021),
  companionBeaconB: address(0xe030),
  companionImplementationB: address(0xe031),
  unknownBeacon: address(0xe0aa),
  companion: address(0xd001),
  code: {
    factoryProxy: "0x6080aa01",
    implementation: "0x6080aa02",
    otherImplementation: "0x6080aa03",
    safe: "0x6080aa04",
    singleton: "0x6080aa05",
    processorBeacon: "0x6080aa06",
    processorImplementation: "0x6080aa07",
    companionBeaconA: "0x6080aa08",
    companionImplementationA: "0x6080aa09",
    companionBeaconB: "0x6080aa0a",
    companionImplementationB: "0x6080aa0b",
    processorA: codeWith("6080bb00ff", `a1${"11".repeat(10)}`),
    processorB: codeWith("6080bb00ff", `a1${"22".repeat(10)}`),
    // Same metadata length but a different executable body: not an allowed processor.
    processorTampered: codeWith("6080bb01ff", `a1${"11".repeat(10)}`),
    companionA: codeWith("6080cc00ff", `a1${"33".repeat(10)}`),
    companionB: codeWith("6080dd00ff", `a1${"44".repeat(10)}`),
  },
});

const EIP1967 = {
  implementationSlot: "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc",
  adminSlot: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103",
  beaconSlot: "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50",
};
const SAFE = {
  singletonSlot: word(0),
  guardSlot: "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8",
  fallbackHandlerSlot: "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5",
};
const committed = (file) => JSON.parse(readFileSync(new URL(`../config/${file}`, import.meta.url), "utf8"));
const codeEntry = (code) => ({ codeKeccak256: codeKeccak(code), executableKeccak256: executableKeccak(code) });
const APPROVAL = Object.freeze({ approvedBy: "synthetic-test-reviewer", approvedAt: "2026-11-27", note: "synthetic test fixture only" });

/**
 * A synthetic { factoryTrust, processorBaseline } pair for processors whose
 * addresses are `processors` (index order). Processors alternate between the
 * two allowed code variants.
 */
export function syntheticTrust({ processors, pendingIndices = [], approve = true, mutate } = {}) {
  const factoryTrust = structuredClone(committed("factory-trust.json"));
  const processorBaseline = structuredClone(committed("processor-baseline.json"));
  const c = SYN.code;
  factoryTrust.factory = {
    proxy: SYN.factory,
    proxyCodeKeccak256: codeKeccak(c.factoryProxy),
    eip1967: { ...EIP1967, expectedAdmin: ZERO, expectedBeacon: ZERO },
    approvedImplementations: [{
      ...factoryTrust.factory.approvedImplementations[0],
      address: SYN.implementation,
      codeKeccak256: codeKeccak(c.implementation),
      approval: approve ? { ...APPROVAL } : { approvedBy: null, approvedAt: null, note: null },
    }],
    expectedIsSealed: false,
  };
  factoryTrust.owner = {
    address: SYN.owner,
    codeKeccak256: codeKeccak(c.safe),
    safe: { ...SAFE, singleton: SYN.singleton, singletonCodeKeccak256: codeKeccak(c.singleton), version: "1.4.1", threshold: 3, owners: [...SYN.signers], modules: [], guard: ZERO, fallbackHandler: SYN.fallbackHandler },
  };
  factoryTrust.processors = {
    beacon: { address: SYN.processorBeacon, codeKeccak256: codeKeccak(c.processorBeacon), owner: ZERO, implementation: SYN.processorImplementation, implementationCodeKeccak256: codeKeccak(c.processorImplementation) },
    proxy: { implementationSlotValue: ZERO, adminSlotValue: ZERO, allowedCode: [codeEntry(c.processorA), codeEntry(c.processorB)] },
    isCPU: true,
  };
  factoryTrust.companions.beacons = [
    { address: SYN.companionBeaconA, codeKeccak256: codeKeccak(c.companionBeaconA), owner: ZERO, implementation: SYN.companionImplementationA, implementationCodeKeccak256: codeKeccak(c.companionImplementationA), proxyCode: [codeEntry(c.companionA)] },
    { address: SYN.companionBeaconB, codeKeccak256: codeKeccak(c.companionBeaconB), owner: ZERO, implementation: SYN.companionImplementationB, implementationCodeKeccak256: codeKeccak(c.companionImplementationB), proxyCode: [codeEntry(c.companionB)] },
  ];
  processorBaseline.factory = SYN.factory;
  processorBaseline.approvedCount = processors.length;
  processorBaseline.pendingIndices = pendingIndices;
  processorBaseline.evidence = { ...processorBaseline.evidence, observedCpuCountAtEvidenceBlock: processors.length + pendingIndices.length, census: "synthetic" };
  processorBaseline.processors = processors.map((value, index) => ({ index, address: value, codeKeccak256: codeKeccak(index % 2 ? c.processorB : c.processorA) }));
  mutate?.({ factoryTrust, processorBaseline });
  processorBaseline.integrity = { ...processorBaseline.integrity, digest: baselineDigest(processorBaseline) };
  factoryTrust.processorBaseline = { ...factoryTrust.processorBaseline, digest: processorBaseline.integrity.digest, approval: approve ? { ...APPROVAL } : { approvedBy: null, approvedAt: null, note: null } };
  return { factoryTrust, processorBaseline };
}

/**
 * Mutable synthetic chain state for the trust reads, plus a JSON-RPC responder.
 * `respond(request)` returns { result } / { error } for trust-relevant reads,
 * or null so the caller's own world handles the request.
 */
export function makeTrustChain({ processors, extra = [] }) {
  const c = SYN.code;
  const state = {
    table: [...processors, ...extra],
    implementation: SYN.implementation,
    adminSlot: ZERO,
    beaconSlot: ZERO,
    owner: SYN.owner,
    sealed: false,
    singleton: SYN.singleton,
    threshold: 3,
    signers: [...SYN.signers],
    modules: [],
    guard: ZERO,
    fallbackHandler: SYN.fallbackHandler,
    beacons: {
      [SYN.processorBeacon]: { owner: ZERO, implementation: SYN.processorImplementation },
      [SYN.companionBeaconA]: { owner: ZERO, implementation: SYN.companionImplementationA },
      [SYN.companionBeaconB]: { owner: ZERO, implementation: SYN.companionImplementationB },
    },
    codes: new Map([
      [SYN.factory, c.factoryProxy],
      [SYN.implementation, c.implementation],
      [SYN.otherImplementation, c.otherImplementation],
      [SYN.owner, c.safe],
      [SYN.singleton, c.singleton],
      [SYN.processorBeacon, c.processorBeacon],
      [SYN.processorImplementation, c.processorImplementation],
      [SYN.companionBeaconA, c.companionBeaconA],
      [SYN.companionImplementationA, c.companionImplementationA],
      [SYN.companionBeaconB, c.companionBeaconB],
      [SYN.companionImplementationB, c.companionImplementationB],
      [SYN.companion, c.companionA],
      [SYN.unknownBeacon, c.processorBeacon],
    ]),
    processorBeacon: new Map(),
    processorSlots: new Map(),
    notCpu: new Set(),
    blocks: new Set(),
    reads: 0,
  };
  [...processors, ...extra].forEach((value, index) => state.codes.set(value, index % 2 ? c.processorB : c.processorA));
  state.processorBeacon.set(SYN.companion, SYN.companionBeaconA);
  const isProcessorLike = (target) => state.table.includes(target) || state.processorBeacon.has(target);
  const slotOf = (target, slot) => {
    if (target === SYN.factory) {
      if (slot === EIP1967.implementationSlot) return state.implementation;
      if (slot === EIP1967.adminSlot) return state.adminSlot;
      if (slot === EIP1967.beaconSlot) return state.beaconSlot;
      return null;
    }
    if (target === SYN.owner) {
      if (slot === SAFE.singletonSlot) return state.singleton;
      if (slot === SAFE.guardSlot) return state.guard;
      if (slot === SAFE.fallbackHandlerSlot) return state.fallbackHandler;
      return null;
    }
    if (isProcessorLike(target)) {
      if (slot === EIP1967.beaconSlot) return state.processorBeacon.get(target) ?? SYN.processorBeacon;
      if (slot === EIP1967.implementationSlot) return state.processorSlots.get(`${target}:impl`) ?? ZERO;
      if (slot === EIP1967.adminSlot) return state.processorSlots.get(`${target}:admin`) ?? ZERO;
    }
    return null;
  };

  const respond = (request) => {
    const [first, ...rest] = request.params ?? [];
    switch (request.method) {
      case "eth_getCode": {
        const target = String(first).toLowerCase();
        if (!state.codes.has(target)) return null;
        state.blocks.add(String(rest[0]));
        state.reads += 1;
        return { result: state.codes.get(target) };
      }
      case "eth_getStorageAt": {
        const target = String(first).toLowerCase();
        const value = slotOf(target, String(rest[0]).toLowerCase());
        if (value === null) return null;
        state.blocks.add(String(rest[1]));
        state.reads += 1;
        return { result: addressWord(value) };
      }
      case "eth_call": {
        const to = first.to.toLowerCase();
        const data = first.data.toLowerCase();
        const selector = data.slice(0, 10);
        const args = (data.slice(10).match(/.{64}/g) ?? []).map((chunk) => BigInt(`0x${chunk}`));
        const hit = (result) => { state.blocks.add(String(rest[0])); state.reads += 1; return result; };
        if (to === SYN.factory) {
          if (selector === S.cpuCount) return hit({ result: word(state.table.length) });
          if (selector === S.cpuAt) return hit(args[0] < BigInt(state.table.length) ? { result: addressWord(state.table[Number(args[0])]) } : { error: { code: 3, message: "execution reverted", data: "0x" } });
          if (selector === S.isCPU) {
            const target = `0x${data.slice(10 + 24, 10 + 64)}`;
            return hit({ result: word(state.table.includes(target) && !state.notCpu.has(target) ? 1 : 0) });
          }
          if (selector === S.owner) return hit({ result: addressWord(state.owner) });
          if (selector === S.isSealed) return hit({ result: word(state.sealed ? 1 : 0) });
          return null;
        }
        if (to === SYN.owner) {
          if (selector === S.getThreshold) return hit({ result: word(state.threshold) });
          if (selector === S.getOwners) return hit({ result: addressArray(state.signers) });
          // (address[] modules, address next): head = [offset 0x40, next], then the array.
          if (selector === S.getModulesPaginated) return hit({ result: `0x${[word(64), word(1), word(state.modules.length), ...state.modules.map(addressWord)].map((w) => w.slice(2)).join("")}` });
          return null;
        }
        if (state.beacons[to]) {
          if (selector === S.owner) return hit({ result: addressWord(state.beacons[to].owner) });
          if (selector === S.implementation) return hit({ result: addressWord(state.beacons[to].implementation) });
        }
        return null;
      }
      default:
        return null;
    }
  };
  return { state, respond };
}

/** A direct `read(requests)` for lib/phase2-trust.js tests: one agreed answer per request. */
export function directReader(chain, { fail } = {}) {
  const log = [];
  const read = async (requests) => requests.map((request) => {
    log.push(request);
    const failure = fail?.(request);
    if (failure) return failure;
    const answer = chain.respond(request);
    if (!answer) return { err: `synthetic chain has no answer for ${request.method} ${request.context}` };
    if (answer.error) return answer.error.code === 3 ? { revert: true } : { err: answer.error.message };
    return { ok: true, value: answer.result };
  });
  return { read, log };
}
