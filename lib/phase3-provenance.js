// Bounded, versioned File.provenance records for the R-13a payload graph
// (Phase 9, stage S3; R13-R23-DESIGN.md §11.1). Pure: no I/O.
//
// Each payload file (and each verified root that has graph edges or graph
// issues) stores its own node record. Edges are stored on the CHILD, so a node
// with several parents keeps several parent entries, and the site's graph can
// be rebuilt from its rows. Embedded TapePack entries are not File rows: they
// are recorded inside their container's record.
//
// Storage ceilings (approved): 32 parents, 8 root paths, 256 embedded entries,
// 64 KiB serialised per record. True totals are always kept (parentCount,
// rootPathCount, embeddedCount, ...) and every cut sets an explicit
// `truncated` flag. A record that would still exceed 64 KiB keeps only its
// node, verification and totals and sets limits = "provenance-truncated".
// Truncation of the stored record NEVER changes graph completeness, which is
// decided by the traversal itself.

import { createHash } from "node:crypto";

export const PROVENANCE_VERSION = 1;
export const PROVENANCE_LIMITS = Object.freeze({
  maxParents: 32,
  maxRootPaths: 8,
  maxEmbedded: 256,
  maxBytes: 64 * 1024,
  // Implementation bounds inside the 64 KiB ceiling (not separately approved):
  maxEntryParents: 4,
  maxUnresolvedRefs: 32,
  maxIssues: 32,
  maxStringLength: 1024,
});
export const PROVENANCE_TRUNCATED = "provenance-truncated";
// node.inspection: "not-inspected" (S3, or nothing inspectable), "inspected"
// (every required derived unit completed every applicable check, S4) or
// "incomplete" (inspection attempted but not complete).
export const PROVENANCE_INSPECTION_STATES = Object.freeze(new Set(["not-inspected", "inspected", "incomplete"]));

const HEX_FINGERPRINT = /^0x[0-9a-f]{64}$/;
const clip = (value, limit = PROVENANCE_LIMITS.maxStringLength) => (typeof value === "string" ? value.slice(0, limit) : value ?? null);
const byteLength = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");

function bounded(list, limit, map = (value) => value) {
  const all = Array.isArray(list) ? list : [];
  return { items: all.slice(0, limit).map(map), total: all.length, truncated: all.length > limit };
}

const cleanVia = (via) => (via ? { kind: clip(via.kind, 40), key: clip(via.key, 200), offset: Number.isSafeInteger(via.offset) ? via.offset : null } : null);

function cleanParent(parent) {
  return {
    path: clip(parent.path),
    innerPath: clip(parent.innerPath ?? null),
    fingerprint: clip(parent.fingerprint ?? null, 66),
    verification: clip(parent.verification ?? null, 40),
    edge: clip(parent.edge, 20),
    via: cleanVia(parent.via),
    occurrences: Number.isSafeInteger(parent.occurrences) ? parent.occurrences : 1,
    depth: Number.isSafeInteger(parent.depth) ? parent.depth : null,
  };
}

function cleanEmbedded(entry, limits) {
  const parents = bounded(entry.parents, limits.maxEntryParents, cleanParent);
  return {
    innerPath: clip(entry.innerPath),
    role: clip(entry.role, 40),
    class: clip(entry.class, 40),
    status: clip(entry.status, 80),
    offset: entry.offset ?? null,
    length: entry.length ?? null,
    depth: entry.depth ?? null,
    verification: clip(entry.verification ?? "parent-container", 40),
    parents: parents.items,
    parentCount: parents.total,
    parentsTruncated: parents.truncated,
  };
}

/**
 * Builds the stored record for one graph node. `input` holds the complete
 * (unbounded) lists; this function applies the ceilings and keeps totals.
 */
