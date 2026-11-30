// Bounded, asynchronous decoders for verified compressed payloads (Phase 9,
// stage S2 of the R-13/R-23 design). Infrastructure only: no payload graph,
// no inspection and no scan behaviour uses this module yet (stages S3/S4).
//
// Rules enforced here:
// - Only bytes wrapped by verifiedPayload() (re-hashed against their recorded
//   SHA-256) are decoded.
// - Decoded bytes are data. Nothing is executed, rendered, imported or
//   fetched. A successful decode is NOT an inspection.
// - Streaming node:zlib decoders only (work runs on the libuv thread pool);
//   synchronous zlib decompression is forbidden (a static test checks this).
// - Every output chunk passes the per-payload, site-wide and expansion-ratio
//   checks before it is retained; a failed check destroys the stream.
// - Any failure, timeout, cancellation or limit is a structured failure,
//   which callers must treat as incomplete, never as harmless.
import { createHash } from "node:crypto";
import zlib from "node:zlib";

// Approved ceilings (R13-R23-DESIGN.md §11.6).
export const DECODE_LIMITS = Object.freeze({
  maxDepth: 3,
  maxPayloadsPerSite: 1024,
  maxPayloadBytes: 16 * 1024 * 1024,
  maxSiteBytes: 128 * 1024 * 1024,
  maxExpansionRatio: 50,
  // Outputs strictly below this size are exempt from the expansion-ratio
  // check (owner-approved); the absolute byte caps always apply.
  ratioExemptBelowBytes: 64 * 1024,
  payloadTimeoutMs: 10_000,
  siteTimeoutMs: 120_000,
  maxConcurrentDecodes: 4,
});

export const DECODE_ENCODINGS = Object.freeze(["gzip", "zlib", "deflate-raw", "brotli"]);
const INPUT_SLICE_BYTES = 16 * 1024;
const ZLIB_CHUNK_BYTES = 16 * 1024;
const PAYLOAD_BRAND = Symbol("tapeverdict.verifiedPayload");
const HINT_BRAND = Symbol("tapeverdict.trustedFormatHint");

const fail = (reason, extra = {}) => Object.freeze({ ok: false, reason, ...extra });
const sha256Hex = (bytes) => `0x${createHash("sha256").update(bytes).digest("hex")}`;

/**
 * Wraps bytes that the caller has already verified (verifyReadResult or the
 * stored-content re-verification). The hash is recomputed here, so a decoder
 * can never be handed bytes that do not match their recorded fingerprint.
 */
export function verifiedPayload(bytes, expectedSha256) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("verifiedPayload requires bytes");
  const expected = String(expectedSha256 ?? "").toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(expected)) throw new TypeError("verifiedPayload requires a 0x-prefixed SHA-256");
  if (sha256Hex(bytes) !== expected) throw new Error("verifiedPayload: bytes do not match the recorded SHA-256");
  return Object.freeze({ [PAYLOAD_BRAND]: true, bytes, sha256: expected });
}
const isVerifiedPayload = (value) => Boolean(value && value[PAYLOAD_BRAND] === true);

/**
 * A format hint taken from a verified manifest (for stage S3). Only hints
 * created here are trusted; plain objects are ignored.
 */
export function trustedFormatHint(encoding, { manifestPath, manifestSha256 } = {}) {
  if (!DECODE_ENCODINGS.includes(encoding)) throw new TypeError(`unsupported hint encoding ${encoding}`);
  if (typeof manifestPath !== "string" || !manifestPath) throw new TypeError("trustedFormatHint requires the manifest path");
  if (!/^0x[0-9a-f]{64}$/i.test(String(manifestSha256 ?? ""))) throw new TypeError("trustedFormatHint requires the manifest SHA-256");
  return Object.freeze({ [HINT_BRAND]: true, source: "verified-manifest", encoding, manifestPath, manifestSha256: String(manifestSha256).toLowerCase() });
}
const isTrustedHint = (value) => Boolean(value && value[HINT_BRAND] === true);

const BROTLI_MIME = new Set(["application/x-brotli", "application/brotli"]);
const DEFLATE_MIME = new Set(["application/zlib", "application/deflate", "application/x-deflate"]);

