import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { xlayerSettings } from "../config/settings.js";
import { createRpc, keccakHex } from "../TapeKit/kernel/src/index.js";
import { IMPL_SLOT, rpcOptionsFor, XLAYER_MAINNET } from "../TapeKit/kernel/src/config.js";
import { SEL } from "../TapeKit/kernel/src/selectors.js";
import { encodeAddressUintCall, encodeUintCall } from "../lib/phase2-discovery.js";
import { createDiscoveryRpc, createTrustRpc, runDiscovery } from "../lib/phase2-run.js";
import {
  classifyRpcFailure,
  createConnectivityProbe,
  FAILURE,
  MAX_OFFLINE_WAIT_MS,
  MAX_TOTAL_RECOVERY_WAIT_MS,
  OFFLINE_DELAYS_MS,
  RECOVERY_DELAYS_MS,
} from "../lib/phase2-recovery.js";
import { makeTrustChain, syntheticTrust } from "./phase2-trust-fixture.js";

// Everything here is synthetic. TapeKit's real createRpc (and its two-operator
// quorum) runs against a fake X Layer chain served through an injected
// fetchImpl; time and sleep are fake; the database is in memory. No network,
// RPC endpoint or database is contacted.

const URLS = [...XLAYER_MAINNET.rpcs];
const DRPC = URLS.find((url) => url.includes("drpc"));
const OKX = URLS.filter((url) => url !== DRPC);
const C = xlayerSettings.contracts;
const HEAD = 0x1000n;
const DEPLOY = 100n;
const NEXT_ID = keccakHex("nextId()").slice(0, 10);
const KNOWN = { "344.1": "0xc17315daccfd657a249c2bc8ba6576bafd06940e", "387.1": "0x1b07ea43d65ff914d33106325c4aa4cb704ca7d4" };
const word = (value) => `0x${BigInt(value).toString(16).padStart(64, "0")}`;
const addressWord = (address) => `0x${address.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`;
const processorAddress = (index) => `0x${(0x5000 + index).toString(16).padStart(40, "0")}`;
const containerOf = (processor, token) => KNOWN[`${processor}.${token}`] ?? `0x${`c${processor.toString(16).padStart(5, "0")}${token.toString(16).padStart(5, "0")}`.padStart(40, "0")}`;
const REVERT = { error: { code: 3, message: "execution reverted", data: "0x" } };
const isOpenedData = (processor, token) => encodeAddressUintCall(SEL.isOpened, processorAddress(processor), token).toLowerCase();

