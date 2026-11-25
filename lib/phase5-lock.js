import pg from "pg";
import { errorMessage } from "./phase5-errors.js";

// Global scan lock: a PostgreSQL session advisory lock held on one dedicated
// pg.Client connection, and one backend session, for the whole run.
//
// Key: the two-int4 form pg_try_advisory_lock(1414939732, 5).
//   1414939732 = 0x54564454, ASCII "TVDT" (TapeVerdict);
//   5          = the scan pipeline (Phase 5).
// The full scan, the standalone Phase 2 discovery CLI and the standalone
// Phase 3 retrieval CLI all take this same lock, so none of them can run at
// the same time as another. The reusable library functions never take it.
//
// Acquisition is atomic (pg_try_advisory_lock). PostgreSQL releases a session
// lock when its connection ends, so a crashed process cannot leave it held.
//
// Session affinity. A session lock is only meaningful on a direct connection:
// a transaction-mode pooler may run each statement on a different backend.
// No URL check can prove an endpoint is direct, so the operator must supply a
// provider-issued direct endpoint in SCAN_LOCK_DATABASE_URL. Known pooler
// endpoints are rejected where identifiable. As an additional defence (not a
// substitute), the lock records pg_backend_pid() right after acquiring and
// every assertHeld() verifies that the same backend still holds the exact
// lock. Any doubt fails closed.
//
// A lock instance is single-use. Once it is invalidated (connection error or
// end, a different backend PID, the lock no longer granted, or a failed
// health check) it stays invalid: it never reconnects or reacquires, and the
// scan using it must abort.

export const SCAN_LOCK_KEYS = Object.freeze([1414939732, 5]);
export const SCAN_LOCK_ENV = "SCAN_LOCK_DATABASE_URL";

export class ScanLockError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ScanLockError";
    this.code = code;
  }
}

/** Another process holds the lock. Nothing should be recorded. */
export const LOCK_HELD_ELSEWHERE = "LOCK_HELD_ELSEWHERE";
/** No suitable direct connection is configured. */
export const LOCK_NOT_CONFIGURED = "LOCK_NOT_CONFIGURED";
/** The lock connection failed or the lock is no longer held. */
export const LOCK_LOST = "LOCK_LOST";

// The backend serving this statement, and whether that same backend holds
// the exact advisory lock (two-int4 form: classid, objid, objsubid = 2).
const SESSION_QUERY = `SELECT pg_backend_pid() AS pid, EXISTS (
  SELECT 1 FROM pg_locks
  WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid()
    AND classid = $1::int4::oid AND objid = $2::int4::oid AND objsubid = 2
) AS held`;

// Known pooler endpoints, rejected where identifiable. This list cannot prove
// that any other endpoint is direct.
const POOLER_PORTS = new Set(["6432", "6543"]);
const POOLER_HOST = /pooler|pgbouncer|pgpool|odyssey|pgcat|supavisor|\.proxy-|(?:^|[.-])proxy(?:[.-]|$)/i;
const POOLER_PARAM = /(?:^|[?&])(?:pgbouncer=true|pool_mode=(?:transaction|statement))(?:&|$)/i;

/**
 * Returns the operator-supplied direct connection string for the lock, or
 * throws LOCK_NOT_CONFIGURED. Rejects identifiable pooler endpoints. The value
 * itself is never logged or returned in errors.
 */
export function resolveLockConnectionString(env = process.env) {
  const value = env[SCAN_LOCK_ENV];
  if (!value || !String(value).trim()) {
    throw new ScanLockError(LOCK_NOT_CONFIGURED, `${SCAN_LOCK_ENV} is not set. The scan lock needs a provider-issued direct (non-pooled) PostgreSQL endpoint.`);
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ScanLockError(LOCK_NOT_CONFIGURED, `${SCAN_LOCK_ENV} is not a valid connection URL.`);
  }
  if (!/^postgres(?:ql)?:$/i.test(url.protocol)) {
    throw new ScanLockError(LOCK_NOT_CONFIGURED, `${SCAN_LOCK_ENV} must be a postgres:// or postgresql:// URL.`);
  }
  if (POOLER_PORTS.has(url.port) || POOLER_HOST.test(url.hostname) || POOLER_PARAM.test(url.search)) {
    throw new ScanLockError(LOCK_NOT_CONFIGURED, `${SCAN_LOCK_ENV} appears to be a connection-pooler endpoint. Session advisory locks need a direct connection.`);
  }
  return value;
}

