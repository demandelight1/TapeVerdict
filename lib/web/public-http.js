// HTTP glue shared by the three public links: request limiting, headers,
// and the stable JSON error shape. Server-side only.
import "server-only";
import { createHash } from "node:crypto";
import { errorBody, renderBadge } from "./public-api.js";
import { clientKeyFromHeaders, limitsFromEnv } from "./rate-limit.js";
import { createPublicLimiter } from "./redis-rate-limit.js";

const LIMITER_KEY = Symbol.for("tapeverdict.publicRateLimiter");

// One limiter per process: shared Redis windows when REDIS_URL is set (with
// the in-memory limiter as a degraded fallback), else the in-memory limiter.
export function publicLimiter() {
  if (!globalThis[LIMITER_KEY]) {
    const limits = limitsFromEnv();
    globalThis[LIMITER_KEY] = { limits, limiter: createPublicLimiter({ limits }) };
  }
  return globalThis[LIMITER_KEY];
}

const BASE_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "X-Content-Type-Options": "nosniff",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

function limitHeaders(result) {
  return { "RateLimit-Limit": String(result.limit), "RateLimit-Remaining": String(result.remaining), "RateLimit-Reset": String(result.resetSeconds) };
}

function refusalMessage(result) {
  return `Too many requests. Please wait ${result.retryAfter} second${result.retryAfter === 1 ? "" : "s"} and try again.`;
}

/** Runs one public JSON request under the limit. `produce` returns {status, body, headers}. */
export async function publicJson(request, produce) {
  const result = await publicLimiter().limiter.check(clientKeyFromHeaders(request.headers));
  if (!result.allowed) {
    return Response.json(errorBody("rate_limited", refusalMessage(result), { retryAfter: result.retryAfter }), {
      status: 429,
      headers: { ...BASE_HEADERS, ...limitHeaders(result), "Retry-After": String(result.retryAfter), "Cache-Control": "no-store" },
    });
  }
  try {
    const { status, body, headers } = await produce();
    return Response.json(body, { status, headers: { ...BASE_HEADERS, ...limitHeaders(result), ...headers } });
  } catch {
    // No internal details leave the server.
    return Response.json(errorBody("unavailable", "Results are unavailable right now. Please try again later."), {
      status: 503, headers: { ...BASE_HEADERS, "Cache-Control": "no-store", "Retry-After": "60" },
    });
  }
}

const SVG_HEADERS = {
  ...BASE_HEADERS,
  "Content-Type": "image/svg+xml; charset=utf-8",
  // An SVG opened directly may not run anything or load anything.
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
};

/** Runs one badge request under the limit. */
export async function publicSvg(request, produce) {
  const result = await publicLimiter().limiter.check(clientKeyFromHeaders(request.headers));
  if (!result.allowed) {
    return new Response(renderBadge({ state: "RATE_LIMITED" }), {
      status: 429,
      headers: { ...SVG_HEADERS, ...limitHeaders(result), "Retry-After": String(result.retryAfter), "Cache-Control": "no-store" },
    });
  }
  let output;
  try {
    output = await produce();
  } catch {
    return new Response(renderBadge({ state: "GREY" }), { status: 503, headers: { ...SVG_HEADERS, "Cache-Control": "no-store", "Retry-After": "60" } });
  }
  const etag = `"${createHash("sha256").update(output.body).digest("base64url").slice(0, 27)}"`;
  const headers = { ...SVG_HEADERS, ...limitHeaders(result), ...output.headers, ETag: etag };
  if (output.status === 200 && request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(output.body, { status: output.status, headers });
}