/** A fake X Layer: processors 0..count-1, circuits, containers and activity. */
function makeWorld({ count = 388, nextIds = { 10: 3, 323: 5, 344: 1, 387: 1 }, opened = ["10.2", "323.3", "344.1", "387.1"], inactive = ["323.3"], hooks = {} } = {}) {
  const world = { clock: Date.now(), sleeps: [], markers: [], requests: [], hooks, nextIds, opened: new Set(opened), inactive: new Set(inactive) };
  const byAddress = new Map(Array.from({ length: count }, (_, index) => [processorAddress(index), index]));
  // Synthetic factory trust: an approved policy for exactly these processors,
  // answered by the same fake chain (so trust reads share quorum and recovery).
  const processors = Array.from({ length: count }, (_, index) => processorAddress(index));
  world.trustChain = makeTrustChain({ processors });
  world.trustPolicy = syntheticTrust({ processors });
  const wordsOf = (data) => (data.slice(10).match(/.{64}/g) ?? []).map((chunk) => BigInt(`0x${chunk}`));
  world.respond = (url, request) => {
    const custom = hooks.override?.(url, request, world);
    if (custom) return custom;
    const trusted = world.trustChain.respond(request);
    if (trusted) return trusted;
    const [first, block] = request.params ?? [];
    switch (request.method) {
      // Block headers (Phase 9 Option B: the trust sources' block-hash agreement).
      case "eth_getBlockByNumber": {
        const tag = String(request.params[0]);
        if (!/^0x[0-9a-f]+$/i.test(tag)) return { error: { code: -32602, message: "named block tags are not served" } };
        return { result: { number: tag, hash: `0x${"ab".repeat(16)}${BigInt(tag).toString(16).padStart(32, "0")}` } };
      }
      case "eth_chainId": return { result: "0xc4" };
      case "eth_blockNumber": return { result: `0x${HEAD.toString(16)}` };
      case "eth_getCode": return { result: first.toLowerCase() === C.siteRegistry && BigInt(block) < DEPLOY ? "0x" : "0x6080" };
      case "eth_getStorageAt": {
        const target = first.toLowerCase();
        const impl = target === C.factory ? XLAYER_MAINNET.factorySeal.implementation : XLAYER_MAINNET.expectedImpl[target]?.[0];
        return impl && request.params[1] === IMPL_SLOT ? { result: addressWord(impl) } : { result: word(0) };
      }
      case "eth_getLogs": return { error: { code: -32000, message: "logs unavailable" } };
      case "eth_call": {
        const to = first.to.toLowerCase();
        const data = first.data.toLowerCase();
        const selector = data.slice(0, 10);
        const args = wordsOf(data);
        if (to === C.factory && selector === SEL.cpuCount) return { result: word(count) };
        if (to === C.factory && selector === SEL.cpuAt) return args[0] < BigInt(count) ? { result: addressWord(processorAddress(Number(args[0]))) } : REVERT;
        if (byAddress.has(to)) {
          const nextId = BigInt(nextIds[byAddress.get(to)] ?? 0);
          if (selector === NEXT_ID) return { result: word(nextId) };
          if (selector === SEL.ownerOf) return args[0] >= 1n && args[0] <= nextId ? { result: addressWord(`0x${"ab".repeat(20)}`) } : REVERT;
        }
        if (to === C.opener) {
          const processor = byAddress.get(`0x${args[0].toString(16).padStart(40, "0")}`);
          const key = `${processor}.${args[1]}`;
          if (selector === SEL.isOpened) return { result: word(world.opened.has(key) ? 1 : 0) };
          if (selector === SEL.accountOf) return { result: addressWord(containerOf(processor, Number(args[1]))) };
        }
        if (to === C.siteRegistry && selector === SEL.pathCount) return { result: word(2) };
        if (to === C.domainBinding && (selector === SEL.isLive || selector === SEL.isContainerLive)) {
          const container = `0x${(selector === SEL.isLive ? args[1] : args[0]).toString(16).padStart(40, "0")}`;
          const key = [...world.opened].find((entry) => { const [p, t] = entry.split(".").map(Number); return containerOf(p, t) === container; });
          return { result: word(key && !world.inactive.has(key) ? 1 : 0) };
        }
        return { error: { code: -32000, message: "unknown call" } };
      }
      default: return { error: { code: -32601, message: "method not found" } };
    }
  };
  world.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    const list = Array.isArray(body) ? body : [body];
    for (const request of list) world.requests.push({ url, method: request.method, params: request.params, at: world.clock });
    const transport = hooks.transport?.(url, list, world);
    if (transport) {
      const cause = Object.assign(new Error(`getaddrinfo ${transport}`), { code: transport });
      throw Object.assign(new TypeError("fetch failed"), { cause });
    }
    const status = hooks.httpStatus?.(url, list, world);
    if (status) return { ok: false, status, json: async () => ({}) };
    const responses = list.map((request) => ({ jsonrpc: "2.0", id: request.id, ...world.respond(url, request) }));
    return { ok: true, status: 200, json: async () => (Array.isArray(body) ? responses : responses[0]) };
  };
  world.sleep = async (ms) => {
    world.sleeps.push(ms);
    if (RECOVERY_DELAYS_MS.includes(ms)) world.markers.push({ ms, index: world.requests.length, at: world.clock });
    world.clock += ms;
  };
  world.now = () => world.clock;
  return world;
}

function memoryPrisma(rows = []) {
  const sites = rows.map((row, index) => ({ id: index + 1, ...row }));
  const writes = [];
  const find = (where) => {
    if (where.chain_address) return sites.find((site) => site.chain === where.chain_address.chain && site.address === where.chain_address.address);
    if (where.chain_containerAddress) return sites.find((site) => site.chain === where.chain_containerAddress.chain && site.containerAddress === where.chain_containerAddress.containerAddress);
    return null;
  };
  return {
    sites,
    writes,
    site: {
      async findUnique({ where }) { const site = find(where); return site ? { ...site } : null; },
      async upsert({ where, create, update }) {
        writes.push({ where, create, update });
        const site = find(where);
        if (site) Object.assign(site, update);
        else sites.push({ id: sites.length + 1, ...create });
        return { ...(site ?? sites.at(-1)) };
      },
    },
  };
}

function testRpc(world, extra = {}) {
  return createRpc({ ...rpcOptionsFor(XLAYER_MAINNET, URLS), fetchImpl: world.fetch, timeoutMs: 2_000, retries: 0, backoffMs: 1, hedgeMs: 1, headGraceMs: 1, cooldownMs: 50, shuffle: false, ...extra });
}

// The approved trust-source client over the same synthetic chain (no network).
function testTrustRpc(world) {
  return createTrustRpc({ fetchImpl: world.fetch, timeoutMs: 2_000, retries: 0, backoffMs: 1, hedgeMs: 1, headGraceMs: 1, cooldownMs: 50 });
}

async function discover(world, { prisma = memoryPrisma(), connectivity = "default", wrap } = {}) {
  const base = testRpc(world);
  const rpc = wrap ? wrap(base) : base;
  const trustRpc = testTrustRpc(world);
  const probe = connectivity === "default" ? createConnectivityProbe({ urls: base.urls, operatorOf: base.operatorOf, fetchImpl: world.fetch, timeoutMs: 1_000 }) : connectivity;
  const result = await runDiscovery({ prisma, rpc, trustRpc, sleep: world.sleep, now: world.now, connectivity: probe, trust: world.trustPolicy });
  return { result, prisma, rpc, trustRpc };
}

