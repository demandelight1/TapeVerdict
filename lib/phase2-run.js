// Phase 2 discovery, extracted unchanged from scripts/phase2-discover.js so
// Phase 5 can call it. Dependencies are injected; nothing here creates a Scan,
// installs signal handlers, acquires the scan lock or exits the process.

import { createKernel, createRpc, keccakHex } from "../TapeKit/kernel/src/index.js";
import { xlayerSettings } from "../config/settings.js";
import {
  chunked,
  classifySiteActivity,
  encodeAddressCall,
  decodeAddress,
  decodeBool,
  decodeUint,
  encodeAddressUintCall,
  encodeStringAddressCall,
  encodeUintCall,
  fileSetContainer,
} from "./phase2-discovery.js";
import { IMPL_SLOT, rpcOptionsFor, XLAYER_MAINNET } from "../TapeKit/kernel/src/config.js";
import { EVENT_SIG, SEL, TOPIC } from "../TapeKit/kernel/src/selectors.js";
import {
  classifyRpcFailure,
  createConnectivityProbe,
  endpointSnapshot,
  FailureLedger,
  FAILURE,
  MAX_TOTAL_RECOVERY_WAIT_MS,
  OfflineGuard,
  RECOVERY_DELAYS_MS,
  SAMPLE_LIMIT,
} from "./phase2-recovery.js";
import { sanitizeText } from "./phase5-errors.js";
import {
  APPROVED_TRUST_SOURCES,
  assertApprovedTrustSources,
  buildTrustPolicy,
  isTrustError,
  loadTrustPolicy,
  processorIndexOf,
  TrustError,
  trustFailureOf,
  verifyFactory,
  verifyProcessorTable,
  verifyTargetProcessors,
} from "./phase2-trust.js";

const RPC_CALL_GROUP_SIZE = 40;
const RPC_GROUP_DELAY_MS = 150;
const RPC_GROUP_RETRY_COUNT = 2;
const RPC_GROUP_RETRY_DELAY_MS = 750;
const MAX_EVENT_WINDOWS = 2_000;
// Method 1 (FileSet event logs) resolves processors through TapeKit's own
// cpuAt table. It stays disabled until it cross-checks every resolved
// processor against the approved baseline (lib/phase2-trust.js).
const METHOD_1_ENABLED = false;
const MAX_CPU_COUNT = 10_000;
const MAX_ID_PER_CPU = 1_000_000n;
const MAX_CIRCUIT_CANDIDATES = 2_000_000n;
const CHAIN = xlayerSettings.chainId;
const FILE_SET_TOPIC = keccakHex(EVENT_SIG.FileSet);
const NEXT_ID_SELECTOR = keccakHex("nextId()").slice(0, 10);
const IMPLEMENTATION_SLOT = IMPL_SLOT;
const KNOWN_SITES = new Map([
  ["1.2.344.tape", "0xc17315daccfd657a249c2bc8ba6576bafd06940e"],
  ["1.2.387.tape", "0x1b07ea43d65ff914d33106325c4aa4cb704ca7d4"],
]);

// Failure and warning counts are exact; their samples are bounded separately
// (SAMPLE_LIMIT each), so warnings can no longer crowd out failure samples.
// The run's FailureLedger (complete) and OfflineGuard travel with it.
class ScanIssues {
  failures = 0;
  warnings = 0;
  failureSamples = [];
  warningSamples = [];

  constructor(log = () => {}, { sleep: sleepFn = sleep, now = Date.now } = {}) {
    this.log = log;
    this.sleep = sleepFn;
    this.now = now;
    this.ledger = new FailureLedger({ now });
    this.offline = null;
  }

  add(kind, context, reason) {
    const failure = kind === "failure";
    if (failure) this.failures += 1;
    else this.warnings += 1;
    const target = failure ? this.failureSamples : this.warningSamples;
    if (target.length < SAMPLE_LIMIT) {
      target.push({ kind, context: sanitizeText(context, 160), reason: sanitizeText(reason, 300) });
    }
  }

  get samples() {
    return [...this.failureSamples, ...this.warningSamples];
  }