export function buildProvenanceRecord(input, limits = PROVENANCE_LIMITS) {
  const parents = bounded(input.parents, limits.maxParents, cleanParent);
  const rootPaths = bounded(input.rootPaths, limits.maxRootPaths, (pathList) => pathList.map((step) => clip(step)));
  const embedded = bounded(input.embedded, limits.maxEmbedded, (entry) => cleanEmbedded(entry, limits));
  const unresolved = bounded(input.children?.unresolvedRefs, limits.maxUnresolvedRefs, (ref) => ({ ref: clip(ref.ref), why: clip(ref.why, 80), via: cleanVia(ref.via) }));
  const issues = bounded(input.issues, limits.maxIssues, (issue) => ({ code: clip(issue.code, 80), detail: clip(issue.detail ?? null, 300) }));
  const rootPathCount = Number.isSafeInteger(input.rootPathCount) ? input.rootPathCount : rootPaths.total;
  const node = {
    path: clip(input.node.path),
    role: clip(input.node.role, 40),
    contentClass: clip(input.node.contentClass ?? null, 40),
    format: clip(input.node.format ?? null, 40),
    encoding: input.node.encoding
      ? {
        name: clip(input.node.encoding.name ?? null, 40),
        evidence: clip(input.node.encoding.evidence ?? null, 120),
        result: clip(input.node.encoding.result ?? null, 80),
        inputBytes: input.node.encoding.inputBytes ?? null,
        outputBytes: input.node.encoding.outputBytes ?? null,
      }
      : null,
    depth: input.node.depth ?? null,
    reached: Boolean(input.node.reached),
    outcome: clip(input.node.outcome, 80),
    status: clip(input.node.status, 80),
    inspection: PROVENANCE_INSPECTION_STATES.has(input.node.inspection) ? input.node.inspection : "not-inspected",
    family: input.node.family
      ? { id: clip(input.node.family.id), basis: clip(input.node.family.basis, 40), observed: Boolean(input.node.family.observed), establishedBy: clip(input.node.family.establishedBy ?? null) }
      : null,
    obsolete: input.node.obsolete
      ? { release: clip(input.node.obsolete.release), basis: clip(input.node.obsolete.basis, 200), current: clip(input.node.obsolete.current ?? null) }
      : null,
  };
  const verification = {
    basis: clip(input.verification.basis, 40),
    fingerprint: clip(input.verification.fingerprint ?? null, 66),
    contentSha256: clip(input.verification.contentSha256 ?? null, 66),
  };
  const children = {
    count: input.children?.count ?? 0,
    resolved: input.children?.resolved ?? 0,
    unresolved: input.children?.unresolved ?? unresolved.total,
    unresolvedRefs: unresolved.items,
    unresolvedRefCount: unresolved.total,
  };
  // S4: the derived units inspected for this file. The digest and the true
  // count survive any truncation, so Phase 4 can always verify the unit set.
  const inspectionUnits = bounded(input.inspection?.units, limits.maxEmbedded, (unit) => ({
    logicalPath: clip(unit.logicalPath), format: clip(unit.format, 20), derivedSha256: clip(unit.derivedSha256, 66),
    derivation: clip(unit.derivation, 120), verificationBasis: clip(unit.verificationBasis, 40), status: clip(unit.status, 20),
  }));
  const inspection = input.inspection
    ? {
      rulesetVersion: clip(input.inspection.rulesetVersion, 80),
      units: inspectionUnits.items,
      unitCount: inspectionUnits.total,
      unitsDigest: clip(input.inspection.unitsDigest, 66),
      truncated: inspectionUnits.truncated,
    }
    : null;
  const record = {
    version: PROVENANCE_VERSION,
    graphRun: clip(input.graphRun, 80),
    node,
    verification,
    parents: parents.items,
    parentCount: parents.total,
    rootPaths: rootPaths.items,
    rootPathCount,
    children,
    embedded: embedded.items,
    embeddedCount: embedded.total,
    issues: issues.items,
    issueCount: issues.total,
    inspection,
    truncated: {
      parents: parents.truncated,
      rootPaths: rootPathCount > rootPaths.items.length,
      embedded: embedded.truncated || embedded.items.some((entry) => entry.parentsTruncated),
      unresolvedRefs: unresolved.truncated,
      issues: issues.truncated,
      record: false,
    },
    limits: null,
  };
  if (byteLength(record) <= limits.maxBytes) return record;
  // Over the record ceiling: keep the node, its verification and true totals.
  return {
    ...record,
    parents: [],
    rootPaths: [],
    children: { ...children, unresolvedRefs: [] },
    embedded: [],
    issues: [],
    inspection: inspection ? { ...inspection, units: [], truncated: inspection.unitCount > 0 } : null,
    truncated: {
      parents: parents.total > 0,
      rootPaths: rootPathCount > 0,
      embedded: embedded.total > 0,
      unresolvedRefs: unresolved.total > 0,
      issues: issues.total > 0,
      record: true,
    },
    limits: PROVENANCE_TRUNCATED,
  };
}

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/**
 * Validates a persisted record. Returns { ok: true, record } or
 * { ok: false, reason }. Null means "no record" (not an error by itself).
 */