const failDrpcFor = (keys, until = () => Infinity, error = { code: -32603, message: "internal error" }) => (url, request, world) => {
  if (url !== DRPC || request.method !== "eth_call") return null;
  const data = request.params[0].data.toLowerCase();
  if (!keys.some(([p, t]) => data === isOpenedData(p, t))) return null;
  world.firstFailureAt ??= world.clock;
  return world.clock < until(world) ? { error } : null;
};
const isOpenedRequests = (world, from = 0, to = world.requests.length) => world.requests.slice(from, to).filter((request) => request.method === "eth_call" && request.params[0].data.toLowerCase().startsWith(SEL.isOpened));
const addresses = (prisma) => prisma.sites.map((site) => site.address).sort();

// ---------------------------------------------------------------- regression

test("27/29/31. a clean discovery is unchanged, idempotent and writes only Site identity and activity", async () => {
  const world = makeWorld();
  const prisma = memoryPrisma();
  const first = await discover(world, { prisma });
  assert.equal(first.result.status, "COMPLETE", JSON.stringify(first.result.errors?.failureSamples));
  assert.deepEqual(addresses(prisma), ["1.2.344.tape", "1.2.387.tape", "2.2.10.tape", "3.2.323.tape"]);
  assert.equal(prisma.sites.find((site) => site.address === "3.2.323.tape").active, false);
  assert.equal(first.result.added, 4);
  assert.equal(first.result.unresolvedChecks, 0);
  assert.equal(first.result.diagnostics.failedChecks, 0);
  assert.ok(first.result.diagnostics.totalChecks > 388 * 2);
  for (const write of prisma.writes) {
    assert.deepEqual(Object.keys(write.update).sort(), ["active", "containerAddress"], "never colour, lastChecked or rating fields");
  }
  const second = await discover(world, { prisma });
  assert.equal(second.result.status, "COMPLETE");
  assert.equal(second.result.added, 0);
  assert.equal(second.result.updated, 4);
  assert.equal(prisma.sites.length, 4, "idempotent (chain, address) upserts");
});

test("28. container-conflict detection is unchanged", async () => {
  const world = makeWorld();
  const prisma = memoryPrisma([{ address: "9.2.9.tape", chain: 196, containerAddress: containerOf(10, 2), active: true }]);
  const { result } = await discover(world, { prisma });
  assert.equal(result.status, "PARTIAL");
  assert.ok(result.errors.failureSamples.some((sample) => sample.context === "persist 2.2.10.tape" && /already attached/.test(sample.reason)));
  assert.equal(prisma.sites.find((site) => site.address === "9.2.9.tape").active, true);
});

// ---------------------------------------------------------------- recovery

test("1/4/5/6/7. a transient failure resolves in the 30 s pass, retrying only the failed reads at the pinned block", async () => {
  const world = makeWorld({ hooks: { override: failDrpcFor([[323, 2], [323, 4]], (w) => w.firstFailureAt + 20_000) } });
  const { result } = await discover(world);
  assert.equal(result.status, "COMPLETE", JSON.stringify(result.diagnostics.unresolvedSamples));
  assert.equal(result.failureCount, 0);
  assert.equal(result.diagnostics.failedChecks, 2);
  assert.equal(result.diagnostics.resolvedByRecovery, 2);
  assert.equal(result.diagnostics.recovery.passes, 1, "resolved in the first (30 s) pass");
  assert.equal(world.markers[0].ms, 30_000);
  const recoveryStart = world.markers[0].index;
  const later = world.requests.slice(recoveryStart);
  const recovered = isOpenedRequests(world, recoveryStart).filter((request) => request.url === DRPC);
  const retried = new Set(recovered.map((request) => request.params[0].data.toLowerCase()));
  assert.deepEqual([...retried].sort(), [isOpenedData(323, 2), isOpenedData(323, 4)].sort(), "only the failed reads are retried");
  const pinned = BigInt(result.diagnostics.pinnedBlock);
  assert.ok(later.filter((request) => request.method === "eth_call").every((request) => BigInt(request.params[1]) === pinned), "every read keeps the original pinned block");
  assert.ok(!later.some((request) => request.method === "eth_call" && [SEL.cpuCount, SEL.cpuAt, NEXT_ID, SEL.ownerOf].includes(request.params[0].data.slice(0, 10).toLowerCase())), "no processor re-enumeration");
  const okRead = isOpenedData(10, 1);
  assert.equal(isOpenedRequests(world, recoveryStart).filter((request) => request.params[0].data.toLowerCase() === okRead).length, 0, "successful reads are not repeated");
});

