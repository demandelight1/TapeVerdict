// Phase 8: hand-review overrides with a record of what was reviewed.
//
// The colour itself is set and cleared only through Phase 4's own
// setManualOverride / clearManualOverride (lib/phase4-site-rating.js), so the
// effective-colour rule stays in one place. This module adds:
//  - the reviewed-content digest, reviewer and time (Site.overrideContentDigest,
//    overrideReviewer, overrideSetAt);
//  - the rule for when a later scan proves the reviewed content changed.
//
// This file is deliberately not named phase4-*: it is not part of the rating
// ruleset (see rulesetSourceFiles), and it changes no rating behaviour.
import { createHash } from "node:crypto";
import { clearManualOverride, INVENTORY_STATUS, inventoryFromPhase3Result, setManualOverride, SITE_COLOURS } from "./phase4-site-rating.js";

export const MAX_NOTE_LENGTH = 1000;
export const MAX_REVIEWER_LENGTH = 100;

const normalizeHash = (value) => (typeof value === "string" && value.trim() ? value.trim().toLowerCase() : null);
const oneLine = (value, max) => String(value ?? "").replace(/[\u0000-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Digest of a site's reviewed content: every current (non-REMOVED) file's
 * path and on-chain fingerprint, sorted by path. Adding, removing or changing
 * any file changes it. Retrieval results (download status, stored copy,
 * content hash read back) are deliberately excluded: a failed download does
 * not change what the site serves. `complete` is false when any current file
 * has no fingerprint, because then the inventory cannot be compared.
 */
export function reviewedContentDigest(files) {
  const current = (files ?? []).filter((file) => file.changeStatus !== "REMOVED");
  const entries = current.map((file) => [String(file.path), normalizeHash(file.fingerprint)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const complete = entries.every(([, fingerprint]) => fingerprint !== null);
  return { digest: createHash("sha256").update(JSON.stringify(entries)).digest("hex"), complete, fileCount: entries.length };
}

/**
 * Decides whether this scan proves the reviewed content changed.
 * Only a complete, reconciled inventory of an active site counts as proof.
 * Anything uncertain (failed or partial inventory, inactive site, retrieval
 * failure, missing fingerprints, no recorded baseline) keeps the review.
 * @returns {{action: "NONE" | "KEEP" | "INVALIDATE", reason: string}}
 */
export function overrideContentDecision({ site, files, phase3Result }) {
  if (!SITE_COLOURS.includes(site?.overrideColour)) return { action: "NONE", reason: "No hand review is active" };
  if (!site.overrideContentDigest) return { action: "KEEP", reason: "The review has no recorded content baseline, so a change cannot be confirmed" };
  if (site.active !== true || phase3Result?.active !== true) return { action: "KEEP", reason: "The site is not confirmed active, so its content could not be compared" };
  const inventory = inventoryFromPhase3Result(phase3Result);
  if (inventory.status !== INVENTORY_STATUS.COMPLETE || phase3Result?.inventory?.reconciliation !== "COMPLETE") {
    return { action: "KEEP", reason: `The file inventory was not complete (${inventory.status}), so a change cannot be confirmed` };
  }
  const current = reviewedContentDigest(files);
  if (!current.complete) return { action: "KEEP", reason: "Some current files have no fingerprint, so a change cannot be confirmed" };
  if (current.digest === site.overrideContentDigest) return { action: "KEEP", reason: "The reviewed content is unchanged" };
  return { action: "INVALIDATE", reason: "The site's files changed since the hand review" };
}

/** Sets a hand review through Phase 4 and records what was reviewed. */
export async function setReviewedOverride({ prisma, siteId, colour, note, reviewer = null, now = () => new Date() }) {
  if (!SITE_COLOURS.includes(colour)) throw new TypeError(`Override colour must be one of ${SITE_COLOURS.join(", ")}`);
  const cleanNote = String(note ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (!cleanNote) throw new TypeError("A hand review requires a non-empty note");
  if (cleanNote.length > MAX_NOTE_LENGTH) throw new TypeError(`The note must be at most ${MAX_NOTE_LENGTH} characters`);
  const cleanReviewer = reviewer == null ? null : oneLine(reviewer, MAX_REVIEWER_LENGTH) || null;
  return prisma.$transaction(async (tx) => {
    const site = await tx.site.findUnique({ where: { id: siteId }, include: { files: true } });
    if (!site) throw new Error(`Site ${siteId} does not exist`);
    const content = reviewedContentDigest(site.files);
    await setManualOverride({ prisma: tx, siteId, colour, note: cleanNote });
    return tx.site.update({
      where: { id: siteId },
      data: { overrideContentDigest: content.digest, overrideReviewer: cleanReviewer, overrideSetAt: now() },
    });
  });
}

/**
 * Clears a hand review through Phase 4. The note, reviewer and time are kept
 * as history unless clearNote is true; the content baseline always goes.
 */
export async function clearReviewedOverride({ prisma, siteId, clearNote = false }) {
  await clearManualOverride({ prisma, siteId, clearNote });
  return prisma.site.update({
    where: { id: siteId },
    data: clearNote ? { overrideContentDigest: null, overrideReviewer: null, overrideSetAt: null } : { overrideContentDigest: null },
  });
}

/**
 * Called by the scanner after Phase 3 and before rating. Clears the review
 * only when this scan proves the reviewed content changed; the site is then
 * rated automatically in the same scan.
 */
export async function applyOverrideContentCheck({ prisma, site, files, phase3Result }) {
  const decision = overrideContentDecision({ site, files, phase3Result });
  if (decision.action === "INVALIDATE") await clearReviewedOverride({ prisma, siteId: site.id, clearNote: false });
  return decision;
}
