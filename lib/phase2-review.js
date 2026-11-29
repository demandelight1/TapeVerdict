import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { keccakHex } from "../TapeKit/kernel/src/index.js";
import { SEL } from "../TapeKit/kernel/src/selectors.js";
import { xlayerSettings } from "../config/settings.js";
import { classifySiteActivity, encodeAddressCall, encodeAddressUintCall, encodeStringAddressCall } from "./phase2-discovery.js";
import { classifyContract, codeKeccak, DEFAULT_ROOT, executableKeccak, keccakUtf8, TRUST_SELECTORS } from "./phase2-trust.js";

// Read-only helpers for the operator review commands (processors:review,
// factory:review). Every value is read from two independent operators
// separately and used only when both agree. Nothing here writes to the chain,
// the database or config/; reports go to .tapeverdict-data/reviews/.

export const REVIEW_NODES = Object.freeze({ okx: "https://rpc.xlayer.tech", drpc: "https://xlayer.drpc.org" });
export const REVIEW_DIR = ".tapeverdict-data/reviews";
const ZERO = "0x0000000000000000000000000000000000000000";
const TRANSIENT = /rate|limit|too many|timeout|timed out|busy|unavailable|capacity/i;

export const hexBlock = (value) => `0x${BigInt(value).toString(16)}`;
export const uintWord = (value) => BigInt(value).toString(16).padStart(64, "0");
export const addressOfWord = (value) => (typeof value === "string" && /^0x0{24}[0-9a-f]{40}$/i.test(value) ? `0x${value.slice(-40).toLowerCase()}` : null);
const canonical = (value) => JSON.stringify(value, (key, item) => (item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]]))
  : typeof item === "string" ? item.toLowerCase() : item));

/**
 * Two-operator reader. both(method, params) asks each operator separately
 * (with bounded retries for transient transport and rate-limit errors) and
 * returns { agree, value, revert, errors }. A disagreement is never retried
 * into agreement.
 */
export function createDualReader({ nodes = REVIEW_NODES, fetchImpl = fetch, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), timeoutMs = 25_000, attempts = 6 } = {}) {
  const stats = { requests: 0, retries: 0, disagreements: 0, unagreed: 0, agreedReverts: 0 };
  async function ask(operator, method, params) {
    let last = "no attempt";
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      stats.requests += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(nodes[operator], { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: controller.signal });
        if (response.status === 429 || response.status >= 500) throw Object.assign(new Error(`HTTP ${response.status}`), { transient: true });
        const body = await response.json();
        if (body.error) {
          const message = `${body.error.code}: ${body.error.message}`;
          if (TRANSIENT.test(message)) throw Object.assign(new Error(message), { transient: true });
          return { error: message.slice(0, 200) };
        }
        return { result: body.result };
      } catch (error) {
        last = String(error?.message ?? error).slice(0, 120);
        if (!(error?.transient || error?.name === "AbortError" || error?.cause)) return { error: last };
        stats.retries += 1;
        await sleep(800 * (attempt + 1));
      } finally {
        clearTimeout(timer);
      }
    }
    return { error: `transport failure after ${attempts} attempts (${last})` };
  }
  async function both(method, params) {
    const operators = Object.keys(nodes);
    const answers = await Promise.all(operators.map((operator) => ask(operator, method, params)));
    const results = answers.map((answer) => answer.result);
    const allAnswered = results.every((result) => result !== undefined);
    const agree = allAnswered && results.every((result) => canonical(result) === canonical(results[0]));
    if (allAnswered && !agree) stats.disagreements += 1;
    const revert = answers.every((answer) => answer.error && /revert/i.test(answer.error));
    if (revert) stats.agreedReverts += 1;
    else if (!agree) stats.unagreed += 1;
    return { agree, value: agree ? results[0] : null, revert, errors: Object.fromEntries(operators.map((operator, i) => [operator, answers[i].error ?? (agree ? null : allAnswered ? "disagreed" : null)])) };
  }
  async function must(method, params, what) {
    const answer = await both(method, params);
    if (!answer.agree) throw Object.assign(new Error(`${what}: the operators did not agree (${JSON.stringify(answer.errors)})`), { unagreed: true, answer });
    return answer.value;
  }
  return { both, must, stats, nodes };
}

