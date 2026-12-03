// Graceful shutdown for the website server (server.js only; the scanner has
// its own signal handling in scripts/phase5-scan.js and does not load this).
//
// On SIGTERM or SIGINT: stop accepting connections, let open requests finish,
// close Next.js, close the shared database and Redis clients, exit 0. Runs once;
// repeated signals reuse the same shutdown. If it has not finished within the
// deadline (under the hosting platform's default 30 s), remaining connections
// are closed and the process exits 1. Log lines never include error text,
// which could carry connection details.

export const SHUTDOWN_TIMEOUT_MS = 25_000;
export const SHUTDOWN_SIGNALS = Object.freeze(["SIGTERM", "SIGINT"]);
const INSTALLED = Symbol.for("tapeverdict.shutdownHandlersInstalled");

/**
 * Returns shutdown(signal), which starts the shutdown once and returns the same
 * promise on every later call.
 * - server: the node:http server.
 * - closeApp: optional async cleanup (Next.js app.close()).
 * - disconnect: async; closes the shared database and Redis clients and may return
 *   { failed } as a count.
 */
export function createGracefulShutdown({
  server,
  closeApp = async () => {},
  disconnect = async () => ({ failed: 0 }),
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
  log = console,
  exit = (code) => process.exit(code),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  let running = null;

  return function shutdown(signal = "shutdown") {
    if (running) return running;
    let finished = false;
    let timer = null;
    const finish = (code) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimer(timer);
      exit(code);
    };

    log.log(`${signal} received: closing the server (open requests have up to ${Math.round(timeoutMs / 1000)} s).`);
    timer = setTimer(() => {
      log.error(`Shutdown did not finish within ${Math.round(timeoutMs / 1000)} s: closing remaining connections and exiting.`);
      try { server.closeAllConnections?.(); } catch { /* exiting anyway */ }
      finish(1);
    }, timeoutMs);

    running = (async () => {
      let code = 0;
      try {
        await new Promise((resolve, reject) => {
          server.close((error) => (error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve()));
          server.closeIdleConnections?.();
        });
      } catch (error) {
        code = 1;
        log.error(`Server close failed (${error?.code ?? error?.name ?? "error"}).`);
      }
      try {
        await closeApp();
      } catch (error) {
        code = 1;
        log.error(`Next.js cleanup failed (${error?.code ?? error?.name ?? "error"}).`);
      }
      try {
        const result = await disconnect();
        if (result?.failed) {
          code = 1;
          log.error(`${result.failed} shared client(s) did not disconnect cleanly.`);
        }
      } catch (error) {
        code = 1;
        log.error(`Shared client disconnect failed (${error?.code ?? error?.name ?? "error"}).`);
      }
      if (!finished) log.log(code === 0 ? "Shutdown complete." : "Shutdown finished with errors.");
      finish(code);
    })();
    return running;
  };
}

/** Installs the SIGTERM/SIGINT handlers once per process. Returns false if already installed. */
export function installShutdownHandlers(shutdown, proc = process) {
  if (proc[INSTALLED]) return false;
  proc[INSTALLED] = true;
  for (const signal of SHUTDOWN_SIGNALS) proc.on(signal, () => { shutdown(signal); });
  return true;
}
