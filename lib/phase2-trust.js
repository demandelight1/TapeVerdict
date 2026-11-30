// Phase 2 factory trust guard.
//
// Discovery trusts the X Layer processor factory to enumerate processors
// (cpuCount / cpuAt / isCPU). The factory is upgradeable by its owner (a Safe)
// and is not sealed, so every full discovery first proves, at its pinned
// block, that the factory, its governance, the processor beacon and every
// processor still match a human-reviewed policy:
//
//   config/factory-trust.json      factory, owner/Safe, beacons, allowed code
//   config/processor-baseline.json the approved ordered processor list
//
// Both files are written only by people and committed through review. Nothing
// in this module (or anywhere in the runtime) writes them; a missing, corrupt or
// inconsistent file is a hard stop, never a reason to re-seed.
//
// Every chain read goes through an injected `read(requests)` function (Phase 2
// passes its runRequests, so trust reads keep the two-operator quorum, the
// bounded recovery passes and the offline guard). A read that is still
// unresolved, or whose answers conflicted, makes the result UNVERIFIED: it is
// never treated as a pass.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { keccakHex } from "../TapeKit/kernel/src/index.js";

export const FACTORY_TRUST_SCHEMA = "tapeverdict.factory-trust/1";
export const PROCESSOR_BASELINE_SCHEMA = "tapeverdict.processor-baseline/1";
export const DEFAULT_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const FACTORY_TRUST_FILE = "config/factory-trust.json";
export const PROCESSOR_BASELINE_FILE = "config/processor-baseline.json";
const ZERO = "0x0000000000000000000000000000000000000000";
const SENTINEL_WORD = "0x0000000000000000000000000000000000000000000000000000000000000001";

// ---------------------------------------------------------------- errors

/** kind: "configuration" (trust files), "violation" (chain differs from policy), "unverified" (could not be proven). */
export class TrustError extends Error {
  constructor(kind, code, message, details = {}) {
    super(message);
    this.name = "TrustError";
    this.trust = true;
    this.kind = kind;
    this.code = code;
    this.details = details;
  }

  toJSON() {
    return { kind: this.kind, code: this.code, message: this.message, details: this.details };
  }
}
const configError = (code, message, details) => new TrustError("configuration", code, message, details);
const violation = (code, message, details) => new TrustError("violation", code, message, details);
const unverified = (code, message, details) => new TrustError("unverified", code, message, details);
export const isTrustError = (error) => Boolean(error && error.trust === true && error.name === "TrustError");

// ---------------------------------------------------------------- approved trust sources

/**
 * The exact endpoints whose independent, identical answers a runtime trust
 * decision requires (owner decision, "Option B"). They are the endpoints the
 * approved census and reviews read (REVIEW_NODES in lib/phase2-review.js) and
 * that the approved evidence records. No other endpoint (configured or not)
 * may take part in, or substitute for either source in, a trust decision.
 */
export const APPROVED_TRUST_SOURCES = Object.freeze([
  Object.freeze({ operator: "okx", endpoint: "https://rpc.xlayer.tech" }),
  Object.freeze({ operator: "drpc", endpoint: "https://xlayer.drpc.org" }),
]);

const sourceKey = (source) => `${String(source?.operator)}|${String(source?.endpoint)}`;

/**
 * The committed approval evidence must name exactly the approved trust
 * sources, so enforcement reads exactly what approval read. A mismatch is a
 * configuration stop (fail closed); the evidence is never rewritten here.
 */
export function assertApprovedTrustSources(policy) {
  const expected = APPROVED_TRUST_SOURCES.map(sourceKey).sort().join("\n");
  const recorded = [
    ["factory-trust.json evidence.operators", policy?.trust?.evidence?.operators],
    ["processor-baseline.json evidence.operators", policy?.baseline?.evidence?.operators],
  ];
  for (const [label, operators] of recorded) {
    const actual = (Array.isArray(operators) ? operators : []).map(sourceKey).sort().join("\n");
    if (actual !== expected) {
      throw configError("trust-sources-unapproved", `${label} does not name exactly the approved trust sources`, { label, expected: APPROVED_TRUST_SOURCES.map(sourceKey) });
    }
  }
  return APPROVED_TRUST_SOURCES;
}

// ---------------------------------------------------------------- hashing

const encoder = new TextEncoder();
/** Keccak-256 (the Ethereum hash, not NIST SHA3-256) of a UTF-8 string. */
export const keccakUtf8 = (text) => keccakHex(encoder.encode(text));
const bytesOfHex = (hex) => Uint8Array.from((String(hex).slice(2).match(/../g) ?? []).map((pair) => parseInt(pair, 16)));
// Many contracts share identical code (453 processors, two variants), so
// hashes are memoised by code text in a small bounded cache.
const memo = (fn) => {
  const cache = new Map();
  return (code) => {
    const key = String(code).toLowerCase();
    let value = cache.get(key);
    if (value === undefined) {
      if (cache.size >= 256) cache.clear();
      value = fn(key);
      cache.set(key, value);
    }
    return value;
  };
};
/** Keccak-256 of runtime code given as 0x-hex. */
export const codeKeccak = memo((code) => keccakHex(bytesOfHex(code)));

