import "./globals.css";
import { HTML_LANG, zhEnabled } from "../lib/web/i18n.js";
import { getT } from "../lib/web/lang.js";
import { SiteFooter, SiteHeader } from "./_components/ui.js";

export async function generateMetadata() {
  const t = await getT();
  return { title: { default: t("meta.title"), template: "%s · TapeVerdict" }, description: t("meta.description") };
}

export const viewport = { width: "device-width", initialScale: 1, themeColor: "#090c0c" };

export default async function RootLayout({ children }) {
  const t = await getT();
  return (
    <html lang={HTML_LANG[t.lang]}>
      <body>
        <a className="skip-link" href="#main">{t("nav.skip")}</a>
        <div className="page-shell">
          <SiteHeader t={t} showLanguages={zhEnabled()} />
          <main id="main" className="page-main">{children}</main>
          <SiteFooter t={t} />
        </div>
      </body>
    </html>
  );
}
