// Website data reads. Server-side only and read-only: findMany/findFirst
// against the read-only connection in ./db.js. Nothing here starts discovery,
// retrieval, scanning or rating.
import "server-only";
import { connection } from "next/server";
import { readOnlyDb } from "./db.js";

const LIST_FIELDS = {
  id: true, address: true, chain: true, name: true, active: true, colour: true,
  autoColour: true, overrideColour: true, lastChecked: true, reportFacts: true,
};

/** Every Site row for the home page list and totals. */
export async function listSites() {
  await connection(); // always read at request time, never at build time
  const rows = await readOnlyDb().site.findMany({ select: LIST_FIELDS, orderBy: [{ chain: "asc" }, { id: "asc" }] });
  // reportFacts is only needed to tell rated from unrated sites; keep the list light.
  return rows.map(({ reportFacts, ...site }) => ({ ...site, reportFacts: reportFacts == null ? null : true }));
}

export async function findSiteByAddress(chain, address) {
  await connection();
  return readOnlyDb().site.findFirst({ where: { chain, address }, select: { id: true, chain: true, address: true } });
}

export async function findSiteByContainer(container) {
  await connection();
  return readOnlyDb().site.findFirst({ where: { containerAddress: { equals: container, mode: "insensitive" } }, select: { id: true, chain: true, address: true } });
}

export async function searchSitesByName(text, limit = 20) {
  await connection();
  return readOnlyDb().site.findMany({
    where: { name: { contains: text, mode: "insensitive" } },
    select: LIST_FIELDS,
    orderBy: { id: "asc" },
    take: limit,
  });
}

/** The rating fields of one site, for the badge. */
export async function getSiteRating(chain, address) {
  await connection();
  const site = await readOnlyDb().site.findFirst({ where: { chain, address }, select: LIST_FIELDS });
  if (!site) return null;
  const { reportFacts, ...rest } = site;
  return { ...rest, reportFacts: reportFacts == null ? null : true };
}

/** One site with the rows its report needs. */
export async function getSiteReport(chain, address) {
  await connection();
  const db = readOnlyDb();
  const site = await db.site.findFirst({ where: { chain, address } });
  if (!site) return null;
  // Phase 9 S5: derived-content results are read only for the ruleset the
  // stored rating was computed under (the only ones that can be current).
  // They are shown only when they reproduce the rating's integrity snapshot
  // (lib/web/derived.js); the file's provenance record is not needed here.
  const ruleset = typeof site.reportFacts?.rulesetVersion === "string" ? site.reportFacts.rulesetVersion : null;
  const [files, signs, derivedContents] = await Promise.all([
    db.file.findMany({
      where: { siteId: site.id },
      select: { id: true, path: true, type: true, size: true, fingerprint: true, contentSha256: true, downloadStatus: true, integrityStatus: true, changeStatus: true },
      orderBy: { path: "asc" },
    }),
    db.sign.findMany({ where: { siteId: site.id }, select: { id: true, fileId: true, checkId: true, level: true, shortEvidence: true, contentSha256: true, derivedContentId: true } }),
    ruleset
      ? db.derivedContent.findMany({
        where: { siteId: site.id, rulesetVersion: ruleset },
        select: {
          id: true, fileId: true, fileFingerprint: true, logicalPath: true, format: true, derivedSha256: true, derivedBytes: true,
          derivation: true, verificationBasis: true, rulesetVersion: true, inspectionStatus: true, provenance: true,
          walletEvidence: true, outsideReferences: true,
          checkRuns: { where: { rulesetVersion: ruleset }, select: { checkId: true, rulesetVersion: true, status: true, findingCount: true } },
        },
        orderBy: { id: "asc" },
        take: DERIVED_ROW_CAP,
      })
      : Promise.resolve([]),
  ]);
  return { site, files, signs, derivedContents };
}

// Upper bound on derived rows read for one report. If it were ever reached,
// the rows read would not reproduce the integrity snapshot and the affected
// details would be suppressed (fail closed), never shown incomplete.
const DERIVED_ROW_CAP = 10000;
