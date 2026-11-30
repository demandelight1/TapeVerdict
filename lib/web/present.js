// Presentation helpers for the website. Pure: inputs are database rows.
//
// The colour shown is always the persisted effective colour (Site.colour,
// written by Phase 4's persistSiteReport / setManualOverride). Nothing here
// re-derives a colour. The only decision made here is whether a site has been
// rated at all: a site with no automatic rating, no report facts and no hand
// review has never been checked, even though the column default stores GREY.

// Same wording as lib/phase4-site-rating.js COLOUR_TEXT (asserted by
// scripts/web.test.js, so the two cannot drift apart).
export const COLOUR_TEXT = Object.freeze({
  GREEN: "No danger signs found.",
  YELLOW: "Be careful.",
  RED: "Dangerous.",
  GREY: "Could not check.",
});
export const NOT_CHECKED = "NOT_CHECKED";
export const NOT_CHECKED_TEXT = "Not yet checked.";
export const REVIEWED_BY_HAND = "Reviewed by hand";
export const SITE_COLOURS = Object.freeze(["GREEN", "YELLOW", "RED", "GREY"]);
export const RATING_KEYS = Object.freeze([...SITE_COLOURS, NOT_CHECKED]);

export const RATING_LABEL = Object.freeze({ GREEN: "Green", YELLOW: "Yellow", RED: "Red", GREY: "Grey", NOT_CHECKED: "Not checked" });
// Longer explanation shown under the colour on a report.
export const RATING_DETAIL = Object.freeze({
  GREEN: "Every supported file was checked by all nine danger checks and none of them matched. This is not a guarantee: the checks look for known danger signs only.",
  YELLOW: "At least one caution sign was found. Read the findings before you connect a wallet.",
  RED: "At least one danger sign was found. Do not enter a recovery phrase or connect a wallet.",
  GREY: "TapeVerdict could not finish checking this site, so it has no green, yellow or red result. Treat it with care.",
  NOT_CHECKED: "This site was found on-chain but its files have not been checked yet. No rating exists.",
});
// Short glyphs so meaning never depends on colour alone.
export const RATING_GLYPH = Object.freeze({ GREEN: "✓", YELLOW: "!", RED: "✕", GREY: "?", NOT_CHECKED: "–" });

const VERIFIED_STATUSES = new Set(["DOWNLOADED_VERIFIED", "UNCHANGED_VERIFIED"]); // lib/phase4-verified-files.js
const FACT_VALUES = new Set(["YES", "NO", "UNKNOWN"]);

export function isRated(site) {
  return site.autoColour != null || site.reportFacts != null || SITE_COLOURS.includes(site.overrideColour);
}

/** The rating key to display: the persisted effective colour, or NOT_CHECKED. */
export function ratingKey(site) {
  if (!isRated(site)) return NOT_CHECKED;
  return SITE_COLOURS.includes(site.colour) ? site.colour : "GREY";
}

export function overrideState(site) {
  const colour = SITE_COLOURS.includes(site.overrideColour) ? site.overrideColour : null;
  return {
    active: Boolean(colour),
    colour,
    note: site.overrideNote ? String(site.overrideNote) : null,
    automaticColour: SITE_COLOURS.includes(site.autoColour) ? site.autoColour : null,
  };
}

/** Totals by displayed rating. NOT_CHECKED is never folded into a colour. */
export function ratingTotals(sites) {
  const totals = Object.fromEntries(RATING_KEYS.map((key) => [key, 0]));
  for (const site of sites) totals[ratingKey(site)] += 1;
  return { ...totals, total: sites.length };
}

const normalizeHash = (value) => (typeof value === "string" && value ? value.toLowerCase() : null);

function isVerifiedCurrent(file) {
  return file && file.changeStatus !== "REMOVED" && VERIFIED_STATUSES.has(file.downloadStatus) &&
    file.integrityStatus === "VERIFIED" && Boolean(file.fingerprint) && Boolean(normalizeHash(file.contentSha256));
}

/**
 * Current findings, using Phase 4's rule: a sign counts only for a current,
 * verified file whose content is the content the sign was found in.
 * Older signs are history and are not shown as findings.
 */
export function currentFindings(files, signs) {
  const byId = new Map(files.map((file) => [file.id, file]));
  const levelOrder = { RED: 0, YELLOW: 1 };
  return signs
    .filter((sign) => {
      // Signs found in derived (decompressed or embedded) content are
      // presented by lib/web/derived.js with their own currency rule.
      if (sign.derivedContentId != null) return false;
      const file = byId.get(sign.fileId);
      return isVerifiedCurrent(file) && normalizeHash(sign.contentSha256) === normalizeHash(file.contentSha256);
    })
    .map((sign) => ({ id: sign.id, checkId: sign.checkId, level: sign.level, evidence: sign.shortEvidence, path: byId.get(sign.fileId).path }))
    .sort((a, b) => levelOrder[a.level] - levelOrder[b.level] || a.checkId.localeCompare(b.checkId) || a.path.localeCompare(b.path) || a.id - b.id);
}

