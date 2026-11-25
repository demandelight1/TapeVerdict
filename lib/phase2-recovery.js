// Phase 2 discovery reliability: failure classification, a complete ledger of
// unresolved checks, bounded recovery passes and client-offline detection.
//
// Agreement is never relaxed here. Every recovery read goes back through
// TapeKit's rpc.many, which only accepts identical answers from at least two
// different operators (three OKX endpoints count as one operator). This module
// decides only *whether* and *when* to ask again.
//
// What TapeKit exposes when rpc.many rejects:
//   rpc.short    detail.errors = up to 5 distinct per-node error strings
//                (not attributed to endpoints): not enough agreeing answers.
//   rpc.conflict detail.request = the request whose valid answers disagreed.
// rpc.stats() exposes per-endpoint lastError / fail / rateLimited / cooldown.
// TapeKit turns transport failures into the string "fetch failed", losing the
// underlying cause, so client-offline detection uses its own probe that reads
// the actual error objects (see createConnectivityProbe).

import { sanitizeText } from "./phase5-errors.js";

// Recovery passes per discovery stage, after the initial attempt.
export const RECOVERY_DELAYS_MS = Object.freeze([30_000, 120_000]);
// Hard cap on recovery-pass waiting across the whole discovery run.
export const MAX_TOTAL_RECOVERY_WAIT_MS = 900_000;
// Waits between connectivity re-checks while the client is offline, and the
// hard cap on total offline waiting across the whole discovery run. The probe
// itself is bounded by PROBE_TIMEOUT_MS per endpoint (endpoints in parallel).
export const OFFLINE_DELAYS_MS = Object.freeze([15_000, 30_000, 60_000, 120_000, 120_000, 120_000, 120_000]);
export const MAX_OFFLINE_WAIT_MS = 600_000;
export const PROBE_TIMEOUT_MS = 5_000;
export const SAMPLE_LIMIT = 100;
const MESSAGE_LIMIT = 200;

export const FAILURE = Object.freeze({ SHORT: "rpc.short", CONFLICT: "rpc.conflict", OFFLINE: "client-offline", OTHER: "other" });

// Transport-level socket/DNS failures. HTTP statuses, JSON-RPC errors and
// timeouts are deliberately not in this list: they do not prove the client is
// offline.
const TRANSPORT_CODES = new Set([
  "ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NODATA", "ENETUNREACH", "ENETDOWN", "ENETRESET",
  "EHOSTUNREACH", "EHOSTDOWN", "ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "EPIPE",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT",
]);

const clean = (value) => sanitizeText(value, MESSAGE_LIMIT);

/** Every error code in an error and its cause chain (including aggregates). */
export function errorCodes(error, depth = 0) {
  if (!error || depth > 6) return [];
  const codes = [];
  if (typeof error.code === "string") codes.push(error.code);
  if (Array.isArray(error.errors)) for (const inner of error.errors) codes.push(...errorCodes(inner, depth + 1));
  if (error.cause) codes.push(...errorCodes(error.cause, depth + 1));
  return codes;
}

export const isTransportError = (error) => errorCodes(error).some((code) => TRANSPORT_CODES.has(code));

/** Category of one per-node error string as TapeKit reports it. */
export function classifyEndpointMessage(message) {
  const text = String(message ?? "");
  if (/HTTP 429|rate.?limit|-32005|too many requests/i.test(text)) return "rate-limited";
  if (/abort|timed? ?out|timeout/i.test(text)) return "timeout";
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|ECONN|ENETUNREACH|EHOSTUNREACH|socket|network/i.test(text)) return "transport";
  if (/HTTP 5\d\d/.test(text)) return "http-5xx";
  if (/HTTP \d{3}/.test(text)) return "http-other";
  return "rpc-error";
}

/** Classifies an rpc.many rejection. Only rpc.short is retryable. */
export function classifyRpcFailure(error) {
  const detail = error?.detail;
  const message = clean(error?.messages?.en ?? error?.message ?? error);
  if (error?.name === "RpcError" && detail && Object.hasOwn(detail, "request")) {
    return { category: FAILURE.CONFLICT, retryable: false, message, conflictRequest: detail.request, endpointErrors: [] };
  }
  if (error?.name === "RpcError" && Array.isArray(detail?.errors)) {
    return { category: FAILURE.SHORT, retryable: true, message, endpointErrors: detail.errors.map((text) => ({ message: clean(text), category: classifyEndpointMessage(text) })) };
  }
  return { category: FAILURE.OTHER, retryable: false, message, endpointErrors: [] };
}

