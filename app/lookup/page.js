import Link from "next/link";
import { redirect } from "next/navigation";
import { getT } from "../../lib/web/lang.js";
import { cleanText, ratingKey } from "../../lib/web/present.js";
import { resolveQuery } from "../../lib/web/resolve.js";
import { chainLabel, RatingBadge, Rich, SearchForm } from "../_components/ui.js";

export async function generateMetadata() {
  const t = await getT();
  return { title: t("lookup.meta"), robots: { index: false } };
}

function Message({ t, title, children, query }) {
  return (
    <section className="lookup" aria-labelledby="lookup-title">
      <h1 id="lookup-title" className="page-title">{title}</h1>
      <div className="notice" role="status">{children}</div>
      <SearchForm t={t} defaultValue={query} autoFocus />
      <p className="back-link"><Link href="/sites">{t("lookup.browse")}</Link></p>
    </section>
  );
}

// Explains searches that did not match exactly one site. (The search form
// goes to /search, which redirects matches straight to their report.)
export default async function Lookup({ searchParams }) {
  const t = await getT();
  const { query, parsed, site, matches } = await resolveQuery((await searchParams)?.q);
  if (site) redirect(`/site/${site.address}`);

  if (parsed.ok && parsed.kind === "name") {
    return (
      <Message t={t} title={t("lookup.title.notFound")} query={query}>
        <p><Rich t={t} k="lookup.noRecord" values={{ address: <strong className="mono">{parsed.address}</strong>, chain: chainLabel(t, parsed.chain) }} /></p>
        <p>{t("lookup.mayNotExist")}{parsed.chain !== 196 ? ` ${t("lookup.xlayerOnly")}` : ""}</p>
      </Message>
    );
  }

  if (parsed.ok && parsed.kind === "container") {
    return (
      <Message t={t} title={t("lookup.title.notFound")} query={query}>
        <p><Rich t={t} k="lookup.noContainer" values={{ container: <strong className="mono break">{parsed.container}</strong> }} /></p>
      </Message>
    );
  }

  if (matches?.length > 1) {
    return (
      <section className="lookup" aria-labelledby="lookup-title">
        <h1 id="lookup-title" className="page-title">{t("lookup.title.matches", { count: matches.length, query })}</h1>
        <ol className="site-list">
          {matches.map((match) => (
            <li key={match.id}>
              <Link className="site-row" href={`/site/${match.address}`}>
                <RatingBadge t={t} rating={ratingKey(match)} />
                <span className="site-main">
                  <span className="site-name" dir="auto">{cleanText(match.name, 80)}</span>
                  <span className="site-address">{match.address}</span>
                </span>
                <span className="site-meta"><span>{chainLabel(t, match.chain)}</span></span>
              </Link>
            </li>
          ))}
        </ol>
        <SearchForm t={t} defaultValue={query} compact />
      </section>
    );
  }

  const reasonKey = `query.${parsed.reason}`;
  return (
    <Message t={t} title={parsed.reason === "empty" ? t("lookup.title.empty") : t("lookup.title.couldNot")} query={query}>
      <p>{t.has(reasonKey) ? t(reasonKey) : t("query.not-an-address")}</p>
      {query && parsed.reason !== "empty" ? <p className="muted"><Rich t={t} k="lookup.youSearched" values={{ query: <span className="mono break">{query}</span> }} /></p> : null}
    </Message>
  );
}
