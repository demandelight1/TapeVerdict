// Phase 8 operator commands: hand-review overrides and mistake reports.
// Local only (run from the server's shell); nothing here is reachable from
// the website. Every change is previewed first and applied only with --yes.
import { SITE_COLOURS } from "./phase4-site-rating.js";
import { clearReviewedOverride, MAX_NOTE_LENGTH, reviewedContentDigest, setReviewedOverride } from "./phase8-overrides.js";
import { parseSiteQuery } from "./web/address.js";
import { MISTAKE_STATUSES, OPEN_STATUSES, terminalSafe } from "./web/mistakes.js";

export class OperatorError extends Error {}

/** Splits argv into positionals and --flags (--flag value or --flag). */
export function parseArgs(argv, valueFlags = []) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) { positionals.push(arg); continue; }
    const name = arg.slice(2);
    if (valueFlags.includes(name)) {
      if (i + 1 >= argv.length) throw new OperatorError(`--${name} needs a value`);
      flags[name] = argv[++i];
    } else flags[name] = true;
  }
  return { positionals, flags };
}

/** Finds exactly one site for an address or container; anything else is an error. */
export async function resolveSite(prisma, text) {
  const parsed = parseSiteQuery(text ?? "");
  let matches;
  if (parsed.ok && parsed.kind === "name") matches = await prisma.site.findMany({ where: { chain: parsed.chain, address: parsed.address } });
  else if (parsed.ok && parsed.kind === "container") matches = await prisma.site.findMany({ where: { containerAddress: { equals: parsed.container, mode: "insensitive" } } });
  else throw new OperatorError(`"${terminalSafe(text)}" is not a site address or container address`);
  if (matches.length === 0) throw new OperatorError(`No site found for ${terminalSafe(text)}`);
  if (matches.length > 1) throw new OperatorError(`${matches.length} sites match ${terminalSafe(text)}; use the exact site name`);
  return matches[0];
}

const iso = (value) => (value ? new Date(value).toISOString() : "-");

function describeSite(site) {
  return [
    `Site #${site.id}  ${site.address}  (chain ${site.chain})${site.name ? `  "${terminalSafe(site.name).slice(0, 80)}"` : ""}`,
    `  Effective colour: ${site.colour}   automatic: ${site.autoColour ?? "none (not rated)"}   hand review: ${site.overrideColour ?? "none"}`,
    `  Review note: ${site.overrideNote ? terminalSafe(site.overrideNote) : "-"}`,
    `  Reviewer: ${site.overrideReviewer ? terminalSafe(site.overrideReviewer) : "-"}   reviewed at: ${iso(site.overrideSetAt)}   content baseline: ${site.overrideContentDigest ? `${site.overrideContentDigest.slice(0, 16)}…` : "-"}`,
    `  Inspection: ${site.reportFacts?.inspection ? (site.reportFacts.inspection.complete ? "complete" : "INCOMPLETE") : "not checked"}   active: ${site.active}`,
  ].join("\n");
}

/**
 * override show <site>
 * override set <site> <GREEN|YELLOW|RED|GREY> --note "…" [--reviewer "…"] [--yes]
 * override clear <site> [--clear-note] [--yes]
 */
