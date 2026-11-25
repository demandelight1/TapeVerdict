// Bounded, sanitized error samples for Scan records and logs.
//
// Messages are reduced to plain single-line text: control characters are
// removed, database URLs and credential-looking values are redacted, and the
// length is capped. Stack traces, headers and file contents are never
// recorded; callers pass only an error's message and a short context.

export const MAX_ERROR_SAMPLES = 100;
export const MAX_MESSAGE_LENGTH = 300;
export const MAX_CONTEXT_LENGTH = 160;

const REDACTIONS = [
  // Database connection strings, with or without credentials.
  [/\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s"'<>]+/gi, "[redacted-database-url]"],
  // user:password@host fragments left in any URL.
  [/\/\/[^\s/@:"'<>]+:[^\s/@"'<>]+@/g, "//[redacted-credentials]@"],
  // key=value or "key": "value" pairs for secret-looking keys.
  [/\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization)\b(\s*["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, "$1$2[redacted]"],
  // Bearer tokens.
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/g, "Bearer [redacted]"],
  // 64-hex-character values that could be private keys (not 0x-prefixed hashes).
  [/(?<![0-9a-fx])[0-9a-f]{64}(?![0-9a-f])/gi, "[redacted-hex]"],
];

export function sanitizeText(value, maxLength = MAX_MESSAGE_LENGTH) {
  let text = String(value ?? "");
  // Remove control and bidirectional-formatting characters, collapse whitespace.
  text = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  for (const [pattern, replacement] of REDACTIONS) text = text.replace(pattern, replacement);
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

/** The message only: never the stack, cause chain or attached data. */
export function errorMessage(error) {
  return sanitizeText(error?.message ?? error);
}

/** A bounded collector of sanitized error samples with exact counts. */
export class ErrorSamples {
  count = 0;
  samples = [];

  constructor(limit = MAX_ERROR_SAMPLES) {
    this.limit = limit;
  }

  add({ stage, context = null, siteId = null, address = null, message, code = null }) {
    this.count += 1;
    if (this.samples.length >= this.limit) return;
    this.samples.push({
      stage: sanitizeText(stage, 40),
      code: code === null ? null : sanitizeText(code, 60),
      siteId: Number.isSafeInteger(siteId) ? siteId : null,
      address: address === null ? null : sanitizeText(address, 80),
      context: context === null ? null : sanitizeText(context, MAX_CONTEXT_LENGTH),
      message: sanitizeText(message),
    });
  }

  toJson() {
    return { count: this.count, samples: this.samples };
  }
}
