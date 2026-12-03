// Read-only database access for the website (server-side only).
//
// The website never writes. Every connection in this pool starts with
// default_transaction_read_only=on, so PostgreSQL itself rejects any INSERT,
// UPDATE, DELETE or DDL that a page might accidentally issue. The scanner keeps
// using lib/prisma.js; this client is separate.
import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/client.ts";
import { READ_ONLY_DB_KEY } from "./shared-clients.js";

function createClient() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("The website database connection is not configured");
  const adapter = new PrismaPg({
    connectionString,
    application_name: "tapeverdict-web",
    options: "-c default_transaction_read_only=on -c statement_timeout=10000",
    max: 5,
  });
  return new PrismaClient({ adapter });
}

// One client per server process (development hot reloads reuse it). server.js
// disconnects it on shutdown through the same key (./shared-clients.js).
const globalKey = READ_ONLY_DB_KEY;

export function readOnlyDb() {
  if (!globalThis[globalKey]) globalThis[globalKey] = createClient();
  return globalThis[globalKey];
}