/**
 * Keccak-256 of the executable body: runtime code without the trailing
 * Solidity CBOR metadata. The last two bytes give the metadata length L; the
 * body is everything before the final L + 2 bytes. If the length is not a
 * plausible metadata length, the whole code is the body.
 */
export const executableKeccak = memo(executableKeccakOf);
function executableKeccakOf(code) {
  const bytes = bytesOfHex(code);
  if (bytes.length < 2) return keccakHex(bytes);
  const length = (bytes[bytes.length - 2] << 8) | bytes[bytes.length - 1];
  const body = length > 0 && length < 200 && length + 2 <= bytes.length ? bytes.slice(0, bytes.length - length - 2) : bytes;
  return keccakHex(body);
}

/** Canonical JSON: object keys sorted at every level, no whitespace. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

/** The baseline digest: Keccak-256 of the canonical JSON of every field except `integrity`. */
export function baselineDigest(baseline) {
  const { integrity, ...bound } = baseline ?? {};
  return keccakUtf8(canonicalJson(bound));
}

// ---------------------------------------------------------------- configuration validation

const isAddress = (value) => typeof value === "string" && /^0x[0-9a-f]{40}$/.test(value);
const isHash = (value) => typeof value === "string" && /^0x[0-9a-f]{64}$/.test(value);
const isWord = isHash;
const isIsoDate = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(value) && !Number.isNaN(Date.parse(value));
const isNonEmpty = (value) => typeof value === "string" && value.trim().length > 0;

function requireKeys(object, keys, where) {
  if (!object || typeof object !== "object" || Array.isArray(object)) throw configError("trust-config-invalid", `${where} must be an object`);
  for (const key of keys) if (!(key in object)) throw configError("trust-config-invalid", `${where}.${key} is missing`);
  for (const key of Object.keys(object)) if (!keys.includes(key)) throw configError("trust-config-invalid", `${where}.${key} is not a recognised field`);
}
function check(condition, message, details) {
  if (!condition) throw configError("trust-config-invalid", message, details);
}
function checkApproval(approval, where) {
  requireKeys(approval, ["approvedBy", "approvedAt", "note"], where);
  if (!isNonEmpty(approval.approvedBy) || !isIsoDate(approval.approvedAt)) {
    throw configError("trust-approval-missing", `${where} has no explicit human approval (approvedBy and approvedAt must be filled in by a reviewer)`);
  }
}
/** A record of the digest this baseline replaced and why (null for a first baseline). */
function checkSupersedes(value, where) {
  if (value === null) return;
  requireKeys(value, ["digest", "reason"], where);
  check(isHash(value.digest) && isNonEmpty(value.reason), `${where} must give the replaced digest and the reason`);
}
function checkCodeEntries(list, where) {
  check(Array.isArray(list) && list.length > 0, `${where} must be a non-empty list`);
  for (const [i, entry] of list.entries()) {
    requireKeys(entry, ["codeKeccak256", "executableKeccak256"], `${where}[${i}]`);
    check(isHash(entry.codeKeccak256) && isHash(entry.executableKeccak256), `${where}[${i}] hashes must be full lowercase 32-byte hex`);
  }
}
function checkBeacon(beacon, where, extraKeys = []) {
  requireKeys(beacon, ["address", "codeKeccak256", "owner", "implementation", "implementationCodeKeccak256", ...extraKeys], where);
  check(isAddress(beacon.address) && isAddress(beacon.owner) && isAddress(beacon.implementation), `${where} addresses must be full lowercase 20-byte hex`);
  check(isHash(beacon.codeKeccak256) && isHash(beacon.implementationCodeKeccak256), `${where} hashes must be full lowercase 32-byte hex`);
}

