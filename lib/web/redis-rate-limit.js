// Shared request limiting for the public links, backed by Redis (REDIS_URL).
//
// Same policy as the in-memory PublicRateLimiter in ./rate-limit.js, applied
// across every server process that uses the same Redis database:
// - a fixed window per caller (default 120 requests per 60 s) that starts at
//   the caller's first request, plus one global window (default 3000);
// - the global window counts a request only once the caller's own window has
//   accepted it, and a refusal reports the window that refused;
// - identical results: limit, remaining, resetSeconds (at least 1) and
//   retryAfter (null when allowed).
//
// Atomicity: one Lua script increments, sets expiry and decides in a single
// Redis operation, so concurrent requests (from any process) cannot exceed the
// limit. Every key gets a PEXPIRE equal to the window, so keys always expire.
// Keys: tapeverdict:rate:v1:{public}:c:<sha256(caller) prefix> and
// tapeverdict:rate:v1:{public}:g. The caller's address is hashed, not stored
// (pseudonymised: an address can still be confirmed by hashing it again).
//
// Without REDIS_URL, the existing in-memory limiter is used unchanged (local
// development). If Redis is unreachable, slow or refuses a command, requests
// are still limited by the in-memory limiter: DEGRADED, process-local
// enforcement (each process keeps its own counts, so with N processes a caller
// may get up to N x the limit). One warning is logged when that starts and one
// notice when Redis is back; neither contains the URL, host, password or any
// caller address. Redis is used only for request limiting: PostgreSQL remains
// the authority for the scan lock (lib/phase5-lock.js).
import { createHash } from "node:crypto";
import Redis from "ioredis";
import { PublicRateLimiter } from "./rate-limit.js";
import { REDIS_CLIENT_KEY } from "./shared-clients.js";

export const RATE_KEY_PREFIX = "tapeverdict:rate:v1";
export const RATE_KEY_SCOPE = "public";
/** The script is registered on the client under this name (EVALSHA, then EVAL if not cached). */
export const RATE_COMMAND = "tapeverdictRateHit";

/** First connection: how long the first requests wait for Redis to be ready. */
export const FIRST_CONNECT_WAIT_MS = 2000;
/** Any single limiter command slower than this falls back to memory. */
export const COMMAND_TIMEOUT_MS = 1000;

export const MESSAGES = Object.freeze({
  unavailable: "TapeVerdict: Redis rate-limit store unavailable; enforcing request limits in this process only (degraded) until it reconnects.",
  restored: "TapeVerdict: Redis rate-limit store reconnected; shared request limits restored.",
  misconfigured: "TapeVerdict: REDIS_URL is not a usable Redis URL (use rediss:// for any non-local host); enforcing request limits in this process only.",
});

// KEYS[1] caller window, KEYS[2] global window.
// ARGV[1] window ms, ARGV[2] per-caller limit, ARGV[3] global limit.
// Returns {decision, count, pttl}: decision 2 = allowed (caller window),
// 0 = refused by the caller window, 1 = refused by the global window.
export const RATE_SCRIPT = `
local window = tonumber(ARGV[1])
local function hit(key)
  local count = redis.call('INCR', key)
  local ttl = redis.call('PTTL', key)
  if count == 1 or ttl < 0 then
    redis.call('PEXPIRE', key, window)
    ttl = window
  end
  return count, ttl
end
local c, cttl = hit(KEYS[1])
if c > tonumber(ARGV[2]) then return {0, c, cttl} end
local g, gttl = hit(KEYS[2])
if g > tonumber(ARGV[3]) then return {1, g, gttl} end
return {2, c, cttl}
`;

