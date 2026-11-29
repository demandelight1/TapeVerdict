import { headers } from "next/headers";
import Link from "next/link";
import { getT } from "../../lib/web/lang.js";
import { cleanText, ratingKey } from "../../lib/web/present.js";
import { badgeSnippet, configuredPublicUrl, requestOrigin } from "../../lib/web/public-url.js";
import { resolveQuery } from "../../lib/web/resolve.js";
import { getSiteRating } from "../../lib/web/sites.js";
import { CopyButton } from "../_components/copy-button.js";
import { chainLabel, RatingBadge, ratingMeaning, Rich } from "../_components/ui.js";

export async function generateMetadata() {
  const t = await getT();
  return { title: t("badge.meta") };
}

function BadgeForm({ t, value }) {
  return (
    <form className="search" action="/badge" method="get">
      <label htmlFor="site" className="search-label">{t("badge.form.label")}</label>
      <div className="search-row">
        <input id="site" name="site" type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={300}
          defaultValue={value} placeholder={t("search.placeholder")} required />
        <button type="submit">{t("badge.form.button")}</button>
      </div>
    </form>
  );
}

export default async function BadgePage({ searchParams }) {
  const t = await getT();
  const raw = (await searchParams)?.site;
  const asked = raw != null && raw !== "";
  const resolved = asked ? await resolveQuery(raw) : null;
  const configured = configuredPublicUrl();
  const base = configured ?? requestOrigin(await headers()) ?? "";
  let site = null;
  if (resolved?.site) site = await getSiteRating(resolved.site.chain ?? 196, resolved.site.address);

  return (
    <section className="lookup badge-page" aria-labelledby="badge-title">
      <h1 id="badge-title" className="page-title">{t("badge.title")}</h1>
      <p className="intro">{t("badge.intro")}</p>

      <div className="notice notice-warn" role="note">
        <p><strong>{t("badge.warn.title")}</strong> {t("badge.warn.loads")}</p>
        <p>{t("badge.warn.text")}</p>
      </div>

      <BadgeForm t={t} value={resolved?.query ?? ""} />

      {!asked ? null : site ? (
        <div className="badge-result">
          <div className="badge-preview">
            <p className="search-label">{t("badge.yours")}</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={`/api/v1/badge/${site.address}.svg`} alt={t("badge.alt", { address: site.address, meaning: ratingMeaning(t, ratingKey(site)) })} height="20" />
          </div>
          <p className="report-address">
            <span className="mono">{site.address}</span>
            {site.name ? <span dir="auto">{cleanText(site.name, 80)}</span> : null}
            <span>{chainLabel(t, site.chain)}</span>
            <RatingBadge t={t} rating={ratingKey(site)} size="sm" />
          </p>
          <p>{t("badge.report")} <Link href={`/site/${site.address}`}>{`${base}/site/${site.address}`}</Link></p>

          <label htmlFor="snippet" className="search-label">{t("badge.snippet")}</label>
          <textarea id="snippet" className="snippet" readOnly rows={4} value={badgeSnippet(base, site.address)} />
          <CopyButton targetId="snippet" label={t("badge.copy")} copied={t("badge.copied")} fallback={t("badge.copyFallback")} />
          {configured ? null : <p className="muted small">{t("badge.noPublicUrl", { base: base || "unknown" })}</p>}
          <p className="muted small">{t("badge.imageOnly")} <span className="mono break">{`${base}/api/v1/badge/${site.address}.svg`}</span></p>
        </div>
      ) : (
        <div className="notice" role="status">
          {resolved.parsed.ok && resolved.parsed.kind === "name" ? (
            <p><Rich t={t} k="badge.unknown" values={{ address: <strong className="mono">{resolved.parsed.address}</strong> }} /></p>
          ) : resolved.matches?.length > 1 ? (
            <p>{t("badge.several", { query: resolved.query })}</p>
          ) : resolved.parsed.ok ? (
            <p>{t("badge.noContainer")}</p>
          ) : (
            <p>{t.has(`query.${resolved.parsed.reason}`) ? t(`query.${resolved.parsed.reason}`) : t("query.invalid-address")}</p>
          )}
        </div>
      )}
      <p className="back-link"><Link href="/developers">{t("badge.developers")}</Link></p>
    </section>
  );
}