test("2. a failure that clears later resolves only in the 120 s pass", async () => {
  const world = makeWorld({ hooks: { override: failDrpcFor([[323, 4]], (w) => w.firstFailureAt + 80_000) } });
  const { result } = await discover(world);
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.diagnostics.recovery.passes, 2);
  assert.deepEqual(world.markers.map((marker) => marker.ms), [30_000, 120_000]);
  assert.equal(result.diagnostics.resolvedByRecovery, 1);
});

test("3/15/20/30. a persistent failure stays unresolved: PARTIAL, no site invented, existing site untouched", async () => {
  const world = makeWorld({ hooks: { override: failDrpcFor([[323, 3]]) } });
  const prisma = memoryPrisma([{ address: "3.2.323.tape", chain: 196, containerAddress: containerOf(323, 3), active: true }]);
  const { result } = await discover(world, { prisma });
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.unresolvedChecks, 1);
  assert.equal(result.diagnostics.unresolvedSamples[0].context, "323.3 isOpened");
  assert.equal(result.diagnostics.unresolvedSamples[0].category, FAILURE.SHORT);
  assert.equal(result.diagnostics.recovery.passes, 2);
  const existing = prisma.sites.find((site) => site.address === "3.2.323.tape");
  assert.equal(existing.active, true, "a failed read never marks a site inactive");
  assert.ok(!prisma.writes.some((write) => write.where.chain_address.address === "3.2.323.tape"), "the unresolved site is not written at all");
  assert.equal(result.failureCount, 1, "each failed check is counted once (no double counting)");
});

test("8. recovery stays sequential and keeps TapeKit's provider cooldown and quorum", async () => {
  const world = makeWorld({ hooks: { httpStatus: (url, list) => (url === DRPC && list.some((request) => request.method === "eth_call" && request.params[0].data.toLowerCase() === isOpenedData(323, 2)) ? 429 : 0) } });
  let inflight = 0;
  let peak = 0;
  // Measured over discovery-stage reads (eth_call groups); the existing network
  // verification reads four contract codes in parallel before that.
  const wrap = (rpc) => ({ ...rpc, many: async (requests, ...rest) => { const staged = requests.every((request) => request.method === "eth_call"); if (staged) { inflight += 1; peak = Math.max(peak, inflight); } try { return await rpc.many(requests, ...rest); } finally { if (staged) inflight -= 1; } } });
  const { result, rpc } = await discover(world, { wrap });
  assert.equal(peak, 1, "one discovery-stage rpc.many call at a time");
  assert.ok(result.diagnostics.rateLimitedRequests > 0);
  assert.ok(rpc.stats()[DRPC].rateLimited > 0, "TapeKit recorded the 429s and its cooldown");
  assert.equal(result.status, "PARTIAL", "OKX alone never satisfies the quorum");
  const sample = result.diagnostics.unresolvedSamples[0];
  assert.equal(sample.context, "323.2 isOpened");
  assert.ok(sample.endpoints.some((endpoint) => endpoint.operator === "drpc" && endpoint.lastErrorCategory === "rate-limited"));
});

// ---------------------------------------------------------------- quorum (TapeKit layer)

test("9/10/11/12/14. TapeKit requires two operators; three OKX endpoints are one operator; short and conflict differ", async () => {
  const request = { method: "eth_call", params: [{ to: C.opener, data: isOpenedData(10, 2) }, "0xffe"] };
  const agree = testRpc(makeWorld());
  assert.equal(agree.operatorCount, 2, "four endpoints, two operators");
  assert.deepEqual([...new Set(URLS.map(agree.operatorOf))].sort(), ["drpc", "okx"]);
  const [ok] = await agree.many([request]);
  assert.equal(BigInt(ok.value), 1n, "OKX and dRPC agreeing is accepted");

  const okxOnly = testRpc(makeWorld({ hooks: { transport: (url) => (url === DRPC ? "ECONNREFUSED" : null) } }));
  const short = await okxOnly.many([request]).catch((error) => error);
  assert.equal(classifyRpcFailure(short).category, FAILURE.SHORT, "three OKX answers alone are not enough");
  assert.equal(classifyRpcFailure(short).retryable, true);

  const disagree = testRpc(makeWorld({ hooks: { override: (url, req) => (url === DRPC && req.method === "eth_call" ? { result: word(0) } : null) } }));
  const conflict = await disagree.many([request]).catch((error) => error);
  const conflictClass = classifyRpcFailure(conflict);
  assert.equal(conflictClass.category, FAILURE.CONFLICT);
  assert.equal(conflictClass.retryable, false);
  assert.equal(conflictClass.conflictRequest, request);
});