function fact(value, fallbackNote) {
  const status = FACT_VALUES.has(value?.status) ? value.status : "UNKNOWN";
  return {
    status,
    note: typeof value?.note === "string" ? value.note : (status === "UNKNOWN" ? fallbackNote : null),
    evidence: Array.isArray(value?.evidence) ? value.evidence : [],
    // usesWallet only (Phase 9 S4): wallet capability that is NOT wallet use
    // (an SDK, a provider reference, library internals), and calls whose
    // ownership could not be established. Absent in older reports.
    capability: Array.isArray(value?.capability) ? value.capability : [],
    unresolved: Array.isArray(value?.unresolved) ? value.unresolved : [],
  };
}

const GRAPH_STATUSES = new Set(["COMPLETE", "PARTIAL", "NOT_RUN"]);
const count = (value) => (Number.isFinite(Number(value)) && value !== null ? Number(value) : null);

/** The stored payload-graph outcome (report facts version 4); null for older reports. */
function graphFacts(graph) {
  if (!graph || typeof graph !== "object" || !GRAPH_STATUSES.has(graph.status)) return null;
  const derived = graph.derivedInspection && typeof graph.derivedInspection === "object" ? graph.derivedInspection : null;
  return {
    status: graph.status,
    reasonCount: count(graph.reasonCount) ?? 0,
    reasons: (Array.isArray(graph.reasons) ? graph.reasons : []).slice(0, 20),
    applicationNodes: count(graph.applicationNodes),
    uninspectedApplicationNodes: count(graph.uninspectedApplicationNodes),
    derivedInspection: derived ? {
      files: count(derived.files) ?? 0,
      completeFiles: count(derived.completeFiles) ?? 0,
      currentUnits: count(derived.currentUnits) ?? 0,
    } : null,
  };
}

const breakdown = (files) => files && typeof files.mediaSkipped === "number";

/**
 * The display status of one File row. A file declared as
 * application/octet-stream has no type information; an old record that skipped
 * such a file as binary never had its content identified, so it is shown as
 * "not content-checked", never as an image or media file.
 */
export function fileStatusKey(file) {
  const declared = String(file?.type ?? "").split(";", 1)[0].trim().toLowerCase();
  if (file?.downloadStatus === "SKIPPED_BINARY" && declared === "application/octet-stream") return "NOT_CONTENT_CHECKED";
  // R-23: an old record that skipped declared compressed, archive or executable
  // content as binary never had its bytes identified; it is not media.
  const extension = String(file?.path ?? "").toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? "";
  const textExtension = TEXT_FILE_EXTENSIONS.has(extension);
  if (file?.downloadStatus === "SKIPPED_BINARY" && !textExtension
    && (DECLARED_CONTAINER_MIME_TYPES.has(declared) || DECLARED_CONTAINER_EXTENSIONS.has(extension))) {
    return "NOT_CONTENT_CHECKED_DECLARED";
  }
  return file?.downloadStatus ?? null;
}

// Mirrors of lib/phase3-files.js (website code may not import retrieval
// modules); scripts/web.test.js asserts that the lists stay identical.
export const DECLARED_CONTAINER_MIME_TYPES = Object.freeze(new Set([
  "application/gzip", "application/x-gzip", "application/zlib", "application/deflate", "application/x-deflate",
  "application/x-brotli", "application/brotli", "application/zstd", "application/x-zstd", "application/x-xz",
  "application/x-bzip2", "application/x-bzip", "application/zip", "application/x-zip-compressed",
  "application/x-tar", "application/x-gtar", "application/x-7z-compressed", "application/vnd.rar",
  "application/x-rar-compressed", "application/wasm",
]));
export const DECLARED_CONTAINER_EXTENSIONS = Object.freeze(new Set([
  ".gz", ".svgz", ".tgz", ".deflate", ".zz", ".br", ".zst", ".xz", ".bz2", ".zip", ".tar", ".7z", ".rar", ".wasm",
]));
const TEXT_FILE_EXTENSIONS = new Set([".html", ".htm", ".js", ".mjs", ".cjs", ".css", ".json", ".webmanifest", ".svg"]);

