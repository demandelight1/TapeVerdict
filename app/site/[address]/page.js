import Link from "next/link";
import { redirect } from "next/navigation";
import { DANGER_CHECKS } from "../../../lib/phase4-checks.js";
import { parseSiteQuery, siteLinks } from "../../../lib/web/address.js";
import { formatDateIn } from "../../../lib/web/i18n.js";
import { getT } from "../../../lib/web/lang.js";
import { DERIVED_DISPLAY_LIMITS, presentDerived } from "../../../lib/web/derived.js";
import { cleanText, currentFindings, fileStatusKey, formatBytes, NOT_CHECKED, overrideState, ratingKey, reportFacts } from "../../../lib/web/present.js";
import { getSiteReport } from "../../../lib/web/sites.js";
import { chainLabel, FactValue, RatingBadge, ratingMeaning, Rich, SearchForm } from "../../_components/ui.js";

const CHECKS = new Map(DANGER_CHECKS.map((check) => [check.id, check]));
const EVIDENCE_SHOWN = 5;
const FILE_STATUS_KEY = {
  DOWNLOADED_VERIFIED: "VERIFIED", UNCHANGED_VERIFIED: "VERIFIED", SKIPPED_BINARY: "SKIPPED_BINARY", SKIPPED_UNSUPPORTED: "SKIPPED_UNSUPPORTED",
  SKIPPED_TOO_LARGE: "SKIPPED_TOO_LARGE", SKIPPED_INACTIVE: "SKIPPED_INACTIVE", INTEGRITY_FAILED: "INTEGRITY_FAILED", PENDING: "PENDING",
  NOT_CONTENT_CHECKED: "NOT_CONTENT_CHECKED", NOT_CONTENT_CHECKED_DECLARED: "NOT_CONTENT_CHECKED_DECLARED", SKIPPED_BINARY_VERIFIED: "SKIPPED_BINARY_VERIFIED",
  SKIPPED_EXECUTABLE: "SKIPPED_EXECUTABLE", SKIPPED_EXECUTABLE_USED: "SKIPPED_EXECUTABLE_USED",
  SKIPPED_ARCHIVE: "SKIPPED_ARCHIVE", SKIPPED_ARCHIVE_USED: "SKIPPED_ARCHIVE_USED",
  SKIPPED_COMPRESSED: "SKIPPED_COMPRESSED", SKIPPED_COMPRESSED_USED: "SKIPPED_COMPRESSED_USED",
  SKIPPED_UNSUPPORTED_TEXT: "SKIPPED_UNSUPPORTED_TEXT", SKIPPED_AMBIGUOUS: "SKIPPED_AMBIGUOUS",
  // Retrieval outcomes that used to be shown as "Other (STATUS)".
  MISSING_FINGERPRINT: "MISSING_FINGERPRINT", INCOMPLETE: "INCOMPLETE", FAILED_RETRIEVAL: "FAILED_RETRIEVAL",
  INVALID_UTF8: "INVALID_UTF8", DRY_RUN: "DRY_RUN",
  // Phase 9: payload graph (S3) and derived-content inspection (S4).
  SKIPPED_COMPRESSED_APP: "SKIPPED_COMPRESSED_APP", SKIPPED_COMPRESSED_DATA: "SKIPPED_COMPRESSED_DATA",
  SKIPPED_OBSOLETE_RELEASE: "SKIPPED_OBSOLETE_RELEASE", PAYLOAD_FAMILY_UNRESOLVED: "PAYLOAD_FAMILY_UNRESOLVED",
  PAYLOAD_UNRESOLVED: "PAYLOAD_UNRESOLVED", MANIFEST_HASH_MISMATCH: "MANIFEST_HASH_MISMATCH",
  DECOMPRESSION_FAILED: "DECOMPRESSION_FAILED", DECOMPRESSED_TOO_LARGE: "DECOMPRESSED_TOO_LARGE",
  DECODER_UNSUPPORTED: "DECODER_UNSUPPORTED", GRAPH_LIMIT_REACHED: "GRAPH_LIMIT_REACHED",
  INSPECTED_DECOMPRESSED: "INSPECTED_DECOMPRESSED",
};
const PATH_PROBLEMS = new Set([
  "FILE_UNSUPPORTED", "FILE_TOO_LARGE", "FILE_NOT_VERIFIED", "STORED_CONTENT_INVALID",
  "FILE_UNSUPPORTED_TEXT", "FILE_AMBIGUOUS_CONTENT", "FILE_COMPRESSED_USED", "FILE_ARCHIVE_USED", "FILE_EXECUTABLE_USED",
  // Phase 9 S3/S4.
  "FILE_COMPRESSED_APP", "PAYLOAD_FAMILY_UNRESOLVED", "PAYLOAD_UNRESOLVED", "MANIFEST_HASH_MISMATCH", "DECOMPRESSION_FAILED",
  "DECOMPRESSED_TOO_LARGE", "DECODER_UNSUPPORTED", "GRAPH_LIMIT_REACHED", "PAYLOAD_GRAPH_NOT_RUN", "PAYLOAD_PROVENANCE_INVALID",
  "DERIVED_INSPECTION_INCOMPLETE",
]);
// Payload-graph reason codes (lib/phase3-graph.js) with translated wording.
const GRAPH_REASONS = new Set([
  "CHILD_MISSING", "CHILD_UNSAFE", "CHILD_AMBIGUOUS", "CHILD_UNVERIFIED", "CHILD_CONTENT_UNRESOLVED", "STORED_CONTENT_UNAVAILABLE",
  "MANIFEST_HASH_MISMATCH", "DECOMPRESSION_FAILED", "CONTAINER_INVALID", "DECODER_UNSUPPORTED", "ENCODING_CONFLICT", "LIMIT",
  "FAMILY_UNRESOLVED", "PAYLOAD_UNRESOLVED", "DYNAMIC_REFERENCE_UNRESOLVED", "DECLARED_MEDIA_ENCODED", "GRAPH_ERROR", "GRAPH_NOT_RUN",
]);
const DERIVED_FINDINGS_SHOWN = DERIVED_DISPLAY_LIMITS.findingsPerUnit;
const CHECK_PROBLEMS = new Set(["CHECK_NOT_RUN", "CHECK_FAILED", "CHECK_LIMIT_REACHED"]);