test("13. conflicting valid answers are isolated and never retried into acceptance", async () => {
  const world = makeWorld({ hooks: { override: (url, request) => (url === DRPC && request.method === "eth_call" && request.params[0].data.toLowerCase() === isOpenedData(323, 2) ? { result: word(1) } : null) } });
  const { result, prisma } = await discover(world);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.diagnostics.byCategory.conflict, 1);
  assert.equal(result.diagnostics.byCategory.short, 0);
  const entry = result.diagnostics.unresolvedSamples.find((sample) => sample.context === "323.2 isOpened");
  assert.equal(entry.category, FAILURE.CONFLICT);
  assert.equal(entry.retryable, false);
  assert.equal(result.diagnostics.recovery.passes, 0, "nothing retryable, so no recovery pass");
  assert.ok(!addresses(prisma).includes("2.2.323.tape"));
  assert.deepEqual(addresses(prisma), ["1.2.344.tape", "1.2.387.tape", "2.2.10.tape", "3.2.323.tape"], "the other reads in the group still completed");
});

// ---------------------------------------------------------------- offline

test("16/18. all operators unreachable is client-offline; reads resume when connectivity returns", async () => {
  const hooks = {
    transport: (url, list, world) => {
      if (!world.offlineFrom && list.some((request) => request.method === "eth_call" && request.params[0].data.toLowerCase().startsWith(SEL.isOpened))) world.offlineFrom = world.clock;
      return world.offlineFrom && world.clock < world.offlineFrom + 40_000 ? "ENOTFOUND" : null;
    },
  };
  const world = makeWorld({ hooks });
  const { result } = await discover(world);
  assert.equal(result.status, "COMPLETE", JSON.stringify(result.diagnostics.unresolvedSamples));
  const episodes = result.diagnostics.offline.episodes;
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0].outcome, "connectivity-restored");
  assert.deepEqual(Object.keys(episodes[0].operators).sort(), ["drpc", "okx"]);
  assert.ok(episodes[0].waitedMs >= 15_000 && episodes[0].waitedMs <= 45_000);
  assert.deepEqual(world.sleeps.filter((ms) => OFFLINE_DELAYS_MS.includes(ms) && ms >= 15_000).slice(0, 2), [15_000, 30_000]);
  assert.equal(result.diagnostics.unresolvedChecks, 0);
});

test("17. one provider down is not client-offline; quorum is kept and the reads stay unresolved", async () => {
  const world = makeWorld({ hooks: { transport: (url, list, w) => {
    if (url !== DRPC) return null;
    if (!w.drpcDownFrom && list.some((request) => request.method === "eth_call" && request.params[0].data.toLowerCase().startsWith(SEL.isOpened))) w.drpcDownFrom = w.clock;
    return w.drpcDownFrom ? "ECONNREFUSED" : null;
  } } });
  const { result } = await discover(world);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.diagnostics.offline.episodeCount, 0, "not misclassified as offline");
  assert.ok(result.diagnostics.unresolvedChecks >= 10);
  assert.deepEqual(Object.keys(result.diagnostics.failuresByOperator ?? {}), ["drpc"]);
});

test("19/20. a persistent offline state stops within the hard time bound and leaves discovery PARTIAL", async () => {
  const hooks = {
    transport: (url, list, world) => {
      if (!world.offlineFrom && list.some((request) => request.method === "eth_call" && request.params[0].data.toLowerCase().startsWith(SEL.isOpened))) world.offlineFrom = world.clock;
      return world.offlineFrom ? "ENETUNREACH" : null;
    },
  };
  const world = makeWorld({ hooks });
  const prisma = memoryPrisma([{ address: "1.2.344.tape", chain: 196, containerAddress: KNOWN["344.1"], active: true }]);
  const started = world.clock;
  const { result } = await discover(world, { prisma });
  assert.equal(result.status, "PARTIAL");
  const offline = result.diagnostics.offline;
  assert.equal(offline.budgetExhausted, true);
  assert.ok(offline.waitedMs <= MAX_OFFLINE_WAIT_MS);
  const totalWait = world.sleeps.reduce((sum, ms) => sum + ms, 0);
  assert.ok(totalWait <= MAX_OFFLINE_WAIT_MS + MAX_TOTAL_RECOVERY_WAIT_MS + 60_000, `total wait ${totalWait}`);
  assert.ok(world.clock - started < MAX_OFFLINE_WAIT_MS + MAX_TOTAL_RECOVERY_WAIT_MS + 120_000);
  assert.ok(result.diagnostics.unresolvedChecks > 0);
  assert.ok(result.diagnostics.byCategory.clientOffline + result.diagnostics.byCategory.short > 0);
  assert.equal(prisma.sites[0].active, true, "no site marked inactive");
  assert.equal(prisma.writes.length, 0, "nothing written from unresolved reads");
});