/** Validates factory-trust.json. Throws TrustError("configuration", …). */
export function validateFactoryTrust(trust) {
  requireKeys(trust, ["schema", "chainId", "description", "evidence", "factory", "owner", "processors", "companions", "processorBaseline"], "factory-trust");
  check(trust.schema === FACTORY_TRUST_SCHEMA, `factory-trust.schema must be ${FACTORY_TRUST_SCHEMA}`);
  check(trust.chainId === 196, "factory-trust.chainId must be 196 (X Layer)");
  requireKeys(trust.evidence, ["block", "blockHash", "operators"], "factory-trust.evidence");
  check(Number.isSafeInteger(trust.evidence.block) && isHash(trust.evidence.blockHash), "factory-trust.evidence block and blockHash must be exact");

  const f = trust.factory;
  requireKeys(f, ["proxy", "proxyCodeKeccak256", "eip1967", "approvedImplementations", "expectedIsSealed"], "factory-trust.factory");
  check(isAddress(f.proxy) && isHash(f.proxyCodeKeccak256), "factory proxy address and code hash must be exact");
  requireKeys(f.eip1967, ["implementationSlot", "adminSlot", "beaconSlot", "expectedAdmin", "expectedBeacon"], "factory-trust.factory.eip1967");
  check(isWord(f.eip1967.implementationSlot) && isWord(f.eip1967.adminSlot) && isWord(f.eip1967.beaconSlot), "EIP-1967 slots must be full 32-byte words");
  check(isAddress(f.eip1967.expectedAdmin) && isAddress(f.eip1967.expectedBeacon), "expected admin/beacon must be full addresses");
  check(typeof f.expectedIsSealed === "boolean", "factory.expectedIsSealed must be true or false");
  check(Array.isArray(f.approvedImplementations) && f.approvedImplementations.length > 0, "factory.approvedImplementations must list at least one implementation");
  const seen = new Set();
  for (const [i, impl] of f.approvedImplementations.entries()) {
    const where = `factory.approvedImplementations[${i}]`;
    requireKeys(impl, ["address", "codeKeccak256", "installedAtBlock", "installTx", "sourceVerified", "limitation", "approval"], where);
    check(isAddress(impl.address) && isHash(impl.codeKeccak256) && isHash(impl.installTx) && Number.isSafeInteger(impl.installedAtBlock), `${where} must be exact`);
    check(typeof impl.sourceVerified === "boolean" && isNonEmpty(impl.limitation), `${where} must state sourceVerified and its limitation`);
    check(!seen.has(impl.address), `${where} is listed twice`);
    seen.add(impl.address);
    checkApproval(impl.approval, `${where}.approval`);
  }

  const o = trust.owner;
  requireKeys(o, ["address", "codeKeccak256", "safe"], "factory-trust.owner");
  check(isAddress(o.address) && isHash(o.codeKeccak256), "owner address and code hash must be exact");
  requireKeys(o.safe, ["singletonSlot", "singleton", "singletonCodeKeccak256", "version", "threshold", "owners", "modules", "guardSlot", "guard", "fallbackHandlerSlot", "fallbackHandler"], "factory-trust.owner.safe");
  const s = o.safe;
  check(isWord(s.singletonSlot) && isWord(s.guardSlot) && isWord(s.fallbackHandlerSlot), "Safe storage slots must be full words");
  check(isAddress(s.singleton) && isHash(s.singletonCodeKeccak256) && isAddress(s.guard) && isAddress(s.fallbackHandler), "Safe addresses and hashes must be exact");
  check(Number.isSafeInteger(s.threshold) && s.threshold >= 1, "Safe threshold must be a positive integer");
  check(Array.isArray(s.owners) && s.owners.length >= s.threshold && s.owners.every(isAddress) && new Set(s.owners).size === s.owners.length, "Safe owners must be unique full addresses, at least threshold of them");
  check(Array.isArray(s.modules) && s.modules.every(isAddress), "Safe modules must be a list of full addresses");

  const p = trust.processors;
  requireKeys(p, ["beacon", "proxy", "isCPU"], "factory-trust.processors");
  checkBeacon(p.beacon, "factory-trust.processors.beacon");
  requireKeys(p.proxy, ["implementationSlotValue", "adminSlotValue", "allowedCode"], "factory-trust.processors.proxy");
  check(isAddress(p.proxy.implementationSlotValue) && isAddress(p.proxy.adminSlotValue), "processor proxy slot values must be full addresses");
  checkCodeEntries(p.proxy.allowedCode, "factory-trust.processors.proxy.allowedCode");
  check(p.isCPU === true, "processors.isCPU must be true");

  requireKeys(trust.companions, ["role", "beacons"], "factory-trust.companions");
  check(Array.isArray(trust.companions.beacons), "companions.beacons must be a list");
  for (const [i, beacon] of trust.companions.beacons.entries()) {
    checkBeacon(beacon, `factory-trust.companions.beacons[${i}]`, ["proxyCode"]);
    checkCodeEntries(beacon.proxyCode, `factory-trust.companions.beacons[${i}].proxyCode`);
    check(beacon.address !== p.beacon.address, "a companion beacon cannot also be the processor beacon");
  }
  const processorCode = new Set(p.proxy.allowedCode.map((entry) => entry.codeKeccak256));
  for (const beacon of trust.companions.beacons) for (const entry of beacon.proxyCode) check(!processorCode.has(entry.codeKeccak256), "a companion proxy code hash cannot also be an allowed processor code hash");

  requireKeys(trust.processorBaseline, ["file", "digest", "supersedes", "approval"], "factory-trust.processorBaseline");
  checkSupersedes(trust.processorBaseline.supersedes, "factory-trust.processorBaseline.supersedes");
  check(trust.processorBaseline.file === PROCESSOR_BASELINE_FILE && isHash(trust.processorBaseline.digest), "processorBaseline must name config/processor-baseline.json and its exact digest");
  checkApproval(trust.processorBaseline.approval, "factory-trust.processorBaseline.approval");
  return trust;
}

