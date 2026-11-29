// Builds docs/translations/zh-review.md from lib/web/i18n.js: every Chinese
// draft beside its English text and context, for a native speaker to review.
//   npm run i18n:review-doc
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DANGER_CHECKS } from "../lib/phase4-checks.js";
import { CONTEXT, MESSAGES } from "../lib/web/i18n.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REVIEW_DOC = path.join(ROOT, "docs", "translations", "zh-review.md");

const SECTIONS = [
  ["meta", "Page titles"], ["nav", "Navigation"], ["lang", "Language switch"], ["footer", "Footer"], ["loading", "Loading state"],
  ["search", "Search box"], ["rating", "Ratings (colours and meanings)"], ["fact", "Fact values"], ["chain", "Network names"],
  ["landing", "Landing page (/)"], ["sites", "Site list (/sites)"], ["lookup", "Search results (/lookup)"], ["query", "Address messages"],
  ["notFound", "Page not found"], ["error", "Error page"], ["unknownSite", "Unknown site"], ["report", "Site report (/site/…)"],
  ["problem", "Inspection problems (report)"], ["note", "Stored fact notes (report)"], ["badge", "Badge page (/badge)"],
  ["how", "How we check (/how-we-check)"], ["mistake", "Report a mistake (/report-mistake)"], ["dev", "Developers (/developers)"],
];

const cell = (text) => String(text).replace(/\|/g, "\\|").replace(/\n/g, " ");

export function buildReviewDocument() {
  const keys = Object.keys(MESSAGES.en);
  const lines = [
    "# Chinese translation review",
    "",
    "Status: NOT YET REVIEWED by a native speaker. Every Chinese text below is a draft.",
    "",
    "Phase 8 is not fully accepted until a qualified native speaker of Simplified Chinese has reviewed this document.",
    "",
    "## How to review",
    "",
    "- Each row gives the English text, the Chinese draft and, where useful, context.",
    "- Mark each row in the Review column as OK, or write the corrected Chinese.",
    "- Keep `{placeholders}` (for example `{count}`, `{address}`) exactly as they are. They are filled in by the website.",
    "- Site names, addresses, file paths and evidence are shown as stored and are not translated.",
    "- The public JSON API (`/api/v1/...`) and the badge image stay in English by design.",
    "- Tone: plain, calm and precise. The product must never claim that a site is safe. Green means \"no danger signs found\", not a guarantee.",
    "- When the review is done, record the reviewer's name and the date here and update `docs/06-PROGRESS-CHECKLIST.md`.",
    "",
    "Reviewer: ______________________    Date: ______________",
    "",
    "Source: `lib/web/i18n.js` and `lib/web/i18n-checks.js`. Regenerate with `npm run i18n:review-doc` after any change.",
    "",
    "## Report sentences for the nine checks",
    "",
    "These come from `docs/03-DANGER-CHECKS.md` (marked there as drafts) and appear on every report that has findings.",
    "",
    "| Check | Level | English | Chinese draft | Review |",
    "| --- | --- | --- | --- | --- |",
    ...DANGER_CHECKS.map((check) => `| ${check.id} | ${check.level} | ${cell(check.reasonEn)} | ${cell(check.reasonZh)} | |`),
    "",
  ];
  const used = new Set();
  for (const [prefix, title] of SECTIONS) {
    const group = keys.filter((key) => key === prefix || key.startsWith(`${prefix}.`));
    if (!group.length) continue;
    lines.push(`## ${title}`, "", "| Key | Context | English | Chinese draft | Review |", "| --- | --- | --- | --- | --- |");
    for (const key of group) {
      used.add(key);
      lines.push(`| \`${key}\` | ${cell(CONTEXT[key] ?? "")} | ${cell(MESSAGES.en[key])} | ${cell(MESSAGES.zh[key])} | |`);
    }
    lines.push("");
  }
  const rest = keys.filter((key) => !used.has(key));
  if (rest.length) {
    lines.push("## Other", "", "| Key | Context | English | Chinese draft | Review |", "| --- | --- | --- | --- | --- |");
    for (const key of rest) lines.push(`| \`${key}\` | ${cell(CONTEXT[key] ?? "")} | ${cell(MESSAGES.en[key])} | ${cell(MESSAGES.zh[key])} | |`);
    lines.push("");
  }
  lines.push(`Total: ${keys.length} texts plus ${DANGER_CHECKS.length} report sentences.`, "");
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(path.dirname(REVIEW_DOC), { recursive: true });
  writeFileSync(REVIEW_DOC, buildReviewDocument());
  console.log(`Wrote ${path.relative(ROOT, REVIEW_DOC)}`);
}