test("16/17. the connectivity probe reads real transport codes and never treats HTTP or JSON-RPC errors as offline", async () => {
  const operatorOf = testRpc(makeWorld()).operatorOf;
  const probeWith = (behaviour) => createConnectivityProbe({ urls: URLS, operatorOf, fetchImpl: async (url) => behaviour(url), timeoutMs: 50 });
  const transport = (code) => { throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(code), { code }) }); };
  assert.equal((await probeWith(() => transport("ENOTFOUND")).check()).offline, true);
  assert.equal((await probeWith((url) => (url === DRPC ? { ok: false, status: 429 } : transport("ECONNREFUSED"))).check()).offline, false, "a 429 proves reachability");
  assert.equal((await probeWith((url) => (url === DRPC ? { ok: false, status: 503 } : transport("ENOTFOUND"))).check()).offline, false);
  assert.equal((await probeWith((url) => (url === DRPC ? transport("ENOTFOUND") : { ok: true, status: 200 })).check()).offline, false, "one operator down is not client-offline");
  assert.equal((await probeWith(() => { throw new Error("weird failure"); }).check()).offline, false, "an unclassified error is not proof");
  const hang = createConnectivityProbe({ urls: URLS, operatorOf, fetchImpl: (url, init) => new Promise((resolve, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))), timeoutMs: 20 });
  assert.equal((await hang.check()).offline, false, "timeouts are not proof of offline");
});

// ---------------------------------------------------------------- diagnostics

test("21/22/23. more than 100 failures keep exact counts, the full ledger and separate sample limits", async () => {
  const keys = Array.from({ length: 150 }, (_, index) => [323, index + 1]);
  const world = makeWorld({ nextIds: { 10: 3, 323: 150, 344: 1, 387: 1 }, opened: ["10.2", "344.1", "387.1"], hooks: { override: failDrpcFor(keys) } });
  const { result } = await discover(world);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.unresolvedChecks, 150);
  assert.equal(result.diagnostics.failedChecks, 150);
  assert.deepEqual(result.diagnostics.unresolvedByProcessor, { 323: 150 });
  assert.deepEqual(result.diagnostics.failuresByProcessor, { 323: 150 });
  assert.equal(result.failureCount, 150);
  assert.equal(result.errors.failureSamples.length, 100, "failure samples are bounded");
  assert.equal(result.warningCount, 2);
  assert.equal(result.errors.warningSamples.length, 2, "warnings are not crowded out by failures");
  assert.equal(result.diagnostics.unresolvedSamples.length, 100);
  assert.equal(result.diagnostics.recovery.readsRetried, 300, "the whole ledger was retried in both passes");
});

test("24. per-operator failure counts count OKX's three endpoints as one operator", async () => {
  const target = isOpenedData(323, 4);
  const world = makeWorld({ hooks: { httpStatus: (url, list) => (OKX.includes(url) && list.some((request) => request.method === "eth_call" && request.params[0].data.toLowerCase() === target) ? 503 : 0) } });
  const { result } = await discover(world);
  assert.equal(result.unresolvedChecks, 1);
  assert.deepEqual(result.diagnostics.failuresByOperator, { okx: 1 }, "one failed check, one operator (not three endpoints)");
});

test("25/26. diagnostics are sanitized, bounded and keep the pinned block and first/last failures", async () => {
  const nasty = { code: -32000, message: `boom\u0007\u202e postgres://user:hunter2@db.internal:5432/x token=abc123 ${"y".repeat(500)}` };
  const world = makeWorld({ hooks: { override: failDrpcFor([[323, 1], [323, 5]], () => Infinity, nasty) } });
  const { result } = await discover(world);
  const diagnostics = result.diagnostics;
  assert.equal(diagnostics.pinnedBlock, String(HEAD - 2n));
  assert.ok(diagnostics.pinnedBlockAgeMs >= 0);
  assert.equal(diagnostics.firstFailure.context, "323.1 isOpened");
  assert.equal(diagnostics.lastFailure.context, "323.5 isOpened");
  for (const sample of diagnostics.unresolvedSamples) {
    assert.equal(sample.block, `0x${(HEAD - 2n).toString(16)}`);
    assert.ok(sample.attempts >= 3);
    for (const error of sample.endpointErrors) {
      assert.ok(error.message.length <= 200);
      assert.doesNotMatch(error.message, /hunter2|db\.internal|abc123|[\u0007\u202e]/);
    }
    assert.equal(sample.endpointErrorsAttributed, false, "TapeKit does not attribute these errors to endpoints");
  }
  const stored = JSON.stringify(result.errors);
  assert.doesNotMatch(stored, /hunter2|db\.internal/);
});

// ---------------------------------------------------------------- accounting regressions (Scan #32)

