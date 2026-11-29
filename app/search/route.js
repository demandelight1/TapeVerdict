// Search form target. Answers with a real HTTP redirect: to the site's report
// when exactly one known site matches, otherwise to /lookup, which explains
// what was not found. Read-only; never starts a scan.
import { resolveQuery } from "../../lib/web/resolve.js";

export async function GET(request) {
  const raw = request.nextUrl.searchParams.get("q") ?? "";
  const { query, site } = await resolveQuery(raw);
  const target = site ? `/site/${site.address}` : `/lookup?q=${encodeURIComponent(query)}`;
  // Relative Location: correct whatever host or proxy the site is served behind.
  return new Response(null, { status: 303, headers: { Location: target, "Cache-Control": "no-store" } });
}
