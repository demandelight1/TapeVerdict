import Link from "next/link";
import { getT } from "../lib/web/lang.js";
import { renderBadge } from "../lib/web/public-api.js";
import { RatingBadge, SearchForm } from "./_components/ui.js";

// Landing page. It reads nothing from the database (only the language
// cookie). The search form is the shared one and submits to /search.

const STATE_KEYS = ["GREEN", "YELLOW", "RED", "GREY", "NOT_CHECKED"];

// An illustration of the badge design (not any particular site's result).
// The badge itself is always English, like the public links.
const EXAMPLE_BADGE = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderBadge({ state: "GREEN" }))}`;

export default async function Landing() {
  const t = await getT();
  const steps = [1, 2, 3].map((n) => ({ title: t(`landing.step${n}.title`), text: t(`landing.step${n}.text`) }));
  return (
    <div className="landing">
      <section className="landing-hero" aria-labelledby="landing-title">
        <p className="eyebrow">{t("landing.eyebrow")}</p>
        <h1 id="landing-title">{t("landing.title")}</h1>
        <p className="landing-lead">{t("landing.lead")}</p>
        <SearchForm t={t} />
        <div className="cta-row">
          <Link className="button button-lg" href="/sites">{t("landing.cta.explore")}</Link>
          <a className="button-ghost button-lg" href="#how-it-works">{t("landing.cta.how")}</a>
        </div>
      </section>

      <section className="landing-section" aria-labelledby="ratings-title">
        <div className="landing-section-head">
          <h2 id="ratings-title">{t("landing.results.title")}</h2>
          <p>{t("landing.results.sub")}</p>
        </div>
        <ul className="state-grid">
          {STATE_KEYS.map((key) => (
            <li key={key} className={`state-card state-${key.toLowerCase()}`}>
              <RatingBadge t={t} rating={key} />
              <p className="state-text">{key === "NOT_CHECKED" ? t("landing.state.NOT_CHECKED.text") : t(`rating.meaning.${key}`)}</p>
              <p className="state-detail">{t(`landing.state.${key}`)}</p>
            </li>
          ))}
        </ul>
        <p className="landing-note">{t("landing.results.note")}</p>
      </section>

      <section id="how-it-works" className="landing-section" aria-labelledby="how-title">
        <div className="landing-section-head">
          <h2 id="how-title">{t("landing.how.title")}</h2>
          <p>{t("landing.how.sub")}</p>
        </div>
        <ol className="steps">
          {steps.map((step, index) => (
            <li key={step.title} className="step">
              <span className="step-number" aria-hidden="true">{index + 1}</span>
              <h3>{step.title}</h3>
              <p>{step.text}</p>
            </li>
          ))}
        </ol>
        <p className="landing-note">
          {t("landing.how.note")} <Link href="/how-we-check">{t("landing.how.more")}</Link>.
        </p>
      </section>

      <section className="landing-section landing-badge" aria-labelledby="badge-title">
        <div>
          <h2 id="badge-title">{t("landing.badge.title")}</h2>
          <p>{t("landing.badge.text")}</p>
          <Link className="button" href="/badge">{t("nav.badge")}</Link>
        </div>
        <figure className="badge-example">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={EXAMPLE_BADGE} alt={t("landing.badge.exampleAlt")} height="20" />
          <figcaption>{t("landing.badge.example")}</figcaption>
        </figure>
      </section>
    </div>
  );
}