/** Validates processor-baseline.json against an already validated factory trust. */
export function validateProcessorBaseline(baseline, trust) {
  requireKeys(baseline, ["schema", "chainId", "factory", "evidence", "approvedCount", "pendingIndices", "processors", "integrity"], "processor-baseline");
  check(baseline.schema === PROCESSOR_BASELINE_SCHEMA, `processor-baseline.schema must be ${PROCESSOR_BASELINE_SCHEMA}`);
  check(baseline.chainId === trust.chainId, "processor-baseline.chainId does not match factory-trust");
  check(baseline.factory === trust.factory.proxy, "processor-baseline.factory does not match factory-trust");
  const e = baseline.evidence;
  requireKeys(e, ["block", "blockHash", "blockTime", "observedCpuCountAtEvidenceBlock", "factoryNonceAtEvidenceBlock", "operators", "census"], "processor-baseline.evidence");
  check(Number.isSafeInteger(e.block) && isHash(e.blockHash) && isIsoDate(e.blockTime), "processor-baseline.evidence block, blockHash and blockTime must be exact");
  check(Number.isSafeInteger(e.observedCpuCountAtEvidenceBlock) && Number.isSafeInteger(e.factoryNonceAtEvidenceBlock), "processor-baseline.evidence counts must be integers");
  check(Array.isArray(e.operators) && e.operators.length >= 2, "processor-baseline.evidence.operators must name both operators");
  check(Number.isSafeInteger(baseline.approvedCount) && baseline.approvedCount > 0, "processor-baseline.approvedCount must be a positive integer");
  check(Array.isArray(baseline.processors) && baseline.processors.length === baseline.approvedCount, "processor-baseline.processors must contain exactly approvedCount entries");
  const allowed = new Map(trust.processors.proxy.allowedCode.map((entry) => [entry.codeKeccak256, entry]));
  const seen = new Set();
  baseline.processors.forEach((entry, i) => {
    requireKeys(entry, ["index", "address", "codeKeccak256"], `processor-baseline.processors[${i}]`);
    check(entry.index === i, `processor-baseline.processors[${i}] has index ${entry.index}; entries must be 0..approvedCount-1 in order`);
    check(isAddress(entry.address), `processor-baseline.processors[${i}].address must be a full lowercase address`);
    check(!seen.has(entry.address), `processor-baseline lists ${entry.address} more than once`);
    seen.add(entry.address);
    check(allowed.has(entry.codeKeccak256), `processor-baseline.processors[${i}].codeKeccak256 is not an allowed processor code hash`);
  });
  check(Array.isArray(baseline.pendingIndices) && baseline.pendingIndices.every(Number.isSafeInteger), "processor-baseline.pendingIndices must be a list of integers");
  baseline.pendingIndices.forEach((index, k) => check(index === baseline.approvedCount + k, "processor-baseline.pendingIndices must continue directly after the approved entries"));
  check(e.observedCpuCountAtEvidenceBlock === baseline.approvedCount + baseline.pendingIndices.length, "observedCpuCountAtEvidenceBlock must equal approvedCount plus the pending indices");
  requireKeys(baseline.integrity, ["algorithm", "digest", "supersedes"], "processor-baseline.integrity");
  checkSupersedes(baseline.integrity.supersedes, "processor-baseline.integrity.supersedes");
  const digest = baselineDigest(baseline);
  if (baseline.integrity.digest !== digest) throw configError("baseline-digest-mismatch", "processor-baseline.json does not match its recorded digest (the file was changed or corrupted)", { recorded: baseline.integrity.digest, computed: digest });
  if (trust.processorBaseline.digest !== digest) throw configError("baseline-digest-unapproved", "processor-baseline.json digest differs from the digest approved in factory-trust.json", { approved: trust.processorBaseline.digest, computed: digest });
  return baseline;
}

/** Validates both files together; returns a frozen policy. */
export function buildTrustPolicy({ factoryTrust, processorBaseline }) {
  const trust = validateFactoryTrust(factoryTrust);
  const baseline = validateProcessorBaseline(processorBaseline, trust);
  return Object.freeze({ trust, baseline, digest: baseline.integrity.digest });
}

