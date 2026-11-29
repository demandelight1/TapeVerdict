import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { maxTextFileBytes, xlayerSettings } from "../config/settings.js";
import { CANDIDATE_OUTCOMES, classifyFile } from "./phase3-files.js";
import { DANGER_CHECKS, detectY3 } from "./phase4-checks.js";
import { findOutsideReferences } from "./phase4-outside-references.js";
import { detectR1 } from "./phase4-r1.js";
import { detectR2 } from "./phase4-r2.js";
import { detectR3 } from "./phase4-r3.js";
import { readVerifiedContent, scanVerifiedSiteFilesForCheck, VERIFIED_STATUSES } from "./phase4-verified-files.js";
import { detectY1 } from "./phase4-y1.js";
import { detectY2 } from "./phase4-y2.js";
import { detectY4 } from "./phase4-y4.js";
import { analyzeScrambledCode } from "./phase4-y5.js";
import { detectY5 } from "./phase4-y5.js";
import { detectY6 } from "./phase4-y6.js";

// Phase 4 closeout: site-level colour and report facts.
//
// Approved precedence: manual override > RED > GREY > YELLOW > GREEN.
//  - RED: at least one current RED sign on a verified current file, even when
//    inspection is otherwise incomplete (the report discloses that).
//  - GREY: no current RED sign and inspection is incomplete or unavailable.
//  - YELLOW: complete inspection, no RED sign, at least one YELLOW sign.
//  - GREEN: complete inspection and no current signs. "No danger signs found."
//    It is never described as safe.
//
// Concerns are separated: inspectSite (reads verified content, runs all nine
// checks, records per-file check runs, gathers fact evidence) ->
// calculateSiteRating (pure) -> buildSiteReport (pure) -> persistSiteReport.

export const COLOUR_TEXT = Object.freeze({
  GREEN: "No danger signs found.",
  YELLOW: "Be careful.",
  RED: "Dangerous.",
  GREY: "Could not check.",
});
export const REVIEWED_BY_HAND = "Reviewed by hand";
export const SITE_COLOURS = Object.freeze(["GREEN", "YELLOW", "RED", "GREY"]);
export const CHECK_RUN_STATUS = Object.freeze({ COMPLETE: "COMPLETE", LIMITED: "LIMITED", FAILED: "FAILED" });
export const INVENTORY_STATUS = Object.freeze({ COMPLETE: "COMPLETE", PARTIAL: "PARTIAL", FAILED: "FAILED", EMPTY: "EMPTY", RECONCILIATION_FAILED: "RECONCILIATION_FAILED" });
// Stored report-facts format. Version 2 adds inventoryDigest and
// rulesetVersion; older reports are never treated as safely unchanged.
export const REPORT_FACTS_VERSION = 3;
export const REQUIRED_CHECK_IDS = Object.freeze(DANGER_CHECKS.map((check) => check.id));
const MAX_EVIDENCE_ITEMS = 20;
const MAX_REASONS_STORED = 50;
const FACT = Object.freeze({ YES: "YES", NO: "NO", UNKNOWN: "UNKNOWN" });

// Static reference assessment of the stored files (not the badge itself).
export const STATIC_REFERENCES = Object.freeze({ NONE_FOUND: "NONE_FOUND", FOUND: "FOUND", UNKNOWN: "UNKNOWN" });
export const RUNTIME_EVIDENCE = Object.freeze({
  UNAVAILABLE: "UNAVAILABLE",
  INCOMPLETE: "INCOMPLETE",
  NONE_BLOCKED: "NONE_BLOCKED",
  BLOCKED: "BLOCKED",
});

/**
 * Authoritative sources of TapeOut gateway blocked-request records.
 *
 * docs/04-FACTS-AND-LINKS.md requires, for the "100% on-chain" badge, that
 * "no outside request was blocked while it ran" (TapeKit SPEC §8.2). The
 * TapeKit Service Worker gateway records blocked requests only in the
 * visitor's own browser session memory and shows them on that browser's
 * /.tape/status page; nothing is stored that TapeVerdict can read without
 * running the site. No authoritative source exists, so this list is empty and
 * the fully-on-chain status cannot be YES. A source may be added here only
 * once a real, stored, per-site gateway record exists.
 */
export const GATEWAY_EVIDENCE_SOURCES = Object.freeze([]);

// Milliseconds for a Date or a parseable date string; NaN for anything else.
function observationTime(value) {
  if (value instanceof Date) return value.getTime();
  return typeof value === "string" && value.trim() ? Date.parse(value) : Number.NaN;
}

function runtimeAssessment(gatewayEvidence, sources) {
  // Untrusted or unknown sources are ignored entirely: they create neither
  // blocked evidence nor zero evidence.
  if (!gatewayEvidence || typeof gatewayEvidence !== "object" || !sources.includes(gatewayEvidence.source)) {
    return { status: RUNTIME_EVIDENCE.UNAVAILABLE, source: null, blockedRequests: [], blockedCount: null };
  }
  const { source, observedFrom = null, observedTo = null } = gatewayEvidence;
  const reported = gatewayEvidence.blockedRequests;
  const base = { source, observedFrom, observedTo };

  // Positive blocked-request evidence is confirmed even from a partial observation.
  if (Array.isArray(reported) && reported.length) {
    return { ...base, status: RUNTIME_EVIDENCE.BLOCKED, blockedRequests: reported.slice(0, MAX_EVIDENCE_ITEMS), blockedCount: reported.length };
  }
  if (Number.isSafeInteger(reported) && reported > 0) {
    return { ...base, status: RUNTIME_EVIDENCE.BLOCKED, blockedRequests: [], blockedCount: reported };
  }
  // Missing or malformed blockedRequests is missing telemetry, never zero.
  if (!Array.isArray(reported)) return { ...base, status: RUNTIME_EVIDENCE.INCOMPLETE, blockedRequests: [], blockedCount: null };

  // An empty list is a confirmed zero only from a complete, validly dated observation.
  const from = observationTime(observedFrom);
  const to = observationTime(observedTo);
  if (gatewayEvidence.complete !== true || !Number.isFinite(from) || !Number.isFinite(to) || from > to) {
    return { ...base, status: RUNTIME_EVIDENCE.INCOMPLETE, blockedRequests: [], blockedCount: null };
  }
  return { ...base, status: RUNTIME_EVIDENCE.NONE_BLOCKED, blockedRequests: [], blockedCount: 0 };
}

