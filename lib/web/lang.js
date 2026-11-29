// The visitor's language, from the tv_lang cookie. Server-side only.
// While the Chinese release gate is closed (see zhEnabled), always English.
//
// cookies() is always read first, even when the gate is closed: it makes every
// page render per request, so the gate is decided by the running server's
// environment and never baked into a page prerendered at build time.
import "server-only";
import { cookies } from "next/headers";
import { DEFAULT_LANG, LANG_COOKIE, normalizeLang, translator, zhEnabled } from "./i18n.js";

export async function getLang() {
  const store = await cookies();
  if (!zhEnabled()) return DEFAULT_LANG;
  return normalizeLang(store.get(LANG_COOKIE)?.value);
}

export async function getT() {
  return translator(await getLang());
}