/** Reads and validates the two committed files. Missing or invalid files are a hard stop. */
export function loadTrustPolicy(root = DEFAULT_ROOT) {
  const readJson = (relative) => {
    let text;
    try {
      text = readFileSync(path.join(root, relative), "utf8");
    } catch {
      throw configError("trust-config-missing", `${relative} could not be read; discovery cannot run without it`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw configError("trust-config-invalid", `${relative} is not valid JSON`);
    }
  };
  return buildTrustPolicy({ factoryTrust: readJson(FACTORY_TRUST_FILE), processorBaseline: readJson(PROCESSOR_BASELINE_FILE) });
}

/**
 * For the read-only review commands only: reads the committed files and
 * validates their structure and digests WITHOUT requiring the human approvals,
 * so a reviewer can compare the chain with an unapproved policy. The result is
 * not a runtime policy (runtime discovery always uses loadTrustPolicy), and it
 * reports which approvals are still missing.
 */
export function loadTrustForReview(root = DEFAULT_ROOT) {
  const readJson = (relative) => {
    let text;
    try {
      text = readFileSync(path.join(root, relative), "utf8");
    } catch {
      throw configError("trust-config-missing", `${relative} could not be read`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw configError("trust-config-invalid", `${relative} is not valid JSON`);
    }
  };
  const factoryTrust = readJson(FACTORY_TRUST_FILE);
  const processorBaseline = readJson(PROCESSOR_BASELINE_FILE);
  const missing = [];
  const probe = structuredClone(factoryTrust);
  const placeholder = (approval, where) => {
    const filled = approval && typeof approval === "object" && isNonEmpty(approval.approvedBy) && isIsoDate(approval.approvedAt);
    if (!filled) missing.push(where);
    return filled ? approval : { approvedBy: "structure-check-only", approvedAt: "1970-01-01", note: null };
  };
  if (Array.isArray(probe?.factory?.approvedImplementations)) {
    probe.factory.approvedImplementations.forEach((impl, i) => {
      if (impl && typeof impl === "object") impl.approval = placeholder(impl.approval, `factory.approvedImplementations[${i}] (${impl.address})`);
    });
  }
  if (probe?.processorBaseline && typeof probe.processorBaseline === "object") probe.processorBaseline.approval = placeholder(probe.processorBaseline.approval, "processorBaseline");
  validateFactoryTrust(probe);
  validateProcessorBaseline(processorBaseline, probe);
  return Object.freeze({ trust: factoryTrust, baseline: processorBaseline, digest: processorBaseline.integrity.digest, missingApprovals: missing, runtimeReady: missing.length === 0 });
}

// ---------------------------------------------------------------- chain reads

const sel = (signature) => keccakUtf8(signature).slice(0, 10);
const SELECTOR = Object.freeze({
  cpuCount: sel("cpuCount()"),
  cpuAt: sel("cpuAt(uint256)"),
  isCPU: sel("isCPU(address)"),
  owner: sel("owner()"),
  isSealed: sel("isSealed()"),
  implementation: sel("implementation()"),
  getThreshold: sel("getThreshold()"),
  getOwners: sel("getOwners()"),
  getModulesPaginated: sel("getModulesPaginated(address,uint256)"),
});
export { SELECTOR as TRUST_SELECTORS };
const uintArg = (value) => BigInt(value).toString(16).padStart(64, "0");
const addressArg = (address) => address.slice(2).toLowerCase().padStart(64, "0");
const ethCall = (to, data, block, context) => ({ method: "eth_call", params: [{ to, data }, block], context });
const getCode = (address, block, context) => ({ method: "eth_getCode", params: [address, block], context });
const getStorage = (address, slot, block, context) => ({ method: "eth_getStorageAt", params: [address, slot, block], context });

function valueOf(outcome, request) {
  if (outcome?.ok && typeof outcome.value === "string") return outcome.value;
  if (outcome?.revert) throw unverified("trust-read-reverted", `${request.context}: the call reverted`, { context: request.context });
  throw unverified("trust-read-unverified", `${request.context}: no agreed answer from two independent operators (${String(outcome?.err ?? "no result").slice(0, 200)})`, { context: request.context });
}
const wordToAddress = (word, context) => {
  if (typeof word !== "string" || !/^0x[0-9a-f]{64}$/i.test(word) || !/^0x0{24}/i.test(word)) throw unverified("trust-read-malformed", `${context}: not an address word`, { context });
  return `0x${word.slice(-40).toLowerCase()}`;
};
const wordToUint = (word, context) => {
  if (typeof word !== "string" || !/^0x[0-9a-f]{1,64}$/i.test(word)) throw unverified("trust-read-malformed", `${context}: not a uint word`, { context });
  return BigInt(word);
};
const wordToBool = (word, context) => {
  const value = wordToUint(word, context);
  if (value !== 0n && value !== 1n) throw unverified("trust-read-malformed", `${context}: not a boolean`, { context });
  return value === 1n;
};
function decodeAddressArray(hex, context) {
  try {
    const words = hex.slice(2).match(/.{64}/g);
    const offset = Number(BigInt(`0x${words[0]}`)) / 32;
    const length = Number(BigInt(`0x${words[offset]}`));
    return Array.from({ length }, (_, i) => `0x${words[offset + 1 + i].slice(24).toLowerCase()}`);
  } catch {
    throw unverified("trust-read-malformed", `${context}: not an address array`, { context });
  }
}
const nonEmptyCode = (code, context) => {
  if (typeof code !== "string" || !/^0x[0-9a-f]*$/i.test(code) || /^0x0*$/i.test(code)) throw violation("contract-missing", `${context}: no runtime code`, { context });
  return code;
};

/** Reads requests through `read` and returns their raw values, failing UNVERIFIED on any unagreed read. */
async function readAll(read, requests) {
  const outcomes = await read(requests);
  if (!Array.isArray(outcomes) || outcomes.length !== requests.length) throw unverified("trust-read-unverified", "the RPC reader returned the wrong number of results");
  return outcomes.map((outcome, i) => valueOf(outcome, requests[i]));
}

function expectEqual(actual, expected, code, message, details = {}) {
  if (actual !== expected) throw violation(code, `${message}: expected ${expected}, found ${actual}`, { ...details, expected, actual });
}

// ---------------------------------------------------------------- factory verification

/**
 * Verifies the factory, its implementation, its owner Safe and the processor
 * and companion beacons at `block`. Returns the verified identity.
 */
export async function verifyFactory({ read, block, policy }) {
  const { trust } = policy;
  const f = trust.factory;
  const [proxyCode, implWord, adminWord, beaconWord, ownerWord, sealedWord] = await readAll(read, [
    getCode(f.proxy, block, "factory code"),
    getStorage(f.proxy, f.eip1967.implementationSlot, block, "factory implementation slot"),
    getStorage(f.proxy, f.eip1967.adminSlot, block, "factory admin slot"),
    getStorage(f.proxy, f.eip1967.beaconSlot, block, "factory beacon slot"),
    ethCall(f.proxy, SELECTOR.owner, block, "factory owner()"),
    ethCall(f.proxy, SELECTOR.isSealed, block, "factory isSealed()"),
  ]);
  expectEqual(codeKeccak(nonEmptyCode(proxyCode, "factory proxy")), f.proxyCodeKeccak256, "factory-proxy-code", "Factory proxy runtime code changed");
  expectEqual(wordToAddress(adminWord, "factory admin slot"), f.eip1967.expectedAdmin, "factory-proxy-slots", "Factory EIP-1967 admin slot changed");
  expectEqual(wordToAddress(beaconWord, "factory beacon slot"), f.eip1967.expectedBeacon, "factory-proxy-slots", "Factory EIP-1967 beacon slot changed");
  const implementation = wordToAddress(implWord, "factory implementation slot");
  const approved = f.approvedImplementations.find((entry) => entry.address === implementation);
  if (!approved) throw violation("implementation-not-approved", `Factory implementation ${implementation} is not in the approved list; discovery stops until a person reviews it (npm run factory:review)`, { implementation, approved: f.approvedImplementations.map((entry) => entry.address) });
  const sealed = wordToBool(sealedWord, "factory isSealed()");
  if (sealed !== f.expectedIsSealed) throw violation("sealed-state-changed", `Factory isSealed() is ${sealed}; the reviewed policy expects ${f.expectedIsSealed}. Discovery stops pending review.`, { expected: f.expectedIsSealed, actual: sealed });
  const owner = wordToAddress(ownerWord, "factory owner()");
  expectEqual(owner, trust.owner.address, "owner-changed", "Factory owner changed");

  const s = trust.owner.safe;
  const p = trust.processors.beacon;
  const companions = trust.companions.beacons;
  const second = [
    getCode(implementation, block, "factory implementation code"),
    getCode(owner, block, "owner Safe proxy code"),
    getStorage(owner, s.singletonSlot, block, "owner Safe singleton slot"),
    ethCall(owner, SELECTOR.getThreshold, block, "owner Safe getThreshold()"),
    ethCall(owner, SELECTOR.getOwners, block, "owner Safe getOwners()"),
    ethCall(owner, `${SELECTOR.getModulesPaginated}${SENTINEL_WORD.slice(2)}${uintArg(50)}`, block, "owner Safe getModulesPaginated()"),
    getStorage(owner, s.guardSlot, block, "owner Safe guard slot"),
    getStorage(owner, s.fallbackHandlerSlot, block, "owner Safe fallback handler slot"),
    getCode(s.singleton, block, "Safe singleton code"),
    ...[p, ...companions].flatMap((beacon) => [
      getCode(beacon.address, block, `beacon ${beacon.address} code`),
      ethCall(beacon.address, SELECTOR.owner, block, `beacon ${beacon.address} owner()`),
      ethCall(beacon.address, SELECTOR.implementation, block, `beacon ${beacon.address} implementation()`),
      getCode(beacon.implementation, block, `beacon implementation ${beacon.implementation} code`),
    ]),
  ];
  const values = await readAll(read, second);
  const [implCode, safeCode, singletonWord, thresholdWord, ownersHex, modulesHex, guardWord, fallbackWord, singletonCode] = values;
  expectEqual(codeKeccak(nonEmptyCode(implCode, "factory implementation")), approved.codeKeccak256, "implementation-code-changed", `Runtime code at approved implementation ${implementation} does not match the reviewed hash`);
  expectEqual(codeKeccak(nonEmptyCode(safeCode, "owner Safe proxy")), trust.owner.codeKeccak256, "safe-changed", "Owner Safe proxy code changed");
  expectEqual(wordToAddress(singletonWord, "Safe singleton slot"), s.singleton, "safe-changed", "Owner Safe singleton (implementation) changed");
  expectEqual(codeKeccak(nonEmptyCode(singletonCode, "Safe singleton")), s.singletonCodeKeccak256, "safe-changed", "Safe singleton runtime code changed");
  expectEqual(Number(wordToUint(thresholdWord, "Safe threshold")), s.threshold, "safe-changed", "Owner Safe threshold changed");
  const owners = decodeAddressArray(ownersHex, "Safe owners").sort();
  expectEqual(owners.join(","), [...s.owners].sort().join(","), "safe-changed", "Owner Safe signer set changed");
  const modules = decodeAddressArray(modulesHex, "Safe modules").sort();
  expectEqual(modules.join(","), [...s.modules].sort().join(","), "safe-changed", "Owner Safe enabled modules changed");
  expectEqual(wordToAddress(guardWord, "Safe guard slot"), s.guard, "safe-changed", "Owner Safe transaction guard changed");
  expectEqual(wordToAddress(fallbackWord, "Safe fallback handler slot"), s.fallbackHandler, "safe-changed", "Owner Safe fallback handler changed");

  [p, ...companions].forEach((beacon, i) => {
    const [code, ownerW, implW, implCodeW] = values.slice(9 + i * 4, 13 + i * 4);
    const role = i === 0 ? "processor beacon" : "companion beacon";
    const code0 = i === 0 ? "processor-beacon-changed" : "companion-beacon-changed";
    expectEqual(codeKeccak(nonEmptyCode(code, role)), beacon.codeKeccak256, code0, `${role} ${beacon.address} runtime code changed`);
    expectEqual(wordToAddress(ownerW, `${role} owner()`), beacon.owner, code0, `${role} ${beacon.address} owner changed`);
    expectEqual(wordToAddress(implW, `${role} implementation()`), beacon.implementation, code0, `${role} ${beacon.address} implementation changed`);
    expectEqual(codeKeccak(nonEmptyCode(implCodeW, `${role} implementation`)), beacon.implementationCodeKeccak256, code0, `${role} implementation ${beacon.implementation} runtime code changed`);
  });

  return { implementation, owner, sealed, implementationApproval: approved.approval, sourceVerified: approved.sourceVerified };
}

// ---------------------------------------------------------------- processor classification and checks

/** Classifies a contract from its beacon slot and runtime code hash: processor, companion or unknown. */
export function classifyContract(policy, { beacon, codeKeccak256 }) {
  const { trust } = policy;
  const processorCode = trust.processors.proxy.allowedCode.some((entry) => entry.codeKeccak256 === codeKeccak256);
  if (beacon === trust.processors.beacon.address && processorCode) return { kind: "processor" };
  const companion = trust.companions.beacons.find((entry) => entry.address === beacon || entry.proxyCode.some((code) => code.codeKeccak256 === codeKeccak256));
  if (companion) return { kind: "companion", beacon: companion.address };
  return { kind: "unknown" };
}

const processorRequests = (address, block, index, trust) => [
  ethCall(trust.factory.proxy, `${SELECTOR.isCPU}${addressArg(address)}`, block, `isCPU(${address}) [processor ${index}]`),
  getStorage(address, trust.factory.eip1967.beaconSlot, block, `processor ${index} beacon slot`),
  getStorage(address, trust.factory.eip1967.implementationSlot, block, `processor ${index} implementation slot`),
  getStorage(address, trust.factory.eip1967.adminSlot, block, `processor ${index} admin slot`),
  getCode(address, block, `processor ${index} code`),
];

/** Checks one enumerated processor against the policy (values from processorRequests). */
function checkProcessor(policy, index, address, [isCpuWord, beaconWord, implWord, adminWord, code], expected) {
  const { trust } = policy;
  if (expected && address !== expected.address) throw violation("processor-mismatch", `cpuAt(${index}) is ${address}; the approved baseline has ${expected.address} (changed or reordered)`, { index, expected: expected.address, actual: address });
  const beacon = wordToAddress(beaconWord, `processor ${index} beacon slot`);
  const codeHash = codeKeccak(nonEmptyCode(code, `processor ${index}`));
  const classification = classifyContract(policy, { beacon, codeKeccak256: codeHash });
  if (classification.kind === "companion") throw violation("companion-enumerated", `cpuAt(${index}) returned ${address}, which is a companion contract (beacon ${beacon}), not a processor`, { index, address, beacon, codeKeccak256: codeHash });
  if (beacon !== trust.processors.beacon.address) throw violation("processor-beacon", `Processor ${index} (${address}) uses unknown beacon ${beacon}`, { index, address, beacon });
  const allowed = trust.processors.proxy.allowedCode.find((entry) => entry.codeKeccak256 === codeHash);
  if (!allowed) throw violation("processor-code", `Processor ${index} (${address}) runtime code ${codeHash} is not an allowed processor proxy`, { index, address, codeKeccak256: codeHash });
  const body = executableKeccak(code);
  if (body !== allowed.executableKeccak256) throw violation("processor-code", `Processor ${index} (${address}) executable body ${body} does not match the reviewed fingerprint`, { index, address, executableKeccak256: body });
  if (expected && codeHash !== expected.codeKeccak256) throw violation("processor-code", `Processor ${index} (${address}) runtime code ${codeHash} differs from the approved baseline ${expected.codeKeccak256}`, { index, address });
  expectEqual(wordToAddress(implWord, `processor ${index} implementation slot`), trust.processors.proxy.implementationSlotValue, "processor-slots", `Processor ${index} implementation slot changed`, { index, address });
  expectEqual(wordToAddress(adminWord, `processor ${index} admin slot`), trust.processors.proxy.adminSlotValue, "processor-slots", `Processor ${index} admin slot changed`, { index, address });
  if (wordToBool(isCpuWord, `isCPU(${address})`) !== true) throw violation("processor-not-cpu", `Factory isCPU(${address}) is false for processor ${index}`, { index, address });
}

/**
 * Full mode: verifies the factory and the complete processor list against the
 * approved baseline. cpuCount must equal approvedCount exactly. Returns the
 * verified [{ index, address }] list that discovery must use.
 */
export async function verifyProcessorTable({ read, block, policy }) {
  const { trust, baseline } = policy;
  const [countWord] = await readAll(read, [ethCall(trust.factory.proxy, SELECTOR.cpuCount, block, "factory cpuCount()")]);
  const count = Number(wordToUint(countWord, "factory cpuCount()"));
  if (count < baseline.approvedCount) throw violation("processor-count", `cpuCount() is ${count}, fewer than the ${baseline.approvedCount} approved processors (an approved processor disappeared)`, { count, approvedCount: baseline.approvedCount });
  if (count > baseline.approvedCount) {
    const pending = Array.from({ length: Math.min(count - baseline.approvedCount, 50) }, (_, k) => baseline.approvedCount + k);
    let addresses = [];
    try {
      const values = await readAll(read, pending.map((index) => ethCall(trust.factory.proxy, `${SELECTOR.cpuAt}${uintArg(index)}`, block, `factory cpuAt(${index})`)));
      addresses = values.map((value, k) => ({ index: pending[k], address: wordToAddress(value, `cpuAt(${pending[k]})`) }));
    } catch {
      addresses = pending.map((index) => ({ index, address: null }));
    }
    throw violation("processor-unapproved", `cpuCount() is ${count} but only ${baseline.approvedCount} processors are approved. Indexes ${pending[0]}–${count - 1} await human review (npm run processors:review -- --from ${baseline.approvedCount}).`, { count, approvedCount: baseline.approvedCount, unapproved: addresses });
  }
  const addresses = (await readAll(read, baseline.processors.map((entry) => ethCall(trust.factory.proxy, `${SELECTOR.cpuAt}${uintArg(entry.index)}`, block, `factory cpuAt(${entry.index})`))))
    .map((value, index) => wordToAddress(value, `cpuAt(${index})`));
  // Compare the ordering before spending reads on per-processor details.
  const seen = new Map();
  addresses.forEach((address, index) => {
    if (seen.has(address)) throw violation("processor-duplicate", `cpuAt(${seen.get(address)}) and cpuAt(${index}) both return ${address}`, { address, indexes: [seen.get(address), index] });
    seen.set(address, index);
    if (address !== baseline.processors[index].address) throw violation("processor-mismatch", `cpuAt(${index}) is ${address}; the approved baseline has ${baseline.processors[index].address} (changed or reordered)`, { index, expected: baseline.processors[index].address, actual: address });
  });
  const details = await readAll(read, addresses.flatMap((address, index) => processorRequests(address, block, index, trust)));
  addresses.forEach((address, index) => checkProcessor(policy, index, address, details.slice(index * 5, index * 5 + 5), baseline.processors[index]));
  return addresses.map((address, index) => ({ index, address }));
}

/**
 * Scoped mode (Phase 5 scans that skip discovery): verifies the factory, that
 * no approved processor disappeared, and each target processor index exactly.
 */
export async function verifyTargetProcessors({ read, block, policy, indexes }) {
  const { trust, baseline } = policy;
  const unique = [...new Set(indexes)].sort((a, b) => a - b);
  for (const index of unique) {
    if (!Number.isSafeInteger(index) || index < 0 || index >= baseline.approvedCount) {
      throw violation("target-not-approved", `Processor ${index} is not in the approved baseline (0–${baseline.approvedCount - 1}); its sites cannot be processed until it is reviewed`, { index, approvedCount: baseline.approvedCount });
    }
  }
  const [countWord, ...addressWords] = await readAll(read, [
    ethCall(trust.factory.proxy, SELECTOR.cpuCount, block, "factory cpuCount()"),
    ...unique.map((index) => ethCall(trust.factory.proxy, `${SELECTOR.cpuAt}${uintArg(index)}`, block, `factory cpuAt(${index})`)),
  ]);
  const count = Number(wordToUint(countWord, "factory cpuCount()"));
  if (count < baseline.approvedCount) throw violation("processor-count", `cpuCount() is ${count}, fewer than the ${baseline.approvedCount} approved processors`, { count, approvedCount: baseline.approvedCount });
  const addresses = addressWords.map((value, k) => wordToAddress(value, `cpuAt(${unique[k]})`));
  // Compare with the baseline before spending reads on per-processor details.
  addresses.forEach((address, k) => {
    const expected = baseline.processors[unique[k]].address;
    if (address !== expected) throw violation("processor-mismatch", `cpuAt(${unique[k]}) is ${address}; the approved baseline has ${expected} (changed or reordered)`, { index: unique[k], expected, actual: address });
  });
  const details = await readAll(read, addresses.flatMap((address, k) => processorRequests(address, block, unique[k], trust)));
  addresses.forEach((address, k) => checkProcessor(policy, unique[k], address, details.slice(k * 5, k * 5 + 5), baseline.processors[unique[k]]));
  return unique.map((index, k) => ({ index, address: addresses[k] }));
}

/** Turns any error from the trust checks into a plain, serialisable trust failure. */
export function trustFailureOf(error) {
  if (isTrustError(error)) return error.toJSON();
  return { kind: "unverified", code: "trust-check-error", message: String(error?.message ?? error).slice(0, 300), details: {} };
}

/** The processor index encoded in an X Layer site name (<circuit>.2.<processor>.tape). */
export function processorIndexOf(address) {
  const match = /^\d+\.2\.(\d+)\.tape$/.exec(String(address));
  return match ? Number(match[1]) : null;
}

export const TRUST_ZERO_ADDRESS = ZERO;