  toJson(metadata, diagnostics = null) {
    if (!this.failures && !this.warnings && !diagnostics?.failedChecks) return null;
    return {
      ...metadata,
      failureCount: this.failures,
      warningCount: this.warnings,
      samples: this.samples,
      failureSamples: this.failureSamples,
      warningSamples: this.warningSamples,
      ...(diagnostics ? { diagnostics } : {}),
    };
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shortError = (error) => String(error?.message || error).slice(0, 300);
const toHex = (value) => `0x${BigInt(value).toString(16)}`;
const hasCode = (outcome) => outcome?.ok && /^0x[0-9a-f]+$/i.test(outcome.value) && !/^0x0*$/i.test(outcome.value);
const request = (method, params, context) => ({ method, params, context });
const ethCall = (to, data, block, context) =>
  request("eth_call", [{ to, data }, block], context);

function implementationFromStorage(outcome, label) {
  if (!outcome?.ok || !/^0x0{24}[0-9a-f]{40}$/i.test(outcome.value)) {
    throw new Error(`${label} implementation slot could not be read`);
  }
  return `0x${outcome.value.slice(-40).toLowerCase()}`;
}

// Checks that failed for lack of agreeing answers, recorded when the client was
// offline and the offline budget was already spent.
const OFFLINE_CLASSIFICATION = Object.freeze({ category: FAILURE.OFFLINE, retryable: true, message: "Client offline: no operator was reachable", endpointErrors: [] });
const OFFLINE_RECHECK_MS = 60_000;

/**
 * Runs read requests in groups through rpc.many (TapeKit's two-operator
 * agreement), with the existing in-group retries and subdivision. Checks that
 * still fail are recorded in the run's failure ledger (complete, unbounded by
 * the error samples). Callers keep reporting failed outcomes as before; this
 * function no longer adds a second failure per check.
 *
 * Then, per stage, it re-asks only the unresolved retryable checks in two
 * bounded recovery passes (RECOVERY_DELAYS_MS), with the exact same method,
 * arguments and pinned block, through the same rpc.many. A conflict (valid
 * answers that disagree) is never retried into acceptance: the conflicting read
 * is isolated and stays unresolved.
 */
async function runRequests(rpc, requests, issues, label) {
  const ledger = issues.ledger;
  ledger.totals.checks += requests.length;
  const outcomes = new Array(requests.length);
  let completed = 0;
  let nextProgress = 500;
  let recoveryPass = 0;

  // Runs [{ item, index }]; fills outcomes for successes and returns failures
  // [{ item, index, attempts, classification }].
  // offlineState is shared by one top-level group and its subdivisions, so the
  // client is probed at most once per group, at the first lack of agreement.
  async function runGroup(group, offlineState = { checked: false, offline: false }) {
    let pending = group.map((entry) => ({ ...entry, attempts: entry.attempts ?? 0, classification: null }));
    const failures = [];
    for (let attempt = 0; attempt <= RPC_GROUP_RETRY_COUNT && pending.length; attempt += 1) {
      for (const entry of pending) entry.attempts += 1;
      try {
        const results = await rpc.many(pending.map(({ item }) => item));
        if (results.length !== pending.length) {
          throw new Error(`RPC returned ${results.length} results for ${pending.length} requests`);
        }
        const retry = [];
        results.forEach((outcome, resultIndex) => {
          const entry = pending[resultIndex];
          if (!outcome || outcome.err) {
            retry.push({ ...entry, classification: { category: FAILURE.SHORT, retryable: true, message: shortError(outcome?.err || "RPC returned no outcome"), endpointErrors: [] } });
          } else {
            outcomes[entry.index] = outcome;
            if (recoveryPass) ledger.resolve(entry.item, recoveryPass, entry.attempts);
          }
        });
        pending = retry;
      } catch (error) {
        const classification = classifyRpcFailure(error);
        if (classification.category === FAILURE.CONFLICT) {
          // Valid answers disagreed. Isolate that read and never retry it into
          // acceptance; the other reads in the group were not shown to disagree.
          const position = pending.findIndex(({ item }) => item === classification.conflictRequest);
          if (position >= 0) {
            const [entry] = pending.splice(position, 1);
            failures.push({ ...entry, classification });
            attempt -= 1; // the remaining reads get their normal attempts
            continue;
          }
          for (const entry of pending) failures.push({ ...entry, classification });
          pending = [];
          break;
        }
        pending = pending.map((entry) => ({ ...entry, classification }));
        // Not enough agreeing answers: before retrying or subdividing, check
        // whether the client itself is offline (every operator unreachable at
        // transport level). If so, wait within the bounded budget and retry
        // these exact reads once connectivity returns; if it does not, stop
        // spending reads and record them as client-offline.
        if (classification.category === FAILURE.SHORT && issues.offline && !offlineState.checked) {
          offlineState.checked = true;
          const state = await issues.offline.ensureOnline(`${label}: ${pending.length} check(s) without agreeing answers`);
          if (state.wasOffline && state.online) {
            attempt -= 1;
            continue;
          }
          if (state.wasOffline) {
            offlineState.offline = true;
            for (const entry of pending) failures.push({ ...entry, classification: { ...OFFLINE_CLASSIFICATION, endpointErrors: classification.endpointErrors } });
            pending = [];
            break;
          }
        }
      }

      if (pending.length && attempt < RPC_GROUP_RETRY_COUNT) {
        await issues.sleep(RPC_GROUP_RETRY_DELAY_MS * 2 ** attempt);
      }
    }

    // rpc.many rejects a whole group when any read in it lacks agreement, so
    // keep halving down to single reads: only reads that fail on their own are
    // recorded (previously every read in a group of up to four was marked failed).
    if (pending.length > 1) {
      const midpoint = Math.ceil(pending.length / 2);
      failures.push(...(await runGroup(pending.slice(0, midpoint), offlineState)));
      failures.push(...(await runGroup(pending.slice(midpoint), offlineState)));
    } else {
      failures.push(...pending);
    }
    return failures;
  }

  const record = (failures) => {
    const snapshot = endpointSnapshot(rpc, issues.now());
    for (const failure of failures) {
      const classification = failure.classification ?? { category: FAILURE.OTHER, retryable: false, message: "RPC request failed after retries", endpointErrors: [] };
      outcomes[failure.index] = { err: classification.message };
      ledger.fail({ stage: label, item: failure.item, classification, attempts: failure.attempts ?? 0, snapshot });
    }
  };

  const indexed = requests.map((item, index) => ({ item, index }));
  for (const group of chunked(indexed, RPC_CALL_GROUP_SIZE)) {
    let failures = null;
    // Already offline with the waiting budget spent: do not burn through reads.
    if (issues.offline?.exhausted && issues.offline.lastCheck?.offline) {
      const check = issues.now() - (issues.offline.lastCheckAt ?? 0) < OFFLINE_RECHECK_MS ? issues.offline.lastCheck : await issues.offline.check();
      if (check?.offline) failures = group.map((entry) => ({ ...entry, attempts: 0, classification: OFFLINE_CLASSIFICATION }));
    }
    if (!failures) failures = await runGroup(group);

    record(failures);

    completed += group.length;
    if (completed >= nextProgress || completed === requests.length) {
      issues.log(`${label}: ${completed}/${requests.length} results received`);
      while (nextProgress <= completed) nextProgress += 500;
    }
    if (requests.length > RPC_CALL_GROUP_SIZE) await issues.sleep(RPC_GROUP_DELAY_MS);
  }

  // Bounded recovery of this stage's unresolved retryable checks only.
  for (const delay of RECOVERY_DELAYS_MS) {
    const due = ledger.retryable(label);
    if (!due.length) break;
    if (ledger.recovery.waitedMs + delay > MAX_TOTAL_RECOVERY_WAIT_MS) {
      ledger.recovery.budgetExhausted = true;
      break;
    }
    await issues.sleep(delay);
    ledger.recovery.waitedMs += delay;
    ledger.recovery.passes += 1;
    recoveryPass += 1;
    if (issues.offline) {
      const state = await issues.offline.ensureOnline(`${label}: recovery pass ${recoveryPass}`);
      if (!state.online) {
        ledger.recovery.skippedOffline += due.length;
        continue;
      }
    }
    ledger.recovery.readsRetried += due.length;
    const indexOf = new Map(indexed.map(({ item, index }) => [item, index]));
    for (const group of chunked(due.map((entry) => ({ item: entry.item, index: indexOf.get(entry.item) })), RPC_CALL_GROUP_SIZE)) {
      record(await runGroup(group));
      if (due.length > RPC_CALL_GROUP_SIZE) await issues.sleep(RPC_GROUP_DELAY_MS);
    }
    issues.log(`${label}: recovery pass ${recoveryPass} resolved ${due.length - ledger.retryable(label).length} of ${due.length} check(s)`);
  }
  recoveryPass = 0;
  return outcomes;
}

// Processor and circuit identity of a check, for failure aggregation only.
function checkMeta(call) {
  const processor = call.processor?.index ?? call.account?.processor?.index ?? call.processorIndex ?? null;
  const tokenId = call.tokenId ?? call.account?.tokenId ?? null;
  if (processor !== null || tokenId !== null) return { processor, tokenId: tokenId === null ? null : String(tokenId) };
  const match = /^(\d+)\.2\.(\d+)\.tape$/.exec(call.site?.address ?? "");
  return match ? { processor: Number(match[2]), tokenId: match[1] } : {};
}

async function runCalls(rpc, calls, block, issues, label = "RPC calls") {
  return runRequests(
    rpc,
    calls.map((call) => ({ ...ethCall(call.to, call.data, block, call.context), meta: checkMeta(call) })),
    issues,
    label,
  );
}

async function readSingle(rpc, method, params, context) {
  const [outcome] = await rpc.many([request(method, params, context)]);
  if (!outcome?.ok) throw new Error(`${context}: ${outcome?.err || "RPC read failed"}`);
  return outcome;
}

async function verifyNetwork(rpc, block, issues) {
  const chainResult = await readSingle(rpc, "eth_chainId", [], "chain ID");
  if (BigInt(chainResult.value) !== BigInt(CHAIN)) {
    throw new Error(`Expected X Layer chain ID ${CHAIN}, received ${BigInt(chainResult.value)}`);
  }

  const contracts = [
    ["factory", xlayerSettings.contracts.factory],
    ["opener", xlayerSettings.contracts.opener],
    ["site registry", xlayerSettings.contracts.siteRegistry],
    ["domain binding", xlayerSettings.contracts.domainBinding],
  ];
  const codeOutcomes = await Promise.all(
    contracts.map(([label, address]) =>
      readSingle(rpc, "eth_getCode", [address, block], `${label} code`),
    ),
  );
  codeOutcomes.forEach((outcome, index) => {
    if (!hasCode(outcome)) throw new Error(`${contracts[index][0]} has no code at pinned block ${block}`);
  });

  if (FILE_SET_TOPIC.toLowerCase() !== TOPIC.FileSet.toLowerCase()) {
    throw new Error("TapeKit FileSet event signature and configured topic do not match");
  }

  const proxies = [
    [xlayerSettings.contracts.siteRegistry, XLAYER_MAINNET.expectedImpl[xlayerSettings.contracts.siteRegistry]],
    [xlayerSettings.contracts.domainBinding, XLAYER_MAINNET.expectedImpl[xlayerSettings.contracts.domainBinding]],
  ];
  const proxyOutcomes = await Promise.all(
    proxies.map(([address]) => rpc.storageAt(address, IMPLEMENTATION_SLOT, block)),
  );
  const implementations = [];
  for (let index = 0; index < proxies.length; index += 1) {
    const [address, expectedImplementations] = proxies[index];
    const actual = implementationFromStorage(proxyOutcomes[index], address);
    if (!expectedImplementations?.some((expected) => expected.toLowerCase() === actual)) {
      throw new Error(`Unexpected implementation ${actual} for proxy ${address}`);
    }
    implementations.push(actual);
  }
  const factorySlot = await rpc.storageAt(
    xlayerSettings.contracts.factory,
    IMPLEMENTATION_SLOT,
    block,
  );
  const factoryImplementation = implementationFromStorage(factorySlot, "X Layer factory");
  if (factoryImplementation !== XLAYER_MAINNET.factorySeal.implementation.toLowerCase()) {
    issues.add(
      "warning",
      "factory implementation pin",
      `On-chain implementation ${factoryImplementation} differs from TapeKit's factory-seal reference ${XLAYER_MAINNET.factorySeal.implementation}`,
    );
  }
  implementations.push(factoryImplementation);
  const implementationCode = await Promise.all(
    implementations.map((address) =>
      readSingle(rpc, "eth_getCode", [address, block], `implementation ${address} code`),
    ),
  );
  implementationCode.forEach((outcome, index) => {
    if (!hasCode(outcome)) throw new Error(`Pinned implementation ${implementations[index]} has no code`);
  });

  return {
    chainId: CHAIN,
    fileSetTopic: FILE_SET_TOPIC,
    factoryImplementation,
  };
}

async function findRegistryDeploymentBlock(rpc, pinnedBlock) {
  const registry = xlayerSettings.contracts.siteRegistry;
  let low = 0n;
  let high = BigInt(pinnedBlock);
  while (low < high) {
    const middle = (low + high) / 2n;
    const code = await readSingle(
      rpc,
      "eth_getCode",
      [registry, toHex(middle)],
      `SiteRegistry code at block ${middle}`,
    );
    if (hasCode(code)) high = middle;
    else low = middle + 1n;
  }

  const codeAtStart = await readSingle(
    rpc,
    "eth_getCode",
    [registry, toHex(low)],
    `SiteRegistry code at deployment block ${low}`,
  );
  if (!hasCode(codeAtStart)) throw new Error("Could not establish the SiteRegistry deployment block");
  return low;
}

async function probeFileSetLogs(rpc, deploymentBlock, pinnedBlock) {
  const from = BigInt(deploymentBlock);
  const to = from + 99n > BigInt(pinnedBlock) ? BigInt(pinnedBlock) : from + 99n;
  const [outcome] = await rpc.many([
    request(
      "eth_getLogs",
      [{
        address: xlayerSettings.contracts.siteRegistry,
        fromBlock: toHex(from),
        toBlock: toHex(to),
        topics: [FILE_SET_TOPIC],
      }],
      "FileSet history probe",
    ),
  ]);
  if (!outcome?.ok || !Array.isArray(outcome.logs)) {
    throw new Error(outcome?.err || "FileSet history probe returned no valid logs");
  }
  return { from, to, logCount: outcome.logs.length };
}

async function discoverFromEvents(rpc, kernel, deploymentBlock, pinnedBlock, issues) {
  const containers = new Set();
  for (let from = BigInt(deploymentBlock); from <= BigInt(pinnedBlock); from += 100n) {
    const to = from + 99n > BigInt(pinnedBlock) ? BigInt(pinnedBlock) : from + 99n;
    const [outcome] = await rpc.many([
      request(
        "eth_getLogs",
        [{
          address: xlayerSettings.contracts.siteRegistry,
          fromBlock: toHex(from),
          toBlock: toHex(to),
          topics: [FILE_SET_TOPIC],
        }],
        `FileSet logs ${from}-${to}`,
      ),
    ]);
    if (!outcome?.ok || !Array.isArray(outcome.logs)) {
      throw new Error(`FileSet log read failed for ${from}-${to}: ${outcome?.err || "invalid result"}`);
    }
    for (const log of outcome.logs) {
      try {
        containers.add(fileSetContainer(log));
      } catch (error) {
        issues.add("failure", `FileSet log in ${from}-${to}`, shortError(error));
      }
    }
    if (containers.size && containers.size % 100 === 0) {
      issues.log(`FileSet containers found: ${containers.size}; through block ${to}`);
    }
  }

  const sites = [];
  for (const containerAddress of containers) {
    try {
      const resolution = await kernel.resolve(containerAddress, {
        chainId: CHAIN,
        block: toHex(pinnedBlock),
        fresh: true,
      });
      if (!["ok", "unpaid"].includes(resolution.status) || !resolution.opened) {
        issues.add("failure", containerAddress, `TapeKit could not resolve an opened site (${resolution.status})`);
        continue;
      }
      const manifest = await kernel.manifest(resolution, { block: toHex(pinnedBlock) });
      if (!manifest.paths.length) {
        issues.add("failure", containerAddress, "SiteRegistry returned no files for the FileSet container");
        continue;
      }
      sites.push({
        address: resolution.name,
        containerAddress: containerAddress.toLowerCase(),
        cpu: BigInt(resolution.cpu),
        tokenId: BigInt(resolution.tokenId),
      });
    } catch (error) {
      issues.add("failure", containerAddress, shortError(error));
    }
  }
  return sites;
}

// The processor list comes from verifyProcessorTable (lib/phase2-trust.js):
// every entry was checked against the approved baseline at this pinned block.
// It is not re-enumerated here.
async function discoverFromProcessors(rpc, block, issues, verifiedProcessors) {
  const cpuCount = verifiedProcessors.length;
  if (!Number.isSafeInteger(cpuCount) || cpuCount < 1 || cpuCount > MAX_CPU_COUNT) {
    throw new Error(`Unexpected processor count: ${cpuCount}`);
  }
  issues.log(`Processors verified against the approved baseline: ${cpuCount}`);
  const processors = verifiedProcessors.map(({ index, address }) => ({ index, address }));

  const nextIdCalls = processors.map(({ index, address }) => ({
    to: address,
    data: NEXT_ID_SELECTOR,
    context: `processor ${index} nextId()`,
    processorIndex: index,
  }));
  const nextIdOutcomes = await runCalls(rpc, nextIdCalls, block, issues, "processor nextId");
  const bounds = [];
  nextIdOutcomes.forEach((outcome, position) => {
    try {
      const nextId = decodeUint(outcome, `processor ${processors[position].index} nextId()`);
      if (nextId > MAX_ID_PER_CPU) throw new Error(`nextId exceeds safety bound (${nextId})`);
      bounds.push({ ...processors[position], nextId });
    } catch (error) {
      issues.add("failure", `processor ${processors[position].index} nextId()`, shortError(error));
    }
  });

  const boundaryCalls = [];
  for (const processor of bounds) {
    const firstFutureId = processor.nextId === 0n ? 1n : processor.nextId + 1n;
    if (processor.nextId > 0n) {
      boundaryCalls.push({
        to: processor.address,
        data: encodeUintCall(SEL.ownerOf, processor.nextId),
        context: `processor ${processor.index} ownerOf(nextId=${processor.nextId})`,
        expected: "exists",
        processor,
      });
    }
    boundaryCalls.push({
      to: processor.address,
      data: encodeUintCall(SEL.ownerOf, firstFutureId),
      context: `processor ${processor.index} ownerOf(nextId+1=${firstFutureId})`,
      expected: "missing",
      processor,
    });
  }
  const boundaryOutcomes = await runCalls(rpc, boundaryCalls, block, issues, "processor token bounds");
  const boundaryOk = new Set(bounds.map(({ index }) => index));
  boundaryOutcomes.forEach((outcome, index) => {
    const check = boundaryCalls[index];
    if (check.expected === "exists") {
      try {
        decodeAddress(outcome, check.context);
      } catch (error) {
        boundaryOk.delete(check.processor.index);
        issues.add("failure", check.context, shortError(error));
      }
    } else if (!outcome?.revert) {
      boundaryOk.delete(check.processor.index);
      issues.add("failure", check.context, "nextId() did not identify the highest existing token ID");
    }
  });

  const verifiedBounds = bounds.filter(({ index }) => boundaryOk.has(index));
  const totalCandidates = verifiedBounds.reduce((total, processor) => total + processor.nextId, 0n);
  if (totalCandidates > MAX_CIRCUIT_CANDIDATES) {
    throw new Error(`Candidate circuit count exceeds safety bound (${totalCandidates})`);
  }
  issues.log(`Circuit IDs to inspect: ${totalCandidates}`);

  const circuitCalls = [];
  for (const processor of verifiedBounds) {
    for (let tokenId = 1n; tokenId <= processor.nextId; tokenId += 1n) {
      circuitCalls.push({
        to: xlayerSettings.contracts.opener,
        data: encodeAddressUintCall(SEL.isOpened, processor.address, tokenId),
        context: `${processor.index}.${tokenId} isOpened`,
        processor,
        tokenId,
      });
    }
  }
  const openedOutcomes = await runCalls(rpc, circuitCalls, block, issues, "isOpened circuit checks");
  const openedCalls = [];
  openedOutcomes.forEach((outcome, index) => {
    const call = circuitCalls[index];
    const opened = decodeBool(outcome);
    if (opened === null) {
      issues.add("failure", call.context, outcome?.err || "isOpened() returned an invalid result");
    } else if (opened) {
      openedCalls.push({
        to: xlayerSettings.contracts.opener,
        data: encodeAddressUintCall(SEL.accountOf, call.processor.address, call.tokenId),
        context: `${call.context} accountOf`,
        processor: call.processor,
        tokenId: call.tokenId,
      });
    }
  });
  const accountOutcomes = await runCalls(rpc, openedCalls, block, issues, "opened-site account checks");
  const accounts = [];
  accountOutcomes.forEach((outcome, index) => {
    try {
      const call = openedCalls[index];
      accounts.push({
        ...call,
        containerAddress: decodeAddress(outcome, call.context),
      });
    } catch (error) {
      issues.add("failure", openedCalls[index].context, shortError(error));
    }
  });

  const pathCalls = accounts.map((account) => ({
    to: xlayerSettings.contracts.siteRegistry,
    data: encodeAddressCall(SEL.pathCount, account.containerAddress),
    context: `${account.processor.index}.${account.tokenId} pathCount`,
    account,
  }));
  const pathOutcomes = await runCalls(rpc, pathCalls, block, issues, "site path-count checks");
  const sites = [];
  pathOutcomes.forEach((outcome, index) => {
    const call = pathCalls[index];
    try {
      const pathCount = decodeUint(outcome, call.context);
      if (pathCount > 0n) {
        const { index: processorIndex } = call.account.processor;
        const address = `${call.account.tokenId}.2.${processorIndex}.tape`;
        sites.push({
          address,
          containerAddress: call.account.containerAddress,
          cpu: BigInt(processorIndex),
          tokenId: call.account.tokenId,
        });
      }
    } catch (error) {
      issues.add("failure", call.context, shortError(error));
    }
  });
  return { sites, candidates: totalCandidates, processors: cpuCount };
}

async function checkActivity(rpc, sites, block, issues) {
  const calls = [];
  for (const site of sites) {
    calls.push({
      to: xlayerSettings.contracts.domainBinding,
      data: encodeStringAddressCall(SEL.isLive, site.address, site.containerAddress),
      context: `${site.address} isLive`,
      site,
      check: "isLive",
    });
    calls.push({
      to: xlayerSettings.contracts.domainBinding,
      data: encodeAddressCall(SEL.isContainerLive, site.containerAddress),
      context: `${site.address} isContainerLive`,
      site,
      check: "isContainerLive",
    });
  }
  const outcomes = await runCalls(rpc, calls, block, issues, "site activity checks");
  const byContainer = new Map();
  outcomes.forEach((outcome, index) => {
    const call = calls[index];
    const state = byContainer.get(call.site.containerAddress) || {};
    state[call.check] = outcome;
    byContainer.set(call.site.containerAddress, state);
  });

  const checked = [];
  for (const site of sites) {
    const state = byContainer.get(site.containerAddress) || {};
    const activity = classifySiteActivity(state.isLive, state.isContainerLive);
    if (activity.active === null) {
      issues.add("failure", `${site.address} activity`, "Could not verify both site-store activity checks");
      continue;
    }
    checked.push({ ...site, active: activity.active });
  }
  return checked;
}

async function persistSites(prisma, sites, issues) {
  let added = 0;
  let updated = 0;
  for (const site of sites) {
    try {
      const byAddress = await prisma.site.findUnique({
        where: { chain_address: { chain: CHAIN, address: site.address } },
        select: { id: true },
      });
      const byContainer = await prisma.site.findUnique({
        where: { chain_containerAddress: { chain: CHAIN, containerAddress: site.containerAddress } },
        select: { address: true },
      });
      if (byContainer && byContainer.address !== site.address) {
        throw new Error(`Container is already attached to another site name (${byContainer.address})`);
      }

      await prisma.site.upsert({
        where: { chain_address: { chain: CHAIN, address: site.address } },
        create: {
          address: site.address,
          chain: CHAIN,
          containerAddress: site.containerAddress,
          active: site.active,
        },
        update: {
          containerAddress: site.containerAddress,
          active: site.active,
        },
      });
      if (byAddress) updated += 1;
      else added += 1;
    } catch (error) {
      issues.add("failure", `persist ${site.address}`, shortError(error));
    }
  }
  return { added, updated };
}

export const DISCOVERY_STATUS = Object.freeze({ COMPLETE: "COMPLETE", PARTIAL: "PARTIAL", FAILED: "FAILED" });

// The read-only RPC client used by discovery. Creating it opens no connection.
export function createDiscoveryRpc() {
  return createRpc({
    ...rpcOptionsFor(XLAYER_MAINNET, xlayerSettings.rpcUrls),
    timeoutMs: 20_000,
    retries: 2,
    backoffMs: 500,
    shuffle: false,
  });
}

export function createDiscoveryKernel() {
  return createKernel({ rpcUrls: { [CHAIN]: xlayerSettings.rpcUrls } });
}

/**
 * The read-only RPC client for runtime trust decisions (owner decision
 * "Option B"): exactly the two approved endpoints (APPROVED_TRUST_SOURCES).
 * Each endpoint is its own voter, labelled by its own URL rather than an
 * inferred operator, and the quorum is two. Every accepted answer therefore
 * comes from BOTH endpoints and is identical; a disagreement is a conflict
 * and a missing answer is a shortfall, both of which leave the read
 * unresolved. There is no third endpoint to fall back to. Retries for rate
 * limits and transport errors (on the same endpoint) and the recovery passes
 * of runRequests are kept. Creating it opens no connection. Only transport
 * settings (fetchImpl, timeouts, retries, backoff, hedge, cooldown) may be
 * overridden; the endpoints, labels and quorum cannot.
 *
 * General discovery and file retrieval keep createDiscoveryRpc and the
 * kernel's four-endpoint pool (xlayerSettings.rpcUrls), unchanged.
 */
export function createTrustRpc(overrides = {}) {
  const urls = APPROVED_TRUST_SOURCES.map((source) => source.endpoint);
  const limits = XLAYER_MAINNET.rpcLimits ?? {};
  const transport = {};
  for (const key of ["fetchImpl", "timeoutMs", "retries", "backoffMs", "hedgeMs", "headGraceMs", "cooldownMs", "strictDeadlineMs"]) {
    if (overrides[key] !== undefined) transport[key] = overrides[key];
  }
  return createRpc({
    timeoutMs: 20_000,
    retries: 2,
    backoffMs: 500,
    ...transport,
    urls,
    operators: Object.fromEntries(urls.map((url) => [url, url])),
    maxBatchByUrl: Object.fromEntries(urls.filter((url) => limits[url]?.maxBatch).map((url) => [url, limits[url].maxBatch])),
    quorum: urls.length,
    strictQuorum: urls.length,
    shuffle: false,
    pin: XLAYER_MAINNET.pin,
  });
}

/**
 * Fails closed unless trustRpc reads from exactly the approved endpoints,
 * each counted as an independent voter, with a quorum that needs all of them.
 * A four-endpoint discovery client, a client with an alternative endpoint, or
 * one that groups the endpoints under a shared label is rejected.
 */
export function assertTrustRpc(trustRpc) {
  const expected = APPROVED_TRUST_SOURCES.map((source) => source.endpoint);
  const urls = Array.isArray(trustRpc?.urls) ? [...trustRpc.urls] : null;
  const valid = Boolean(urls)
    && typeof trustRpc.many === "function"
    && typeof trustRpc.pinBlock === "function"
    && typeof trustRpc.operatorOf === "function"
    && urls.length === expected.length
    && new Set(urls).size === urls.length
    && expected.every((url) => urls.includes(url))
    && trustRpc.quorum === expected.length
    && new Set(urls.map((url) => trustRpc.operatorOf(url))).size === expected.length;
  if (!valid) {
    throw new TrustError("configuration", "trust-sources-invalid", "Trust verification must read from exactly the two approved endpoints, each required independently", {
      expected,
      actual: urls ? urls.map((url) => safeEndpoint(url)) : null,
    });
  }
  return trustRpc;
}

const safeEndpoint = (url) => {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "invalid";
  }
};

/**
 * Evidence of what each approved trust source did during a verification:
 * operator, endpoint and the client's per-endpoint counters (HTTP responses,
 * failures, rate limits, last error). Recorded on success and on failure.
 */
export function trustSourceReport(trustRpc) {
  const stats = typeof trustRpc?.stats === "function" ? trustRpc.stats() : {};
  return APPROVED_TRUST_SOURCES.map(({ operator, endpoint }) => {
    const entry = stats[endpoint] ?? null;
    return {
      operator,
      endpoint,
      responses: entry?.ok ?? 0,
      failures: entry?.fail ?? 0,
      rateLimited: entry?.rateLimited ?? 0,
      lastError: entry?.lastError ? sanitizeText(entry.lastError, 160) : null,
    };
  });
}

/**
 * Both approved sources must report X Layer and the same header (number and
 * hash) for the block the trust checks run at. Returns { chainId, block,
 * blockHash }; throws a TrustError (fail closed) otherwise.
 */
async function verifyTrustSources(trustRpc, block, issues) {
  const read = trustReader(trustRpc, issues, "trust sources");
  const blockNumber = BigInt(block);
  const [chain, header] = await read([
    { method: "eth_chainId", params: [], context: "trust sources: chain ID" },
    {
      method: "eth_getBlockByNumber",
      params: [`0x${blockNumber.toString(16)}`, false],
      context: `trust sources: block ${blockNumber}`,
      normalize: (raw) => ({ number: String(raw?.number ?? ""), hash: String(raw?.hash ?? "").toLowerCase() }),
    },
  ]);
  const unagreed = (outcome, what) => new TrustError("unverified", "trust-read-unverified", `${what}: no identical answer from both approved trust sources (${String(outcome?.err ?? "no result").slice(0, 200)})`, { context: what });
  if (!chain?.ok) throw unagreed(chain, "chain ID");
  if (BigInt(chain.value) !== BigInt(CHAIN)) {
    throw new TrustError("violation", "chain-mismatch", `Expected X Layer chain ID ${CHAIN}, the approved trust sources report ${BigInt(chain.value)}`, { expected: CHAIN, actual: BigInt(chain.value).toString() });
  }
  const hash = header?.raw?.hash;
  let number = null;
  try { number = BigInt(header?.raw?.number); } catch { number = null; }
  if (!header?.ok || !/^0x[0-9a-f]{64}$/.test(String(hash)) || number !== blockNumber) throw unagreed(header, `block ${blockNumber} header`);
  return { chainId: CHAIN, block: blockNumber.toString(), blockHash: hash };
}

// ---------------------------------------------------------------- factory trust

/**
 * The reviewed trust policy. Production always reads the committed files
 * (config/factory-trust.json, config/processor-baseline.json). Tests may pass
 * the same two documents as { factoryTrust, processorBaseline }; they go
 * through exactly the same validation. There is no way to skip the check.
 */
function resolveTrustPolicy(trust) {
  if (trust === undefined) return loadTrustPolicy();
  if (trust && typeof trust === "object" && "factoryTrust" in trust && "processorBaseline" in trust) return buildTrustPolicy(trust);
  throw new TrustError("configuration", "trust-config-invalid", "An injected trust policy must provide factoryTrust and processorBaseline documents");
}

/** Trust reads use runRequests: the same two-operator quorum, recovery passes and offline guard. */
const trustReader = (rpc, issues, label) => (requests) => runRequests(rpc, requests.map((item) => ({ ...item, meta: {} })), issues, label);

/**
 * Full discovery: factory identity plus the complete processor list, at the
 * pinned block, read only through the approved trust sources (both required).
 */
async function verifyDiscoveryTrust({ trustRpc, block, issues, trust }) {
  assertTrustRpc(trustRpc);
  const policy = resolveTrustPolicy(trust);
  assertApprovedTrustSources(policy);
  const sources = await verifyTrustSources(trustRpc, block, issues);
  const factory = await verifyFactory({ read: trustReader(trustRpc, issues, "factory trust"), block, policy });
  const processors = await verifyProcessorTable({ read: trustReader(trustRpc, issues, "processor trust"), block, policy });
  return { block: BigInt(block).toString(), blockHash: sources.blockHash, implementation: factory.implementation, baselineDigest: policy.digest, processors, sources: trustSourceReport(trustRpc) };
}

// The trust client a run uses: the one passed in; the approved client when
// the caller also left rpc at its default (production); otherwise none, which
// fails closed at the trust boundary. An injected rpc never stands in for it.
const resolveTrustRpc = ({ rpc, trustRpc }) => (trustRpc !== undefined ? trustRpc : rpc === undefined ? createTrustRpc() : null);
const failureWithSources = (error, trustRpc) => ({ ...trustFailureOf(error), sources: trustSourceReport(trustRpc) });

/**
 * Trust check for Phase 5 runs that do not have a trust-verified discovery
 * (scoped scans, or a full scan whose discovery stopped before verifying
 * trust): pins a block, verifies the network, the factory identity and the
 * exact processor of every site to be processed. Never throws: returns
 * { verified: true, … } or { verified: false, trustFailure }.
 */
export async function verifyScanTrust({
  rpc,
  trustRpc: injectedTrustRpc,
  sites = [],
  trust,
  log = () => {},
  sleep: sleepFn = sleep,
  now = Date.now,
  connectivity,
} = {}) {
  // Every read here is a trust read: only the approved trust sources are used.
  const trustRpc = resolveTrustRpc({ rpc, trustRpc: injectedTrustRpc });
  const issues = new ScanIssues(log, { sleep: sleepFn, now });
  const probe = connectivity === undefined ? createConnectivityProbe({ urls: trustRpc?.urls, operatorOf: trustRpc?.operatorOf }) : connectivity;
  issues.offline = probe ? new OfflineGuard({ probe, sleep: sleepFn, now }) : null;
  try {
    assertTrustRpc(trustRpc);
    const policy = resolveTrustPolicy(trust);
    assertApprovedTrustSources(policy);
    const indexes = sites.map((site) => {
      const index = processorIndexOf(site.address);
      if (index === null) throw new TrustError("violation", "target-unparseable", `Site ${site.address} has no processor index`, { address: site.address });
      return index;
    });
    const chain = await readSingle(trustRpc, "eth_chainId", [], "chain ID");
    if (BigInt(chain.value) !== BigInt(CHAIN)) throw new TrustError("violation", "chain-mismatch", `Expected X Layer chain ID ${CHAIN}, received ${BigInt(chain.value)}`);
    const block = await trustRpc.pinBlock();
    await verifyNetwork(trustRpc, block, issues);
    const sources = await verifyTrustSources(trustRpc, block, issues);
    const factory = await verifyFactory({ read: trustReader(trustRpc, issues, "factory trust"), block, policy });
    const processors = await verifyTargetProcessors({ read: trustReader(trustRpc, issues, "target trust"), block, policy, indexes });
    return { verified: true, mode: "targets", block: BigInt(block).toString(), blockHash: sources.blockHash, implementation: factory.implementation, baselineDigest: policy.digest, processors, sources: trustSourceReport(trustRpc), warnings: issues.warningSamples };
  } catch (error) {
    return { verified: false, mode: "targets", trustFailure: failureWithSources(error, trustRpc) };
  }
}

/**
 * Phase 2 discovery: finds X Layer sites, verifies their activity on-chain and
 * upserts them by (chain, address). Reusable: it creates no Scan record,
 * installs no signal handlers and never exits the process. A discovery-level
 * failure is returned as status FAILED with bounded samples, not thrown, so
 * callers can record it and decide whether to continue.
 *
 * Sites absent from a discovery result are left untouched (never marked
 * inactive), sites whose activity could not be verified are not written, and
 * Site.lastChecked is not written (Phase 4 owns it).
 *
 * assertCanWrite is awaited immediately before any Site row is written; the
 * callers pass their scan-lock health check, so a lost lock stops discovery
 * (status FAILED) before it writes. The function never takes the lock itself.
 *
 * Reliability (lib/phase2-recovery.js): failed checks are kept in a complete
 * ledger, re-asked in bounded recovery passes with the same pinned block, and
 * a client-offline condition (every operator unreachable at transport level)
 * pauses discovery within a hard time budget. Discovery is COMPLETE only when
 * no check remains unresolved. sleep, now and connectivity are injectable;
 * connectivity: undefined builds the default probe from rpc.urls, null
 * disables offline detection.
 */
export async function runDiscovery({
  prisma,
  rpc: injectedRpc,
  trustRpc: injectedTrustRpc,
  createEventKernel = createDiscoveryKernel,
  log = () => {},
  assertCanWrite = async () => {},
  sleep: sleepFn = sleep,
  now = Date.now,
  connectivity,
  trust,
} = {}) {
  if (!prisma) throw new TypeError("runDiscovery requires a Prisma client");
  // General discovery reads use rpc (the four-endpoint pool); the factory and
  // processor trust checks use only the approved trust sources (trustRpc).
  const rpc = injectedRpc ?? createDiscoveryRpc();
  const trustRpc = resolveTrustRpc({ rpc: injectedRpc, trustRpc: injectedTrustRpc });
  const issues = new ScanIssues(log, { sleep: sleepFn, now });
  const probe = connectivity === undefined
    ? createConnectivityProbe({ urls: rpc?.urls, operatorOf: rpc?.operatorOf })
    : connectivity;
  issues.offline = probe ? new OfflineGuard({ probe, sleep: sleepFn, now }) : null;
  let metadata = { method: "not-started" };
  let sites = [];
  let checkedSites = [];
  let added = 0;
  let updated = 0;
  let fatalError = null;
  let trustFailure = null;
  let trustResult = null;

  try {
    const chain = await readSingle(rpc, "eth_chainId", [], "chain ID");
    if (BigInt(chain.value) !== BigInt(CHAIN)) {
      throw new Error(`Expected X Layer chain ID ${CHAIN}, received ${BigInt(chain.value)}`);
    }
    const block = await rpc.pinBlock();
    const blockNumber = BigInt(block);
    issues.ledger.setPinnedBlock(blockNumber, now());
    issues.log(`Scanning X Layer at pinned block ${blockNumber}`);
    const network = await verifyNetwork(rpc, block, issues);

    // Factory trust boundary: before the registry search, any enumeration that
    // is accepted, and anything that can lead to a Site upsert. A failure here
    // throws a TrustError and nothing is written.
    const verified = await verifyDiscoveryTrust({ trustRpc, block, issues, trust });
    trustResult = verified;
    issues.log(`Factory trust verified at block ${blockNumber} (hash ${verified.blockHash}) by both approved sources (${verified.sources.map((source) => source.endpoint).join(", ")}): implementation ${verified.implementation}, ${verified.processors.length} approved processors`);

    const deploymentBlock = await findRegistryDeploymentBlock(rpc, block);
    const windowCount = (blockNumber - deploymentBlock + 100n) / 100n;
    let probe = null;
    try {
      probe = await probeFileSetLogs(rpc, deploymentBlock, blockNumber);
    } catch (error) {
      issues.add("warning", "FileSet log support probe", shortError(error));
    }

    metadata = {
      method: "method-2-processors",
      chainId: network.chainId,
      pinnedBlock: blockNumber.toString(),
      registryDeploymentBlock: deploymentBlock.toString(),
      fileSetTopic: network.fileSetTopic,
      factoryImplementation: network.factoryImplementation,
      fileSetProbe: probe
        ? { fromBlock: probe.from.toString(), toBlock: probe.to.toString(), logCount: probe.logCount }
        : null,
      method1WindowCount: windowCount.toString(),
      trust: { verified: true, implementation: verified.implementation, approvedProcessors: verified.processors.length, baselineDigest: verified.baselineDigest, blockHash: verified.blockHash, sources: verified.sources },
    };

    if (!METHOD_1_ENABLED) {
      issues.add("warning", "Method 1", "Event-log discovery is disabled until it cross-checks every resolved processor against the approved baseline; using verified processor enumeration");
    } else if (probe && windowCount <= BigInt(MAX_EVENT_WINDOWS)) {
      try {
        metadata.method = "method-1-fileset-events";
        const kernel = createEventKernel();
        sites = await discoverFromEvents(rpc, kernel, deploymentBlock, blockNumber, issues);
      } catch (error) {
        issues.add("warning", "Method 1 full scan", `${shortError(error)}; falling back to processor enumeration`);
        metadata.method = "method-2-processors";
      }
    } else {
      issues.add(
        "warning",
        "Method 1",
        probe
          ? `${windowCount} 100-block windows exceed the configured limit of ${MAX_EVENT_WINDOWS}; using processor enumeration`
          : "Historical FileSet log query was unavailable; using processor enumeration",
      );
    }

    if (metadata.method === "method-2-processors") {
      const result = await discoverFromProcessors(rpc, block, issues, verified.processors);
      sites = result.sites;
      metadata.processors = result.processors;
      metadata.circuitCandidates = result.candidates.toString();
    }

    const uniqueSites = new Map();
    for (const site of sites) {
      const key = site.containerAddress.toLowerCase();
      const previous = uniqueSites.get(key);
      if (previous && previous.address !== site.address) {
        issues.add("failure", site.address, `Duplicate container also resolved as ${previous.address}`);
      } else {
        uniqueSites.set(key, site);
      }
    }
    sites = [...uniqueSites.values()];

    for (const [name, containerAddress] of KNOWN_SITES) {
      const found = sites.find((site) => site.address === name);
      if (!found) {
        issues.add("failure", `known site ${name}`, "Known Phase 0 site was not found");
      } else if (found.containerAddress.toLowerCase() !== containerAddress) {
        issues.add("failure", `known site ${name}`, `Container mismatch: ${found.containerAddress}`);
      }
    }

    checkedSites = await checkActivity(rpc, sites, block, issues);
    await assertCanWrite();
    const saved = await persistSites(prisma, checkedSites, issues);
    added = saved.added;
    updated = saved.updated;
  } catch (error) {
    fatalError = error;
    if (isTrustError(error)) {
      // A trust failure is not an ordinary transient discovery error: Phase 5
      // must stop the whole scan (see TRUST_FAILURE handling in phase5-scan.js).
      trustFailure = failureWithSources(error, trustRpc);
      metadata = { ...metadata, trust: { verified: false, ...trustFailure } };
      issues.add("failure", `factory trust (${error.kind})`, `${error.code}: ${error.message}`);
    } else {
      issues.add("failure", "discovery run", shortError(error));
    }
  }

  const diagnostics = issues.ledger.diagnostics({ offline: issues.offline, rpc });
  const unresolvedChecks = diagnostics.unresolvedChecks;
  return {
    status: fatalError
      ? DISCOVERY_STATUS.FAILED
      : issues.failures || unresolvedChecks ? DISCOVERY_STATUS.PARTIAL : DISCOVERY_STATUS.COMPLETE,
    trustFailure,
    trust: trustResult
      ? { verified: true, block: trustResult.block, blockHash: trustResult.blockHash, implementation: trustResult.implementation, baselineDigest: trustResult.baselineDigest, approvedProcessors: trustResult.processors.length, processors: trustResult.processors, sources: trustResult.sources }
      : null,
    sitesFound: sites.length,
    sitesChecked: checkedSites.length,
    added,
    updated,
    failureCount: issues.failures,
    warningCount: issues.warnings,
    fatalError: fatalError ? shortError(fatalError) : null,
    unresolvedChecks,
    diagnostics,
    errors: issues.toJson(metadata, diagnostics),
    sites: checkedSites.map((site) => ({ address: site.address, containerAddress: site.containerAddress, active: site.active })),
  };
}
