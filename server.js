// Production server for TapeVerdict's website and public links.
//
// Runs Next.js in this one long-lived Node process (`npm start`). Its only job
// beyond `next start` is to identify each caller for the public-link request
// limit: the address comes from the TCP connection, not from headers a client
// can forge. Behind a reverse proxy, set TAPEVERDICT_TRUSTED_PROXY_HOPS to the
// number of proxies that append to X-Forwarded-For (usually 1). It also shuts
// down gracefully on SIGTERM/SIGINT (lib/server-shutdown.js).
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import next from "next";
import { createGracefulShutdown, installShutdownHandlers } from "./lib/server-shutdown.js";
import { CLIENT_HEADER, CLIENT_SECRET_KEY, clientAddress } from "./lib/web/rate-limit.js";
import { disconnectSharedClients } from "./lib/web/shared-clients.js";

const port = Number(process.env.PORT || 3000);
const hostname = process.env.HOST || "0.0.0.0";
const trustedHops = Math.max(0, Math.min(5, Number.parseInt(process.env.TAPEVERDICT_TRUSTED_PROXY_HOPS ?? "0", 10) || 0));

const secret = randomBytes(18).toString("base64url");
globalThis[CLIENT_SECRET_KEY] = secret;

const app = next({ dev: false, hostname, port });
const handle = app.getRequestHandler();
await app.prepare();

const server = createServer((request, response) => {
  // Always overwrite: a client-sent value is never trusted.
  request.headers[CLIENT_HEADER] = `${secret} ${clientAddress(request.socket.remoteAddress, request.headers["x-forwarded-for"], trustedHops)}`;
  handle(request, response);
}).listen(port, hostname, () => {
  console.log(`TapeVerdict ready on http://${hostname === "0.0.0.0" ? "localhost" : hostname}:${port} (trusted proxy hops: ${trustedHops})`);
});

// SIGTERM/SIGINT: finish open requests, then close the database and Redis
// clients the pages created (they live on globalThis; nothing new is opened).
installShutdownHandlers(createGracefulShutdown({
  server,
  closeApp: () => app.close(),
  disconnect: () => disconnectSharedClients(globalThis),
}));