export async function overrideCommand({ prisma, argv, out = console.log, now }) {
  const { positionals, flags } = parseArgs(argv, ["note", "reviewer"]);
  const [action, siteText, colourText] = positionals;
  if (!["show", "set", "clear"].includes(action)) throw new OperatorError('Usage: override show|set|clear <site> [GREEN|YELLOW|RED|GREY] [--note "…"] [--reviewer "…"] [--clear-note] [--yes]');
  const site = await resolveSite(prisma, siteText);
  out(describeSite(site));
  if (action === "show") return { changed: false, site };

  if (action === "set") {
    const colour = String(colourText ?? "").toUpperCase();
    if (!SITE_COLOURS.includes(colour)) throw new OperatorError(`Colour must be one of ${SITE_COLOURS.join(", ")}`);
    const note = typeof flags.note === "string" ? flags.note.trim() : "";
    if (!note) throw new OperatorError('A hand review needs a note: --note "why this result is set by hand"');
    if (note.length > MAX_NOTE_LENGTH) throw new OperatorError(`The note must be at most ${MAX_NOTE_LENGTH} characters`);
    const files = await prisma.file.findMany({ where: { siteId: site.id } });
    const content = reviewedContentDigest(files);
    out(`\nPlanned: set the hand review of ${site.address} to ${colour}.`);
    out(`  Note: ${terminalSafe(note)}`);
    if (flags.reviewer) out(`  Reviewer: ${terminalSafe(flags.reviewer)}`);
    out(`  Reviewed content: ${content.fileCount} current files${content.complete ? "" : " (some have no fingerprint)"}; the review is cleared automatically when they change.`);
    if (site.reportFacts?.inspection && !site.reportFacts.inspection.complete) out("  Note: the automatic inspection is incomplete; the report will still say so.");
    if (!flags.yes) { out("\nNothing changed. Add --yes to apply."); return { changed: false, site }; }
    const updated = await setReviewedOverride({ prisma, siteId: site.id, colour, note, reviewer: typeof flags.reviewer === "string" ? flags.reviewer : null, now });
    out(`\nDone. ${updated.address} now shows ${updated.colour} (reviewed by hand).`);
    return { changed: true, site: updated };
  }

  if (!site.overrideColour && !(flags["clear-note"] && site.overrideNote)) { out("\nThis site has no hand review to clear. Nothing changed."); return { changed: false, site }; }
  out(`\nPlanned: clear the hand review of ${site.address}; it will show its automatic result (${site.autoColour ?? "GREY"}).${flags["clear-note"] ? " The note, reviewer and date are removed too." : " The note, reviewer and date are kept as history."}`);
  if (!flags.yes) { out("\nNothing changed. Add --yes to apply."); return { changed: false, site }; }
  const updated = await clearReviewedOverride({ prisma, siteId: site.id, clearNote: Boolean(flags["clear-note"]) });
  out(`\nDone. ${updated.address} now shows ${updated.colour}.`);
  return { changed: true, site: updated };
}

/**
 * mistakes list [--all | --status S]
 * mistakes status <id> <PENDING|REVIEWING|RESOLVED|REJECTED> [--yes]
 */
export async function mistakesCommand({ prisma, argv, out = console.log }) {
  const { positionals, flags } = parseArgs(argv, ["status"]);
  const [action = "list", idText, statusText] = positionals;
  if (action === "list") {
    const status = typeof flags.status === "string" ? flags.status.toUpperCase() : null;
    if (status && !MISTAKE_STATUSES.includes(status)) throw new OperatorError(`Status must be one of ${MISTAKE_STATUSES.join(", ")}`);
    const where = flags.all ? {} : { status: status ? status : { in: OPEN_STATUSES } };
    const reports = await prisma.mistakeReport.findMany({ where, orderBy: [{ date: "asc" }, { id: "asc" }], include: { site: { select: { address: true } } } });
    out(`${reports.length} ${flags.all ? "" : status ? `${status} ` : "open "}mistake report${reports.length === 1 ? "" : "s"} (oldest first)`);
    for (const report of reports) {
      out(`\n#${report.id}  ${report.status}  ${iso(report.date)}  site ${report.site.address}`);
      out(`  Contact: ${report.contact ? terminalSafe(report.contact) : "-"}`);
      for (const line of terminalSafe(report.message).split("\n")) out(`  | ${line}`);
    }
    return { reports };
  }
  if (action === "status") {
    const id = Number(idText);
    if (!Number.isSafeInteger(id) || id < 1) throw new OperatorError("Give the report number, for example: mistakes status 3 RESOLVED");
    const status = String(statusText ?? "").toUpperCase();
    if (!MISTAKE_STATUSES.includes(status)) throw new OperatorError(`Status must be one of ${MISTAKE_STATUSES.join(", ")}`);
    const report = await prisma.mistakeReport.findUnique({ where: { id }, include: { site: { select: { address: true } } } });
    if (!report) throw new OperatorError(`No mistake report #${id}`);
    out(`Planned: report #${id} (site ${report.site.address}) ${report.status} -> ${status}.`);
    if (report.status === status) { out("It already has that status. Nothing changed."); return { changed: false }; }
    if (!flags.yes) { out("Nothing changed. Add --yes to apply."); return { changed: false }; }
    await prisma.mistakeReport.update({ where: { id }, data: { status } });
    out("Done.");
    return { changed: true };
  }
  throw new OperatorError("Usage: mistakes list [--all | --status S] | mistakes status <id> <STATUS> [--yes]");
}

/** The database a command is about to use (name only, never the URL). */
export async function databaseName(prisma) {
  const rows = await prisma.$queryRawUnsafe("SELECT current_database() AS name");
  return rows[0]?.name ?? "unknown";
}
