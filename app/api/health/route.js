// Health check for the hosting platform: 200 {"status":"ok"} when the shared
// read-only database client answers SELECT 1, otherwise 503
// {"status":"unavailable"}. Never cached, never rate-limited, never writes.
import { readOnlyDb } from "../../../lib/web/db.js";
import { healthResponse } from "../../../lib/web/health.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { status, body, headers } = await healthResponse(readOnlyDb);
  return Response.json(body, { status, headers });
}
