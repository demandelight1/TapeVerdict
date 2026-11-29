// Public link 1: the list of sites and their current colours (read-only).
import { siteListResponse } from "../../../../lib/web/public-api.js";
import { publicJson } from "../../../../lib/web/public-http.js";
import { listSites } from "../../../../lib/web/sites.js";

export async function GET(request) {
  return publicJson(request, () => siteListResponse(request.nextUrl.searchParams, listSites));
}