export function parseProvenance(value, limits = PROVENANCE_LIMITS) {
  if (value === null || value === undefined) return { ok: false, reason: "missing" };
  if (typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "not-an-object" };
  if (value.version !== PROVENANCE_VERSION) return { ok: false, reason: "unsupported-version" };
  let size;
  try {
    size = byteLength(value);
  } catch {
    return { ok: false, reason: "not-serialisable" };
  }
  if (size > limits.maxBytes) return { ok: false, reason: "over-size" };
  const { node, verification, truncated } = value;
  if (!node || typeof node !== "object" || typeof node.path !== "string" || typeof node.status !== "string" || typeof node.outcome !== "string") {
    return { ok: false, reason: "invalid-node" };
  }
  if (!PROVENANCE_INSPECTION_STATES.has(node.inspection)) return { ok: false, reason: "invalid-inspection" };
  if (value.inspection !== undefined && value.inspection !== null) {
    const section = value.inspection;
    if (typeof section !== "object" || typeof section.rulesetVersion !== "string" || !isCount(section.unitCount)
      || !Array.isArray(section.units) || section.units.length > section.unitCount || section.units.length > limits.maxEmbedded
      || !HEX_FINGERPRINT.test(String(section.unitsDigest))) return { ok: false, reason: "invalid-inspection-section" };
    if (section.unitCount > section.units.length && section.truncated !== true) return { ok: false, reason: "undeclared-truncation:inspection" };
  } else if (node.inspection !== "not-inspected") {
    return { ok: false, reason: "invalid-inspection-section" };
  }
  if (!verification || typeof verification.basis !== "string") return { ok: false, reason: "invalid-verification" };
  if (verification.basis === "on-chain-fingerprint" && !HEX_FINGERPRINT.test(String(verification.fingerprint))) return { ok: false, reason: "invalid-fingerprint" };
  if (!truncated || typeof truncated !== "object") return { ok: false, reason: "invalid-truncation" };
  const lists = [
    ["parents", "parentCount", limits.maxParents, "parents"],
    ["rootPaths", "rootPathCount", limits.maxRootPaths, "rootPaths"],
    ["embedded", "embeddedCount", limits.maxEmbedded, "embedded"],
    ["issues", "issueCount", limits.maxIssues, "issues"],
  ];
  for (const [field, countField, limit, flag] of lists) {
    const list = value[field];
    const count = value[countField];
    if (!Array.isArray(list) || !isCount(count)) return { ok: false, reason: `invalid-${field}` };
    if (list.length > limit || list.length > count) return { ok: false, reason: `invalid-${field}` };
    // A total above the stored list must be declared as truncation.
    if (count > list.length && truncated[flag] !== true) return { ok: false, reason: `undeclared-truncation:${field}` };
  }
  const children = value.children;
  if (!children || !isCount(children.count) || !isCount(children.unresolved) || !Array.isArray(children.unresolvedRefs)) return { ok: false, reason: "invalid-children" };
  if (value.limits !== null && value.limits !== PROVENANCE_TRUNCATED) return { ok: false, reason: "invalid-limits" };
  if (value.limits === PROVENANCE_TRUNCATED && truncated.record !== true) return { ok: false, reason: "undeclared-truncation:record" };
  return { ok: true, record: value };
}

/**
 * Whether a valid record describes this File row as it is now: same path,
 * same on-chain fingerprint and the status the graph assigned.
 */
export function provenanceMatchesFile(record, file) {
  return Boolean(record) &&
    record.node.path === file.path &&
    record.node.status === file.downloadStatus &&
    String(record.verification.fingerprint ?? "").toLowerCase() === String(file.fingerprint ?? "").toLowerCase();
}

/** Issue codes a record carries that make the site's graph incomplete. */
export function provenanceGraphIssues(record) {
  return (record?.issues ?? []).map((issue) => issue.code).concat(record?.issueCount > (record?.issues?.length ?? 0) ? ["TRUNCATED_ISSUES"] : []);
}

/** The identity key of a derived unit (S4): logical path, format, derived digest. */
export function derivedUnitKey({ logicalPath, format, derivedSha256 }) {
  return `${logicalPath}|${format}|${String(derivedSha256).toLowerCase()}`;
}

/** A deterministic digest of a set of derived units, so Phase 4 can verify the persisted set. */
export function derivedUnitsDigest(units) {
  const lines = units.map(derivedUnitKey).sort();
  return `0x${createHash("sha256").update(lines.join("\n"), "utf8").digest("hex")}`;
}