/** A block both operators have, with an agreed hash. */
export async function pinReviewBlock(reader, { confirmations = 3 } = {}) {
  const heads = await Promise.all(Object.keys(reader.nodes).map(async (operator) => {
    const single = createDualReader({ nodes: { [operator]: reader.nodes[operator] } });
    return BigInt(await single.must("eth_blockNumber", [], `${operator} head`));
  }));
  const block = heads.reduce((a, b) => (a < b ? a : b)) - BigInt(confirmations);
  const header = await reader.must("eth_getBlockByNumber", [hexBlock(block), false], `block ${block}`);
  return { block, hex: hexBlock(block), hash: header.hash, time: new Date(Number(BigInt(header.timestamp)) * 1000).toISOString() };
}

// ---------------------------------------------------------------- contract facts

/** The CREATE address for `deployer` at `nonce` (RLP([deployer, nonce])). */
export function createAddress(deployer, nonce) {
  const n = BigInt(nonce);
  let nonceBytes;
  if (n === 0n) nonceBytes = [0x80];
  else {
    const raw = n.toString(16).padStart(n.toString(16).length + (n.toString(16).length % 2), "0").match(/../g).map((pair) => parseInt(pair, 16));
    nonceBytes = raw.length === 1 && raw[0] < 0x80 ? raw : [0x80 + raw.length, ...raw];
  }
  const addressBytes = deployer.slice(2).match(/../g).map((pair) => parseInt(pair, 16));
  const payload = [0x94, ...addressBytes, ...nonceBytes];
  return `0x${keccakHex(Uint8Array.from([0xc0 + payload.length, ...payload])).slice(-40)}`;
}

/** PUSH4 operands in runtime code: a heuristic view of the function dispatcher. */
export function pushedSelectors(code) {
  const bytes = String(code).slice(2).match(/../g)?.map((pair) => parseInt(pair, 16)) ?? [];
  const found = new Set();
  for (let i = 0; i < bytes.length; i += 1) {
    const op = bytes[i];
    if (op === 0x63 && i + 4 < bytes.length) found.add(`0x${bytes.slice(i + 1, i + 5).map((b) => b.toString(16).padStart(2, "0")).join("")}`);
    if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
  }
  return [...found].sort();
}

/** Code hash, executable fingerprint, beacon/implementation/admin slots and classification of one contract. */
export async function contractFacts(reader, address, block, review) {
  const slots = review.trust.factory.eip1967;
  const [code, beaconWord, implWord, adminWord] = await Promise.all([
    reader.must("eth_getCode", [address, block], `${address} code`),
    reader.must("eth_getStorageAt", [address, slots.beaconSlot, block], `${address} beacon slot`),
    reader.must("eth_getStorageAt", [address, slots.implementationSlot, block], `${address} implementation slot`),
    reader.must("eth_getStorageAt", [address, slots.adminSlot, block], `${address} admin slot`),
  ]);
  const hasCode = typeof code === "string" && !/^0x0*$/i.test(code);
  const facts = {
    address,
    codeBytes: hasCode ? (code.length - 2) / 2 : 0,
    codeKeccak256: hasCode ? codeKeccak(code) : null,
    executableKeccak256: hasCode ? executableKeccak(code) : null,
    beacon: addressOfWord(beaconWord),
    implementationSlot: addressOfWord(implWord),
    adminSlot: addressOfWord(adminWord),
  };
  facts.classification = hasCode ? classifyContract(review, { beacon: facts.beacon, codeKeccak256: facts.codeKeccak256 }) : { kind: "no-code" };
  return facts;
}

async function cpuCountAt(reader, factory, block) {
  const answer = await reader.both("eth_call", [{ to: factory, data: TRUST_SELECTORS.cpuCount }, hexBlock(block)]);
  if (answer.agree) return answer.value === "0x" ? 0 : Number(BigInt(answer.value));
  if (answer.revert) return 0;
  throw new Error(`cpuCount at block ${block}: the operators did not agree (${JSON.stringify(answer.errors)})`);
}

