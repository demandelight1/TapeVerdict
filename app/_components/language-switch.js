"use client";

import { usePathname, useRouter } from "next/navigation";

const OPTIONS = [
  { lang: "en", label: "English", htmlLang: "en" },
  { lang: "zh", label: "中文", htmlLang: "zh-Hans" },
];

// Works without JavaScript (the link goes through /lang). With JavaScript the
// cookie is set here and the page re-renders in place, keeping its address.
export function LanguageSwitch({ lang, label }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  return (
    <nav className="lang-switch" aria-label={label}>
      {OPTIONS.map((option) => {
        const current = option.lang === lang;
        return (
          <a
            key={option.lang}
            href={`/lang?to=${option.lang}&next=${encodeURIComponent(pathname)}`}
            lang={option.htmlLang}
            hrefLang={option.htmlLang}
            aria-current={current ? "true" : undefined}
            className={current ? "is-current" : undefined}
            onClick={(event) => {
              event.preventDefault();
              if (current) return;
              document.cookie = `tv_lang=${option.lang}; Path=/; Max-Age=31536000; SameSite=Lax`;
              document.documentElement.lang = option.htmlLang;
              router.refresh();
            }}
          >
            {option.label}
          </a>
        );
      })}
    </nav>
  );
}