/**
 * Creates a single-use lock. Nothing connects until acquire().
 * Interface: acquire(), assertHeld(), release(), isLost(), lostReason(),
 * backendPid().
 */
export function createPgScanLock({ connectionString, Client = pg.Client, keys = SCAN_LOCK_KEYS } = {}) {
  let client = null;
  let state = "NEW"; // NEW -> HELD -> (INVALID) -> RELEASED; never back to HELD
  let backendPid = null;
  let lostReason = null;

  const invalidate = (reason) => {
    if (state !== "HELD") return;
    state = "INVALID";
    lostReason = reason;
  };

  async function closeClient() {
    const current = client;
    client = null;
    if (!current) return;
    try {
      await current.end();
    } catch {
      // The connection is already gone; PostgreSQL has released the lock.
    }
  }

  async function readSession() {
    const { rows } = await client.query(SESSION_QUERY, keys);
    const pid = Number(rows?.[0]?.pid);
    return { pid: Number.isSafeInteger(pid) && pid > 0 ? pid : null, held: rows?.[0]?.held === true };
  }

  return {
    keys,

    async acquire() {
      if (state !== "NEW") throw new ScanLockError(LOCK_LOST, "This scan lock instance was already used; create a new one for a new run.");
      if (!connectionString) {
        state = "RELEASED";
        throw new ScanLockError(LOCK_NOT_CONFIGURED, `${SCAN_LOCK_ENV} is not set.`);
      }
      state = "ACQUIRING";
      client = new Client({ connectionString, application_name: "tapeverdict-scan-lock" });
      client.on("error", (error) => invalidate(`Lock connection error: ${errorMessage(error)}`));
      client.on("end", () => invalidate("Lock connection ended"));
      let taken = false;
      try {
        await client.connect();
        const { rows } = await client.query("SELECT pg_try_advisory_lock($1::int4, $2::int4) AS locked", keys);
        taken = rows?.[0]?.locked === true;
        if (!taken) {
          throw new ScanLockError(LOCK_HELD_ELSEWHERE, "Another scan is already running.");
        }
        const session = await readSession();
        if (!session.held || session.pid === null) {
          throw new ScanLockError(LOCK_NOT_CONFIGURED, "The advisory lock is not visible on this backend session. A transaction pooler is probably in use; configure a provider-issued direct connection.");
        }
        backendPid = session.pid;
        state = "HELD";
      } catch (error) {
        state = "RELEASED";
        backendPid = null;
        if (taken && client) {
          // Best effort: behind a pooler the lock may sit on another backend,
          // which closing this client alone would not release.
          try {
            await client.query("SELECT pg_advisory_unlock($1::int4, $2::int4)", keys);
          } catch {
            // Nothing more can be done from here.
          }
        }
        await closeClient();
        if (error instanceof ScanLockError) throw error;
        throw new ScanLockError(LOCK_LOST, `Could not acquire the scan lock: ${errorMessage(error)}`);
      }
    },

    /**
     * Throws LOCK_LOST unless the connection is healthy, the backend PID is
     * the one captured at acquisition, and that backend still holds the lock.
     * A failure invalidates this instance permanently.
     */
    async assertHeld() {
      if (state === "INVALID") throw new ScanLockError(LOCK_LOST, lostReason);
      if (state !== "HELD" || !client) throw new ScanLockError(LOCK_LOST, "The scan lock is not held.");
      try {
        const session = await readSession();
        if (session.pid !== backendPid) invalidate("The lock connection is now served by a different backend session");
        else if (!session.held) invalidate("The advisory lock is no longer held by this backend session");
      } catch (error) {
        invalidate(`Lock health check failed: ${errorMessage(error)}`);
      }
      if (state === "INVALID") throw new ScanLockError(LOCK_LOST, lostReason);
    },

    isLost: () => state === "INVALID",
    lostReason: () => lostReason,
    backendPid: () => backendPid,

    /** Unlocks when the connection is still usable, and always closes it. */
    async release() {
      const usable = state === "HELD";
      state = state === "NEW" ? "NEW" : "RELEASED";
      if (client && usable) {
        try {
          await client.query("SELECT pg_advisory_unlock($1::int4, $2::int4)", keys);
        } catch {
          // Closing the connection below releases the lock regardless.
        }
      }
      await closeClient();
    },
  };
}

/** Builds the production lock from the environment, failing closed. */
export function createScanLockFromEnv(env = process.env) {
  return createPgScanLock({ connectionString: resolveLockConnectionString(env) });
}