export function hasGzipSignature(bytes) {
  return bytes.length >= 3 && bytes[0] === 0x1f && bytes[1] === 0x8b && bytes[2] === 0x08;
}
export function hasZlibHeader(bytes) {
  if (bytes.length < 2) return false;
  return (bytes[0] & 0x0f) === 8 && (bytes[0] >> 4) + 8 <= 15 && ((bytes[0] << 8) | bytes[1]) % 31 === 0;
}

/**
 * Chooses exactly one decoder from evidence, or none. There is no probing and
 * no fallback: the chosen representation is the only one ever attempted.
 *   gzip        - the gzip signature 1F 8B 08 in the bytes.
 *   zlib        - a deflate declaration/hint AND a valid zlib header.
 *   deflate-raw - a deflate declaration/hint and NO zlib header (raw deflate
 *                 has no signature, so it is never guessed from bytes alone).
 *   brotli      - a Brotli declaration (MIME application/x-brotli or
 *                 application/brotli), the .br extension, or a trusted
 *                 verified-manifest hint. Never guessed from bytes.
 * declaredFormat is the S1 classification value (from MIME or extension).
 */
export function selectDecoder({ bytes, declaredFormat = null, mime = null, extension = null, hint = null } = {}) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError("selectDecoder requires bytes");
  const declaredMime = String(mime ?? "").split(";", 1)[0].trim().toLowerCase();
  const ext = String(extension ?? "").toLowerCase();
  const trusted = isTrustedHint(hint) ? hint.encoding : null;
  const declaresBrotli = declaredFormat === "brotli" || BROTLI_MIME.has(declaredMime) || ext === ".br" || trusted === "brotli";
  const declaresDeflate = declaredFormat === "deflate" || DEFLATE_MIME.has(declaredMime) || ext === ".deflate" || ext === ".zz"
    || trusted === "zlib" || trusted === "deflate-raw";
  if (hasGzipSignature(bytes)) {
    const declaredOther = declaresBrotli || declaresDeflate;
    return { encoding: "gzip", evidence: "gzip signature", mismatch: declaredOther ? "declared another encoding; the gzip signature decides" : null };
  }
  if (trusted === "gzip" || declaredFormat === "gzip" || declaredFormat === "tar+gzip") {
    return { encoding: null, reason: "DECOMPRESSION_FAILED:signature-missing" };
  }
  if (declaresDeflate) {
    if (hasZlibHeader(bytes)) return { encoding: "zlib", evidence: "deflate declaration and zlib header" };
    if (trusted === "zlib") return { encoding: null, reason: "DECOMPRESSION_FAILED:signature-missing" };
    return { encoding: "deflate-raw", evidence: trusted === "deflate-raw" ? "trusted manifest hint" : "deflate declaration without zlib header" };
  }
  if (declaresBrotli) return { encoding: "brotli", evidence: trusted === "brotli" ? "trusted manifest hint" : "Brotli declaration" };
  return { encoding: null, reason: "DECODER_UNSUPPORTED" };
}

const FACTORIES = Object.freeze({
  gzip: (options) => zlib.createGunzip(options),
  zlib: (options) => zlib.createInflate(options),
  "deflate-raw": (options) => zlib.createInflateRaw(options),
  brotli: () => zlib.createBrotliDecompress({ chunkSize: ZLIB_CHUNK_BYTES }),
});

function mapZlibError(error) {
  if (error?.code === "Z_BUF_ERROR" || /unexpected end/i.test(String(error?.message))) return "DECOMPRESSION_FAILED:truncated";
  if (/data check/i.test(String(error?.message))) return "DECOMPRESSION_FAILED:checksum";
  return "DECOMPRESSION_FAILED:malformed";
}

/**
 * The shared budget for one site's decoding work: payload count, site-wide
 * decoded bytes, a site deadline and a four-slot concurrency gate. Close it
 * when the site's work ends.
 */
