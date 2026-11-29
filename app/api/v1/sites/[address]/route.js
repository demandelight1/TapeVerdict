// Public link 2: one site's full report (read-only).
import { siteReportResponse } from "../../../../../lib/web/public-api.js";
import { publicJson } from "../../../../../lib/web/public-http.js";
import { getSiteReport } from "../../../../../lib/web/sites.js";

export async function GET(request, { params }) {
  const { address } = await params;
  return publicJson(request, () => siteReportResponse(address, getSiteReport));
}
