import { getT } from "../../../lib/web/lang.js";

export default async function Loading() {
  const t = await getT();
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="spinner" aria-hidden="true" />
      <span>{t("loading")}</span>
    </div>
  );
}