/**
 * Fully-on-chain (badge-level) status: static references plus the runtime
 * gateway condition. Pure.
 *  - NO: a confirmed outside reference or a confirmed blocked request.
 *  - YES: static inspection complete with none found AND authoritative
 *    gateway evidence of zero blocked requests over a complete observation.
 *  - UNKNOWN: anything else, including missing or incomplete telemetry.
 */
export function assessFullyOnChain({ staticReferences, gatewayEvidence = null, gatewaySources = GATEWAY_EVIDENCE_SOURCES }) {
  const runtime = runtimeAssessment(gatewayEvidence, gatewaySources);
  const result = (status, note, evidence = []) => ({ status, staticStatus: staticReferences.status, runtime, evidence, note });
  if (staticReferences.status === STATIC_REFERENCES.FOUND) {
    return result(FACT.NO, "The stored files reference something outside", staticReferences.evidence);
  }
  if (runtime.status === RUNTIME_EVIDENCE.BLOCKED) {
    return result(FACT.NO, "The TapeOut gateway blocked an outside request while the site ran", runtime.blockedRequests);
  }
  if (staticReferences.status !== STATIC_REFERENCES.NONE_FOUND) {
    return result(FACT.UNKNOWN, staticReferences.note, staticReferences.evidence);
  }
  if (runtime.status === RUNTIME_EVIDENCE.UNAVAILABLE) {
    return result(FACT.UNKNOWN, "The stored files reference nothing outside, but no TapeOut gateway record of blocked requests is available, so the runtime condition could not be verified");
  }
  if (runtime.status === RUNTIME_EVIDENCE.INCOMPLETE) {
    return result(FACT.UNKNOWN, "The stored files reference nothing outside, but the TapeOut gateway record is incomplete, so the runtime condition could not be verified");
  }
  return result(FACT.YES, "The stored files reference nothing outside and the TapeOut gateway confirmed no outside request was blocked");
}

// The nine registered checks and how to run each over verified site files.
export const DEFAULT_CHECK_SCANNERS = Object.freeze({
  R1: () => ({ detector: detectR1 }),
  R2: () => ({ detector: detectR2 }),
  R3: () => ({ detector: detectR3 }),
  Y1: () => ({ detector: detectY1 }),
  Y2: () => ({ detector: detectY2 }),
  Y3: (siteRecord) => ({ detector: detectY3, detectorOptions: { rpcUrls: xlayerSettings.rpcUrls, siteAddress: siteRecord.address } }),
  Y4: () => ({ detector: detectY4 }),
  Y5: () => ({ detector: detectY5 }),
  Y6: () => ({ detector: detectY6 }),
});

function normalizeHash(value) {
  return typeof value === "string" ? value.toLowerCase() : null;
}

function isRecordedVerified(file) {
  return VERIFIED_STATUSES.has(file.downloadStatus) && file.integrityStatus === "VERIFIED" &&
    Boolean(file.fingerprint) && Boolean(file.contentSha256) && Boolean(file.storagePath);
}

// ---------------------------------------------------------------- inventory

/**
 * Turns a Phase 3 processSiteFiles result into the inventory input, using the
 * explicit `result.inventory` outcome (no error-text matching):
 *  FAILED                 enumeration failed, or no explicit outcome exists;
 *  RECONCILIATION_FAILED  the manifest was read but File records could not be
 *                         brought in line with it (or were not written);
 *  EMPTY                  the manifest listed no files;
 *  PARTIAL                truncated manifest or invalid paths;
 *  COMPLETE               fully enumerated and reconciled.
 * COMPLETE describes the inventory only: files that failed retrieval or
 * integrity checks are recorded per file and still make the rating GREY.
 */
export function inventoryFromPhase3Result(result) {
  const inventory = result?.inventory;
  if (!inventory || typeof inventory !== "object") {
    return { status: INVENTORY_STATUS.FAILED, reason: "No explicit inventory outcome was recorded for this site" };
  }
  if (inventory.enumeration === "FAILED" || !["COMPLETE", "PARTIAL", "EMPTY"].includes(inventory.enumeration)) {
    return { status: INVENTORY_STATUS.FAILED, reason: inventory.reason ?? "The site could not be resolved or its manifest could not be read" };
  }
  if (inventory.reconciliation !== "COMPLETE") {
    return { status: INVENTORY_STATUS.RECONCILIATION_FAILED, reason: inventory.reason ?? "File records could not be reconciled with the manifest" };
  }
  if (inventory.enumeration === "EMPTY") return { status: INVENTORY_STATUS.EMPTY, reason: inventory.reason ?? "The manifest listed no files" };
  if (inventory.enumeration === "PARTIAL") return { status: INVENTORY_STATUS.PARTIAL, reason: inventory.reason ?? "The manifest was truncated or contained invalid paths" };
  return { status: INVENTORY_STATUS.COMPLETE, reason: null };
}

// ---------------------------------------------------------------- change identity

const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * Deterministic digest of the current inventory: every non-REMOVED file's
 * path, fingerprint, content hash, download status, integrity status, type,
 * size and inspection classification, sorted by path. Removed (historical)
 * files are excluded, so a removed file that returns changes the digest.
 * DOWNLOADED_VERIFIED and UNCHANGED_VERIFIED both mean "verified content with
 * this hash" (first read versus re-verified stored copy), so they share one
 * value; every other status is kept as recorded.
 */
export function computeInventoryDigest(files) {
  const entries = (files ?? [])
    .filter((file) => file.changeStatus !== "REMOVED")
    .map((file) => [
      String(file.path),
      normalizeHash(file.fingerprint),
      normalizeHash(file.contentSha256),
      VERIFIED_STATUSES.has(file.downloadStatus) ? "VERIFIED_CONTENT" : file.downloadStatus ?? null,
      file.integrityStatus ?? null,
      file.type ?? null,
      Number.isSafeInteger(file.size) ? file.size : null,
      classifyInventoryFile(file).kind,
    ])
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return sha256Hex(JSON.stringify(entries));
}

