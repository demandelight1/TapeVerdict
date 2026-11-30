// Public read-only links (version 1): response builders. Pure and independent
// of Next.js and the database: callers pass loader functions, so the same code
// runs in the route handlers and in tests with fixtures.
//
// The colour is always the stored effective colour (Site.colour). Nothing here
// calculates or overrides a colour; NOT_CHECKED only means no rating exists.
import { DANGER_CHECKS } from "../phase4-checks.js";
import { chainName, parseSiteQuery, QUERY_MESSAGES } from "./address.js";
import {
  cleanText, COLOUR_TEXT, currentFindings, fileStatusKey, NOT_CHECKED, NOT_CHECKED_TEXT, overrideState, RATING_DETAIL, RATING_KEYS,
  ratingKey, ratingTotals, reportFacts,
} from "./present.js";
import { presentDerived } from "./derived.js";
import { MESSAGES } from "./i18n.js";

export const API_VERSION = 1;
export const API_BASE = "/api/v1";
const CHECKS = new Map(DANGER_CHECKS.map((check) => [check.id, check]));
const MAX_EVIDENCE = 20;
const DEFAULT_PER_PAGE = 50;
const MAX_PER_PAGE = 200;

export const JSON_CACHE = "public, max-age=60";
export const BADGE_CACHE = "public, max-age=300";

const meaning = (rating) => (rating === NOT_CHECKED ? NOT_CHECKED_TEXT : COLOUR_TEXT[rating]);
const iso = (value) => (value ? new Date(value).toISOString() : null);

export function siteLinks(address) {
  return { report: `${API_BASE}/sites/${address}`, badge: `${API_BASE}/badge/${address}.svg`, page: `/site/${address}` };
}

export function errorBody(code, message, extra = {}) {
  return { error: { code, message, ...extra } };
}

function json(status, body, cache = JSON_CACHE) {
  return { status, body, headers: { "Cache-Control": status === 200 ? cache : "no-store" } };
}

/** The public summary of one site. */
export function publicSite(site) {
  const rating = ratingKey(site);
  return {
    address: site.address,
    name: cleanText(site.name, 200) || null,
    chain: site.chain,
    chainName: chainName(site.chain),
    active: site.active !== false,
    rating,
    checked: rating !== NOT_CHECKED,
    meaning: meaning(rating),
    lastChecked: iso(site.lastChecked),
    links: siteLinks(site.address),
  };
}

function positiveInteger(value, fallback, max) {
  if (value == null || value === "") return { ok: true, value: fallback };
  if (!/^[0-9]{1,6}$/.test(value)) return { ok: false };
  const n = Number(value);
  return n >= 1 && n <= max ? { ok: true, value: n } : { ok: false };
}

/**
 * GET /api/v1/sites?page=&perPage=&rating=&chain=
 * @param {URLSearchParams} params
 * @param {() => Promise<object[]>} loadSites every Site row needed for a summary
 */
export async function siteListResponse(params, loadSites) {
  const page = positiveInteger(params.get("page"), 1, 100_000);
  const perPage = positiveInteger(params.get("perPage"), DEFAULT_PER_PAGE, MAX_PER_PAGE);
  if (!page.ok) return json(400, errorBody("invalid_parameter", "page must be a whole number of 1 or more."));
  if (!perPage.ok) return json(400, errorBody("invalid_parameter", `perPage must be a whole number from 1 to ${MAX_PER_PAGE}.`));
  const ratingParam = params.get("rating");
  const rating = ratingParam ? ratingParam.toUpperCase() : null;
  if (rating && !RATING_KEYS.includes(rating)) return json(400, errorBody("invalid_parameter", `rating must be one of ${RATING_KEYS.join(", ")}.`));
  const chainParam = params.get("chain");
  if (chainParam && !/^[0-9]{1,6}$/.test(chainParam)) return json(400, errorBody("invalid_parameter", "chain must be a chain ID number, for example 196."));
  const chain = chainParam ? Number(chainParam) : null;

  const sites = await loadSites();
  const matching = sites.filter((site) => (chain == null || site.chain === chain) && (rating == null || ratingKey(site) === rating));
  const total = matching.length;
  const totalPages = Math.max(1, Math.ceil(total / perPage.value));
  const start = (page.value - 1) * perPage.value;
  const { total: allSites, ...counts } = ratingTotals(sites);
  return json(200, {
    version: API_VERSION,
    total,
    page: page.value,
    perPage: perPage.value,
    totalPages,
    filters: { rating, chain },
    counts: { all: allSites, ...counts },
    sites: matching.slice(start, start + perPage.value).map(publicSite),
  });
}