/** Per-endpoint state as TapeKit reports it, grouped by operator. */
export function endpointSnapshot(rpc, now) {
  if (typeof rpc?.stats !== "function" || typeof rpc?.operatorOf !== "function") return { available: false };
  const stats = rpc.stats();
  return {
    available: true,
    endpoints: Object.entries(stats).map(([url, entry]) => ({
      host: safeHost(url),
      operator: String(rpc.operatorOf(url)),
      lastError: entry.lastError ? clean(entry.lastError) : null,
      lastErrorCategory: entry.lastError ? classifyEndpointMessage(entry.lastError) : null,
      fail: entry.fail,
      rateLimited: entry.rateLimited,
      inCooldown: entry.cooldownUntil > now,
    })),
  };
}

function safeHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return "(invalid)";
  }
}

/**
 * Probes every configured endpoint once (in parallel, bounded timeout) with a
 * minimal eth_chainId request and classifies the actual error objects.
 * offline is true only when every independent operator has every one of its
 * endpoints failing with a transport-level error. Any HTTP response (even 429
 * or 5xx), any JSON-RPC answer, or a timeout counts as "not proven offline".
 */
export function createConnectivityProbe({ urls, operatorOf, fetchImpl = globalThis.fetch?.bind(globalThis), timeoutMs = PROBE_TIMEOUT_MS }) {
  if (!Array.isArray(urls) || !urls.length || typeof operatorOf !== "function" || typeof fetchImpl !== "function") return null;
  return {
    async check() {
      const results = await Promise.all(urls.map(async (url) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }), signal: controller.signal });
          return { url, outcome: response?.ok ? "reachable" : `reachable (HTTP ${response?.status})`, transport: false };
        } catch (error) {
          if (error?.name === "AbortError") return { url, outcome: "timeout", transport: false };
          const codes = errorCodes(error);
          const transport = codes.some((code) => TRANSPORT_CODES.has(code));
          return { url, outcome: transport ? `transport (${codes.find((code) => TRANSPORT_CODES.has(code))})` : "error (not transport)", transport };
        } finally {
          clearTimeout(timer);
        }
      }));
      const operators = {};
      for (const result of results) {
        const operator = String(operatorOf(result.url));
        operators[operator] = operators[operator] ?? { unreachable: true, endpoints: [] };
        operators[operator].endpoints.push({ host: safeHost(result.url), outcome: result.outcome });
        if (!result.transport) operators[operator].unreachable = false;
      }
      const offline = Object.values(operators).length > 0 && Object.values(operators).every((entry) => entry.unreachable);
      return { offline, operators };
    },
  };
}

/** Bounded waiting while the client is offline, shared across a discovery run. */
export class OfflineGuard {
  constructor({ probe, sleep, now, delays = OFFLINE_DELAYS_MS, maxWaitMs = MAX_OFFLINE_WAIT_MS }) {
    this.probe = probe;
    this.sleep = sleep;
    this.now = now;
    this.delays = delays;
    this.maxWaitMs = maxWaitMs;
    this.waitedMs = 0;
    this.episodes = [];
    this.exhausted = false;
    this.lastCheck = null;
  }

  /** One probe, no waiting. Returns the probe result, or null when probing is unavailable. */
  async check() {
    if (!this.probe) return null;
    this.lastCheck = await this.probe.check();
    this.lastCheckAt = this.now();
    return this.lastCheck;
  }

  /**
   * Returns { wasOffline, online }. When the client is offline, waits with the
   * increasing delays until connectivity returns or the shared budget runs out.
   */
  async ensureOnline(reason) {
    const first = await this.check();
    if (!first || !first.offline) return { wasOffline: false, online: true };
    const episode = { reason, startedAt: this.now(), waitedMs: 0, checks: 1, outcome: "offline", operators: summarizeOperators(first.operators) };
    this.episodes.push(episode);
    if (this.exhausted) {
      episode.outcome = "offline-budget-exhausted";
      return { wasOffline: true, online: false };
    }
    for (const delay of this.delays) {
      if (this.waitedMs + delay > this.maxWaitMs) break;
      await this.sleep(delay);
      this.waitedMs += delay;
      episode.waitedMs += delay;
      episode.checks += 1;
      const result = await this.check();
      if (!result.offline) {
        episode.outcome = "connectivity-restored";
        episode.endedAt = this.now();
        return { wasOffline: true, online: true };
      }
    }
    this.exhausted = true;
    episode.outcome = "offline-budget-exhausted";
    episode.endedAt = this.now();
    return { wasOffline: true, online: false };
  }
}