const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));
// Static import/export statements only: anchored at the start of a line, with a
// specifier that contains no whitespace, so import-like text inside detector
// code or strings is not mistaken for a dependency.
const IMPORT_STATEMENT = /^[ \t]*(?:import|export)\b[^;'"]*?\bfrom\s*["']([^"'\s]+)["']|^[ \t]*import\s*["']([^"'\s]+)["']/gm;
const importSpecifiers = (source) => [...source.matchAll(IMPORT_STATEMENT)].map((match) => match[1] ?? match[2]);
const isRelative = (specifier) => specifier.startsWith("./") || specifier.startsWith("../");
const BUILTINS = new Set(builtinModules);
const isFile = (file) => existsSync(file) && statSync(file).isFile();

/**
 * The source files covered by rulesetVersion: every lib/phase4-*.js module
 * plus every module they reach through static relative imports (currently
 * lib/phase3-files.js, config/settings.js and the TapeKit kernel modules they
 * import). Returned as project-relative paths, sorted.
 */
export function rulesetSourceFiles(root = PROJECT_ROOT) {
  const seeds = readdirSync(path.join(root, "lib"))
    .filter((name) => /^phase4-.*\.js$/.test(name))
    .map((name) => path.join(root, "lib", name));
  const seen = new Set();
  const queue = [...seeds];
  while (queue.length) {
    const file = path.resolve(queue.pop());
    // A path that does not exist cannot affect behaviour (for example an
    // import-like pattern inside a detector's own text).
    if (seen.has(file) || !isFile(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const specifier of importSpecifiers(source)) {
      if (isRelative(specifier)) queue.push(path.resolve(path.dirname(file), specifier));
    }
  }
  return [...seen].map((file) => path.relative(root, file).split(path.sep).join("/")).sort();
}

/**
 * Installed versions of the third-party packages imported (statically) by the
 * rulesetSourceFiles() closure. Node built-ins are excluded; the Node major
 * version is recorded separately. Currently this is only "dotenv" (imported
 * by config/settings.js to load configuration).
 */
export function rulesetPackageVersions(root = PROJECT_ROOT) {
  const packages = new Map();
  for (const relative of rulesetSourceFiles(root)) {
    const source = readFileSync(path.join(root, relative), "utf8");
    for (const specifier of importSpecifiers(source)) {
      if (isRelative(specifier) || specifier.startsWith("/")) continue;
      if (specifier.startsWith("node:") || BUILTINS.has(specifier.split("/")[0])) continue;
      const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
      if (packages.has(name)) continue;
      const manifest = path.join(root, "node_modules", ...name.split("/"), "package.json");
      let version = "NOT_INSTALLED";
      try {
        version = JSON.parse(readFileSync(manifest, "utf8")).version ?? "UNKNOWN";
      } catch {
        // Recorded as NOT_INSTALLED, which itself changes the version.
      }
      packages.set(name, version);
    }
  }
  return Object.fromEntries([...packages].sort(([left], [right]) => (left < right ? -1 : 1)));
}

let cachedRulesetVersion = null;

/**
 * Deterministic hash identifying the detection and rating rules: the content
 * of every file from rulesetSourceFiles() (line endings normalized) plus the
 * configuration that affects detection and rating (chain ID, configured RPC
 * nodes, text-file size limit, required checks, report-facts version), the
 * Node.js major version, and the installed versions of third-party packages
 * imported by those files (rulesetPackageVersions). Any change forces every
 * site to be inspected again.
 */
export function computeRulesetVersion(root = PROJECT_ROOT) {
  const sources = rulesetSourceFiles(root).map((relative) => [
    relative,
    sha256Hex(readFileSync(path.join(root, relative), "utf8").replace(/\r\n/g, "\n")),
  ]);
  const config = {
    chainId: xlayerSettings.chainId,
    rpcUrls: [...xlayerSettings.rpcUrls],
    maxTextFileBytes,
    requiredChecks: [...REQUIRED_CHECK_IDS],
    reportFactsVersion: REPORT_FACTS_VERSION,
  };
  const runtime = {
    nodeMajor: Number(process.versions.node.split(".")[0]),
    packages: rulesetPackageVersions(root),
  };
  return sha256Hex(JSON.stringify({ sources, config, runtime }));
}

export function currentRulesetVersion() {
  cachedRulesetVersion ??= computeRulesetVersion();
  return cachedRulesetVersion;
}

/**
 * The effective run for each file and check. Runs for the file's current
 * content hash win over runs for other content; among those, the most recent
 * wins, so a newer COMPLETE run supersedes an older FAILED or LIMITED run for
 * the same content. On equal times a non-COMPLETE run wins (conservative).
 */
export function effectiveCheckRuns(checkRuns, files) {
  const hashById = new Map((files ?? []).map((file) => [file.id, normalizeHash(file.contentSha256)]));
  const chosen = new Map();
  const time = (run) => (run.ranAt instanceof Date ? run.ranAt.getTime() : Date.parse(run.ranAt ?? "")) || 0;
  for (const run of checkRuns ?? []) {
    const key = `${run.fileId}:${run.checkId}`;
    const current = hashById.get(run.fileId);
    const matches = Boolean(current) && normalizeHash(run.contentSha256) === current;
    const previous = chosen.get(key);
    if (!previous || (matches && !previous.matches)) {
      chosen.set(key, { run, matches });
    } else if (matches === previous.matches) {
      const delta = time(run) - time(previous.run);
      if (delta > 0 || (delta === 0 && run.status !== CHECK_RUN_STATUS.COMPLETE)) chosen.set(key, { run, matches });
    }
  }
  return [...chosen.values()].map((entry) => entry.run);
}

/**
 * Classifies a current file for inspection using Phase 3's own rules.
 *  text        — a supported text type that must be verified and analysed;
 *  binary      — an intentional Phase 3 binary/media skip (not a GREY reason);
 *  unsupported — an unknown or conflicting type that could not be inspected.
 */
/**
 * Kinds: "text" (required, must be verified and checked), "binary" (intentional
 * skip), "fact" (not inspected, shown, not required), "unsupported" (required,
 * cannot be inspected), "unverified-candidate" (required, content never
 * verified and classified), "removed".
 *
 * A candidate (application/octet-stream without a supported text extension)
 * is classified ONLY from the content-based status Phase 3 persisted after
 * verifyReadResult. It never falls back to binary from its name or MIME: any
 * other status (including the legacy SKIPPED_BINARY) is unverified.
 */
export function classifyInventoryFile(file) {
  if (file.changeStatus === "REMOVED") return { kind: "removed" };
  const classification = classifyFile(file.path, file.type);
  if (classification.kind === "text") return { kind: "text", type: classification.type };
  if (classification.kind === "binary") return { kind: "binary", category: "media" };
  if (classification.kind === "candidate") {
    const outcome = CANDIDATE_OUTCOMES[file.downloadStatus];
    if (!outcome) return { kind: "unverified-candidate", downloadStatus: file.downloadStatus ?? null };
    if (outcome.effect === "intentional") return { kind: "binary", category: "verified-binary" };
    if (outcome.effect === "fact") return { kind: "fact", category: outcome.category };
    return { kind: "unsupported", reason: outcome.code, category: outcome.category };
  }
  return { kind: "unsupported", reason: classification.reason ?? "UNRECOGNIZED_FILE_TYPE" };
}

const CANDIDATE_REASON_TEXT = Object.freeze({
  FILE_UNSUPPORTED_TEXT: (path) => `${path} is readable text in a format the nine danger checks cannot inspect`,
  FILE_AMBIGUOUS_CONTENT: (path) => `${path} has content that is neither readable text nor a recognised file format, so it could not be inspected`,
  FILE_COMPRESSED_USED: (path) => `${path} is compressed content that the site's own code decompresses and uses; its contents could not be inspected`,
  FILE_ARCHIVE_USED: (path) => `${path} is an archive that the site's own code extracts; its contents could not be inspected`,
  FILE_EXECUTABLE_USED: (path) => `${path} is WebAssembly code that the site's own code loads; it could not be inspected`,
});

// ---------------------------------------------------------------- inspection

function wrapDetector(detector, outcomes) {
  return async (args) => {
    try {
      const findings = await detector(args);
      outcomes.set(args.filePath, {
        status: findings?.limitReached ? CHECK_RUN_STATUS.LIMITED : CHECK_RUN_STATUS.COMPLETE,
        findingCount: Array.isArray(findings) ? findings.length : 0,
        detail: findings?.limitReached ? "A work budget or cap was reached; a sign may have been suppressed" : null,
      });
      return findings;
    } catch (error) {
      outcomes.set(args.filePath, {
        status: CHECK_RUN_STATUS.FAILED,
        findingCount: 0,
        detail: `Detector failed: ${String(error?.message ?? error).slice(0, 200)}`,
      });
      // Marked as failed so the shared persistence path keeps existing signs.
      return Object.assign([], { detectorFailed: true });
    }
  };
}

/**
 * Inspects one site's stored files. Static only: nothing is fetched, executed
 * or rendered. Only content that re-verifies against its recorded size,
 * declared fingerprint and content hash is analysed.
 */
export async function inspectSite({
  siteRecord,
  prisma,
  projectRoot,
  inventory,
  scanners = DEFAULT_CHECK_SCANNERS,
  now = () => new Date(),
}) {
  if (!siteRecord || !Number.isSafeInteger(siteRecord.id) || !Array.isArray(siteRecord.files)) {
    throw new TypeError("Site inspection requires a Site record with its File records");
  }
  const at = now();
  const fileOutcomes = [];
  const verified = [];
  const contents = new Map();

  for (const file of siteRecord.files) {
    const classification = classifyInventoryFile(file);
    if (classification.kind === "removed") continue;
    const base = { fileId: file.id, path: file.path, kind: classification.kind, size: file.size ?? null, contentSha256: normalizeHash(file.contentSha256) };
    if (classification.kind === "binary") {
      fileOutcomes.push({ ...base, outcome: "BINARY_SKIPPED", category: classification.category });
    } else if (classification.kind === "fact") {
      fileOutcomes.push({ ...base, outcome: "NOT_INSPECTED_FACT", category: classification.category });
    } else if (classification.kind === "unsupported") {
      fileOutcomes.push({ ...base, outcome: "NOT_INSPECTED", reason: `Unsupported file type (${classification.reason})` });
    } else if (classification.kind === "unverified-candidate") {
      fileOutcomes.push({ ...base, outcome: "NOT_INSPECTED", reason: `Content was not verified and classified (${classification.downloadStatus})`, downloadStatus: file.downloadStatus });
    } else if (!isRecordedVerified(file)) {
      fileOutcomes.push({ ...base, outcome: "NOT_INSPECTED", reason: `Stored content is not verified (${file.downloadStatus})`, downloadStatus: file.downloadStatus });
    } else {
      let content = null;
      let readError = null;
      try {
        content = await readVerifiedContent(siteRecord, file, projectRoot);
      } catch (error) {
        readError = String(error?.code ?? error?.message ?? error).slice(0, 120);
      }
      if (content === null) {
        fileOutcomes.push({ ...base, outcome: "NOT_INSPECTED", reason: readError ? `Stored content could not be read (${readError})` : "Stored content failed re-verification" });
      } else {
        fileOutcomes.push({ ...base, outcome: "VERIFIED" });
        verified.push(file);
        contents.set(file.id, content);
      }
    }
  }

  // Run every registered check over the verified files. Only re-verified
  // files are passed, so the shared reader never meets unverified content.
  const runs = [];
  const eligibleSite = { ...siteRecord, files: verified };
  for (const checkId of REQUIRED_CHECK_IDS) {
    const outcomes = new Map();
    const scanner = scanners[checkId];
    let failure = null;
    if (!scanner) failure = "Check is not available to the scanner";
    else if (verified.length) {
      const { detector, detectorOptions = {} } = scanner(siteRecord);
      try {
        await scanVerifiedSiteFilesForCheck({
          siteRecord: eligibleSite,
          prisma,
          projectRoot,
          checkId,
          detector: wrapDetector(detector, outcomes),
          detectorOptions,
        });
      } catch (error) {
        failure = `Check could not complete: ${String(error?.message ?? error).slice(0, 200)}`;
      }
    }
    for (const file of verified) {
      const outcome = outcomes.get(file.path) ?? { status: CHECK_RUN_STATUS.FAILED, findingCount: 0, detail: failure ?? "Check did not report a result" };
      runs.push({
        siteId: siteRecord.id,
        fileId: file.id,
        checkId,
        contentSha256: normalizeHash(file.contentSha256),
        status: outcome.status,
        findingCount: outcome.findingCount,
        detail: outcome.detail,
        ranAt: at,
      });
    }
  }
  for (const run of runs) {
    const { fileId, checkId, ...data } = run;
    await prisma.fileCheckRun.upsert({
      where: { fileId_checkId: { fileId, checkId } },
      create: run,
      update: data,
    });
  }

  // Report-fact evidence from the same verified content.
  const walletEvidence = [];
  const outsideReferences = [];
  const unclassifiedReferences = [];
  const configuredNodeReads = [];
  for (const file of verified) {
    const content = contents.get(file.id);
    if (/\.(?:html?|svg|m?js|cjs)$/i.test(file.path)) {
      for (const use of analyzeScrambledCode({ filePath: file.path, content }).walletUse) {
        if (walletEvidence.length < MAX_EVIDENCE_ITEMS) walletEvidence.push({ fileId: file.id, path: file.path, kind: use.kind, detail: use.detail, line: use.line, column: use.column });
        else break;
      }
    }
    const outside = findOutsideReferences({ filePath: file.path, content, siteAddress: siteRecord.address });
    for (const reference of outside.references) {
      if (outsideReferences.length >= MAX_EVIDENCE_ITEMS) break;
      outsideReferences.push({ fileId: file.id, path: file.path, ...reference });
    }
    for (const read of outside.allowedNodes) {
      if (configuredNodeReads.length >= MAX_EVIDENCE_ITEMS) break;
      configuredNodeReads.push({ fileId: file.id, path: file.path, ...read });
    }
    for (const reference of outside.unclassified) {
      if (unclassifiedReferences.length >= MAX_EVIDENCE_ITEMS) break;
      unclassifiedReferences.push({ fileId: file.id, path: file.path, ...reference });
    }
    if (outside.malformed) unclassifiedReferences.push({ fileId: file.id, path: file.path, kind: "malformed JSON", url: null, line: 1, column: 1 });
  }

  return {
    at,
    inventory: inventory ?? { status: siteRecord.inventoryStatus ?? null, reason: siteRecord.inventoryStatus ? null : "No inventory outcome has been recorded" },
    files: fileOutcomes,
    runs,
    facts: { walletEvidence, outsideReferences, unclassifiedReferences, configuredNodeReads },
  };
}

// ---------------------------------------------------------------- rating

function reason(code, message, extra = {}) {
  return { code, message, ...extra };
}

/**
 * Pure site rating. Inputs are plain records (Site, current File rows, Sign
 * rows, FileCheckRun rows, the inventory outcome and, optionally, the
 * per-file inspection outcomes from inspectSite).
 */
export function calculateSiteRating({ site, files, signs, checkRuns, inventory, inspectedFiles = null, requiredChecks = REQUIRED_CHECK_IDS }) {
  const reasons = [];
  const inspectedById = inspectedFiles ? new Map(inspectedFiles.map((entry) => [entry.fileId, entry])) : null;
  const runsByKey = new Map(effectiveCheckRuns(checkRuns, files).map((run) => [`${run.fileId}:${run.checkId}`, run]));
  const currentFiles = (files ?? []).filter((file) => file.changeStatus !== "REMOVED");
  const fileStates = [];

  if (site.active === false) reasons.push(reason("SITE_INACTIVE", "The site is not active, so its files could not be checked"));
  const inventoryStatus = inventory?.status ?? null;
  if (inventoryStatus !== INVENTORY_STATUS.COMPLETE) {
    const message = inventoryStatus === INVENTORY_STATUS.EMPTY
      ? "The manifest returned no files, and an empty manifest cannot be confirmed as a genuinely empty site"
      : inventoryStatus
        ? `The latest file inventory was ${inventoryStatus.toLowerCase().replace(/_/g, " ")}${inventory?.reason ? `: ${inventory.reason}` : ""}`
        : "No completed file inventory has been recorded for this site";
    reasons.push(reason(inventoryStatus ? `INVENTORY_${inventoryStatus}` : "INVENTORY_UNKNOWN", message));
  }
  if (!currentFiles.length && inventoryStatus === INVENTORY_STATUS.COMPLETE) {
    reasons.push(reason("NO_FILES", "No current files were found, so nothing could be checked"));
  }
  const registered = new Set(DANGER_CHECKS.filter((check) => check.implemented).map((check) => check.id));
  const missingChecks = requiredChecks.filter((checkId) => !registered.has(checkId));
  if (missingChecks.length || requiredChecks.length !== DANGER_CHECKS.length) {
    reasons.push(reason("CHECKS_UNAVAILABLE", `Not all nine danger checks are available (${missingChecks.join(", ") || "incomplete set"})`));
  }

  for (const file of currentFiles) {
    const classification = classifyInventoryFile(file);
    const hash = normalizeHash(file.contentSha256);
    const inspected = inspectedById?.get(file.id);
    const state = { fileId: file.id, path: file.path, kind: classification.kind, size: file.size ?? null, contentSha256: hash, checked: false, contentVerified: false };
    if (classification.kind === "binary") {
      state.outcome = "BINARY_SKIPPED";
      state.category = classification.category;
    } else if (classification.kind === "fact") {
      // Not inspected, shown as a fact; no inspected code was found to use it.
      state.outcome = "NOT_INSPECTED_FACT";
      state.category = classification.category;
    } else if (classification.kind === "unsupported") {
      state.outcome = "NOT_INSPECTED";
      const describe = CANDIDATE_REASON_TEXT[classification.reason];
      if (describe) {
        state.category = classification.category;
        reasons.push(reason(classification.reason, describe(file.path), { path: file.path }));
      } else {
        reasons.push(reason("FILE_UNSUPPORTED", `${file.path} has an unsupported or unrecognised file type and could not be inspected`, { path: file.path }));
      }
    } else if (classification.kind === "unverified-candidate") {
      state.outcome = "NOT_INSPECTED";
      const tooLarge = file.downloadStatus === "SKIPPED_TOO_LARGE";
      reasons.push(reason(
        tooLarge ? "FILE_TOO_LARGE" : "FILE_NOT_VERIFIED",
        tooLarge
          ? `${file.path} exceeds the size limit and was not inspected`
          : `${file.path} has no type information and its content has not been retrieved, verified and identified (${file.downloadStatus ?? "no status"})`,
        { path: file.path },
      ));
    } else if (!isRecordedVerified(file)) {
      state.outcome = "NOT_INSPECTED";
      const code = file.downloadStatus === "SKIPPED_TOO_LARGE" ? "FILE_TOO_LARGE" : "FILE_NOT_VERIFIED";
      const message = code === "FILE_TOO_LARGE"
        ? `${file.path} exceeds the size limit and was not inspected`
        : `${file.path} has no verified stored content (${file.downloadStatus}${file.integrityStatus ? `, integrity ${file.integrityStatus}` : ""})`;
      reasons.push(reason(code, message, { path: file.path }));
    } else if (inspected && inspected.outcome !== "VERIFIED") {
      state.outcome = "NOT_INSPECTED";
      reasons.push(reason("STORED_CONTENT_INVALID", `${file.path}: ${inspected.reason ?? "stored content could not be re-verified"}`, { path: file.path }));
    } else {
      state.contentVerified = true;
      let allComplete = true;
      for (const checkId of requiredChecks) {
        const run = runsByKey.get(`${file.id}:${checkId}`);
        if (!run || normalizeHash(run.contentSha256) !== hash) {
          allComplete = false;
          reasons.push(reason("CHECK_NOT_RUN", `${checkId} has not completed for the current content of ${file.path}`, { path: file.path, checkId }));
        } else if (run.status === CHECK_RUN_STATUS.FAILED) {
          allComplete = false;
          reasons.push(reason("CHECK_FAILED", `${checkId} failed on ${file.path}${run.detail ? `: ${run.detail}` : ""}`, { path: file.path, checkId }));
        } else if (run.status === CHECK_RUN_STATUS.LIMITED) {
          allComplete = false;
          reasons.push(reason("CHECK_LIMIT_REACHED", `${checkId} reached a work limit on ${file.path}, so a sign may have been missed`, { path: file.path, checkId }));
        } else if (run.status !== CHECK_RUN_STATUS.COMPLETE) {
          allComplete = false;
          reasons.push(reason("CHECK_FAILED", `${checkId} returned an unknown status on ${file.path}`, { path: file.path, checkId }));
        }
      }
      state.checked = allComplete;
      state.outcome = allComplete ? "CHECKED" : "PARTIALLY_CHECKED";
    }
    fileStates.push(state);
  }

  // A sign is current only for a current, verified file whose content is the
  // content the sign was found in. Everything else is historical evidence.
  const stateById = new Map(fileStates.map((state) => [state.fileId, state]));
  const currentSigns = [];
  const historicalSigns = [];
  for (const sign of signs ?? []) {
    const state = stateById.get(sign.fileId);
    const fresh = state?.contentVerified && normalizeHash(sign.contentSha256) && normalizeHash(sign.contentSha256) === state.contentSha256;
    (fresh ? currentSigns : historicalSigns).push(sign);
  }

  const hasRed = currentSigns.some((sign) => sign.level === "RED");
  const hasYellow = currentSigns.some((sign) => sign.level === "YELLOW");
  const complete = reasons.length === 0;
  const automaticColour = hasRed ? "RED" : !complete ? "GREY" : hasYellow ? "YELLOW" : "GREEN";
  const overrideColour = SITE_COLOURS.includes(site.overrideColour) ? site.overrideColour : null;
  return {
    automaticColour,
    effectiveColour: overrideColour ?? automaticColour,
    manualOverride: overrideColour
      ? { active: true, colour: overrideColour, note: site.overrideNote ?? null, label: REVIEWED_BY_HAND }
      : { active: false, colour: null, note: null, label: null },
    complete,
    incompleteReasons: reasons,
    currentSigns,
    historicalSigns,
    fileStates,
  };
}

// ---------------------------------------------------------------- report

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function colourReason(rating) {
  const red = rating.currentSigns.filter((sign) => sign.level === "RED").length;
  const yellow = rating.currentSigns.filter((sign) => sign.level === "YELLOW").length;
  const problems = rating.incompleteReasons.length;
  const incomplete = problems ? ` Inspection was incomplete (${plural(problems, "problem")}), so not every file was checked.` : "";
  let text;
  switch (rating.automaticColour) {
    case "RED":
      text = `${COLOUR_TEXT.RED} ${plural(red, "RED danger sign")}${yellow ? ` and ${plural(yellow, "YELLOW danger sign")}` : ""} found.${incomplete}`;
      break;
    case "GREY":
      text = `${COLOUR_TEXT.GREY} Inspection was incomplete (${plural(problems, "problem")}).${yellow ? ` ${plural(yellow, "YELLOW danger sign")} were still found and are listed.` : ""}`;
      break;
    case "YELLOW":
      text = `${COLOUR_TEXT.YELLOW} ${plural(yellow, "YELLOW danger sign")} found.`;
      break;
    default: {
      text = `${COLOUR_TEXT.GREEN} Every supported file was checked by all nine danger checks.`;
      const facts = rating.fileStates.filter((state) => state.outcome === "NOT_INSPECTED_FACT").length;
      if (facts) text += ` ${plural(facts, "WebAssembly, archive or compressed file")} could not be inspected; no inspected code was found to use ${facts === 1 ? "it" : "them"}.`;
    }
  }
  return rating.manualOverride.active
    ? `${REVIEWED_BY_HAND}: ${COLOUR_TEXT[rating.effectiveColour]} Automatic result: ${text}`
    : text;
}

function sumBytes(states) {
  let total = 0n;
  for (const state of states) total += BigInt(state.size ?? 0);
  return total <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(total) : total.toString();
}

/**
 * Builds the structured site report that powers the report page and the
 * public read-only API. Pure: all inputs are plain data.
 */
export function buildSiteReport({ site, files, signs, checkRuns, inventory, inspection = null, gatewayEvidence = null }) {
  const rating = calculateSiteRating({ site, files, signs, checkRuns, inventory, inspectedFiles: inspection?.files ?? null });
  const facts = inspection?.facts ?? site.reportFacts?.evidence ?? { walletEvidence: [], outsideReferences: [], unclassifiedReferences: [], configuredNodeReads: [] };
  const filesById = new Map((files ?? []).map((file) => [file.id, file]));
  const checksById = new Map(DANGER_CHECKS.map((check) => [check.id, check]));

  const walletEvidence = facts.walletEvidence ?? [];
  const wallet = walletEvidence.length
    ? { status: FACT.YES, evidence: walletEvidence }
    : { status: rating.complete ? FACT.NO : FACT.UNKNOWN, evidence: [], note: rating.complete ? null : "Inspection was incomplete, so wallet use could not be ruled out" };

  const outsideReferences = facts.outsideReferences ?? [];
  const unclassified = facts.unclassifiedReferences ?? [];
  const configuredNodeReads = facts.configuredNodeReads ?? [];
  // Static reference assessment. Reads through the wallet or the configured
  // public nodes are allowed (docs/04-FACTS-AND-LINKS.md), so they are shown
  // but do not count.
  let staticReferences;
  if (outsideReferences.length) staticReferences = { status: STATIC_REFERENCES.FOUND, evidence: outsideReferences, note: null };
  else if (!rating.complete) staticReferences = { status: STATIC_REFERENCES.UNKNOWN, evidence: [], note: "Inspection was incomplete, so outside references could not be ruled out" };
  else if (unclassified.length) staticReferences = { status: STATIC_REFERENCES.UNKNOWN, evidence: unclassified, note: "Some external URLs could not be classified statically" };
  else staticReferences = { status: STATIC_REFERENCES.NONE_FOUND, evidence: [], note: configuredNodeReads.length ? "Reads the blockchain only through the configured public nodes" : null };
  staticReferences.configuredNodeReads = configuredNodeReads;
  const onChain = assessFullyOnChain({ staticReferences, gatewayEvidence });

  const states = rating.fileStates;
  const checked = states.filter((state) => state.checked);
  const binary = states.filter((state) => state.outcome === "BINARY_SKIPPED");
  const notInspectedFacts = states.filter((state) => state.outcome === "NOT_INSPECTED_FACT");
  const countCategory = (list, category) => list.filter((state) => state.category === category).length;

  return {
    site: { id: site.id, address: site.address, chain: site.chain ?? null, name: site.name ?? null, active: site.active !== false },
    effectiveColour: rating.effectiveColour,
    automaticColour: rating.automaticColour,
    colourText: COLOUR_TEXT[rating.effectiveColour],
    manualOverride: rating.manualOverride,
    reviewedByHand: rating.manualOverride.active ? REVIEWED_BY_HAND : null,
    colourReason: colourReason(rating),
    signs: rating.currentSigns.map((sign) => ({
      signId: sign.id ?? null,
      checkId: sign.checkId,
      level: sign.level,
      reasonEn: checksById.get(sign.checkId)?.reasonEn ?? null,
      reasonZh: checksById.get(sign.checkId)?.reasonZh ?? null,
      fileId: sign.fileId,
      filePath: filesById.get(sign.fileId)?.path ?? null,
      evidence: sign.shortEvidence,
    })),
    historicalSignCount: rating.historicalSigns.length,
    inventoryDigest: computeInventoryDigest(files),
    rulesetVersion: currentRulesetVersion(),
    // Signs found in earlier content: kept as history, never counted.
    historicalSigns: rating.historicalSigns.slice(0, MAX_EVIDENCE_ITEMS).map((sign) => ({
      signId: sign.id ?? null,
      checkId: sign.checkId,
      level: sign.level,
      fileId: sign.fileId,
      filePath: filesById.get(sign.fileId)?.path ?? null,
      contentSha256: normalizeHash(sign.contentSha256),
      evidence: sign.shortEvidence,
    })),
    inspection: {
      complete: rating.complete,
      status: rating.complete ? "COMPLETE" : "INCOMPLETE",
      incompleteReasons: rating.incompleteReasons,
      inventoryStatus: inventory?.status ?? null,
    },
    facts: {
      usesWallet: wallet,
      staticReferences,
      fullyOnChain: onChain,
      files: {
        total: states.length,
        checked: checked.length,
        binarySkipped: binary.length,
        // Declared image, audio, video, font or similar types (not retrieved).
        mediaSkipped: countCategory(binary, "media"),
        // Untyped files whose verified bytes are a recognised passive binary format.
        otherBinarySkipped: countCategory(binary, "verified-binary"),
        // Untyped files not inspected and not shown to be used by inspected code.
        notInspected: {
          executable: countCategory(notInspectedFacts, "executable"),
          archive: countCategory(notInspectedFacts, "archive"),
          compressed: countCategory(notInspectedFacts, "compressed"),
        },
        notChecked: states.length - checked.length - binary.length - notInspectedFacts.length,
        checkedBytes: sumBytes(checked),
      },
      lastChanged: site.lastChanged ?? null,
      lastChecked: inspection?.at ?? site.lastChecked ?? null,
      lastInspectionComplete: Boolean(inspection) && rating.complete,
    },
  };
}

// ---------------------------------------------------------------- persistence

function storedFacts(report, inspection) {
  return {
    version: REPORT_FACTS_VERSION,
    inventoryDigest: report.inventoryDigest,
    rulesetVersion: report.rulesetVersion,
    colourReason: report.colourReason,
    automaticColour: report.automaticColour,
    inspection: { ...report.inspection, incompleteReasons: report.inspection.incompleteReasons.slice(0, MAX_REASONS_STORED), reasonCount: report.inspection.incompleteReasons.length },
    facts: report.facts,
    evidence: inspection?.facts ?? null,
    signCount: report.signs.length,
    historicalSignCount: report.historicalSignCount,
  };
}

/**
 * Persists the automatic colour, effective colour and report facts. The
 * manual override and its note are never written here: the effective colour
 * is re-derived from the stored override inside the same transaction.
 */
export async function persistSiteReport({ prisma, siteId, report, inspection = null }) {
  return prisma.$transaction(async (transaction) => {
    const current = await transaction.site.findUnique({ where: { id: siteId } });
    if (!current) throw new Error(`Site ${siteId} does not exist`);
    const overrideColour = SITE_COLOURS.includes(current.overrideColour) ? current.overrideColour : null;
    const data = {
      autoColour: report.automaticColour,
      colour: overrideColour ?? report.automaticColour,
      reportFacts: storedFacts(report, inspection),
    };
    if (report.facts.lastChecked) data.lastChecked = report.facts.lastChecked;
    if (report.inspection.inventoryStatus) data.inventoryStatus = report.inspection.inventoryStatus;
    return transaction.site.update({ where: { id: siteId }, data });
  });
}

export async function setManualOverride({ prisma, siteId, colour, note }) {
  if (!SITE_COLOURS.includes(colour)) throw new TypeError(`Override colour must be one of ${SITE_COLOURS.join(", ")}`);
  if (typeof note !== "string" || !note.trim()) throw new TypeError("A manual override requires a reviewer note");
  return prisma.site.update({ where: { id: siteId }, data: { overrideColour: colour, overrideNote: note.trim(), colour } });
}

/**
 * Clears a manual override and restores the stored automatic colour. The
 * reviewer note is kept for history unless clearNote is true.
 */
export async function clearManualOverride({ prisma, siteId, clearNote = false }) {
  return prisma.$transaction(async (transaction) => {
    const current = await transaction.site.findUnique({ where: { id: siteId } });
    if (!current) throw new Error(`Site ${siteId} does not exist`);
    const data = { overrideColour: null, colour: current.autoColour ?? "GREY" };
    if (clearNote) data.overrideNote = null;
    return transaction.site.update({ where: { id: siteId }, data });
  });
}

/**
 * Inspects, rates and persists one site. For synthetic tests and the future
 * Phase 5 pipeline; never run against the real inventory in this phase.
 */
export async function rateSite({ siteRecord, prisma, projectRoot, inventory, scanners, now }) {
  const inspection = await inspectSite({ siteRecord, prisma, projectRoot, inventory, scanners, now });
  const signs = await prisma.sign.findMany({ where: { siteId: siteRecord.id } });
  const checkRuns = await prisma.fileCheckRun.findMany({ where: { siteId: siteRecord.id } });
  const site = await prisma.site.findUnique({ where: { id: siteRecord.id } });
  const report = buildSiteReport({ site: { ...siteRecord, ...site }, files: siteRecord.files, signs, checkRuns, inventory: inspection.inventory, inspection });
  await persistSiteReport({ prisma, siteId: siteRecord.id, report, inspection });
  return { report, inspection };
}

// ---------------------------------------------------------------- unchanged-site skip

/**
 * Whether a site may keep its stored rating without Phase 4 running again.
 * Pure. Inputs are the site's Phase 3 result from this scan and its freshly
 * reloaded Site, File (including REMOVED), Sign and FileCheckRun rows.
 * Returns { safe, reasons }; safe is true only when every condition holds.
 */
export function isSafelyUnchanged({ site, files, signs, checkRuns, phase3Result, rulesetVersion = currentRulesetVersion() }) {
  const reasons = [];
  const refuse = (code, message) => reasons.push({ code, message });
  if (!site) return { safe: false, reasons: [{ code: "NO_SITE", message: "The site record is missing" }] };

  if (site.active !== true) refuse("SITE_INACTIVE", "The site is not active");
  if (!phase3Result) refuse("NO_PHASE3_RESULT", "Files were not read in this scan");
  else {
    if (phase3Result.active !== true) refuse("PHASE3_NOT_ACTIVE", "Phase 3 did not confirm the site as active");
    if (phase3Result.grey) refuse("PHASE3_INCOMPLETE", "Phase 3 reported an incomplete file read");
    if ((phase3Result.stats?.errorCount ?? 0) > 0) refuse("PHASE3_ERRORS", "Phase 3 recorded errors for this site");
  }
  const inventory = inventoryFromPhase3Result(phase3Result);
  if (inventory.status !== INVENTORY_STATUS.COMPLETE) refuse("INVENTORY_NOT_COMPLETE", `Inventory is ${inventory.status}`);
  if (site.inventoryStatus !== INVENTORY_STATUS.COMPLETE) refuse("STORED_INVENTORY_NOT_COMPLETE", "The stored inventory status is not COMPLETE");

  const facts = site.reportFacts;
  if (!facts || typeof facts !== "object") refuse("NO_REPORT_FACTS", "No stored report facts");
  else {
    if (facts.version !== REPORT_FACTS_VERSION) refuse("OLD_REPORT_FORMAT", "Stored report facts use an older format");
    if (facts.inspection?.complete !== true) refuse("STORED_INSPECTION_INCOMPLETE", "The stored report is from an incomplete inspection");
    if (typeof facts.rulesetVersion !== "string" || !facts.rulesetVersion) refuse("NO_RULESET_VERSION", "The stored report has no ruleset version");
    else if (facts.rulesetVersion !== rulesetVersion) refuse("RULESET_CHANGED", "Detection or rating rules changed since the stored report");
    if (typeof facts.inventoryDigest !== "string" || !facts.inventoryDigest) refuse("NO_INVENTORY_DIGEST", "The stored report has no inventory digest");
    else if (facts.inventoryDigest !== computeInventoryDigest(files)) refuse("INVENTORY_CHANGED", "The current inventory differs from the stored report");
  }

  if (!SITE_COLOURS.includes(site.autoColour)) refuse("NO_AUTO_COLOUR", "No stored automatic colour");
  else if (site.autoColour === "GREY") refuse("AUTO_COLOUR_GREY", "The stored automatic colour is GREY");
  const override = SITE_COLOURS.includes(site.overrideColour) ? site.overrideColour : null;
  if (site.colour !== (override ?? site.autoColour)) refuse("EFFECTIVE_COLOUR_MISMATCH", "The stored colour does not match the override or automatic colour");

  const rating = calculateSiteRating({ site, files, signs, checkRuns, inventory });
  if (!rating.complete) {
    for (const entry of rating.incompleteReasons.slice(0, 10)) refuse(`RATING_${entry.code}`, entry.message);
  }
  if (rating.automaticColour !== site.autoColour) refuse("AUTO_COLOUR_CHANGED", "The recalculated automatic colour differs from the stored one");

  return { safe: reasons.length === 0, reasons };
}