/** Parses the address part of a public link. */
export function parseLinkAddress(raw) {
  let text = String(raw ?? "");
  try { text = decodeURIComponent(text); } catch { /* keep the raw text */ }
  const parsed = parseSiteQuery(text);
  if (parsed.ok && parsed.kind === "name") return { ok: true, chain: parsed.chain, address: parsed.address };
  const reason = parsed.ok ? "processor-contract" : parsed.reason;
  const message = parsed.ok
    ? "Use the site name (for example 1.2.344.tape), not a container address."
    : QUERY_MESSAGES[reason] ?? QUERY_MESSAGES["invalid-address"];
  return { ok: false, message: reason === "not-an-address" ? "That is not a TapeOut site address. Use a name such as 1.2.344.tape." : message };
}

function evidenceItems(items) {
  return items.slice(0, MAX_EVIDENCE).map((item) => ({
    file: cleanText(item.path, 300) || null,
    line: Number.isInteger(item.line) ? item.line : null,
    kind: cleanText(item.kind, 80) || null,
    detail: cleanText(item.detail ?? item.url, 300) || null,
  }));
}

function fact(value) {
  return { status: value.status, note: value.note ? cleanText(value.note, 300) : null, evidenceCount: value.evidence.length, evidence: evidenceItems(value.evidence) };
}

// usesWallet adds wallet capability (an SDK, a provider reference, library
// internals: never wallet use) and calls whose ownership could not be
// established (these prevent NO). Empty for older reports.
function walletFact(value) {
  return {
    ...fact(value),
    capabilityCount: value.capability.length,
    capability: evidenceItems(value.capability),
    unresolvedCount: value.unresolved.length,
    unresolved: evidenceItems(value.unresolved),
    definitions: WALLET_DEFINITIONS,
  };
}

// What YES, NO and UNKNOWN mean, and what capability evidence can contain.
// The same English wording as the report page and the developer page.
export const WALLET_DEFINITIONS = Object.freeze({
  YES: MESSAGES.en["wallet.meaning.YES"],
  NO: MESSAGES.en["wallet.meaning.NO"],
  UNKNOWN: MESSAGES.en["wallet.meaning.UNKNOWN"],
  capability: MESSAGES.en["wallet.meaning.capability"],
});

const GRAPH_REASON_LIMIT = 20;
function payloadGraph(graph) {
  if (!graph) return null;
  return {
    status: graph.status,
    complete: graph.status === "COMPLETE",
    reasonCount: graph.reasonCount,
    reasons: graph.reasons.slice(0, GRAPH_REASON_LIMIT).map((reason) => ({
      code: cleanText(reason.code, 60), path: cleanText(reason.path, 300) || null, detail: cleanText(reason.detail, 300) || null,
    })),
    applicationNodes: graph.applicationNodes,
    uninspectedApplicationNodes: graph.uninspectedApplicationNodes,
    derivedInspection: graph.derivedInspection,
  };
}

