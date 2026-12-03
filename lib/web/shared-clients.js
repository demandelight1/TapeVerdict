// Registry of the website's long-lived database clients.
//
// lib/web/db.js (read-only pool) and lib/web/mistake-store.js (the one write)
// each create their Prisma client lazily, once per process, and keep it on
// globalThis under these keys. server.js shares that global scope with the
// route handlers (as it already does for the request-limit secret), so on
// shutdown it can disconnect whichever clients exist without importing the
// database modules or creating a client of its own. No side effects here.
export const READ_ONLY_DB_KEY = Symbol.for("tapeverdict.webReadOnlyPrisma");
export const MISTAKE_WRITER_KEY = Symbol.for("tapeverdict.mistakeWriter");
export const SHARED_CLIENT_KEYS = Object.freeze([READ_ONLY_DB_KEY, MISTAKE_WRITER_KEY]);

/**
 * Disconnects every shared client that was created, once. A client that was
 * never created is skipped; one failure does not stop the others. Returns
 * counts only (never error text, which could carry connection details).
 */
export async function disconnectSharedClients(scope = globalThis, keys = SHARED_CLIENT_KEYS) {
  const clients = [];
  for (const key of keys) {
    const client = scope[key];
    if (client && typeof client.$disconnect === "function") {
      delete scope[key];
      clients.push(client);
    }
  }
  const results = await Promise.allSettled(clients.map((client) => client.$disconnect()));
  return { disconnected: results.filter((r) => r.status === "fulfilled").length, failed: results.filter((r) => r.status === "rejected").length };
}