function summarizeOperators(operators = {}) {
  return Object.fromEntries(Object.entries(operators).map(([operator, entry]) => [operator, { unreachable: entry.unreachable, endpoints: entry.endpoints }]));
}

/** Context fields of a check, parsed for aggregation (processor, token). */
function checkIdentity(item) {
  const meta = item.meta ?? {};
  return {
    processor: Number.isSafeInteger(meta.processor) ? meta.processor : null,
    tokenId: meta.tokenId !== undefined && meta.tokenId !== null ? String(meta.tokenId) : null,
  };
}

/**
 * Complete record of every failed discovery check. Unlike the bounded error
 * samples, nothing here is dropped: recovery and final counts use it.
 */
export class FailureLedger {
  constructor({ now }) {
    this.now = now;
    this.entries = [];
    this.byItem = new Map();
    this.totals = { checks: 0, attempts: 0 };
    this.pinnedBlock = null;
    this.pinnedAt = null;
    this.recovery = { passes: 0, waitedMs: 0, readsRetried: 0, resolved: 0, skippedOffline: 0, budgetExhausted: false };
  }

  setPinnedBlock(block, at) {
    this.pinnedBlock = block === null || block === undefined ? null : String(BigInt(block));
    this.pinnedAt = at;
  }

  /** Records (or updates) a failed check. */
  fail({ stage, item, classification, attempts, snapshot }) {
    const at = this.now();
    let entry = this.byItem.get(item);
    if (!entry) {
      const identity = checkIdentity(item);
      entry = {
        id: this.entries.length + 1,
        stage,
        context: clean(item.context ?? ""),
        processor: identity.processor,
        tokenId: identity.tokenId,
        method: item.method,
        // Exact read arguments, kept for an identical retry (addresses, calldata, block).
        params: item.params,
        block: blockOf(item),
        item,
        firstFailureAt: at,
        attempts: 0,
        history: [],
        unresolved: true,
        resolvedInPass: null,
      };
      this.entries.push(entry);
      this.byItem.set(item, entry);
    }
    entry.lastFailureAt = at;
    entry.attempts += attempts;
    entry.category = classification.category;
    entry.retryable = classification.retryable && classification.category !== FAILURE.CONFLICT;
    entry.message = classification.message;
    entry.endpointErrors = classification.endpointErrors?.length ? classification.endpointErrors : null;
    entry.endpointErrorsAttributed = false; // TapeKit's rpc.short errors carry no endpoint identity
    entry.endpoints = snapshot ?? { available: false };
    if (entry.history.length < 5) entry.history.push({ at, category: classification.category, message: classification.message });
    return entry;
  }

  resolve(item, pass, attempts) {
    const entry = this.byItem.get(item);
    if (!entry || !entry.unresolved) return;
    entry.unresolved = false;
    entry.resolvedInPass = pass;
    entry.attempts += attempts;
    this.recovery.resolved += 1;
  }

  unresolved(stage = null) {
    return this.entries.filter((entry) => entry.unresolved && (stage === null || entry.stage === stage));
  }

  retryable(stage) {
    return this.unresolved(stage).filter((entry) => entry.retryable);
  }

