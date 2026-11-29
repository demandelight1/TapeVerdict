// Public link 3: an SVG badge with the site's current colour (read-only).
import { badgeResponse } from "../../../../../lib/web/public-api.js";
import { publicSvg } from "../../../../../lib/web/public-http.js";
import { getSiteRating } from "../../../../../lib/web/sites.js";

export async function GET(request, { params }) {
  const { address } = await params;
  return publicSvg(request, () => badgeResponse(address, getSiteRating));
}
