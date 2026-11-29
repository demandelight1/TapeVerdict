// Mistake report submission (POST only). Strictly limited per caller, body
// size capped, fields validated, no IP address stored. Answers JSON to the
// page's script, or redirects for a plain form post without JavaScript.
import { LANG_COOKIE, translator } from "../../../lib/web/i18n.js";
import { createMistakeLimiter, HONEYPOT_FIELD, readBodyLimited, validateMistake } from "../../../lib/web/mistakes.js";
import { saveMistakeReport } from "../../../lib/web/mistake-store.js";
import { clientKeyFromHeaders } from "../../../lib/web/rate-limit.js";
import { findSiteByAddress } from "../../../lib/web/sites.js";

const LIMITER_KEY = Symbol.for("tapeverdict.mistakeLimiter");
function mistakeLimiter() {
  if (!globalThis[LIMITER_KEY]) globalThis[LIMITER_KEY] = createMistakeLimiter();
  return globalThis[LIMITER_KEY];
}

function respond(request, t, { status, code = null, field = null, vars = {}, retryAfter = null, site = "" }) {
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
  if (retryAfter) headers["Retry-After"] = String(retryAfter);
  if (wantsJson) {
    const body = code ? { ok: false, error: { code, field, message: t(`mistake.error.${code}`, vars) } } : { ok: true };
    return Response.json(body, { status, headers });
  }
  const params = new URLSearchParams(code ? { error: code } : { sent: "1" });
  if (code && site && site.length <= 300) params.set("site", site);
  return new Response(null, { status: 303, headers: { ...headers, Location: `/report-mistake?${params}` } });
}

export async function POST(request) {
  const t = translator(request.cookies.get(LANG_COOKIE)?.value);
  // Same-site form posts only (browsers always send Origin on POST).
  const origin = request.headers.get("origin");
  if (origin) {
    let sameHost = false;
    try { sameHost = new URL(origin).host === request.headers.get("host"); } catch { sameHost = false; }
    if (!sameHost) return respond(request, t, { status: 403, code: "bad_request" });
  }
  const { limiter } = mistakeLimiter();
  const limit = limiter.check(clientKeyFromHeaders(request.headers));
  if (!limit.allowed) {
    return respond(request, t, { status: 429, code: "rate_limited", retryAfter: limit.retryAfter, vars: { minutes: Math.max(1, Math.ceil(limit.retryAfter / 60)) } });
  }
  const type = (request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") return respond(request, t, { status: 415, code: "bad_request" });

  let body;
  try {
    body = await readBodyLimited(request);
  } catch (error) {
    return respond(request, t, { status: error.code === "too_large" ? 413 : 400, code: error.code === "too_large" ? "too_large" : "bad_request" });
  }
  const params = new URLSearchParams(body);
  const fields = {};
  for (const name of ["site", "message", "contact", HONEYPOT_FIELD]) {
    if (params.getAll(name).length > 1) return respond(request, t, { status: 400, code: "bad_request" });
    fields[name] = params.get(name) ?? "";
  }
  const result = validateMistake(fields);
  if (!result.ok) return respond(request, t, { status: 400, code: result.error.code, field: result.error.field, vars: result.error.vars, site: fields.site });
  // Automated posts get the same answer as people, but nothing is stored.
  if (result.spam) return respond(request, t, { status: 200 });

  try {
    const site = await findSiteByAddress(result.value.chain, result.value.address);
    if (!site) return respond(request, t, { status: 400, code: "site_unknown", field: "site", site: fields.site });
    await saveMistakeReport({ siteId: site.id, message: result.value.message, contact: result.value.contact });
  } catch {
    return respond(request, t, { status: 503, code: "unavailable" });
  }
  return respond(request, t, { status: 200 });
}
