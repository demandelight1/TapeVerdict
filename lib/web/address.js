// Turns whatever a visitor pastes into a TapeOut site address. Pure: no
// network and no database. Name parsing is TapeKit's own (kernel/src/name.js),
// so every form TapeKit accepts is accepted here, plus the gateway host form
// established in Phase 0 (for example 1-2-387.tapekit.org).
import { formatHostLabel, formatName, InputError, parseHostLabel, parseInput } from "../../TapeKit/kernel/src/name.js";
import { networkByArea } from "../../TapeKit/kernel/src/config.js";

export const CHAIN_NAMES = Object.freeze({ 56: "BNB Smart Chain", 196: "X Layer", 8453: "Base" });
export const GATEWAY_DOMAIN = "tapekit.org";
const MAX_QUERY_LENGTH = 300;

export function chainName(chain) {
  return CHAIN_NAMES[chain] ?? `Chain ${chain}`;
}

// <label>.<domain> with an optional scheme, port and path; or the bare label.
const GATEWAY = /^(?:https?:\/\/)?([0-9]+(?:-[0-9]+){1,2})(?:\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)\.?)?(?::[0-9]{1,5})?(?:[/?#].*)?$/i;

function fromName(parsed, form) {
  const area = parsed.area ?? null;
  const network = networkByArea(area);
  if (!network) return { ok: false, reason: "unknown-network", form };
  return {
    ok: true,
    kind: "name",
    form,
    chain: network.chainId,
    address: formatName(parsed.tokenId, parsed.cpu, "tape", area),
  };
}

/**
 * @returns {{ok: true, kind: "name", form: string, chain: number, address: string}
 *         | {ok: true, kind: "container", form: "container", container: string}
 *         | {ok: false, reason: string, form?: string}}
 */
export function parseSiteQuery(raw) {
  const text = String(raw ?? "").normalize("NFKC").trim();
  if (!text) return { ok: false, reason: "empty" };
  if (text.length > MAX_QUERY_LENGTH) return { ok: false, reason: "too-long" };

  const gateway = text.match(GATEWAY);
  if (gateway) {
    const parsed = parseHostLabel(gateway[1]);
    if (!parsed) return { ok: false, reason: "invalid-number", form: "gateway" };
    return fromName(parsed, gateway[2] || /^https?:/i.test(text) ? "gateway" : "gateway label");
  }

  let parsed;
  try {
    parsed = parseInput(text);
  } catch (error) {
    if (error instanceof InputError) {
      return { ok: false, reason: /^0x/i.test(text) || /^[#0-9]/.test(text) || /^(web\+)?tape:/i.test(text) ? "invalid-address" : "not-an-address" };
    }
    throw error;
  }
  if (parsed.kind === "container") return { ok: true, kind: "container", form: "container", container: parsed.container };
  // 0x<processor contract>#<id>: turning a processor contract into its number
  // needs a live chain read, which the website never makes.
  if (parsed.kind === "circuit") return { ok: false, reason: "processor-contract", form: "processor contract" };
  return fromName(parsed, /^(web\+)?tape:\/\//i.test(text) ? "tape link" : text.includes("@") ? "label" : /\.tape\.?(\/|$)/i.test(text) ? "name" : "short name");
}

/** Links for opening a site. The gateway link is what an ordinary browser can open. */
export function siteLinks(address) {
  const parsed = parseSiteQuery(address);
  if (!parsed.ok || parsed.kind !== "name") return null;
  const n = parseInput(parsed.address);
  const label = formatHostLabel(n.tokenId, n.cpu, n.area);
  return {
    gateway: `https://${label}.${GATEWAY_DOMAIN}/`,
    gatewayHost: `${label}.${GATEWAY_DOMAIN}`,
    tape: `tape://${parsed.address}/`,
  };
}

export const QUERY_MESSAGES = Object.freeze({
  empty: "Type or paste a TapeOut site address.",
  "too-long": "That is too long to be a TapeOut site address.",
  "invalid-number": "That looks like a gateway address, but its numbers are not valid.",
  "invalid-address": "That looks like a TapeOut address, but it is not valid.",
  "not-an-address": "That is not a TapeOut site address, and no site name matches it.",
  "unknown-network": "That address is for a network TapeVerdict does not know.",
  "processor-contract": "Addresses written as a processor contract with #ID cannot be looked up here. Use the site name instead, for example 1.2.344.tape.",
});
