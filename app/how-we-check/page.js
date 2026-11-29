import Link from "next/link";
import { DANGER_CHECKS } from "../../lib/phase4-checks.js";
import { getT } from "../../lib/web/lang.js";

// The nine checks come from the same list the scanner uses (DANGER_CHECKS);
// their explanations come from docs/03-DANGER-CHECKS.md (lib/web/i18n-checks.js).

export async function generateMetadata() {
  const t = await getT();
  return { title: t("how.meta") };
}

function CheckCard({ t, check }) {
  const id = check.id;
  const level = check.level;
  return (
    <li className={`check-card group-${level.toLowerCase()}`} id={`check-${id}`}>
      <header className="finding-head">
        <span className={`level level-${level.toLowerCase()}`}>
          <span aria-hidden="true">{level === "RED" ? "✕" : "!"}</span> {t(`report.level.${level}`)}
        </span>
        <span className="check-id">{id}</span>
        <h3 className="finding-reason">{t(`how.${id}.title`)}</h3>
      </header>
      <dl className="check-body">
        <div><dt>{t("how.check.detects")}</dt><dd>{t(`how.${id}.detects`)}</dd></div>
        <div><dt>{t("how.check.matters")}</dt><dd>{t(`how.${id}.matters`)}</dd></div>
        <div><dt>{t("how.check.honest")}</dt><dd>{t(`how.${id}.honest`)}</dd></div>
        {t.has(`how.${id}.notCounted`) ? <div><dt>{t("how.check.notCounted")}</dt><dd>{t(`how.${id}.notCounted`)}</dd></div> : null}
        <div><dt>{t("how.check.shown")}</dt><dd className="check-sentence">“{t.lang === "zh" ? check.reasonZh : check.reasonEn}”</dd></div>
      </dl>
    </li>
  );
}

export default async function HowWeCheck() {
  const t = await getT();
  const red = DANGER_CHECKS.filter((check) => check.level === "RED");
  const yellow = DANGER_CHECKS.filter((check) => check.level === "YELLOW");
  return (
    <article className="docs how" aria-labelledby="how-title">
      <h1 id="how-title" className="page-title">{t("how.title")}</h1>
      <p className="intro">{t("how.intro")}</p>

      <section className="report-section" aria-labelledby="levels-title">
        <h2 id="levels-title">{t("how.levels.title")}</h2>
        <ul className="reasons">
          <li>{t("how.levels.red")}</li>
          <li>{t("how.levels.yellow")}</li>
        </ul>
        <p className="landing-note">{t("how.levels.rule")}</p>
      </section>

      <section className="report-section" aria-labelledby="red-title">
        <h2 id="red-title">{t("how.checks.red")}</h2>
        <ol className="check-list">{red.map((check) => <CheckCard key={check.id} t={t} check={check} />)}</ol>
      </section>

      <section className="report-section" aria-labelledby="yellow-title">
        <h2 id="yellow-title">{t("how.checks.yellow")}</h2>
        <ol className="check-list">{yellow.map((check) => <CheckCard key={check.id} t={t} check={check} />)}</ol>
      </section>

      <section className="report-section" aria-labelledby="not-title" id="limits">
        <h2 id="not-title">{t("how.not.title")}</h2>
        <ul className="reasons not-checked-list">
          {["contracts", "run", "media", "unknown", "wallet", "guarantee"].map((key) => <li key={key}>{t(`how.not.${key}`)}</li>)}
        </ul>
      </section>

      <section className="report-section" aria-labelledby="hand-title">
        <h2 id="hand-title">{t("how.hand.title")}</h2>
        <p>{t("how.hand.text")}</p>
        <p><Link href="/report-mistake">{t("how.hand.report")}</Link></p>
      </section>
    </article>
  );
}
