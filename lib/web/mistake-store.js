// The website's only write: saving a mistake report. Server-side only.
//
// Everything else the website reads goes through the read-only connection in
// ./db.js. This module opens a separate small pool and exposes one function
// that can create one MistakeReport row. It stores no IP address and nothing
// beyond the site, message, optional contact and the defaults (date, status).
import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client.ts";
import { INITIAL_STATUS } from "./mistakes.js";
import { MISTAKE_WRITER_KEY } from "./shared-clients.js";

// One writer per server process; server.js disconnects it on shutdown.
const KEY = MISTAKE_WRITER_KEY;

function writer() {
  if (!globalThis[KEY]) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("The website database connection is not configured");
    const adapter = new PrismaPg({ connectionString, application_name: "tapeverdict-web-mistakes", options: "-c statement_timeout=10000", max: 2 });
    globalThis[KEY] = new PrismaClient({ adapter });
  }
  return globalThis[KEY];
}

/** Creates one report for an existing site. Returns nothing about the row. */
export async function saveMistakeReport({ siteId, message, contact }) {
  await writer().mistakeReport.create({ data: { siteId, message, contact: contact ?? null, status: INITIAL_STATUS }, select: { id: true } });
}
