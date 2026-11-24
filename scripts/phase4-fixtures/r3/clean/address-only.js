// Synthetic R3 clean fixture: a wallet address and regex with no clipboard use.
export const TREASURY = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
export const WALLET_PATTERN = /0x[a-fA-F0-9]{40}/g;
export function shortAddress(address) {
  return address.replace(WALLET_PATTERN, (match) => match.slice(0, 6) + "…" + match.slice(-4));
}
