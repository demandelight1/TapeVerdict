// Language switch without JavaScript: /lang?to=zh&next=/sites stores the
// choice in a cookie and returns to the same page. Only same-site paths are
// accepted as `next`. While the Chinese release gate is closed, any request
// is answered with English (the cookie is set to en).
import { DEFAULT_LANG, LANG_COOKIE, normalizeLang, safeNextPath, zhEnabled } from "../../lib/web/i18n.js";

export function GET(request) {
  const params = request.nextUrl.searchParams;
  const lang = zhEnabled() ? normalizeLang(params.get("to")) : DEFAULT_LANG;
  const next = safeNextPath(params.get("next"));
  return new Response(null, {
    status: 303,
    headers: {
      Location: next,
      "Set-Cookie": `${LANG_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
}
