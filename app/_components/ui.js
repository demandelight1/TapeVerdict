// Shared server-rendered UI pieces. All values are rendered as React text
// (escaped); nothing here uses dangerouslySetInnerHTML. Text comes from the
// visitor's language via `t` (lib/web/i18n.js).
import Link from "next/link";
import { RATING_GLYPH } from "../../lib/web/present.js";
import { LanguageSwitch } from "./language-switch.js";
import { NavLinks } from "./nav-links.js";

const NAV_KEYS = ["home", "sites", "howWeCheck", "badge", "developers", "reportMistake"];

export function SiteHeader({ t, showLanguages = false }) {
  const labels = Object.fromEntries(NAV_KEYS.map((key) => [key, t(`nav.${key}`)]));
  return (
    <header className="topbar">
      <Link className="wordmark" href="/" aria-label={t("nav.homeLabel")}>
        {/* Official wordmark (public/brand/tapeverdict-logo.svg, 1500×360), drawn for the dark header.
            Explicit width and height keep its proportions and reserve its space (no layout shift). */}
        <img className="wordmark-logo" src="/brand/tapeverdict-logo.svg" alt="TapeVerdict" width="150" height="36" />
      </Link>
      <nav className="topnav" aria-label={t("nav.label")}>
        <NavLinks labels={labels} />
      </nav>
      {showLanguages ? <LanguageSwitch lang={t.lang} label={t("lang.label")} /> : null}
    </header>
  );
}

export function SiteFooter({ t }) {
  return (
    <footer className="page-footer">
      <p>{t("footer.disclaimer")}</p>
      <p className="footer-meta">{t("footer.meta")}</p>
      <nav className="footer-links" aria-label={t("footer.label")}>
        <Link href="/sites">{t("footer.sites")}</Link>
        <Link href="/how-we-check">{t("footer.howWeCheck")}</Link>
        <Link href="/badge">{t("footer.badge")}</Link>
        <Link href="/developers">{t("footer.developers")}</Link>
        <a href="/api-demo.html">{t("footer.demo")}</a>
        <Link href="/report-mistake">{t("footer.reportMistake")}</Link>
      </nav>
    </footer>
  );
}

export function SearchForm({ t, defaultValue = "", autoFocus = false, compact = false }) {
  return (
    <form className={compact ? "search search-compact" : "search"} action="/search" method="get" role="search">
      <label htmlFor={compact ? "q-compact" : "q"} className="search-label">{t("search.label")}</label>
      <div className="search-row">
        <input
          id={compact ? "q-compact" : "q"}
          name="q"
          type="text"
          inputMode="text"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={300}
          defaultValue={defaultValue}
          placeholder={t("search.placeholder")}
          autoFocus={autoFocus}
          aria-describedby={compact ? undefined : "q-hint"}
          required
        />
        <button type="submit">{t("search.button")}</button>
      </div>
      {compact ? null : (
        <p id="q-hint" className="search-hint">
          {t("search.hint.accepts")} <code>1.2.344.tape</code>, <code>1.2.344</code>, <code>#1@2.344</code>,{" "}
          <code>tape://1.2.344.tape/</code>, {t("search.hint.gateway")} <code>https://1-2-344.tapekit.org</code>,{" "}
          {t("search.hint.container")} <code>0x…</code>, {t("search.hint.name")}
        </p>
      )}
    </form>
  );
}

export function RatingBadge({ t, rating, size = "md" }) {
  return (
    <span className={`rating rating-${rating.toLowerCase()} rating-${size}`}>
      <span className="rating-glyph" aria-hidden="true">{RATING_GLYPH[rating]}</span>
      <span className="rating-label">{t(`rating.label.${rating}`)}</span>
    </span>
  );
}

export function ratingMeaning(t, rating) {
  return t(`rating.meaning.${rating}`);
}

export function FactValue({ t, status }) {
  return <span className={`fact-value fact-${status.toLowerCase()}`} data-value={status}>{t(`fact.${status}`)}</span>;
}

export function chainLabel(t, chain) {
  return t.has(`chain.${chain}`) ? t(`chain.${chain}`) : t("chain.other", { chain });
}

/**
 * A translated sentence whose {placeholders} are filled with elements (for
 * example a bold address). Values are still rendered by React as text.
 */
export function Rich({ t, k, values = {} }) {
  const parts = t(k).split(/(\{\w+\})/);
  return parts.map((part, index) => {
    const name = part.match(/^\{(\w+)\}$/)?.[1];
    return name && name in values ? <span key={index}>{values[name]}</span> : part;
  });
}
