import { getT } from "../../lib/web/lang.js";
import { MISTAKE_LIMITS } from "../../lib/web/mistakes.js";
import { cleanText } from "../../lib/web/present.js";
import { MistakeForm } from "../_components/mistake-form.js";

export async function generateMetadata() {
  const t = await getT();
  return { title: t("mistake.meta") };
}

const ERROR_CODES = ["site_required", "site_invalid", "site_unknown", "message_short", "message_long", "contact_long", "too_large", "bad_request", "rate_limited", "unavailable"];

export default async function ReportMistake({ searchParams }) {
  const t = await getT();
  const params = (await searchParams) ?? {};
  const one = (value) => (Array.isArray(value) ? value[0] : value);
  const sent = one(params.sent) === "1";
  const error = ERROR_CODES.includes(one(params.error)) ? one(params.error) : null;
  const site = cleanText(one(params.site) ?? "", MISTAKE_LIMITS.siteMax);
  const vars = { min: MISTAKE_LIMITS.messageMin, max: MISTAKE_LIMITS.messageMax, minutes: 60 };
  const text = {
    site: t("mistake.site"),
    placeholder: t("search.placeholder"),
    message: t("mistake.message"),
    messageHint: t("mistake.messageHint", { min: MISTAKE_LIMITS.messageMin, max: MISTAKE_LIMITS.messageMax }),
    contact: t("mistake.contact"),
    contactHint: t("mistake.contactHint", { max: MISTAKE_LIMITS.contactMax }),
    submit: t("mistake.submit"),
    sending: t("mistake.sending"),
    errorTitle: t("mistake.error.title"),
    sentTitle: t("mistake.sent.title"),
    sentText: t("mistake.sent.text"),
    another: t("mistake.another"),
    errors: Object.fromEntries(ERROR_CODES.map((code) => [code, t(`mistake.error.${code}`, code === "contact_long" ? { max: MISTAKE_LIMITS.contactMax } : vars)])),
  };
  return (
    <section className="lookup" aria-labelledby="mistake-title">
      <h1 id="mistake-title" className="page-title">{t("mistake.title")}</h1>
      <p className="intro">{t("mistake.intro")}</p>
      <p className="notice">{t("mistake.privacy")}</p>
      {sent ? (
        <div className="notice notice-ok" role="status" data-state="sent">
          <p><strong>{text.sentTitle}</strong></p>
          <p>{text.sentText}</p>
          <p><a href="/report-mistake">{text.another}</a></p>
        </div>
      ) : (
        <MistakeForm text={text} initialSite={site} initialError={error} limits={MISTAKE_LIMITS} />
      )}
    </section>
  );
}
