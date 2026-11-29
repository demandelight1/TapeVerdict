import Link from "next/link";
import { getT } from "../lib/web/lang.js";
import { SearchForm } from "./_components/ui.js";

export default async function NotFound() {
  const t = await getT();
  return (
    <section className="lookup" aria-labelledby="nf-title">
      <h1 id="nf-title" className="page-title">{t("notFound.title")}</h1>
      <div className="notice" role="status"><p>{t("notFound.text")}</p></div>
      <SearchForm t={t} />
      <p className="back-link"><Link href="/sites">{t("lookup.browse")}</Link></p>
    </section>
  );
}
