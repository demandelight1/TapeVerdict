// Resolves a search query to a known site using read-only lookups.
import "server-only";
import { parseSiteQuery } from "./address.js";
import { cleanText } from "./present.js";
import { findSiteByAddress, findSiteByContainer, searchSitesByName } from "./sites.js";

/**
 * @returns {{query: string, parsed: object, site?: {address: string}, matches?: object[]}}
 * `site` is set when exactly one known site matches.
 */
export async function resolveQuery(raw) {
  const query = cleanText(Array.isArray(raw) ? raw[0] : raw ?? "", 300);
  const parsed = parseSiteQuery(query);
  if (parsed.ok && parsed.kind === "name") {
    return { query, parsed, site: await findSiteByAddress(parsed.chain, parsed.address) };
  }
  if (parsed.ok && parsed.kind === "container") {
    return { query, parsed, site: await findSiteByContainer(parsed.container) };
  }
  if (!parsed.ok && parsed.reason === "not-an-address" && query.length >= 2) {
    const matches = await searchSitesByName(query);
    return { query, parsed, site: matches.length === 1 ? matches[0] : null, matches };
  }
  return { query, parsed, site: null };
}
