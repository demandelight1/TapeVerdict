// The public address of this TapeVerdict deployment, used in copyable badge
// snippets. Set TAPEVERDICT_PUBLIC_URL (for example https://your-domain.example)
// in production. Without it, the address the visitor is using is shown,
// with a notice, because nothing else is known.
export function configuredPublicUrl(env = process.env) {
  const value = env.TAPEVERDICT_PUBLIC_URL;
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** Origin from the request headers (only for the visitor's own snippet preview). */
export function requestOrigin(headers) {
  const host = String(headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0].trim();
  if (!/^[a-z0-9.-]+(:[0-9]{1,5})?$/i.test(host) && !/^\[[0-9a-f:]+\](:[0-9]{1,5})?$/i.test(host)) return null;
  const proto = String(headers.get("x-forwarded-proto") ?? "http").split(",")[0].trim() === "https" ? "https" : "http";
  return `${proto}://${host}`;
}

/** The ready-to-paste HTML snippet. The address is canonical (digits and dots). */
export function badgeSnippet(base, address) {
  if (!/^[0-9]+(\.[0-9]+){1,2}\.tape$/.test(address)) throw new TypeError("canonical site address expected");
  return `<a href="${base}/site/${address}" target="_blank" rel="noopener"><img src="${base}/api/v1/badge/${address}.svg" alt="TapeVerdict result for ${address}" height="20"></a>`;
}