const FILE_STATUS = {
  DOWNLOADED_VERIFIED: "VERIFIED", UNCHANGED_VERIFIED: "VERIFIED", SKIPPED_BINARY: "SKIPPED_MEDIA",
  SKIPPED_UNSUPPORTED: "NOT_INSPECTED_UNSUPPORTED", SKIPPED_TOO_LARGE: "NOT_INSPECTED_TOO_LARGE",
  SKIPPED_INACTIVE: "NOT_READ_INACTIVE", INTEGRITY_FAILED: "INTEGRITY_FAILED", PENDING: "NOT_READ",
  // Files declared as application/octet-stream, decided from verified content.
  SKIPPED_BINARY_VERIFIED: "SKIPPED_OTHER_BINARY",
  SKIPPED_EXECUTABLE: "NOT_INSPECTED_EXECUTABLE_UNUSED", SKIPPED_EXECUTABLE_USED: "NOT_INSPECTED_EXECUTABLE",
  SKIPPED_ARCHIVE: "NOT_INSPECTED_ARCHIVE_UNUSED", SKIPPED_ARCHIVE_USED: "NOT_INSPECTED_ARCHIVE",
  SKIPPED_COMPRESSED: "NOT_INSPECTED_COMPRESSED_UNUSED", SKIPPED_COMPRESSED_USED: "NOT_INSPECTED_COMPRESSED",
  SKIPPED_UNSUPPORTED_TEXT: "NOT_INSPECTED_UNSUPPORTED_TEXT", SKIPPED_AMBIGUOUS: "NOT_INSPECTED_UNKNOWN_CONTENT",
  NOT_CONTENT_CHECKED: "NOT_CONTENT_CHECKED", NOT_CONTENT_CHECKED_DECLARED: "NOT_CONTENT_CHECKED",
  // Retrieval outcomes that were previously counted as OTHER.
  MISSING_FINGERPRINT: "NOT_READ_MISSING_FINGERPRINT", INCOMPLETE: "NOT_READ_INCOMPLETE", FAILED_RETRIEVAL: "NOT_READ_FAILED",
  INVALID_UTF8: "NOT_INSPECTED_INVALID_TEXT", DRY_RUN: "NOT_READ_TRIAL_RUN",
  // Phase 9 S3/S4: payload graph and derived-content inspection.
  INSPECTED_DECOMPRESSED: "INSPECTED_DECOMPRESSED", SKIPPED_COMPRESSED_APP: "NOT_INSPECTED_COMPRESSED_APP",
  SKIPPED_COMPRESSED_DATA: "SKIPPED_COMPRESSED_DATA", SKIPPED_OBSOLETE_RELEASE: "SKIPPED_OBSOLETE_RELEASE",
  PAYLOAD_FAMILY_UNRESOLVED: "NOT_INSPECTED_PAYLOAD_FAMILY_UNRESOLVED", PAYLOAD_UNRESOLVED: "NOT_INSPECTED_PAYLOAD_UNRESOLVED",
  MANIFEST_HASH_MISMATCH: "MANIFEST_HASH_MISMATCH", DECOMPRESSION_FAILED: "NOT_INSPECTED_DECOMPRESSION_FAILED",
  DECOMPRESSED_TOO_LARGE: "NOT_INSPECTED_DECOMPRESSED_TOO_LARGE", DECODER_UNSUPPORTED: "NOT_INSPECTED_DECODER_UNSUPPORTED",
  GRAPH_LIMIT_REACHED: "NOT_INSPECTED_GRAPH_LIMIT",
};

function publicIntegrity(integrity) {
  if (!integrity) return { status: "NOT_CHECKED", filesVerified: 0, filesFailed: 0, unitsOmitted: 0, findingsOmitted: 0, notCountedUnits: 0, notCountedFindings: 0, unverifiedUnits: 0, unverifiedFindings: 0, redCounted: null, redShown: 0, redDetailsSuppressed: 0, snapshotTruncated: false };
  return {
    status: integrity.status,
    filesVerified: integrity.filesVerified,
    filesFailed: integrity.filesFailed,
    unitsOmitted: integrity.omitted.units,
    findingsOmitted: integrity.omitted.findings,
    notCountedUnits: integrity.notCounted.units,
    notCountedFindings: integrity.notCounted.findings,
    // UNAVAILABLE: derived rows and signs exist but none can be verified.
    unverifiedUnits: integrity.status === "UNAVAILABLE" ? integrity.visible.units : 0,
    unverifiedFindings: integrity.status === "UNAVAILABLE" ? integrity.visible.findings : 0,
    redCounted: integrity.red.counted,
    redShown: integrity.red.shown,
    redDetailsSuppressed: integrity.red.detailsSuppressed,
    snapshotTruncated: integrity.snapshotTruncated,
  };
}

/** One public derived unit (bounded). Hashes are named for what they are. */
function publicUnit(unit) {
  return {
    unitId: unit.unitId,
    originalFile: { path: unit.originalFile.path, onChainFingerprint: unit.originalFile.onChainFingerprint },
    logicalPath: unit.logicalPath,
    format: unit.format,
    derivedSha256: unit.derivedSha256,
    derivedBytes: unit.derivedBytes,
    derivation: unit.derivation,
    verificationBasis: unit.verificationBasis,
    inspection: unit.inspection,
    provenance: unit.provenance,
    findingCount: unit.findingCount,
    findings: unit.findings.map((finding) => ({
      checkId: finding.checkId,
      level: finding.level,
      reason: CHECKS.get(finding.checkId)?.reasonEn ?? null,
      line: finding.derived.line,
      column: finding.derived.column,
      evidence: finding.derived.excerpt,
    })),
    findingsTruncated: unit.findingsTruncated,
  };
}

