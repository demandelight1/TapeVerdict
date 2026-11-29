import Link from "next/link";
import { formatDateIn } from "../../lib/web/i18n.js";
import { getT } from "../../lib/web/lang.js";
import { applyFilters, cleanText, parseFilters, RATING_KEYS, ratingKey, ratingTotals } from "../../lib/web/present.js";
import { listSites } from "../../lib/web/sites.js";
import { chainLabel, RatingBadge, ratingMeaning, SearchForm } from "../_components/ui.js";

function filterHref({ colour, chain, text }) {
  const params = new URLSearchParams();
  if (chain != null) params.set("chain", String(chain));
  if (colour) params.set("colour", colour);
  if (text) params.set("filter", text);
  const query = params.toString();
  return query ? `/sites?${query}#sites` : "/sites#sites";
}

export async function generateMetadata() {
  const t = await getT();
  return { title: t("sites.meta") };
}

export default async function Sites({ searchParams }) {
  const t = await getT();
  const filters = parseFilters(await searchParams);
  const sites = await listSites();
  const chains = [...new Set(sites.map((site) => site.chain))].sort((a, b) => a - b);
  const inChain = filters.chain == null ? sites : sites.filter((site) => site.chain === filters.chain);
  const totals = ratingTotals(inChain);
  const shown = applyFilters(sites, filters);
  const filtered = filters.colour || filters.chain != null || filters.text;

  return (
    <>
      <section className="hero" aria-labelledby="page-title">
        <p className="eyebrow">{t("sites.eyebrow")}</p>
        <h1 id="page-title">{t("sites.title")}</h1>
        <p className="intro">{t("sites.intro")}</p>
        <SearchForm t={t} autoFocus />
      </section>

      <section className="totals-section" aria-labelledby="totals-title">
        <div className="section-head">
          <h2 id="totals-title">{filters.chain != null ? t("sites.resultsOn", { chain: chainLabel(t, filters.chain) }) : t("sites.results")}</h2>
          <p className="section-sub">
            {filters.chain == null && chains.length === 1
              ? t("sites.knownOn", { count: totals.total, chain: chainLabel(t, chains[0]) })
              : t("sites.known", { count: totals.total })}
          </p>
        </div>
        <ul className="totals" aria-label={t("sites.totalsLabel")}>
          {RATING_KEYS.map((key) => {
            const active = filters.colour === key;
            return (
              <li key={key}>
                <Link
                  className={`total total-${key.toLowerCase()}${active ? " is-active" : ""}`}
                  href={filterHref({ ...filters, colour: active ? null : key })}
                  aria-current={active ? "true" : undefined}
                >
                  <span className="total-count">{totals[key]}</span>
                  <RatingBadge t={t} rating={key} size="sm" />
                  <span className="total-meaning">{ratingMeaning(t, key)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        <p className="totals-note">{t("sites.totalsNote")}</p>
      </section>

      <section id="sites" className="list-section" aria-labelledby="sites-title">
        <div className="section-head">
          <h2 id="sites-title">{t("sites.all")}</h2>
          <p className="section-sub" role="status">{t("sites.showing", { shown: shown.length, total: sites.length })}</p>
        </div>

        <form className="filters" action="/sites" method="get" aria-label={t("sites.filter.label")}>
          <div className="field">
            <label htmlFor="f-chain">{t("sites.filter.chain")}</label>
            <select id="f-chain" name="chain" defaultValue={filters.chain ?? ""}>
              <option value="">{t("sites.filter.allChains")}</option>
              {chains.map((chain) => <option key={chain} value={chain}>{chainLabel(t, chain)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="f-colour">{t("sites.filter.result")}</label>
            <select id="f-colour" name="colour" defaultValue={filters.colour ?? ""}>
              <option value="">{t("sites.filter.allResults")}</option>
              {RATING_KEYS.map((key) => <option key={key} value={key}>{t(`rating.label.${key}`)}</option>)}
            </select>
          </div>
          <div className="field field-grow">
            <label htmlFor="f-text">{t("sites.filter.text")}</label>
            <input id="f-text" name="filter" type="text" maxLength={100} defaultValue={filters.text} autoComplete="off" spellCheck={false} />
          </div>
          <div className="filter-actions">
            <button type="submit">{t("sites.filter.apply")}</button>
            {filtered ? <Link className="button-ghost" href="/sites#sites">{t("sites.filter.clear")}</Link> : null}
          </div>
        </form>

        {shown.length === 0 ? (
          <div className="empty-state">
            <p className="empty-title">{t("sites.empty")}</p>
            <Link href="/sites#sites">{t("sites.showAll")}</Link>
          </div>
        ) : (
          <ol className="site-list">
            {shown.map((site) => {
              const rating = ratingKey(site);
              const name = cleanText(site.name, 80);
              return (
                <li key={site.id}>
                  <Link className="site-row" href={`/site/${site.address}`}>
                    <RatingBadge t={t} rating={rating} />
                    <span className="site-main">
                      <span className={name ? "site-name" : "site-name is-unnamed"} dir="auto">{name || t("sites.unnamed")}</span>
                      <span className="site-address">{site.address}</span>
                    </span>
                    <span className="site-meta">
                      <span>{chainLabel(t, site.chain)}</span>
                      {site.active ? null : <span className="tag">{t("sites.notActive")}</span>}
                      <span className="site-checked">{site.lastChecked ? t("sites.checked", { date: formatDateIn(t.lang, site.lastChecked) }) : t("sites.neverChecked")}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </>
  );
}