export function createSiteDecodeBudget(limits = DECODE_LIMITS) {
  const deadlineController = new AbortController();
  const deadlineTimer = setTimeout(() => deadlineController.abort(new Error("LIMIT:site-deadline")), limits.siteTimeoutMs);
  deadlineTimer.unref?.();
  let payloads = 0;
  let bytes = 0;
  let active = 0;
  let peakActive = 0;
  const waiting = [];
  const budget = {
    limits,
    signal: deadlineController.signal,
    stats: () => Object.freeze({ payloads, bytes, active, peakActive, waiting: waiting.length }),
    /** Counts n payloads; false (and nothing counted) when the site ceiling would be exceeded. */
    registerPayloads(n = 1) {
      if (payloads + n > limits.maxPayloadsPerSite) return false;
      payloads += n;
      return true;
    },
    /** Reserves decoded bytes from the site budget; false when it would be exceeded. */
    reserveBytes(n) {
      if (bytes + n > limits.maxSiteBytes) return false;
      bytes += n;
      return true;
    },
    remainingBytes: () => limits.maxSiteBytes - bytes,
    async acquire(signal) {
      if (deadlineController.signal.aborted) throw new Error("LIMIT:site-deadline");
      if (active < limits.maxConcurrentDecodes) {
        active += 1;
        peakActive = Math.max(peakActive, active);
        return;
      }
      await new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        const onAbort = (reason) => {
          const index = waiting.indexOf(entry);
          if (index >= 0) waiting.splice(index, 1);
          reject(new Error(reason));
        };
        entry.cleanup = () => {
          deadlineController.signal.removeEventListener("abort", entry.onDeadline);
          signal?.removeEventListener?.("abort", entry.onCancel);
        };
        entry.onDeadline = () => { entry.cleanup(); onAbort("LIMIT:site-deadline"); };
        entry.onCancel = () => { entry.cleanup(); onAbort("CANCELLED"); };
        deadlineController.signal.addEventListener("abort", entry.onDeadline, { once: true });
        signal?.addEventListener?.("abort", entry.onCancel, { once: true });
        waiting.push(entry);
      });
      active += 1;
      peakActive = Math.max(peakActive, active);
    },
    release() {
      active -= 1;
      const next = waiting.shift();
      if (next) { next.cleanup(); next.resolve(); }
    },
    close() {
      clearTimeout(deadlineTimer);
      if (!deadlineController.signal.aborted) deadlineController.abort(new Error("CLOSED"));
    },
  };
  return budget;
}

/**
 * Decodes one verified payload with every ceiling enforced. Returns
 * { ok: true, encoding, inputBytes, outputBytes, ratio, bytes } or a
 * structured failure { ok: false, reason, ... }. Prefer withDecodedPayload(),
 * which drops the decoded bytes as soon as the consumer returns.
 *
 * Expansion ratio = decoded bytes produced so far / total verified input
 * bytes, checked on every output chunk once at least 64 KiB has been
 * produced. Trailing input after the end of the compressed stream is
 * rejected, so for every accepted result the input bytes are exactly the
 * bytes the decoder consumed. Concatenated gzip members are decoded as one
 * stream, so their output is counted cumulatively.
 */
export async function decodeVerifiedPayload(payload, { encoding, budget, depth = 1, signal = null } = {}) {
  if (!isVerifiedPayload(payload)) return fail("INPUT_NOT_VERIFIED");
  if (!DECODE_ENCODINGS.includes(encoding)) return fail("DECODER_UNSUPPORTED");
  if (!budget) throw new TypeError("decodeVerifiedPayload requires a site budget");
  const limits = budget.limits;
  if (!Number.isInteger(depth) || depth < 1) throw new TypeError("depth must be a positive integer");
  if (depth > limits.maxDepth) return fail("LIMIT:depth", { depth });
  if (budget.signal.aborted) return fail("LIMIT:site-deadline");
  if (signal?.aborted) return fail("CANCELLED");
  if (!budget.registerPayloads(1)) return fail("LIMIT:payload-count");
  try {
    await budget.acquire(signal);
  } catch (error) {
    return fail(String(error?.message) === "CANCELLED" ? "CANCELLED" : "LIMIT:site-deadline");
  }
  try {
    return await runDecoder(payload.bytes, encoding, budget, limits, signal);
  } finally {
    budget.release();
  }
}