/** The full public report for one site, from its Site, File, Sign and DerivedContent rows. */
export function publicReport({ site, files, signs, derivedContents = [] }) {
  const summary = publicSite(site);
  const notChecked = summary.rating === NOT_CHECKED;
  const override = overrideState(site);
  const facts = reportFacts(site);
  const derived = notChecked ? null : presentDerived({ site, files, signs, derivedContents });
  const levelOrder = { RED: 0, YELLOW: 1 };
  const findings = (notChecked ? [] : [...currentFindings(files, signs), ...derived.findings])
    .sort((a, b) => (levelOrder[a.level] ?? 2) - (levelOrder[b.level] ?? 2) || a.checkId.localeCompare(b.checkId) || a.path.localeCompare(b.path) || a.id - b.id);
  const current = files.filter((file) => file.changeStatus !== "REMOVED");
  const byStatus = new Map();
  for (const file of current) {
    const status = FILE_STATUS[fileStatusKey(file)] ?? "OTHER";
    byStatus.set(status, (byStatus.get(status) ?? 0) + 1);
  }
  const inspection = facts.inspection;
  return {
    version: API_VERSION,
    site: {
      address: summary.address, name: summary.name, chain: summary.chain, chainName: summary.chainName, active: summary.active,
      description: cleanText(site.description, 600) || null,
      links: summary.links,
    },
    rating: {
      value: summary.rating,
      checked: summary.checked,
      meaning: summary.meaning,
      detail: RATING_DETAIL[summary.rating],
      reason: !notChecked && facts.colourReason ? cleanText(facts.colourReason, 500) : null,
      automatic: override.automaticColour,
      reviewedByHand: override.active,
      override: override.active ? { colour: override.colour, note: override.note ? cleanText(override.note, 1000) : null } : null,
    },
    findingCount: findings.length,
    findings: findings.map((finding) => ({
      checkId: finding.checkId,
      level: finding.level,
      reason: CHECKS.get(finding.checkId)?.reasonEn ?? null,
      // Always the ORIGINAL inventory file (unchanged meaning).
      file: cleanText(finding.path, 300),
      evidence: cleanText(finding.evidence, 400),
      // "file": found in the verified file itself; "derived": found in content
      // decompressed or embedded in that file (see derivedContent).
      source: finding.derived ? "derived" : "file",
      // unitListed is false for a RED finding verified on its own while its
      // unit's other details could not be verified (see derivedContent.integrity).
      derived: finding.derived ? { unitId: finding.derived.unitId, unitListed: finding.derived.unitListed, logicalPath: finding.derived.logicalPath, line: finding.derived.line, column: finding.derived.column } : null,
    })),
    olderFindingCount: notChecked ? 0 : facts.historicalSignCount,
    facts: {
      usesWallet: walletFact(facts.usesWallet),
      fullyOnChain: fact(facts.fullyOnChain),
      files: {
        listed: current.length,
        listedBytes: current.reduce((sum, file) => sum + Number(file.size ?? 0), 0),
        checked: facts.files?.checked ?? null,
        checkedBytes: facts.files?.checkedBytes ?? null,
        mediaSkipped: facts.files?.mediaSkipped ?? null,
        otherBinarySkipped: facts.files?.otherBinarySkipped ?? null,
        binarySkipped: facts.files?.binarySkipped ?? null,
        notInspected: facts.files?.notInspected ?? null,
        notChecked: facts.files?.notChecked ?? null,
        byStatus: Object.fromEntries([...byStatus.entries()].sort()),
      },
    },
    inspection: notChecked || !inspection
      ? { status: "NOT_CHECKED", complete: false, problemCount: null, problems: [] }
      : {
        status: inspection.complete ? "COMPLETE" : "INCOMPLETE",
        complete: inspection.complete,
        problemCount: inspection.reasonCount,
        problems: inspection.reasons.map((reason) => ({ code: cleanText(reason.code, 60), message: cleanText(reason.message, 400) })),
      },
    // Phase 9: whether the payload graph accounted for every application
    // payload. COMPLETE does NOT mean its code passed the checks; that is
    // derivedContent[].inspection and the inspection section above.
    payloadGraph: notChecked ? null : payloadGraph(facts.graph),
    // Decompressed or embedded application content inspected by the nine
    // checks. derivedSha256 identifies the derived bytes only and is NOT an
    // on-chain fingerprint; originalFile.onChainFingerprint is.
    derivedContent: {
      unitCount: derived ? derived.unitCount : 0,
      shown: derived ? derived.units.length : 0,
      truncated: derived ? derived.unitsTruncated : false,
      units: derived ? derived.units.map(publicUnit) : [],
      // Whether the details above reproduce exactly what the rating counted.
      // Only verified details are listed; everything else is counted here.
      integrity: publicIntegrity(derived?.integrity ?? null),
    },
    lastChanged: iso(site.lastChanged),
    lastChecked: iso(site.lastChecked),
  };
}