/** The first block at which `probe(block)` is true, searching back from `head` (galloping, then binary). */
export async function firstBlockWhere(probe, head, { floor = 0n } = {}) {
  let hi = BigInt(head);
  if (!(await probe(hi))) return null;
  let step = 1n;
  let lo = hi - step;
  while (lo > floor && (await probe(lo))) {
    hi = lo;
    step *= 2n;
    lo = hi - step < floor ? floor : hi - step;
  }
  if (lo <= floor && (await probe(floor))) return floor;
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n;
    if (await probe(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** Transactions in `block` that emitted logs from `emitter`, with sender, call selector and created contracts. */
export async function transactionsAt(reader, emitter, block) {
  const logs = await reader.must("eth_getLogs", [{ address: emitter, fromBlock: hexBlock(block), toBlock: hexBlock(block) }], `logs of ${emitter} at ${block}`);
  const hashes = [...new Set(logs.map((log) => log.transactionHash))];
  const list = [];
  for (const hash of hashes) {
    const [tx, receipt] = await Promise.all([
      reader.must("eth_getTransactionByHash", [hash], `transaction ${hash}`),
      reader.must("eth_getTransactionReceipt", [hash], `receipt ${hash}`),
    ]);
    list.push({
      hash,
      from: tx.from?.toLowerCase() ?? null,
      to: tx.to?.toLowerCase() ?? null,
      selector: tx.input?.slice(0, 10) ?? null,
      inputBytes: tx.input ? (tx.input.length - 2) / 2 : 0,
      valueWei: BigInt(tx.value ?? 0).toString(),
      status: receipt.status,
      logs: receipt.logs.map((log) => ({ address: log.address.toLowerCase(), topic0: log.topics[0] ?? null, topics: log.topics.slice(1) })),
    });
  }
  return list;
}

function decodeString(hex) {
  try {
    const length = Number(BigInt(`0x${hex.slice(66, 130)}`));
    return Buffer.from(hex.slice(130, 130 + length * 2), "hex").toString("utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- processors:review

/**
 * Read-only review of processors at indexes from..to (inclusive) at a pinned
 * block: identity, code, slots, deployment, companion, tokens and opened sites.
 */
export async function reviewProcessors({ reader, review, pin, from, to, maxTokens = 25, log = () => {} }) {
  const factory = review.trust.factory.proxy;
  const C = xlayerSettings.contracts;
  const block = pin.hex;
  const count = await cpuCountAt(reader, factory, pin.block);
  const last = Math.min(to ?? count - 1, count - 1);
  const currentNonce = Number(BigInt(await reader.must("eth_getTransactionCount", [factory, block], "factory nonce")));
  const processors = [];
  for (let index = from; index <= last; index += 1) {
    log(`Reviewing processor ${index}`);
    const address = addressOfWord(await reader.must("eth_call", [{ to: factory, data: `${TRUST_SELECTORS.cpuAt}${uintWord(index)}` }, block], `cpuAt(${index})`));
    const facts = await contractFacts(reader, address, block, review);
    const isCpu = BigInt(await reader.must("eth_call", [{ to: factory, data: `${TRUST_SELECTORS.isCPU}${address.slice(2).padStart(64, "0")}` }, block], `isCPU(${address})`)) === 1n;
    const baselineEntry = review.baseline.processors[index] ?? null;

    // Deployment: the first block at which cpuCount covers this index.
    const deployedAt = await firstBlockWhere(async (b) => (await cpuCountAt(reader, factory, b)) > index, pin.block);
    let deployment = null;
    if (deployedAt !== null) {
      const header = await reader.must("eth_getBlockByNumber", [hexBlock(deployedAt), false], `block ${deployedAt}`);
      const transactions = await transactionsAt(reader, factory, deployedAt);
      const before = await reader.both("eth_call", [{ to: factory, data: `${TRUST_SELECTORS.cpuAt}${uintWord(index)}` }, hexBlock(deployedAt - 1n)]);
      deployment = {
        block: deployedAt.toString(),
        blockHash: header.hash,
        blockTime: new Date(Number(BigInt(header.timestamp)) * 1000).toISOString(),
        cpuAtOneBlockEarlier: before.revert ? "reverted (index did not exist yet)" : before.agree ? addressOfWord(before.value) : `unagreed ${JSON.stringify(before.errors)}`,
        transactions: transactions.map(({ logs, ...tx }) => ({ ...tx, contractsLogging: [...new Set(logs.map((entry) => entry.address))] })),
      };
    }

    // Factory nonce: find which CREATE nonce produced this processor; the companion is created just before it.
    // (Local hashing only: CREATE addresses for every factory nonce so far.)
    let factoryNonce = null;
    for (let nonce = 1; nonce < currentNonce && factoryNonce === null; nonce += 1) if (createAddress(factory, nonce) === address) factoryNonce = nonce;
    const companionAddress = factoryNonce && factoryNonce > 1 ? createAddress(factory, factoryNonce - 1) : null;
    const companion = companionAddress ? { ...(await contractFacts(reader, companionAddress, block, review)), factoryNonce: factoryNonce - 1 } : null;
    if (companion) {
      const companionIsCpu = await reader.both("eth_call", [{ to: factory, data: `${TRUST_SELECTORS.isCPU}${companionAddress.slice(2).padStart(64, "0")}` }, block]);
      companion.isCPU = companionIsCpu.agree ? BigInt(companionIsCpu.value) === 1n : null;
    }

    // Name, tokens and opened sites (container, registered path count, activity reads).
    const nameAnswer = await reader.both("eth_call", [{ to: address, data: keccakUtf8("name()").slice(0, 10) }, block]);
    const nextIdAnswer = await reader.both("eth_call", [{ to: address, data: keccakUtf8("nextId()").slice(0, 10) }, block]);
    const nextId = nextIdAnswer.agree ? Number(BigInt(nextIdAnswer.value)) : null;
    const tokens = [];
    for (let token = 1; nextId !== null && token <= Math.min(nextId, maxTokens); token += 1) {
      const opened = BigInt(await reader.must("eth_call", [{ to: C.opener, data: encodeAddressUintCall(SEL.isOpened, address, token) }, block], `isOpened ${index}.${token}`)) === 1n;
      const owner = await reader.both("eth_call", [{ to: address, data: `${SEL.ownerOf}${uintWord(token)}` }, block]);
      const entry = { tokenId: token, siteName: `${token}.2.${index}.tape`, opened, owner: owner.agree ? addressOfWord(owner.value) : null };
      if (opened) {
        entry.container = addressOfWord(await reader.must("eth_call", [{ to: C.opener, data: encodeAddressUintCall(SEL.accountOf, address, token) }, block], `accountOf ${index}.${token}`));
        entry.registeredFileCount = Number(BigInt(await reader.must("eth_call", [{ to: C.siteRegistry, data: encodeAddressCall(SEL.pathCount, entry.container) }, block], `pathCount ${entry.container}`)));
        const [isLive, isContainerLive] = await Promise.all([
          reader.both("eth_call", [{ to: C.domainBinding, data: encodeStringAddressCall(SEL.isLive, entry.siteName, entry.container) }, block]),
          reader.both("eth_call", [{ to: C.domainBinding, data: encodeAddressCall(SEL.isContainerLive, entry.container) }, block]),
        ]);
        const asOutcome = (answer) => (answer.agree ? { ok: true, value: answer.value } : null);
        const activity = classifySiteActivity(asOutcome(isLive), asOutcome(isContainerLive));
        entry.activityCheck = { isLive: activity.isLive, isContainerLive: activity.isContainerLive, result: activity.active === null ? "unverified" : activity.active ? "live per domain binding" : "not live per domain binding" };
      }
      tokens.push(entry);
    }

    processors.push({
      index,
      address,
      status: index < review.baseline.approvedCount ? "approved (in baseline)" : review.baseline.pendingIndices.includes(index) ? "pending human review (listed in pendingIndices)" : "not in the baseline (unreviewed)",
      baselineEntry,
      isCPU: isCpu,
      ...facts,
      factoryNonce,
      deployment,
      companion,
      name: nameAnswer.agree ? decodeString(nameAnswer.value) : null,
      nextId,
      tokensShown: tokens.length,
      tokens,
      siteCandidates: tokens.filter((token) => token.opened).map((token) => ({ siteName: token.siteName, container: token.container, registeredFileCount: token.registeredFileCount, activityCheck: token.activityCheck.result })),
    });
  }
  return { cpuCount: count, factoryNonce: currentNonce, processors };
}

// ---------------------------------------------------------------- factory:review

/** Compares chain state with the trust configuration; collects differences instead of stopping. */
export async function reviewFactory({ reader, review, pin, history = true, log = () => {} }) {
  const { trust, baseline } = review;
  const f = trust.factory;
  const block = pin.hex;
  const differences = [];
  const compare = (field, expected, actual) => {
    if (canonical(expected) !== canonical(actual)) differences.push({ field, expected, actual });
  };
  const call = (to, data, what) => reader.must("eth_call", [{ to, data }, block], what);
  const storage = (address, slot, what) => reader.must("eth_getStorageAt", [address, slot, block], what);
  const code = (address, what) => reader.must("eth_getCode", [address, block], what);
  const decodeArray = (hex, offsetWord = 0) => {
    const words = hex.slice(2).match(/.{64}/g) ?? [];
    const offset = Number(BigInt(`0x${words[offsetWord]}`)) / 32;
    const length = Number(BigInt(`0x${words[offset]}`));
    return Array.from({ length }, (_, i) => `0x${words[offset + 1 + i].slice(24)}`);
  };

  log("Reading the factory proxy");
  const proxyCode = await code(f.proxy, "factory code");
  const implementation = addressOfWord(await storage(f.proxy, f.eip1967.implementationSlot, "factory implementation slot"));
  const admin = addressOfWord(await storage(f.proxy, f.eip1967.adminSlot, "factory admin slot"));
  const beacon = addressOfWord(await storage(f.proxy, f.eip1967.beaconSlot, "factory beacon slot"));
  const owner = addressOfWord(await call(f.proxy, TRUST_SELECTORS.owner, "owner()"));
  const sealed = BigInt(await call(f.proxy, TRUST_SELECTORS.isSealed, "isSealed()")) === 1n;
  const implCode = await code(implementation, "implementation code");
  compare("factory.proxyCodeKeccak256", f.proxyCodeKeccak256, codeKeccak(proxyCode));
  compare("factory.eip1967.expectedAdmin", f.eip1967.expectedAdmin, admin);
  compare("factory.eip1967.expectedBeacon", f.eip1967.expectedBeacon, beacon);
  compare("factory.expectedIsSealed", f.expectedIsSealed, sealed);
  compare("owner.address", trust.owner.address, owner);
  const approved = f.approvedImplementations.find((entry) => entry.address === implementation) ?? null;
  if (!approved) differences.push({ field: "factory.approvedImplementations", expected: f.approvedImplementations.map((entry) => entry.address), actual: implementation });
  else compare(`factory.approvedImplementations[${implementation}].codeKeccak256`, approved.codeKeccak256, codeKeccak(implCode));

  // When was the current implementation installed?
  let upgrade = null;
  if (history) {
    log("Locating the block where the current implementation was installed");
    const installedAt = await firstBlockWhere(async (b) => addressOfWord(await reader.must("eth_getStorageAt", [f.proxy, f.eip1967.implementationSlot, hexBlock(b)], `implementation slot at ${b}`)) === implementation, pin.block);
    if (installedAt !== null) {
      const transactions = await transactionsAt(reader, f.proxy, installedAt);
      const upgradedTopic = keccakUtf8("Upgraded(address)");
      const previous = installedAt > 0n ? addressOfWord(await reader.must("eth_getStorageAt", [f.proxy, f.eip1967.implementationSlot, hexBlock(installedAt - 1n)], "previous implementation")) : null;
      upgrade = {
        block: installedAt.toString(),
        previousImplementation: previous,
        transactions: transactions.filter((tx) => tx.logs.some((entry) => entry.address === f.proxy && entry.topic0 === upgradedTopic)).map(({ logs, ...tx }) => ({ ...tx, safeExecution: logs.some((entry) => entry.address === owner && entry.topic0 === keccakUtf8("ExecutionSuccess(bytes32,uint256)")) })),
        matchesApprovedRecord: approved ? approved.installedAtBlock === Number(installedAt) : null,
      };
    }
  }

  // Selector view: what the current implementation's dispatcher pushes, compared with the approved one.
  const selectorView = { method: "heuristic: PUSH4 operands in runtime code; not a decompilation" };
  const currentSelectors = pushedSelectors(implCode);
  const reference = f.approvedImplementations[0];
  if (reference && reference.address !== implementation) {
    const referenceSelectors = pushedSelectors(await code(reference.address, "approved implementation code"));
    selectorView.comparedWith = reference.address;
    selectorView.added = currentSelectors.filter((s) => !referenceSelectors.includes(s));
    selectorView.removed = referenceSelectors.filter((s) => !currentSelectors.includes(s));
  } else {
    selectorView.comparedWith = null;
    selectorView.note = "The current implementation is the approved one; no selector change.";
  }
  selectorView.discoveryInterface = Object.fromEntries(["cpuCount", "cpuAt", "isCPU", "owner", "isSealed"].map((name) => [name, currentSelectors.includes(TRUST_SELECTORS[name])]));
  selectorView.pushedSelectorCount = currentSelectors.length;

  // Owner Safe.
  log("Reading the owner Safe");
  const s = trust.owner.safe;
  const safe = {
    address: owner,
    codeKeccak256: codeKeccak(await code(owner, "Safe code")),
    singleton: addressOfWord(await storage(owner, s.singletonSlot, "Safe singleton slot")),
    threshold: Number(BigInt(await call(owner, TRUST_SELECTORS.getThreshold, "getThreshold()"))),
    owners: decodeArray(await call(owner, TRUST_SELECTORS.getOwners, "getOwners()")).sort(),
    modules: decodeArray(await call(owner, `${TRUST_SELECTORS.getModulesPaginated}${uintWord(1)}${uintWord(50)}`, "getModulesPaginated()")).sort(),
    guard: addressOfWord(await storage(owner, s.guardSlot, "Safe guard slot")),
    fallbackHandler: addressOfWord(await storage(owner, s.fallbackHandlerSlot, "Safe fallback handler slot")),
    nonce: Number(BigInt(await call(owner, keccakUtf8("nonce()").slice(0, 10), "Safe nonce()"))),
  };
  const versionAnswer = await reader.both("eth_call", [{ to: owner, data: keccakUtf8("VERSION()").slice(0, 10) }, block]);
  safe.version = versionAnswer.agree ? decodeString(versionAnswer.value) : null;
  safe.singletonCodeKeccak256 = safe.singleton ? codeKeccak(await code(safe.singleton, "Safe singleton code")) : null;
  compare("owner.codeKeccak256", trust.owner.codeKeccak256, safe.codeKeccak256);
  compare("owner.safe.singleton", s.singleton, safe.singleton);
  compare("owner.safe.singletonCodeKeccak256", s.singletonCodeKeccak256, safe.singletonCodeKeccak256);
  compare("owner.safe.version", s.version, safe.version);
  compare("owner.safe.threshold", s.threshold, safe.threshold);
  compare("owner.safe.owners", [...s.owners].sort(), safe.owners);
  compare("owner.safe.modules", [...s.modules].sort(), safe.modules);
  compare("owner.safe.guard", s.guard, safe.guard);
  compare("owner.safe.fallbackHandler", s.fallbackHandler, safe.fallbackHandler);

  // Beacons.
  log("Reading the processor and companion beacons");
  const beacons = [];
  for (const [role, entry] of [["processor", trust.processors.beacon], ...trust.companions.beacons.map((b) => ["companion", b])]) {
    const observed = {
      role,
      address: entry.address,
      codeKeccak256: codeKeccak(await code(entry.address, `${role} beacon code`)),
      owner: addressOfWord(await call(entry.address, TRUST_SELECTORS.owner, `${role} beacon owner()`)),
      implementation: addressOfWord(await call(entry.address, TRUST_SELECTORS.implementation, `${role} beacon implementation()`)),
    };
    observed.implementationCodeKeccak256 = codeKeccak(await code(observed.implementation, `${role} beacon implementation code`));
    for (const key of ["codeKeccak256", "owner", "implementation", "implementationCodeKeccak256"]) compare(`${role} beacon ${entry.address}.${key}`, entry[key], observed[key]);
    beacons.push(observed);
  }

  // Enumeration behaviour.
  log("Checking enumeration behaviour");
  const cpuCount = Number(BigInt(await call(f.proxy, TRUST_SELECTORS.cpuCount, "cpuCount()")));
  const cpuAt = async (index) => reader.both("eth_call", [{ to: f.proxy, data: `${TRUST_SELECTORS.cpuAt}${uintWord(index)}` }, block]);
  const first = await cpuAt(0);
  const lastEntry = cpuCount > 0 ? await cpuAt(cpuCount - 1) : null;
  const beyond = await cpuAt(cpuCount);
  const firstAddress = first.agree ? addressOfWord(first.value) : null;
  const isCpuFirst = firstAddress ? BigInt(await call(f.proxy, `${TRUST_SELECTORS.isCPU}${firstAddress.slice(2).padStart(64, "0")}`, "isCPU(cpuAt(0))")) === 1n : null;
  const enumeration = {
    cpuCount,
    approvedCount: baseline.approvedCount,
    pendingIndices: baseline.pendingIndices,
    newSinceBaseline: Math.max(0, cpuCount - baseline.approvedCount),
    cpuAtFirst: firstAddress,
    cpuAtFirstMatchesBaseline: firstAddress === baseline.processors[0]?.address,
    cpuAtLast: lastEntry?.agree ? addressOfWord(lastEntry.value) : null,
    cpuAtBeyondEndReverts: beyond.revert,
    isCPUOfFirst: isCpuFirst,
  };

  // Contracts the factory created after the baseline evidence block, classified.
  log("Classifying contracts created by the factory since the baseline evidence");
  const nonceNow = Number(BigInt(await reader.must("eth_getTransactionCount", [f.proxy, block], "factory nonce")));
  const created = [];
  for (let nonce = baseline.evidence.factoryNonceAtEvidenceBlock; nonce < nonceNow; nonce += 1) {
    const address = createAddress(f.proxy, nonce);
    created.push({ nonce, ...(await contractFacts(reader, address, block, review)) });
  }
  const knownBeacons = new Set([trust.processors.beacon.address, ...trust.companions.beacons.map((entry) => entry.address)]);
  const newBeacons = [...new Set(created.map((entry) => entry.beacon).filter((value) => value && value !== ZERO && !knownBeacons.has(value)))];
  const unknownTypes = created.filter((entry) => entry.classification.kind === "unknown").map((entry) => ({ nonce: entry.nonce, address: entry.address, beacon: entry.beacon, codeKeccak256: entry.codeKeccak256 }));

  return {
    factory: { proxy: f.proxy, proxyCodeKeccak256: codeKeccak(proxyCode), implementation, implementationCodeKeccak256: codeKeccak(implCode), implementationExecutableKeccak256: executableKeccak(implCode), implementationApproved: Boolean(approved), approvalRecorded: Boolean(approved?.approval?.approvedBy && approved?.approval?.approvedAt), admin, beacon, owner, isSealed: sealed },
    upgrade,
    safe,
    beacons,
    selectors: selectorView,
    enumeration,
    createdSinceEvidence: { fromNonce: baseline.evidence.factoryNonceAtEvidenceBlock, toNonceExclusive: nonceNow, count: created.length, byKind: created.reduce((acc, entry) => ({ ...acc, [entry.classification.kind]: (acc[entry.classification.kind] ?? 0) + 1 }), {}), newBeacons, unknownTypes, contracts: created },
    differences,
  };
}

// ---------------------------------------------------------------- output

/** Writes a JSON report under .tapeverdict-data/reviews/. Refuses any path inside config/. */
export function writeReviewFile(name, data, root = DEFAULT_ROOT) {
  const dir = path.resolve(root, REVIEW_DIR);
  const target = path.resolve(dir, name);
  const configDir = path.resolve(root, "config");
  if (target.startsWith(configDir + path.sep) || !target.startsWith(dir + path.sep)) throw new Error(`Refusing to write a review file outside ${REVIEW_DIR}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(target, `${JSON.stringify(data, (key, value) => (typeof value === "bigint" ? value.toString() : value), 2)}\n`, { flag: "wx" });
  return target;
}

export const reviewStamp = (date = new Date()) => date.toISOString().replace(/[:.]/g, "-");
