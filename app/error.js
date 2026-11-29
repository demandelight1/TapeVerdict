"use client";

import { useEffect, useState } from "react";
import { MESSAGES } from "../lib/web/i18n.js";

// Shown when results cannot be read (for example the database is unreachable).
// No internal error details are displayed. The language follows the page.
export default function ErrorPage({ reset }) {
  const [lang, setLang] = useState("en");
  useEffect(() => {
    // The server sets <html lang>; it is Chinese only when the release gate is open.
    if (document.documentElement.lang === "zh-Hans") setLang("zh");
  }, []);
  const text = MESSAGES[lang];
  return (
    <section className="lookup" aria-labelledby="error-title">
      <h1 id="error-title" className="page-title">{text["error.title"]}</h1>
      <div className="notice notice-warn" role="alert">
        <p>{text["error.text"]}</p>
      </div>
      <p className="filter-actions">
        <button type="button" onClick={() => reset()}>{text["error.retry"]}</button>
        <a className="button-ghost" href="/">{text["error.home"]}</a>
      </p>
    </section>
  );
}