/**
 * GET /api/v1/sites/{address}
 * @param {(chain: number, address: string) => Promise<{site, files, signs, derivedContents?} | null>} loadReport
 */
export async function siteReportResponse(rawAddress, loadReport) {
  const parsed = parseLinkAddress(rawAddress);
  if (!parsed.ok) return json(400, errorBody("invalid_address", parsed.message));
  const data = await loadReport(parsed.chain, parsed.address);
  if (!data) return json(404, errorBody("not_found", `TapeVerdict has no record of ${parsed.address} on ${chainName(parsed.chain)}.`, { address: parsed.address }));
  return json(200, publicReport(data));
}

// ---------------------------------------------------------------- badge

const BADGE = Object.freeze({
  GREEN: { text: "No danger signs found", fill: "#1a7f37", ink: "#ffffff" },
  YELLOW: { text: "Be careful", fill: "#f2c200", ink: "#1b1600" },
  RED: { text: "Dangerous", fill: "#c62828", ink: "#ffffff" },
  GREY: { text: "Could not check", fill: "#5f6b66", ink: "#ffffff" },
  NOT_CHECKED: { text: "Not checked yet", fill: "#d5dbd8", ink: "#1d2421" },
  UNKNOWN_SITE: { text: "Unknown site", fill: "#d5dbd8", ink: "#1d2421" },
  INVALID: { text: "Invalid address", fill: "#d5dbd8", ink: "#1d2421" },
  RATE_LIMITED: { text: "Try again later", fill: "#d5dbd8", ink: "#1d2421" },
});

export function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char])
    // XML 1.0 forbids most control characters even when escaped.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
}

// Approximate text width for 11px Verdana/DejaVu Sans (badge convention).
const textWidth = (text, bold = false) => Math.ceil([...text].reduce((sum, char) => sum + (/[A-Z]/.test(char) ? 7.6 : /[ il.]/.test(char) ? 3.6 : 6.4) * (bold ? 1.12 : 1), 0));

/**
 * A self-contained SVG badge: two text labels and two rectangles. No scripts,
 * no foreignObject, no links, no external resources.
 */
export function renderBadge({ state, address = null }) {
  const style = BADGE[state] ?? BADGE.GREY;
  const left = "TapeVerdict";
  const right = style.text;
  const leftWidth = textWidth(left) + 16;
  const rightWidth = textWidth(right, true) + 16;
  const width = leftWidth + rightWidth;
  const label = `TapeVerdict${address ? ` for ${cleanText(address, 80)}` : ""}: ${right}`;
  const l = escapeXml(label);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" viewBox="0 0 ${width} 20" role="img" aria-label="${l}">` +
    `<title>${l}</title>` +
    `<rect width="${width}" height="20" rx="3" fill="#1d2421"/>` +
    `<rect x="${leftWidth}" width="${rightWidth}" height="20" rx="3" fill="${style.fill}"/>` +
    `<rect x="${leftWidth}" width="4" height="20" fill="${style.fill}"/>` +
    `<g font-family="Verdana,DejaVu Sans,Geneva,sans-serif" font-size="11" text-anchor="middle">` +
    `<text x="${leftWidth / 2}" y="14" fill="#ffffff">${escapeXml(left)}</text>` +
    `<text x="${leftWidth + rightWidth / 2}" y="14" fill="${style.ink}" font-weight="bold">${escapeXml(right)}</text>` +
    `</g></svg>`;
}

/**
 * GET /api/v1/badge/{address}[.svg]
 * @param {(chain: number, address: string) => Promise<object | null>} loadSite Site row with the rating fields
 */
export async function badgeResponse(rawAddress, loadSite) {
  const raw = String(rawAddress ?? "").replace(/\.svg$/i, "");
  const parsed = parseLinkAddress(raw);
  if (!parsed.ok) return { status: 400, body: renderBadge({ state: "INVALID" }), headers: { "Cache-Control": "no-store" } };
  const site = await loadSite(parsed.chain, parsed.address);
  if (!site) return { status: 404, body: renderBadge({ state: "UNKNOWN_SITE", address: parsed.address }), headers: { "Cache-Control": "no-store" } };
  const rating = ratingKey(site);
  return { status: 200, body: renderBadge({ state: rating, address: site.address }), headers: { "Cache-Control": BADGE_CACHE }, rating };
}