  /** Aggregates with full counts; samples are bounded separately. */
  diagnostics({ offline, rpc }) {
    const unresolved = this.unresolved();
    const count = (predicate) => this.entries.filter(predicate).length;
    const tally = (entries, key) => entries.reduce((total, entry) => {
      const value = key(entry);
      if (value === null || value === undefined) return total;
      total[value] = (total[value] ?? 0) + 1;
      return total;
    }, {});
    const endpointCategoryCount = (category) => this.entries.reduce((total, entry) => total + ((entry.endpointErrors ?? []).some((error) => error.category === category) ? 1 : 0), 0);
    const operatorFailures = {};
    for (const entry of this.entries) {
      if (!entry.endpoints?.available) continue;
      const failingOperators = new Set(entry.endpoints.endpoints.filter((endpoint) => endpoint.lastError).map((endpoint) => endpoint.operator));
      for (const operator of failingOperators) operatorFailures[operator] = (operatorFailures[operator] ?? 0) + 1;
    }
    const byTime = [...this.entries].sort((a, b) => a.firstFailureAt - b.firstFailureAt);
    const rateLimitedRequests = typeof rpc?.stats === "function" ? Object.values(rpc.stats()).reduce((total, entry) => total + (entry.rateLimited ?? 0), 0) : null;
    const describe = (entry) => entry && { context: entry.context, stage: entry.stage, method: entry.method, processor: entry.processor, tokenId: entry.tokenId, at: new Date(entry.firstFailureAt).toISOString() };
    return {
      totalChecks: this.totals.checks,
      successfulChecks: this.totals.checks - unresolved.length,
      failedChecks: this.entries.length,
      unresolvedChecks: unresolved.length,
      resolvedByRecovery: this.recovery.resolved,
      byCategory: {
        short: count((entry) => entry.category === FAILURE.SHORT),
        conflict: count((entry) => entry.category === FAILURE.CONFLICT),
        clientOffline: count((entry) => entry.category === FAILURE.OFFLINE),
        other: count((entry) => entry.category === FAILURE.OTHER),
      },
      unresolvedByCategory: tally(unresolved, (entry) => entry.category),
      endpointErrorKinds: {
        transport: endpointCategoryCount("transport"),
        timeout: endpointCategoryCount("timeout"),
        rateLimited: endpointCategoryCount("rate-limited"),
        http5xx: endpointCategoryCount("http-5xx"),
        rpcError: endpointCategoryCount("rpc-error"),
        note: "Counts failed checks whose TapeKit per-node errors include the kind; TapeKit does not attribute these errors to endpoints.",
      },
      rateLimitedRequests,
      failuresByProcessor: tally(this.entries, (entry) => entry.processor),
      unresolvedByProcessor: tally(unresolved, (entry) => entry.processor),
      failuresByOperator: Object.keys(operatorFailures).length ? operatorFailures : null,
      failuresByOperatorNote: "Operators whose endpoints reported an error at the time a check failed (rpc.stats); endpoints of one operator count once.",
      failuresByStage: tally(this.entries, (entry) => entry.stage),
      firstFailure: describe(byTime[0]),
      lastFailure: describe(byTime.at(-1)),
      lastFailureAt: byTime.length ? new Date(Math.max(...byTime.map((entry) => entry.lastFailureAt))).toISOString() : null,
      pinnedBlock: this.pinnedBlock,
      pinnedBlockAgeMs: this.pinnedAt === null ? null : this.now() - this.pinnedAt,
      recovery: { ...this.recovery, outcome: unresolved.length ? "unresolved checks remain" : this.entries.length ? "all failed checks recovered" : "no failures" },
      offline: offline ? { episodes: offline.episodes.slice(0, 20), episodeCount: offline.episodes.length, waitedMs: offline.waitedMs, budgetExhausted: offline.exhausted } : { available: false },
      unresolvedSamples: unresolved.slice(0, SAMPLE_LIMIT).map((entry) => ({
        context: entry.context, stage: entry.stage, method: entry.method, processor: entry.processor, tokenId: entry.tokenId, block: entry.block,
        category: entry.category, retryable: entry.retryable, attempts: entry.attempts, message: entry.message,
        firstFailureAt: new Date(entry.firstFailureAt).toISOString(), lastFailureAt: new Date(entry.lastFailureAt).toISOString(),
        endpointErrors: entry.endpointErrors, endpointErrorsAttributed: entry.endpointErrorsAttributed,
        endpoints: entry.endpoints?.available ? entry.endpoints.endpoints : "unavailable",
      })),
    };
  }
}

function blockOf(item) {
  const params = Array.isArray(item.params) ? item.params : [];
  const last = params.at(-1);
  return typeof last === "string" && /^0x[0-9a-f]+$|^(latest|safe|finalized)$/i.test(last) ? last : null;
}