function decodeSegment(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

export async function generateMetadata({ params }) {
  const t = await getT();
  const parsed = parseSiteQuery(decodeSegment((await params).address));
  return { title: parsed.ok && parsed.kind === "name" ? t("report.metaTitle", { address: parsed.address }) : t("report.metaFallback") };
}

function fileBreakdown(t, files) {
  const current = files.filter((file) => file.changeStatus !== "REMOVED");
  const groups = new Map();
  for (const file of current) {
    const key = FILE_STATUS_KEY[fileStatusKey(file)];
    const label = key ? t(`report.file.${key}`) : t("report.file.other", { status: cleanText(file.downloadStatus, 40) });
    const group = groups.get(label) ?? { label, count: 0 };
    group.count += 1;
    groups.set(label, group);
  }
  return {
    count: current.length,
    bytes: current.reduce((sum, file) => sum + Number(file.size ?? 0), 0),
    groups: [...groups.values()].sort((a, b) => b.count - a.count),
  };
}

// What was skipped without inspection. Only declared image, audio, video or
// font types are called media; untyped files are described by their verified
// content. Older reports cannot say, so they use neutral wording.
function skippedSummary(t, files) {
  if (files.mediaSkipped === null) return t.n("report.fact.binarySkippedLegacy", files.binarySkipped, { count: files.binarySkipped });
  const parts = [t.n("report.fact.mediaSkipped", files.mediaSkipped, { count: files.mediaSkipped })];
  if (files.otherBinarySkipped) parts.push(t.n("report.fact.otherBinarySkipped", files.otherBinarySkipped, { count: files.otherBinarySkipped }));
  if (files.notInspected?.executable) parts.push(t.n("report.fact.notInspectedExecutable", files.notInspected.executable, { count: files.notInspected.executable }));
  if (files.notInspected?.archive) parts.push(t.n("report.fact.notInspectedArchive", files.notInspected.archive, { count: files.notInspected.archive }));
  if (files.notInspected?.compressed) parts.push(t.n("report.fact.notInspectedCompressed", files.notInspected.compressed, { count: files.notInspected.compressed }));
  if (files.notInspected?.obsolete) parts.push(t.n("report.fact.notInspectedObsolete", files.notInspected.obsolete, { count: files.notInspected.obsolete }));
  return parts.join(", ");
}

// Stored notes are written in English by the rating engine; known ones are
// translated, anything else is shown as stored.
function noteText(t, note) {
  if (!note) return null;
  return t.has(`note.${note}`) ? t(`note.${note}`) : note;
}

function problemText(t, reason) {
  const code = String(reason.code ?? "");
  const vars = { path: cleanText(reason.path, 200), checkId: cleanText(reason.checkId, 10), status: code.replace(/^INVENTORY_/, "") };
  if (t.lang === "en") return cleanText(reason.message, 260);
  if ((PATH_PROBLEMS.has(code) && reason.path) || (CHECK_PROBLEMS.has(code) && reason.path && reason.checkId)) return t(`problem.${code}`, vars);
  if (["SITE_INACTIVE", "NO_FILES", "CHECKS_UNAVAILABLE", "INVENTORY_UNKNOWN", "INVENTORY_EMPTY"].includes(code)) return t(`problem.${code}`);
  if (code === "PAYLOAD_GRAPH_INCOMPLETE") {
    return t(String(reason.message ?? "").startsWith("The payload graph was not built") ? "problem.PAYLOAD_GRAPH_NOT_BUILT" : "problem.PAYLOAD_GRAPH_INCOMPLETE");
  }
  if (code.startsWith("INVENTORY_")) return t("problem.INVENTORY_OTHER", vars);
  return cleanText(reason.message, 260);
}

// The colour reason: the stored English sentence, or the same facts in Chinese.
function colourReason(t, rating, facts, findings, redHidden = 0) {
  if (t.lang === "en") return facts.colourReason ? cleanText(facts.colourReason, 400) : null;
  const red = findings.filter((f) => f.level === "RED").length + redHidden;
  const yellow = findings.filter((f) => f.level === "YELLOW").length;
  const problems = facts.inspection?.reasonCount ?? 0;
  if (rating === "GREEN") return t("report.reason.GREEN");
  if (rating === "YELLOW") return t("report.reason.YELLOW", { yellow });
  if (rating === "RED") return t(yellow ? "report.reason.REDYELLOW" : "report.reason.RED", { red, yellow }) + (problems ? t("report.reason.incompleteSuffix", { problems }) : "");
  if (rating === "GREY") return t(yellow ? "report.reason.GREYYELLOW" : "report.reason.GREY", { problems, yellow });
  return null;
}

function Evidence({ t, items, label = "report.evidence" }) {
  if (!items.length) return null;
  return (
    <details className="evidence">
      <summary>{t(label, { count: items.length })}</summary>
      <ul>
        {items.slice(0, EVIDENCE_SHOWN).map((item, index) => (
          <li key={index}>
            <span className="mono break">{cleanText(item.path, 160)}{item.line ? `:${item.line}` : ""}</span>
            {" "}
            <span className="muted">{cleanText(item.kind, 60)}</span>
            {item.detail || item.url ? <span className="mono break evidence-detail">{cleanText(item.detail ?? item.url, 160)}</span> : null}
          </li>
        ))}
      </ul>
      {items.length > EVIDENCE_SHOWN ? <p className="muted">{t("report.more", { count: items.length - EVIDENCE_SHOWN })}</p> : null}
    </details>
  );
}

// Where a finding sits: the original verified file, and for a derived
// finding the decompressed or embedded content inside it.
function FindingLocation({ t, finding }) {
  if (!finding.derived) {
    return <span className="finding-evidence mono break">{cleanText(finding.evidence, 220)}</span>;
  }
  const { logicalPath, line, column, excerpt } = finding.derived;
  return (
    <span className="finding-evidence">
      <span className="derived-where">
        <span className="tag tag-derived">{t("report.derived.tag")}</span>{" "}
        <span className="mono break">{cleanText(logicalPath, 200)}</span>
        {line ? <span className="muted small">{" "}{t("report.derived.lineColumn", { line, column: column ?? "?" })}</span> : null}
      </span>
      <span className="mono break evidence-detail">{cleanText(excerpt, 220)}</span>
    </span>
  );
}

function graphReasonText(t, code) {
  return GRAPH_REASONS.has(code) ? t(`report.graph.reason.${code}`) : t("report.graph.reason.other");
}

function PayloadGraph({ t, graph }) {
  const reasons = graph.reasons ?? [];
  const hidden = Math.max(0, (graph.reasonCount ?? 0) - reasons.length);
  const derived = graph.derivedInspection;
  return (
    <section className="report-section" aria-labelledby="graph-title">
      <h2 id="graph-title">{t("report.graph.title")}</h2>
      <p><span className={`fact-value graph-${graph.status.toLowerCase()}`}>{t(`report.graph.status.${graph.status}`)}</span></p>
      <p className="muted small">{t("report.graph.intro")}</p>
      <p className="notice">{t("report.graph.notChecks")}</p>
      <ul className="breakdown graph-counts">
        {graph.applicationNodes != null ? <li><span>{t("report.graph.applicationNodes")}</span><span>{graph.applicationNodes}</span></li> : null}
        {graph.uninspectedApplicationNodes != null ? <li><span>{t("report.graph.uninspectedNodes")}</span><span>{graph.uninspectedApplicationNodes}</span></li> : null}
        {derived ? <li><span>{t("report.graph.derivedFiles")}</span><span>{t("report.graph.derivedFilesValue", { complete: derived.completeFiles, files: derived.files })}</span></li> : null}
        {derived ? <li><span>{t("report.graph.derivedUnits")}</span><span>{derived.currentUnits}</span></li> : null}
      </ul>
      {reasons.length ? (
        <>
          <p>{t.n("report.graph.reasons", graph.reasonCount, { count: graph.reasonCount })}</p>
          <ul className="reasons">
            {reasons.map((item, index) => (
              <li key={index}>
                <span className="mono small">{cleanText(item.code, 40)}</span> {graphReasonText(t, String(item.code ?? ""))}
                {item.path ? <span className="mono break evidence-detail">{cleanText(item.path, 200)}</span> : null}
                {item.detail ? <span className="muted small break evidence-detail">{cleanText(item.detail, 200)}</span> : null}
              </li>
            ))}
          </ul>
          {hidden ? <p className="muted small">{t("report.inspection.hidden", { count: hidden })}</p> : null}
        </>
      ) : null}
    </section>
  );
}

function HashRow({ t, label, value, note }) {
  return (
    <div className="hash-row">
      <dt>{t(label)}</dt>
      <dd>
        {value ? <span className="mono break">{value}</span> : <span className="muted">{t("report.derived.hashUnknown")}</span>}
        {note ? <span className="muted small hash-note">{t(note)}</span> : null}
      </dd>
    </div>
  );
}

function DerivedUnit({ t, unit }) {
  const steps = unit.derivation.map((step) => t(`report.derived.step.${step}`)).join(" → ");
  const container = unit.verificationBasis === "entry-of-verified-container";
  const failing = unit.inspection.checks.filter((check) => check.status !== "COMPLETE");
  const { provenance } = unit;
  return (
    <li className="derived-unit">
      <p className="derived-unit-head">
        <span className="mono break derived-logical">{unit.logicalPath}</span>
        <span className={`tag ${unit.inspection.complete ? "tag-ok" : "tag-warn"}`}>
          {t(unit.inspection.complete ? "report.derived.inspectionComplete" : "report.derived.inspectionIncomplete")}
        </span>
        {unit.findingCount ? <span className="tag tag-warn">{t.n("report.derived.findingCount", unit.findingCount, { count: unit.findingCount })}</span> : null}
      </p>
      <dl className="derived-meta">
        <div className="hash-row"><dt>{t("report.derived.derivation")}</dt><dd>{steps || t("report.derived.step.none")}{unit.format ? <span className="muted small">{" "}({unit.format})</span> : null}</dd></div>
        <div className="hash-row"><dt>{t("report.derived.basis")}</dt><dd>{t(`report.derived.basis.${unit.verificationBasis}`)}</dd></div>
        <HashRow t={t} label="report.derived.derivedHash" value={unit.derivedSha256} note={container ? "report.derived.derivedHashNoteContainer" : "report.derived.derivedHashNote"} />
        {unit.derivedBytes != null ? <div className="hash-row"><dt>{t("report.derived.size")}</dt><dd>{formatBytes(unit.derivedBytes)}</dd></div> : null}
      </dl>
      {failing.length ? (
        <p className="muted small">
          {t("report.derived.checksNotComplete")}{" "}
          {failing.map((check) => `${check.checkId} (${t(`report.derived.check.${check.status}`)})`).join(", ")}
        </p>
      ) : <p className="muted small">{t("report.derived.allChecksComplete")}</p>}
      {unit.findings.length ? (
        <ol className="finding-list derived-findings">
          {unit.findings.slice(0, DERIVED_FINDINGS_SHOWN).map((finding) => (
            <li key={finding.id}>
              <span className="finding-file">
                <span className={`level level-${finding.level.toLowerCase()}`}>{t(`report.level.${finding.level}`)}</span>{" "}
                <span className="check-id">{finding.checkId}</span>
                {finding.derived.line ? <span className="muted small">{" "}{t("report.derived.lineColumn", { line: finding.derived.line, column: finding.derived.column ?? "?" })}</span> : null}
              </span>
              <span className="finding-evidence mono break">{cleanText(finding.derived.excerpt, 220)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      {unit.findingsTruncated ? <p className="muted small">{t("report.derived.findingsTruncated", { shown: unit.findings.length, count: unit.findingCount })}</p> : null}
      <details className="evidence">
        <summary>{t("report.derived.provenance")}</summary>
        <div className="derived-provenance">
          {provenance.container ? <p className="small">{t("report.derived.container")} <span className="mono break">{provenance.container}</span>{provenance.entry ? <> {t("report.derived.entry")} <span className="mono break">{provenance.entry}</span></> : null}</p> : null}
          {provenance.parents.length ? (
            <>
              <p className="small">{t.n("report.derived.parents", provenance.parentCount, { count: provenance.parentCount })}</p>
              <ul>{provenance.parents.map((parent, index) => <li key={index} className="mono break small">{parent}</li>)}</ul>
            </>
          ) : null}
          {provenance.rootPaths.length ? (
            <>
              <p className="small">{t.n("report.derived.rootPaths", provenance.rootPathCount, { count: provenance.rootPathCount })}</p>
              <ul>{provenance.rootPaths.map((steps, index) => <li key={index} className="mono break small">{steps.join(" → ")}</li>)}</ul>
            </>
          ) : null}
          {!provenance.parents.length && !provenance.rootPaths.length && !provenance.container ? <p className="muted small">{t("report.derived.noProvenance")}</p> : null}
          {provenance.truncated ? <p className="muted small">{t("report.derived.provenanceTruncated")}</p> : null}
        </div>
      </details>
    </li>
  );
}

// Integrity of derived-content details against the rating's own record
// (lib/derived-integrity.js). Nothing unverified is shown; this says so.
function integrityNeedsNotice(integrity) {
  if (!integrity) return false;
  const { omitted, notCounted, visible, red } = integrity;
  if (integrity.status === "UNAVAILABLE") return (omitted.units ?? 0) + visible.units + visible.findings > 0;
  return integrity.status === "PARTIAL" || integrity.status === "UNVERIFIED" || integrity.snapshotTruncated
    || red.detailsSuppressed > 0 || notCounted.units + notCounted.findings > 0;
}

function IntegrityNotice({ t, integrity, findings }) {
  if (!integrityNeedsNotice(integrity)) return null;
  const { omitted, notCounted, red } = integrity;
  const redKept = findings.some((finding) => finding.derived && finding.derived.unitListed === false);
  return (
    <div className="notice notice-warn integrity-notice" role="note">
      {integrity.status === "UNAVAILABLE" ? (
        <p>{t("report.integrity.unavailable")}</p>
      ) : integrity.status === "PARTIAL" || integrity.status === "UNVERIFIED" ? (
        <p>{t("report.integrity.failed")}</p>
      ) : null}
      {integrity.status === "UNAVAILABLE" && omitted.units ? <p className="small">{t.n("report.integrity.unavailableUnits", omitted.units, { count: omitted.units })}</p> : null}
      {integrity.status !== "UNAVAILABLE" && omitted.units + omitted.findings > 0 ? <p className="small">{t("report.integrity.omitted", { units: omitted.units, findings: omitted.findings })}</p> : null}
      {red.detailsSuppressed > 0 ? <p className="small"><strong>{t.n("report.integrity.redSuppressed", red.detailsSuppressed, { count: red.detailsSuppressed })}</strong></p> : null}
      {redKept ? <p className="small">{t("report.integrity.redKept")}</p> : null}
      {integrity.snapshotTruncated ? <p className="small">{t("report.integrity.truncated")}</p> : null}
      {(notCounted.units ?? 0) + (notCounted.findings ?? 0) > 0 ? <p className="small muted">{t("report.integrity.notCounted", { units: notCounted.units, findings: notCounted.findings })}</p> : null}
    </div>
  );
}

function DerivedContent({ t, derived, findings }) {
  const groups = new Map();
  for (const unit of derived.units) {
    const key = unit.originalFile.path;
    const group = groups.get(key) ?? { file: unit.originalFile, units: [] };
    group.units.push(unit);
    groups.set(key, group);
  }
  return (
    <section className="report-section" aria-labelledby="derived-title">
      <h2 id="derived-title">{t("report.derived.title")} <span className="count">{derived.unitCount}</span></h2>
      <p className="muted small">{t("report.derived.intro")}</p>
      <p className="notice">{t("report.derived.notInspectionByDefault")}</p>
      <IntegrityNotice t={t} integrity={derived.integrity} findings={findings} />
      {[...groups.values()].map((group) => (
        <section key={group.file.path} className="derived-file" aria-label={t("report.derived.fileLabel", { path: group.file.path })}>
          <h3 className="mono break">{group.file.path}</h3>
          <dl className="derived-meta">
            <HashRow t={t} label="report.derived.onChainHash" value={group.file.onChainFingerprint} note="report.derived.onChainHashNote" />
          </dl>
          <ul className="derived-units">
            {group.units.map((unit) => <DerivedUnit key={unit.unitId} t={t} unit={unit} />)}
          </ul>
        </section>
      ))}
      {derived.unitsTruncated ? <p className="muted small">{t("report.derived.unitsTruncated", { shown: derived.units.length, count: derived.unitCount })}</p> : null}
    </section>
  );
}

function UnknownSite({ t, title, children, query }) {
  return (
    <section className="lookup" aria-labelledby="lookup-title">
      <h1 id="lookup-title" className="page-title">{title}</h1>
      <div className="notice" role="status">{children}</div>
      <SearchForm t={t} defaultValue={query} />
      <p className="back-link"><Link href="/sites">{t("lookup.browse")}</Link></p>
    </section>
  );
}

export default async function SiteReport({ params }) {
  const t = await getT();
  const segment = decodeSegment((await params).address);
  const parsed = parseSiteQuery(segment);
  if (!parsed.ok || parsed.kind !== "name") {
    if (parsed.ok && parsed.kind === "container") redirect(`/lookup?q=${encodeURIComponent(parsed.container)}`);
    const key = `query.${parsed.reason}`;
    return (
      <UnknownSite t={t} title={t("unknownSite.title")} query={cleanText(segment, 300)}>
        <p>{t.has(key) ? t(key) : t("query.invalid-address")}</p>
      </UnknownSite>
    );
  }
  if (parsed.address !== segment) redirect(`/site/${parsed.address}`);

  const data = await getSiteReport(parsed.chain, parsed.address);
  if (!data) {
    return (
      <UnknownSite t={t} title={t("lookup.title.notFound")} query={parsed.address}>
        <p><Rich t={t} k="lookup.noRecord" values={{ address: <strong className="mono">{parsed.address}</strong>, chain: chainLabel(t, parsed.chain) }} /></p>
        <p>{t("lookup.mayNotExist")}</p>
      </UnknownSite>
    );
  }

  const { site, files, signs, derivedContents } = data;
  const rating = ratingKey(site);
  const notChecked = rating === NOT_CHECKED;
  const override = overrideState(site);
  const facts = reportFacts(site);
  // Ordinary findings plus findings in decompressed or embedded content, each
  // under its own currency rule. Both count toward the rating Phase 4 stored.
  const derived = notChecked ? null : presentDerived({ site, files, signs, derivedContents });
  const levelOrder = { RED: 0, YELLOW: 1 };
  const findings = (notChecked ? [] : [...currentFindings(files, signs), ...derived.findings])
    .sort((a, b) => (levelOrder[a.level] ?? 2) - (levelOrder[b.level] ?? 2) || a.checkId.localeCompare(b.checkId) || a.path.localeCompare(b.path) || a.id - b.id);
  const byCheck = new Map();
  for (const finding of findings) byCheck.set(finding.checkId, [...(byCheck.get(finding.checkId) ?? []), finding]);
  const breakdown = fileBreakdown(t, files);
  const links = siteLinks(site.address);
  const name = cleanText(site.name, 120);
  const reasons = facts.inspection?.reasons ?? [];
  const hiddenReasons = Math.max(0, (facts.inspection?.reasonCount ?? 0) - reasons.length);
  const reason = colourReason(t, rating, facts, findings, derived?.integrity.red.detailsSuppressed ?? 0);
  const redHidden = derived?.integrity.red.detailsSuppressed ?? 0;
  const findingsHidden = derived?.integrity.omitted.findings ?? 0;
  const reviewer = cleanText(site.overrideReviewer, 100);
  const reviewedAt = formatDateIn(t.lang, site.overrideSetAt);

  return (
    <article className="report" aria-labelledby="report-title">
      <p className="back-link"><Link href="/sites">{t("report.back")}</Link></p>

      <header className="report-head">
        <div>
          <h1 id="report-title" className="page-title" dir="auto">{name || site.address}</h1>
          <p className="report-address">
            {name ? <span className="mono">{site.address}</span> : <span className="muted">{t("report.unnamed")}</span>}
            <span>{chainLabel(t, site.chain)}</span>
            {site.active ? <span className="tag tag-ok">{t("report.active")}</span> : <span className="tag">{t("report.notActive")}</span>}
          </p>
          {site.description ? <p className="report-description" dir="auto">{cleanText(site.description, 400)}</p> : null}
        </div>
        {links ? (
          <div className="open-site">
            <a className="button" href={links.gateway} target="_blank" rel="noopener noreferrer nofollow">
              {t("report.open")}<span className="sr-only">{t("report.openSr", { host: links.gatewayHost })}</span>
            </a>
            <p className="muted small"><Rich t={t} k="report.openNote" values={{ host: <span className="mono">{links.gatewayHost}</span> }} /></p>
          </div>
        ) : null}
      </header>

      <section className={`verdict verdict-${rating.toLowerCase()}`} aria-labelledby="verdict-title">
        <h2 id="verdict-title" className="sr-only">{t("report.result")}</h2>
        <div className="verdict-main">
          <RatingBadge t={t} rating={rating} size="lg" />
          <div>
            <p className="verdict-meaning">{ratingMeaning(t, rating)}</p>
            <p className="verdict-detail">{override.active ? t("report.reviewed.detail") : t(`rating.detail.${rating}`)}</p>
            {reason && !override.active ? <p className="verdict-reason">{reason}</p> : null}
          </div>
        </div>
        {override.active ? (
          <div className="override" role="note">
            <p className="override-title">{t("report.reviewed.title")}</p>
            <p>
              {t("report.reviewed.set", { colour: t(`rating.label.${override.colour}`) })}
              {override.automaticColour ? <>{t.lang === "en" ? " " : ""}{t("report.reviewed.auto", { colour: t(`rating.label.${override.automaticColour}`) })}</> : null}
            </p>
            {override.note ? <blockquote dir="auto">{cleanText(override.note, 1000)}</blockquote> : <p className="muted">{t("report.reviewed.noNote")}</p>}
            {reviewedAt ? <p className="muted small">{reviewer ? t("report.reviewed.by", { reviewer, date: reviewedAt }) : t("report.reviewed.on", { date: reviewedAt })}</p> : null}
            {facts.inspection && !facts.inspection.complete ? <p className="muted small">{t("report.reviewed.stillIncomplete")}</p> : null}
          </div>
        ) : override.note ? (
          <div className="override override-past" role="note">
            <p className="override-title">{t("report.pastReview.title")}</p>
            <blockquote dir="auto">{cleanText(override.note, 1000)}</blockquote>
            <p className="muted small">{t("report.pastReview.text")}</p>
          </div>
        ) : null}
      </section>

      <section className="report-section" aria-labelledby="findings-title">
        <h2 id="findings-title">{t("report.findings")} {notChecked ? null : <span className="count">{findings.length}</span>}</h2>
        {notChecked ? (
          <p className="notice">{t("report.findings.notChecked")}</p>
        ) : findings.length === 0 && findingsHidden > 0 ? (
          <p className="notice notice-warn">{t("report.integrity.findingsHidden", { count: findingsHidden })}</p>
        ) : findings.length === 0 ? (
          <p className="muted">{facts.inspection?.complete ? t("report.findings.noneComplete") : t("report.findings.noneIncomplete")}</p>
        ) : (
          <div className="findings">
            {[...byCheck.entries()].map(([checkId, items]) => {
              const check = CHECKS.get(checkId);
              const level = items[0].level;
              const checkReason = t.lang === "zh" ? check?.reasonZh : check?.reasonEn;
              return (
                <section key={checkId} className={`finding-group group-${level.toLowerCase()}`} aria-label={t("report.findings.groupLabel", { checkId, count: items.length })}>
                  <header className="finding-head">
                    <span className={`level level-${level.toLowerCase()}`}>
                      <span aria-hidden="true">{level === "RED" ? "✕" : "!"}</span> {t(`report.level.${level}`)}
                    </span>
                    <span className="check-id">{checkId}</span>
                    <p className="finding-reason">{checkReason ?? checkId}</p>
                  </header>
                  <ol className="finding-list">
                    {items.map((finding) => (
                      <li key={finding.id}>
                        <span className="finding-file mono break">{cleanText(finding.path, 200)}</span>
                        <FindingLocation t={t} finding={finding} />
                      </li>
                    ))}
                  </ol>
                </section>
              );
            })}
          </div>
        )}
        {redHidden > 0 ? (
          <p className="notice notice-warn" role="note"><strong>{t.n("report.integrity.redSuppressed", redHidden, { count: redHidden })}</strong></p>
        ) : null}
        {findings.length > 0 && findingsHidden > redHidden ? <p className="muted small">{t("report.integrity.findingsHidden", { count: findingsHidden })}</p> : null}
        {!notChecked && facts.signCount != null && facts.signCount !== findings.length ? (
          <p className="notice notice-warn">{t("report.findings.mismatch", { stored: facts.signCount, current: findings.length })}</p>
        ) : null}
        {facts.historicalSignCount > 0 ? <p className="muted small">{t.n("report.findings.older", facts.historicalSignCount, { count: facts.historicalSignCount })}</p> : null}
      </section>

      <section className="report-section" aria-labelledby="facts-title">
        <h2 id="facts-title">{t("report.facts")}</h2>
        <dl className="facts">
          <div className="fact">
            <dt>{t("report.fact.wallet")}</dt>
            <dd>
              <FactValue t={t} status={facts.usesWallet.status} />
              {facts.usesWallet.note ? <p className="muted small">{cleanText(noteText(t, facts.usesWallet.note), 260)}</p> : null}
              <Evidence t={t} items={facts.usesWallet.evidence} />
              {facts.usesWallet.unresolved.length ? <Evidence t={t} items={facts.usesWallet.unresolved} label="report.wallet.unresolved" /> : null}
              {facts.usesWallet.capability.length ? <Evidence t={t} items={facts.usesWallet.capability} label="report.wallet.capability" /> : null}
              <details className="evidence wallet-meaning">
                <summary>{t("wallet.meaning.title")}</summary>
                <ul>
                  {["YES", "NO", "UNKNOWN", "capability"].map((key) => <li key={key}>{t(`wallet.meaning.${key}`)}</li>)}
                </ul>
              </details>
            </dd>
          </div>
          <div className="fact">
            <dt>{t("report.fact.onchain")}</dt>
            <dd>
              <FactValue t={t} status={facts.fullyOnChain.status} />
              {facts.fullyOnChain.note ? <p className="muted small">{cleanText(noteText(t, facts.fullyOnChain.note), 240)}</p> : null}
              {facts.stored && facts.runtimeEvidence === "UNAVAILABLE" && facts.fullyOnChain.status === "UNKNOWN" ? (
                <p className="muted small">{t("report.fact.noGateway")}</p>
              ) : null}
              <Evidence t={t} items={facts.fullyOnChain.evidence} />
            </dd>
          </div>
          <div className="fact">
            <dt>{t("report.fact.files")}</dt>
            <dd>
              {facts.files ? (
                <>
                  <p><Rich t={t} k={facts.files.total === 1 ? "report.fact.filesChecked.one" : "report.fact.filesChecked"} values={{ checked: <strong>{facts.files.checked}</strong>, total: facts.files.total }} /></p>
                  <p className="muted small">
                    {skippedSummary(t, facts.files)}
                    {facts.files.notChecked ? `, ${t("report.fact.notCheckedFiles", { count: facts.files.notChecked })}` : ""}
                  </p>
                  <p className="muted small">{t("report.fact.checkedSize", { size: formatBytes(facts.files.checkedBytes) })}</p>
                </>
              ) : <p><FactValue t={t} status="UNKNOWN" /> <span className="muted small">{t("report.fact.noFilesChecked")}</span></p>}
            </dd>
          </div>
          <div className="fact">
            <dt>{t("report.fact.size")}</dt>
            <dd>
              {breakdown.count ? (
                <>
                  <p><Rich t={t} k={breakdown.count === 1 ? "report.fact.sizeValue.one" : "report.fact.sizeValue"} values={{ size: <strong>{formatBytes(breakdown.bytes)}</strong>, count: breakdown.count }} /></p>
                  <ul className="breakdown">
                    {breakdown.groups.map((group) => <li key={group.label}><span>{group.label}</span><span>{group.count}</span></li>)}
                  </ul>
                </>
              ) : <p className="muted small">{notChecked ? t("report.fact.notListed") : t("report.fact.noFiles")}</p>}
            </dd>
          </div>
          <div className="fact">
            <dt>{t("report.fact.lastChanged")}</dt>
            <dd>{formatDateIn(t.lang, site.lastChanged) ?? <span className="muted">{t("report.fact.unknownDate")}</span>}</dd>
          </div>
          <div className="fact">
            <dt>{t("report.fact.lastChecked")}</dt>
            <dd>{formatDateIn(t.lang, site.lastChecked) ?? <span className="muted">{t("report.fact.never")}</span>}</dd>
          </div>
        </dl>
      </section>

      {!notChecked && facts.inspection ? (
        <section className="report-section" aria-labelledby="inspection-title">
          <h2 id="inspection-title">{t("report.inspection.title")}</h2>
          {facts.inspection.complete ? (
            <p>{t("report.inspection.complete")}</p>
          ) : (
            <>
              <p>{t.n("report.inspection.incomplete", facts.inspection.reasonCount, { count: facts.inspection.reasonCount })}</p>
              <ul className="reasons">
                {reasons.map((item, index) => <li key={index}><span className="mono small">{cleanText(item.code, 40)}</span> {problemText(t, item)}</li>)}
              </ul>
              {hiddenReasons ? <p className="muted small">{t("report.inspection.hidden", { count: hiddenReasons })}</p> : null}
            </>
          )}
        </section>
      ) : null}

      {!notChecked && facts.graph ? <PayloadGraph t={t} graph={facts.graph} /> : null}

      {derived && (derived.unitCount > 0 || integrityNeedsNotice(derived.integrity)) ? <DerivedContent t={t} derived={derived} findings={findings} /> : null}

      <p className="back-link"><Link href={`/report-mistake?site=${site.address}`}>{t("report.reportMistake")}</Link></p>
    </article>
  );
}