test("regression A: a failed check is counted once, has one ledger entry, and recovery updates that entry", async () => {
  // Persistent: the read fails in the request runner and is then reported by
  // the isOpened result processing; both paths must yield a single failure.
  const persistent = makeWorld({ hooks: { override: failDrpcFor([[323, 3]]) } });
  const { result } = await discover(persistent);
  assert.equal(result.failureCount, 1, "the total failure counter increased by exactly one");
  assert.equal(result.errors.failureSamples.filter((sample) => sample.context === "323.3 isOpened").length, 1);
  assert.equal(result.diagnostics.failedChecks, 1, "one ledger entry");
  assert.equal(result.diagnostics.unresolvedChecks, 1);
  const entries = result.diagnostics.unresolvedSamples.filter((sample) => sample.context === "323.3 isOpened");
  assert.equal(entries.length, 1, "the ledger entry is unique");
  assert.equal(result.diagnostics.recovery.passes, 2);
  assert.equal(result.diagnostics.recovery.readsRetried, 2, "both passes retried the same single entry");
  assert.ok(entries[0].attempts > 3, "recovery attempts were added to the existing entry");
  assert.notEqual(entries[0].firstFailureAt, entries[0].lastFailureAt, "first and last failure times belong to one entry");

  // Resolved in the second pass: still one entry, now resolved, no failure counted.
  const clears = makeWorld({ hooks: { override: failDrpcFor([[323, 3]], (w) => w.firstFailureAt + 80_000) } });
  const resolved = (await discover(clears)).result;
  assert.equal(resolved.status, "COMPLETE");
  assert.equal(resolved.diagnostics.recovery.passes, 2, "it failed again in the first pass before resolving");
  assert.equal(resolved.diagnostics.failedChecks, 1, "the failed first pass did not add a second entry");
  assert.equal(resolved.diagnostics.resolvedByRecovery, 1);
  assert.equal(resolved.diagnostics.unresolvedChecks, 0);
  assert.equal(resolved.failureCount, 0, "a recovered check is not reported as a failure");
});

test("regression B: agreed reads in a failed batch stay successful, uncounted and never retried", async () => {
  // One group of ten isOpened reads (processors 10, 323, 344, 387); only
  // 323.4 lacks dRPC's agreement. rpc.many rejects the whole group, so the
  // other nine must be separated out as successful.
  const world = makeWorld({ hooks: { override: failDrpcFor([[323, 4]]) } });
  const { result, prisma } = await discover(world);
  assert.equal(result.status, "PARTIAL", "PARTIAL only because 323.4 stays unresolved");
  assert.equal(result.diagnostics.failedChecks, 1, "only the genuinely failed read entered the ledger");
  assert.equal(result.diagnostics.unresolvedChecks, 1);
  assert.equal(result.diagnostics.unresolvedSamples[0].context, "323.4 isOpened");
  assert.deepEqual(result.diagnostics.failuresByProcessor, { 323: 1 });
  assert.equal(result.failureCount, 1);
  assert.deepEqual(result.errors.failureSamples.map((sample) => sample.context), ["323.4 isOpened"]);
  assert.deepEqual(addresses(prisma), ["1.2.344.tape", "1.2.387.tape", "2.2.10.tape", "3.2.323.tape"], "sites behind the agreed reads were discovered");

  const recoveryStart = world.markers[0].index;
  const retried = new Set(isOpenedRequests(world, recoveryStart).map((request) => request.params[0].data.toLowerCase()));
  assert.deepEqual([...retried], [isOpenedData(323, 4)], "agreed reads are not retried by recovery");
  for (const [processor, token] of [[10, 1], [10, 2], [10, 3], [323, 1], [323, 2], [323, 3], [323, 5], [344, 1], [387, 1]]) {
    assert.equal(isOpenedRequests(world, recoveryStart).filter((request) => request.params[0].data.toLowerCase() === isOpenedData(processor, token)).length, 0, `${processor}.${token} not retried`);
  }
});

// ---------------------------------------------------------------- factory trust (full discovery world)

test("trust: a complete discovery enumerates exactly the verified processor list at the pinned block", async () => {
  const world = makeWorld();
  const { result } = await discover(world);
  assert.equal(result.status, "COMPLETE");
  assert.equal(result.trustFailure, null);
  assert.equal(result.trust.verified, true);
  assert.equal(result.trust.approvedProcessors, 388);
  assert.deepEqual(result.trust.processors.slice(0, 2), [{ index: 0, address: processorAddress(0) }, { index: 1, address: processorAddress(1) }]);
  assert.deepEqual([...world.trustChain.state.blocks], [`0x${BigInt(result.trust.block).toString(16)}`], "every trust read used the one pinned block");
  // The trust reads finished before the first site-enumeration read.
  const firstOpener = world.requests.findIndex((request) => request.method === "eth_call" && request.params[0].to.toLowerCase() === C.opener);
  const lastSafe = world.requests.findLastIndex((request) => request.method === "eth_call" && request.params[0].to.toLowerCase() === world.trustPolicy.factoryTrust.owner.address);
  assert.ok(lastSafe >= 0 && firstOpener > lastSafe, "factory identity is verified before enumeration");
});

