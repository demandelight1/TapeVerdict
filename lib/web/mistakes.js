// Mistake reports: validation and limits. Pure (no database, no Next.js), so
// the same rules run in the submit route, the operator command and tests.
import { parseSiteQuery } from "./address.js";
import { PublicRateLimiter } from "./rate-limit.js";

export const MISTAKE_LIMITS = Object.freeze({ siteMax: 300, messageMin: 10, messageMax: 2000, contactMax: 200, bodyMax: 8192 });
export const MISTAKE_STATUSES = Object.freeze(["PENDING", "REVIEWING", "RESOLVED", "REJECTED"]);
export const OPEN_STATUSES = Object.freeze(["PENDING", "REVIEWING"]);
export const INITIAL_STATUS = "PENDING"; // the schema default
// A hidden form field people never see; anything in it marks an automated post.
export const HONEYPOT_FIELD = "website";

const BIDI_AND_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩]/g;

/** Multi-line text: keeps line breaks, removes control and bidi characters. */
export function cleanMessage(value) {
  return String(value ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, " ")
    .replace(BIDI_AND_CONTROL, "")
    .replace(/[  ]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One-line text. */
export function cleanLine(value) {
  return String(value ?? "").replace(BIDI_AND_CONTROL, " ").replace(/\s+/g, " ").trim();
}

/**
 * Validates a submission. Lengths are counted in characters after cleaning.
 * @returns {{ok: true, value: {chain: number, address: string, message: string, contact: string | null}, spam: boolean}
 *         | {ok: false, error: {code: string, field: string | null, vars?: object}}}
 */
export function validateMistake(fields) {
  const get = (name) => (typeof fields?.[name] === "string" ? fields[name] : "");
  const spam = get(HONEYPOT_FIELD).trim() !== "";
  const siteText = cleanLine(get("site"));
  if (!siteText) return { ok: false, error: { code: "site_required", field: "site" } };
  if (siteText.length > MISTAKE_LIMITS.siteMax) return { ok: false, error: { code: "site_invalid", field: "site" } };
  const parsed = parseSiteQuery(siteText);
  if (!parsed.ok || parsed.kind !== "name") return { ok: false, error: { code: "site_invalid", field: "site" } };
  const message = cleanMessage(get("message"));
  if ([...message].length < MISTAKE_LIMITS.messageMin) return { ok: false, error: { code: "message_short", field: "message", vars: { min: MISTAKE_LIMITS.messageMin } } };
  if ([...message].length > MISTAKE_LIMITS.messageMax) return { ok: false, error: { code: "message_long", field: "message", vars: { max: MISTAKE_LIMITS.messageMax } } };
  const contact = cleanLine(get("contact"));
  if ([...contact].length > MISTAKE_LIMITS.contactMax) return { ok: false, error: { code: "contact_long", field: "contact", vars: { max: MISTAKE_LIMITS.contactMax } } };
  return { ok: true, spam, value: { chain: parsed.chain, address: parsed.address, message, contact: contact || null } };
}

/** Reads a request body as text, refusing anything over `max` bytes. */
export async function readBodyLimited(request, max = MISTAKE_LIMITS.bodyMax) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) throw Object.assign(new Error("too large"), { code: "too_large" });
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      try { await reader.cancel(); } catch { /* already closed */ }
      throw Object.assign(new Error("too large"), { code: "too_large" });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw Object.assign(new Error("bad encoding"), { code: "bad_request" });
  }
}

function positiveInt(value, fallback) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

export const DEFAULT_MISTAKE_LIMITS = Object.freeze({ perClient: 5, global: 100, windowSeconds: 3600 });

/** A strict limiter for submissions: few per caller per hour, and a global cap. */
export function createMistakeLimiter(env = process.env, now = Date.now) {
  const limits = {
    perClient: positiveInt(env.TAPEVERDICT_MISTAKE_LIMIT_PER_CLIENT, DEFAULT_MISTAKE_LIMITS.perClient),
    global: positiveInt(env.TAPEVERDICT_MISTAKE_LIMIT_GLOBAL, DEFAULT_MISTAKE_LIMITS.global),
    windowSeconds: positiveInt(env.TAPEVERDICT_MISTAKE_LIMIT_WINDOW_SECONDS, DEFAULT_MISTAKE_LIMITS.windowSeconds),
  };
  return { limits, limiter: new PublicRateLimiter({ perClient: limits.perClient, global: limits.global, windowMs: limits.windowSeconds * 1000, maxKeys: 5000, now }) };
}

// Terminal output for the operator: no control sequences can reach the terminal.
export function terminalSafe(value) {
  return String(value ?? "").replace(/\u001B\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F‪-‮⁦-⁩]/g, "");
}
