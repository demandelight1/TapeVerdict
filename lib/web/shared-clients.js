// Registry of the website's long-lived shared clients.
//
// lib/web/db.js (read-only pool) and lib/web/mistake-store.js (the one write)
// each create their Prisma client lazily, once per process, and keep it on
// globalThis under these keys. lib/web/redis-rate-limit.js does the same for
// the Redis client behind the public request limit, and only when REDIS_URL is
// set. server.js shares that global scope with the route handlers (as it
// already does for the request-limit secret), so on shutdown it can close
// whichever clients exist without importing those modules or creating a
// client of its own. No side effects here.
export const READ_ONLY_DB_KEY = Symbol.for("tapeverdict.webReadOnlyPrisma");
export const MISTAKE_WRITER_KEY = Symbol.for("tapeverdict.mistakeWriter");
export const REDIS_CLIENT_KEY = Symbol.for("tapeverdict.redisRateLimit");
export const SHARED_CLIENT_KEYS = Object.freeze([READ_ONLY_DB_KEY, MISTAKE_WRITER_KEY, REDIS_CLIENT_KEY]);

/** Longest wait for a Redis QUIT before the connection is dropped instead. */
export const REDIS_QUIT_TIMEOUT_MS = 2000;

const isPrisma = (client) => typeof client?.$disconnect === "function";
const isRedis = (client) => typeof client?.quit === "function" && typeof client?.disconnect === "function";

// Redis: QUIT politely when connected (bounded), otherwise drop the socket and
// stop reconnecting. Never opens a connection just to close it.
async function closeRedis(client, timeoutMs) {
  if (client.status !== "ready") {
    client.disconnect();
    return;
  }
  let timer;
  try {
    await Promise.race([
      client.quit(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("QUIT timed out")), timeoutMs); }),
    ]);
  } catch (error) {
    client.disconnect();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Closes every shared client that was created, once. A client that was never
 * created is skipped; one failure does not stop the others. Returns counts
 * only (never error text, which could carry connection details).
 */
export async function disconnectSharedClients(scope = globalThis, keys = SHARED_CLIENT_KEYS, { redisQuitTimeoutMs = REDIS_QUIT_TIMEOUT_MS } = {}) {
  const closing = [];
  for (const key of keys) {
    const client = scope[key];
    if (isPrisma(client)) {
      delete scope[key];
      closing.push(client.$disconnect());
    } else if (isRedis(client)) {
      delete scope[key];
      closing.push(closeRedis(client, redisQuitTimeoutMs));
    }
  }
  const results = await Promise.allSettled(closing);
  return { disconnected: results.filter((r) => r.status === "fulfilled").length, failed: results.filter((r) => r.status === "rejected").length };
}