function runDecoder(input, encoding, budget, limits, externalSignal) {
  return new Promise((resolve) => {
    const stream = FACTORIES[encoding]({ chunkSize: ZLIB_CHUNK_BYTES });
    let chunks = [];
    let produced = 0;
    let settled = false;
    const payloadTimer = setTimeout(() => stop("LIMIT:timeout"), limits.payloadTimeoutMs);
    payloadTimer.unref?.();
    const onSiteDeadline = () => stop("LIMIT:site-deadline");
    const onCancel = () => stop("CANCELLED");
    budget.signal.addEventListener("abort", onSiteDeadline, { once: true });
    externalSignal?.addEventListener?.("abort", onCancel, { once: true });

    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(payloadTimer);
      budget.signal.removeEventListener("abort", onSiteDeadline);
      externalSignal?.removeEventListener?.("abort", onCancel);
      resolve(result);
    };
    // Genuine cancellation: destroying the stream closes the zlib handle, so
    // no further input is consumed and no further output is produced.
    function stop(reason) {
      if (settled) return;
      chunks = [];
      stream.destroy();
      settle(fail(reason, { encoding, inputBytes: input.length, outputBytes: produced, consumedBytes: stream.bytesWritten }));
    }

    stream.on("data", (chunk) => {
      if (settled) return;
      produced += chunk.length;
      if (produced > limits.maxPayloadBytes) return stop("LIMIT:payload-bytes");
      if (!budget.reserveBytes(chunk.length)) return stop("LIMIT:site-bytes");
      if (produced >= limits.ratioExemptBelowBytes && produced > limits.maxExpansionRatio * input.length) return stop("LIMIT:ratio");
      chunks.push(chunk);
    });
    stream.on("error", (error) => {
      if (settled) return;
      chunks = [];
      settle(fail(mapZlibError(error), { encoding, inputBytes: input.length, outputBytes: produced }));
    });
    stream.on("end", () => {
      if (settled) return;
      if (stream.bytesWritten !== input.length) {
        chunks = [];
        return settle(fail("DECOMPRESSION_FAILED:trailing-data", { encoding, inputBytes: input.length, outputBytes: produced, consumedBytes: stream.bytesWritten }));
      }
      const bytes = new Uint8Array(Buffer.concat(chunks, produced));
      chunks = [];
      settle(Object.freeze({ ok: true, encoding, inputBytes: input.length, outputBytes: produced, ratio: input.length ? produced / input.length : 0, bytes }));
    });

    // Feed the input in slices, respecting back-pressure, until done or stopped.
    let offset = 0;
    const feed = () => {
      while (!settled && offset < input.length) {
        const end = Math.min(offset + INPUT_SLICE_BYTES, input.length);
        const more = stream.write(input.subarray(offset, end));
        offset = end;
        if (!more) return stream.once("drain", feed);
      }
      if (!settled) stream.end();
    };
    feed();
  });
}

/**
 * Decodes, passes the bytes to consumer(bytes, meta) and returns
 * { ...meta, value } WITHOUT the decoded bytes, so they are released as soon
 * as the consumer finishes. On failure the consumer is not called.
 */
export async function withDecodedPayload(payload, options, consumer) {
  const result = await decodeVerifiedPayload(payload, options);
  if (!result.ok) return result;
  const { bytes, ...meta } = result;
  const value = await consumer(bytes, meta);
  return Object.freeze({ ...meta, value });
}

/** Caches decode outcomes (metadata only, never decoded bytes) by payload SHA-256 and encoding. */
export function createDecodeResultCache() {
  const entries = new Map();
  const strip = (result) => {
    const copy = {};
    for (const [key, value] of Object.entries(result)) {
      if (value instanceof Uint8Array || value instanceof ArrayBuffer || key === "bytes") continue;
      copy[key] = value;
    }
    return Object.freeze(copy);
  };
  return {
    key: (sha256, encoding) => `${String(sha256).toLowerCase()}:${encoding}`,
    get(sha256, encoding) { return entries.get(this.key(sha256, encoding)) ?? null; },
    set(sha256, encoding, result) { entries.set(this.key(sha256, encoding), strip(result)); },
    size: () => entries.size,
    values: () => [...entries.values()],
  };
}