test("trust: a new unapproved processor stops a full discovery with no Site write and no enumeration", async () => {
  const world = makeWorld();
  world.trustChain.state.table.push(processorAddress(388));
  world.trustChain.state.codes.set(processorAddress(388), world.trustChain.state.codes.get(processorAddress(0)));
  const prisma = memoryPrisma([{ chain: 196, address: "1.2.344.tape", containerAddress: KNOWN["344.1"], active: true }]);
  const before = JSON.stringify(prisma.sites);
  const { result } = await discover(world, { prisma });
  assert.equal(result.status, "FAILED");
  assert.equal(result.trustFailure.code, "processor-unapproved");
  assert.equal(prisma.writes.length, 0);
  assert.equal(JSON.stringify(prisma.sites), before, "existing site untouched");
  assert.equal(isOpenedRequests(world).length, 0, "no site enumeration after a trust failure");
});

// ---------------------------------------------------------------- Option B: trust sources vs the general pool

test("Option B 10 and 12: a complete discovery records both approved sources; general reads keep the four-endpoint pool", async () => {
  const APPROVED = ["https://rpc.xlayer.tech", "https://xlayer.drpc.org"];
  // rpc.xlayer.tech refuses site-enumeration reads (opener): general discovery
  // may use the other configured endpoints for those, trust reads may not.
  const world = makeWorld({ hooks: { httpStatus: (url, list) => (url === APPROVED[0] && list.some((request) => request.method === "eth_call" && request.params[0].to.toLowerCase() === C.opener) ? 503 : null) } });
  const { result, rpc, trustRpc } = await discover(world);
  assert.equal(result.status, "COMPLETE", JSON.stringify(result.diagnostics?.unresolvedChecks ?? result.fatalError));
  assert.equal(result.trust.verified, true);
  assert.deepEqual(result.trust.sources.map((source) => [source.operator, source.endpoint]), [["okx", APPROVED[0]], ["drpc", APPROVED[1]]]);
  assert.match(result.trust.blockHash, /^0x[0-9a-f]{64}$/);
  // Trust-only reads (the factory owner Safe) went to the two approved sources only, and to both.
  const safe = world.trustPolicy.factoryTrust.owner.address;
  const trustOnly = world.requests.filter((request) => request.method === "eth_call" && request.params[0].to.toLowerCase() === safe);
  assert.ok(trustOnly.length > 0);
  assert.deepEqual([...new Set(trustOnly.map((request) => request.url))].sort(), [...APPROVED].sort());
  // General enumeration fell back to the other configured endpoints, as before.
  const opener = world.requests.filter((request) => request.method === "eth_call" && request.params[0].to.toLowerCase() === C.opener);
  assert.ok(opener.some((request) => !APPROVED.includes(request.url)), "the general pool still fails over among its configured endpoints");
  // The general pool itself is unchanged: four endpoints, TapeKit's labels.
  assert.deepEqual([...rpc.urls], [...XLAYER_MAINNET.rpcs]);
  assert.deepEqual([...xlayerSettings.rpcUrls], ["https://rpc.xlayer.tech", "https://xlayerrpc.okx.com", "https://xlayer.drpc.org", "https://196.rpc.thirdweb.com"]);
  const pool = createDiscoveryRpc();
  assert.deepEqual([...pool.urls], [...xlayerSettings.rpcUrls]);
  assert.deepEqual(pool.urls.map((url) => pool.operatorOf(url)), ["okx", "okx", "drpc", "okx"]);
  assert.equal(pool.quorum, 2);
  assert.deepEqual([...trustRpc.urls].sort(), [...APPROVED].sort());
});

test("Option B 12: file retrieval and scan wiring keep the general pool; the trust client is separate", () => {
  const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");
  const scan = read("scripts/phase5-scan.js");
  assert.match(scan, /kernel: createKernel\(\{ rpcUrls: \{ \[xlayerSettings\.chainId\]: xlayerSettings\.rpcUrls \} \}\)/, "file retrieval keeps the four-endpoint pool");
  assert.match(scan, /rpc: createDiscoveryRpc\(\),\s*trustRpc: createTrustRpc\(\),/);
  assert.match(read("scripts/phase2-discover.js"), /rpc: createDiscoveryRpc\(\),\s*trustRpc: createTrustRpc\(\),/);
  assert.match(read("scripts/phase3-read-files.js"), /createKernel\(\{ rpcUrls: \{ \[chain\]: xlayerSettings\.rpcUrls \} \}\)/);
  assert.match(read("config/settings.js"), /rpcUrls: XLAYER_MAINNET\.rpcs,/);
  const phase5 = read("lib/phase5-scan.js");
  assert.match(phase5, /discover\(\{ prisma, rpc, trustRpc, log/);
  assert.match(phase5, /verifyTrust\(\{ rpc, trustRpc, sites, log \}\)/);
  assert.equal((phase5.match(/sources: (?:result\.trust|checked)\.sources \?\? null/g) ?? []).length, 3, "both trust outcomes record the sources");
  const run = read("lib/phase2-run.js");
  assert.match(run, /export function createDiscoveryRpc\(\) \{\n  return createRpc\(\{\n    \.\.\.rpcOptionsFor\(XLAYER_MAINNET, xlayerSettings\.rpcUrls\),/, "the general client is unchanged");
});
