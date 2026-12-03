// Health check for the hosting platform (GET /api/health).
//
// Runs one `SELECT 1` on the website's existing read-only client (its sessions
// start with default_transaction_read_only=on) and answers 200 or 503 with a
// fixed, minimal body. Nothing from an error (message, SQL, stack, connection
// details) is ever returned. Not rate-limited: it reads no site data.
// No imports, so it can be tested with a stand-in client.

export const HEALTH_TIMEOUT_MS = 3000; // under the platform's 5 s check timeout
export const HEALTH_HEADERS = Object.freeze({ "Cache-Control": "no-store" });

/** True when the client answers `SELECT 1` within the time limit. */
export async function databaseAnswers(db, { timeoutMs = HEALTH_TIMEOUT_MS } = {}) {
  let timer;
  try {
    const query = db.$queryRaw`SELECT 1`;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("health check timed out")), timeoutMs);
    });
    await Promise.race([query, deadline]);
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** `getDb` returns the shared read-only client (it throws when unconfigured). */
export async function healthResponse(getDb, options = {}) {
  let ok = false;
  try {
    ok = await databaseAnswers(getDb(), options);
  } catch {
    ok = false;
  }
  return ok
    ? { status: 200, body: { status: "ok" }, headers: { ...HEALTH_HEADERS } }
    : { status: 503, body: { status: "unavailable" }, headers: { ...HEALTH_HEADERS } };
}