/** Facts from the stored Phase 4 report. Missing data stays UNKNOWN, never NO. */
export function reportFacts(site) {
  const stored = site.reportFacts && typeof site.reportFacts === "object" ? site.reportFacts : null;
  const facts = stored?.facts ?? null;
  const notChecked = "This site has not been checked yet.";
  const fullyOnChain = fact(facts?.fullyOnChain, stored ? "No stored evidence." : notChecked);
  // Fully on-chain can only be YES with stored evidence of it; never inferred.
  // Phase 4 gives YES only with no outside reference AND gateway evidence of
  // zero blocked requests (assessFullyOnChain); anything else is not a YES.
  if (fullyOnChain.status === "YES" && !(facts?.fullyOnChain?.staticStatus === "NONE_FOUND" && facts?.fullyOnChain?.runtime?.status === "NONE_BLOCKED")) {
    fullyOnChain.status = "UNKNOWN";
    fullyOnChain.note = "Stored data said yes without supporting evidence, so this is shown as unknown.";
  }
  const files = facts?.files ?? null;
  const inspection = stored?.inspection ?? null;
  return {
    stored: Boolean(stored),
    usesWallet: fact(facts?.usesWallet, stored ? "No stored evidence." : notChecked),
    fullyOnChain,
    runtimeEvidence: facts?.fullyOnChain?.runtime?.status ?? null,
    files: files ? {
      total: Number(files.total ?? 0),
      checked: Number(files.checked ?? 0),
      binarySkipped: Number(files.binarySkipped ?? 0),
      // Report facts version 3 split intentional binary skips into declared
      // media and content-identified binaries, and count untyped files that
      // were not inspected. Older reports cannot say what was skipped, so they
      // are null (never shown as "image or media").
      mediaSkipped: breakdown(files) ? Number(files.mediaSkipped ?? 0) : null,
      otherBinarySkipped: breakdown(files) ? Number(files.otherBinarySkipped ?? 0) : null,
      notInspected: breakdown(files) ? {
        executable: Number(files.notInspected?.executable ?? 0),
        archive: Number(files.notInspected?.archive ?? 0),
        compressed: Number(files.notInspected?.compressed ?? 0),
        // Report facts version 4 (Phase 9 S3): positively obsolete releases.
        ...(files.notInspected?.obsolete !== undefined ? { obsolete: Number(files.notInspected.obsolete) } : {}),
      } : null,
      notChecked: Number(files.notChecked ?? 0),
      checkedBytes: files.checkedBytes == null ? null : Number(files.checkedBytes),
    } : null,
    inspection: inspection ? {
      complete: inspection.complete === true,
      status: inspection.status ?? (inspection.complete ? "COMPLETE" : "INCOMPLETE"),
      reasons: Array.isArray(inspection.incompleteReasons) ? inspection.incompleteReasons : [],
      reasonCount: Number(inspection.reasonCount ?? inspection.incompleteReasons?.length ?? 0),
      inventoryStatus: inspection.inventoryStatus ?? null,
    } : null,
    graph: graphFacts(facts?.graph),
    rulesetVersion: typeof stored?.rulesetVersion === "string" ? stored.rulesetVersion : null,
    colourReason: typeof stored?.colourReason === "string" ? stored.colourReason : null,
    signCount: Number.isInteger(stored?.signCount) ? stored.signCount : null,
    historicalSignCount: Number.isInteger(stored?.historicalSignCount) ? stored.historicalSignCount : 0,
  };
}

// Untrusted text (site names, file paths, evidence, notes) is rendered by
// React as text, never as markup. This also strips control and bidirectional
// override characters, which can make text display differently from what it is.
const UNSAFE_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩]/g;
export function cleanText(value, max = 300) {
  if (value == null) return "";
  const text = String(value).replace(UNSAFE_CHARS, "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function formatBytes(bytes) {
  if (bytes == null || !Number.isFinite(Number(bytes))) return "Unknown";
  const n = Number(bytes);
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value.toFixed(value < 100 ? 1 : 0)} ${units[unit]}`;
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false });
export function formatDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${DATE_FORMAT.format(date)} UTC`;
}

/** Filters for the site list. Unknown values are ignored, not trusted. */
export function parseFilters(searchParams = {}) {
  const one = (value) => (Array.isArray(value) ? value[0] : value);
  const colour = String(one(searchParams.colour) ?? "").toUpperCase();
  const chainText = String(one(searchParams.chain) ?? "");
  const chain = /^[0-9]{1,6}$/.test(chainText) ? Number(chainText) : null;
  const text = cleanText(one(searchParams.filter) ?? "", 100);
  return { colour: RATING_KEYS.includes(colour) ? colour : null, chain, text };
}

export function applyFilters(sites, { colour, chain, text }) {
  const needle = text.toLowerCase();
  return sites.filter((site) =>
    (chain == null || site.chain === chain) &&
    (colour == null || ratingKey(site) === colour) &&
    (!needle || site.address.toLowerCase().includes(needle) || String(site.name ?? "").toLowerCase().includes(needle)));
}
