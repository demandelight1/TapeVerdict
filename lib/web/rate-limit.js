// Basic in-process request limiting for the public links. Pure: no database,
// no network, no dependencies. Fixed windows per caller plus one global window,
// so even callers that rotate addresses cannot overload the service.
//
// Limitation: counts live in this process's memory. With several server
// processes each keeps its own counts (the effective limit multiplies), and a
// restart clears them. For the public links, ./redis-rate-limit.js applies the
// same policy across processes when REDIS_URL is set, and falls back to this
// limiter (degraded, process-local) when REDIS_URL is absent or Redis is down.

export class FixedWindowLimiter {
  /**
   * @param {{limit: number, windowMs: number, maxKeys?: number, now?: () => number}} options
   */
  constructor({ limit, windowMs, maxKeys = 10_000, now = Date.now }) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError("limit must be a positive integer");
    if (!Number.isSafeInteger(windowMs) || windowMs < 1) throw new TypeError("windowMs must be a positive integer");
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
    this.now = now;
    this.windows = new Map(); // key -> { count, resetAt }; insertion order = age
  }

  get size() {
    return this.windows.size;
  }

  /** Removes expired windows; if still full, drops the oldest ones. */
  prune(now = this.now()) {
    for (const [key, window] of this.windows) if (window.resetAt <= now) this.windows.delete(key);
    while (this.windows.size >= this.maxKeys) this.windows.delete(this.windows.keys().next().value);
  }

  /** Counts one request for `key`. */
  hit(key) {
    const now = this.now();
    let window = this.windows.get(key);
    if (!window || window.resetAt <= now) {
      if (window) this.windows.delete(key);
      if (this.windows.size >= this.maxKeys) this.prune(now);
      window = { count: 0, resetAt: now + this.windowMs };
      this.windows.set(key, window);
    }
    window.count += 1;
    const allowed = window.count <= this.limit;
    return {
      allowed,
      limit: this.limit,
      remaining: Math.max(0, this.limit - window.count),
      resetSeconds: Math.max(1, Math.ceil((window.resetAt - now) / 1000)),
      retryAfter: allowed ? null : Math.max(1, Math.ceil((window.resetAt - now) / 1000)),
    };
  }
}

/** A per-caller limiter and a global limiter checked together. */
export class PublicRateLimiter {
  constructor({ perClient, global, windowMs = 60_000, maxKeys = 10_000, now = Date.now }) {
    this.client = new FixedWindowLimiter({ limit: perClient, windowMs, maxKeys, now });
    this.global = new FixedWindowLimiter({ limit: global, windowMs, maxKeys: 1, now });
  }

  check(clientKey) {
    const client = this.client.hit(`c:${clientKey}`);
    if (!client.allowed) return { ...client, scope: "client" };
    const global = this.global.hit("all");
    if (!global.allowed) return { ...global, scope: "global" };
    return { ...client, scope: "client" };
  }
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export const DEFAULT_LIMITS = Object.freeze({ perClient: 120, global: 3000, windowSeconds: 60 });

/** Limits from the environment (optional), with documented defaults. */
export function limitsFromEnv(env = process.env) {
  return {
    perClient: positiveInt(env.TAPEVERDICT_RATE_LIMIT_PER_CLIENT, DEFAULT_LIMITS.perClient),
    global: positiveInt(env.TAPEVERDICT_RATE_LIMIT_GLOBAL, DEFAULT_LIMITS.global),
    windowSeconds: positiveInt(env.TAPEVERDICT_RATE_LIMIT_WINDOW_SECONDS, DEFAULT_LIMITS.windowSeconds),
  };
}

// ---------------------------------------------------------------- caller identity

/**
 * The caller's address. With no trusted proxy (the default) this is the TCP
 * peer address and X-Forwarded-For is ignored, because any client can set it.
 * Behind N trusted reverse proxies that each append to X-Forwarded-For, the
 * caller is the Nth entry from the right.
 */
export function clientAddress(remoteAddress, forwardedFor, trustedHops = 0) {
  let address = remoteAddress || "";
  if (trustedHops > 0 && forwardedFor) {
    const chain = String(forwardedFor).split(",").map((part) => part.trim()).filter(Boolean);
    const candidate = chain[chain.length - trustedHops];
    if (candidate) address = candidate;
  }
  address = address.replace(/^::ffff:/i, "").slice(0, 64);
  return /^[0-9a-f:.]+$/i.test(address) ? address.toLowerCase() : "unknown";
}

export const CLIENT_HEADER = "x-tapeverdict-client";
export const CLIENT_SECRET_KEY = Symbol.for("tapeverdict.clientHeaderSecret");

/**
 * Reads the caller key that server.js attaches to each request. The header
 * carries a per-process secret, so a value sent by a client is ignored.
 * Without server.js (for example `next dev`) every caller shares one key,
 * which is the conservative choice.
 */
export function clientKeyFromHeaders(headers, secret = globalThis[CLIENT_SECRET_KEY]) {
  const value = headers.get(CLIENT_HEADER);
  if (secret && typeof value === "string") {
    const [given, address] = value.split(" ");
    if (given === secret && address) return address;
  }
  return "unidentified";
}