export class RedisConfigError extends Error {
  constructor(reason) {
    super(`REDIS_URL is not usable: ${reason}`);
    this.name = "RedisConfigError";
  }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * ioredis options from a redis:// or rediss:// URL. rediss:// enables TLS
 * with certificate and host-name verification. Plain redis:// is accepted only
 * for a loopback host (local development). Errors never include the URL.
 */
export function redisOptionsFromUrl(value) {
  let url;
  try {
    url = new URL(String(value ?? "").trim());
  } catch {
    throw new RedisConfigError("not a valid URL");
  }
  const tls = url.protocol === "rediss:";
  if (!tls && url.protocol !== "redis:") throw new RedisConfigError("the scheme must be rediss:// or redis://");
  if (!url.hostname) throw new RedisConfigError("no host");
  if (!tls && !LOOPBACK.has(url.hostname)) throw new RedisConfigError("a non-local host requires rediss:// (TLS)");
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const db = url.pathname && url.pathname !== "/" ? Number(url.pathname.slice(1)) : 0;
  if (!Number.isSafeInteger(db) || db < 0) throw new RedisConfigError("the database number is invalid");
  return {
    host,
    port: url.port ? Number(url.port) : 6379,
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    db,
    ...(tls ? { tls: { servername: host } } : {}),
    // Connect explicitly (sharedRedisClient), never per request.
    lazyConnect: true,
    // While disconnected, fail fast so the in-memory fallback answers at once
    // instead of queueing or retrying the request.
    enableOfflineQueue: false,
    maxRetriesPerRequest: 0,
    commandTimeout: COMMAND_TIMEOUT_MS,
    connectTimeout: 5000,
    // Keep reconnecting in the background (capped backoff); never give up.
    retryStrategy: (times) => Math.min(times * 200, 5000),
    protocol: 2,
    disableClientInfo: true,
    connectionName: "tapeverdict-web",
  };
}

/**
 * The one Redis client for this process, created on first use and kept in
 * the shared-client registry (server.js closes it on shutdown). Returns null
 * when no URL is configured. Connecting starts in the background.
 */
export function sharedRedisClient({ url = process.env.REDIS_URL, RedisClass = Redis, scope = globalThis } = {}) {
  if (scope[REDIS_CLIENT_KEY]) return scope[REDIS_CLIENT_KEY];
  if (!url) return null;
  const client = new RedisClass(redisOptionsFromUrl(url));
  // ioredis prints unhandled "error" events with a stack trace (which can name
  // the host); connection state is read from client.status instead.
  client.on("error", () => {});
  scope[REDIS_CLIENT_KEY] = client;
  Promise.resolve().then(() => client.connect()).catch(() => {});
  return client;
}

/** Hashed caller identity for Redis keys (no raw address leaves the process). */
export function hashedCallerKey(clientKey) {
  return createHash("sha256").update(String(clientKey), "utf8").digest("hex").slice(0, 32);
}

export function rateKeys(clientKey, prefix = RATE_KEY_PREFIX, scope = RATE_KEY_SCOPE) {
  // The {scope} hash tag keeps both keys in one slot, as a multi-key script needs.
  return [`${prefix}:{${scope}}:c:${hashedCallerKey(clientKey)}`, `${prefix}:{${scope}}:g`];
}

function resultFrom(limit, count, ttlMs, allowed) {
  const seconds = Math.max(1, Math.ceil(ttlMs / 1000));
  return { allowed, limit, remaining: Math.max(0, limit - count), resetSeconds: seconds, retryAfter: allowed ? null : seconds };
}

/** The shared per-caller and global windows, checked in one atomic script. */
export class RedisRateLimiter {
  constructor({ client, perClient, global, windowMs = 60_000, prefix = RATE_KEY_PREFIX }) {
    for (const [name, v] of Object.entries({ perClient, global, windowMs })) {
      if (!Number.isSafeInteger(v) || v < 1) throw new TypeError(`${name} must be a positive integer`);
    }
    // Registered once per client; ioredis sends EVALSHA and falls back to the
    // full script only when Redis has not cached it yet.
    if (typeof client[RATE_COMMAND] !== "function") client.defineCommand(RATE_COMMAND, { numberOfKeys: 2, lua: RATE_SCRIPT });
    this.client = client;
    this.perClient = perClient;
    this.global = global;
    this.windowMs = windowMs;
    this.prefix = prefix;
  }

  async check(clientKey) {
    const reply = await this.client[RATE_COMMAND](...rateKeys(clientKey, this.prefix), this.windowMs, this.perClient, this.global);
    const [decision, count, ttl] = Array.isArray(reply) ? reply.map(Number) : [];
    if (![0, 1, 2].includes(decision) || !Number.isFinite(count) || !Number.isFinite(ttl)) throw new Error("Unexpected rate-limit reply");
    if (decision === 2) return { ...resultFrom(this.perClient, count, ttl, true), scope: "client" };
    if (decision === 0) return { ...resultFrom(this.perClient, count, ttl, false), scope: "client" };
    return { ...resultFrom(this.global, count, ttl, false), scope: "global" };
  }
}

/**
 * Redis when it answers, otherwise the in-memory limiter (degraded,
 * process-local). Same check() results either way.
 */
export class ResilientRateLimiter {
  constructor({ client, redis, memory, log = console, firstConnectWaitMs = FIRST_CONNECT_WAIT_MS }) {
    this.client = client;
    this.redis = redis;
    this.memory = memory;
    this.log = log;
    this.firstConnectWaitMs = firstConnectWaitMs;
    this.firstConnect = null;
    this.degraded = false;
  }

  // The first requests wait (bounded, once) for the initial connection; after
  // that only a ready connection is used, so an outage never adds latency.
  async ready() {
    if (this.client.status === "ready") return true;
    if (!this.firstConnect) {
      this.firstConnect = new Promise((resolve) => {
        let timer = null;
        const done = (value) => { clearTimeout(timer); this.client.off?.("ready", onReady); resolve(value); };
        const onReady = () => done(true);
        this.client.once("ready", onReady);
        timer = setTimeout(() => done(false), this.firstConnectWaitMs);
        timer.unref?.();
      });
    }
    await this.firstConnect;
    return this.client.status === "ready";
  }

  async check(clientKey) {
    if (await this.ready()) {
      try {
        const result = await this.redis.check(clientKey);
        if (this.degraded) {
          this.degraded = false;
          this.log.info(MESSAGES.restored);
        }
        return result;
      } catch {
        // Fall through to the in-memory limiter. No error text is logged.
      }
    }
    if (!this.degraded) {
      this.degraded = true;
      this.log.warn(MESSAGES.unavailable);
    }
    return this.memory.check(clientKey);
  }
}

/**
 * The public-link limiter for this process: the existing in-memory limiter
 * when REDIS_URL is absent (or unusable), otherwise Redis with that limiter as
 * the fallback. check() may return a promise; callers await it.
 */
export function createPublicLimiter({ limits, env = process.env, RedisClass = Redis, scope = globalThis, log = console, memoryNow } = {}) {
  const windowMs = limits.windowSeconds * 1000;
  const memory = new PublicRateLimiter({ perClient: limits.perClient, global: limits.global, windowMs, ...(memoryNow ? { now: memoryNow } : {}) });
  if (!env.REDIS_URL) return memory;
  let client;
  try {
    client = sharedRedisClient({ url: env.REDIS_URL, RedisClass, scope });
  } catch {
    log.warn(MESSAGES.misconfigured);
    return memory;
  }
  const redis = new RedisRateLimiter({ client, perClient: limits.perClient, global: limits.global, windowMs });
  return new ResilientRateLimiter({ client, redis, memory, log });
}
