// Synthetic R2 clean fixture: ordinary wallet code with no obfuscation.
// eval(atob("...")) and _0x1a2b are mentioned in this comment only.
const a = 1, b = 2, i = a + b;
const methods = ["eth_requestAccounts", "eth_sendTransaction"];
const docs = 'Call window.ethereum.request({ method: "eth_requestAccounts" })';
const sum = eval("2 + 2");
export async function connect() {
  return window.ethereum.request({ method: "eth_requestAccounts" });
}
export { a, b, i, methods, docs, sum };
