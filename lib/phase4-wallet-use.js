// usesWallet classification (owner-approved definition, Phase 9 S4 correction).
//
// usesWallet: YES requires evidence that the APPLICATION actually accesses the
// user's wallet account or performs an authorised wallet action:
//   - account access: eth_accounts, eth_requestAccounts, wallet_requestPermissions,
//     signer/account discovery (getSigner, listAccounts, requestAddresses,
//     getAddresses);
//   - signing: eth_sign, personal_sign, eth_signTypedData*, eth_signTransaction,
//     signMessage / signTypedData / signTransaction / personalSign calls;
//   - transactions and approvals: eth_sendTransaction, wallet_sendCalls,
//     sendTransaction / writeContract calls, two-argument approve /
//     setApprovalForAll / increaseAllowance calls;
//   - other wallet-approved actions invoked by the application:
//     wallet_switchEthereumChain, wallet_addEthereumChain, wallet_watchAsset.
// NOT application wallet use on its own (reported as capability):
//   importing a wallet SDK or ethers, merely referencing window.ethereum,
//   read-only provider queries (eth_chainId, eth_call, balances, blocks, ...),
//   and a bundled SDK's own implementation.
//
// Callsite ownership is decided from bounded static context, never from a
// variable NAME alone:
//   - application: the call's receiver (or the helper it goes through) is
//     bound, in the same verified file, to something demonstrably connected
//     to the wallet: window/globalThis.ethereum, a BrowserProvider /
//     Web3Provider, getSigner(), a Contract built with such a runner, a
//     wallet client, or another binding already shown to be connected
//     (followed at most MAX_BINDING_DEPTH steps, within MAX_BINDING_SCAN);
//   - capability (library internal): a `this` / `super` receiver, or a call
//     guarded by the SDK's own capability assertion
//     (`{ operation: "sendTransaction" }`, `UNSUPPORTED_OPERATION`), the
//     observed ethers shape;
//   - unresolved: a potentially wallet-authorised call whose ownership cannot
//     be established either way. It never establishes YES, and it prevents
//     a NO (the fact becomes UNKNOWN).
//
// This module is NOT one of the nine danger checks and changes none of them:
// R2 keeps using analyzeScrambledCode().walletUse unchanged, and Y2 keeps its
// capability-level semantics. Static only: nothing is executed.
import { analyzeScrambledCode } from "./phase4-y5.js";

export const ACCOUNT_AND_ACTION_METHODS = Object.freeze(new Set([
  "eth_requestAccounts", "eth_accounts", "wallet_requestPermissions",
  "eth_sign", "personal_sign", "eth_signTypedData", "eth_signTypedData_v3", "eth_signTypedData_v4", "eth_signTransaction",
  "eth_sendTransaction", "wallet_sendCalls",
  "wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_watchAsset",
]));
const MAX_BINDING_DEPTH = 3;
const MAX_BINDING_SCAN = 4 * 1024 * 1024; // characters of one script region searched for bindings
const BINDING_TEXT = 400; // characters of an initializer or helper body examined
const LIBRARY_INTERNAL_RPC = /\b(?:this|super)\s*(?:\.\s*[\w$#]+\s*)*\.\s*(?:send|sendAsync|request|_send|perform|_perform)\s*\(\s*(?:\{[^{}]{0,120}?\bmethod\s*:\s*)?$/;
const THIS_RECEIVER = /\b(?:this|super)\s*\.\s*$/;
// The SDK's own capability assertion right before the call (observed in
// bundled ethers: `A(xo(a),"contract runner does not support sending
// transactions","UNSUPPORTED_OPERATION",{operation:"sendTransaction"})`).
const LIBRARY_ASSERTION = /UNSUPPORTED_OPERATION|\boperation\s*:\s*["'`](?:sendTransaction|signTransaction|signMessage|signTypedData|getAddress|estimateGas|call)["'`]/;
// Member calls that are themselves account access or authorised actions.
const ACTION_CALLS = /(?<![\w$])((?:[\w$]+\s*\??\.\s*)+)(sendTransaction|writeContract|getSigner|listAccounts|requestAddresses|getAddresses|approve|setApprovalForAll|increaseAllowance|signMessage|signTypedData|_signTypedData|signTransaction|personalSign)\s*\(([^()]{0,200})\)?/g;
const TWO_ARGUMENT_CALLS = new Set(["approve", "setApprovalForAll", "increaseAllowance"]);
const ACTION_KIND = Object.freeze({
  sendTransaction: "transaction submission", writeContract: "transaction submission",
  getSigner: "wallet account access", listAccounts: "wallet account access", requestAddresses: "wallet account access", getAddresses: "wallet account access",
  approve: "token approval", setApprovalForAll: "token approval", increaseAllowance: "token approval",
  signMessage: "signing call", signTypedData: "signing call", _signTypedData: "signing call", signTransaction: "signing call", personalSign: "signing call",
});
// A call whose first argument is a quoted wallet method name: callee, quote, method.
const WRAPPER_CALL = /(?<![\w$.])((?:[\w$]+\s*\??\.\s*)*[\w$]+)\s*\(\s*(["'`])([a-z]+_[A-Za-z0-9_]+)\2/g;
// Initializer evidence that a value is connected to the user's wallet.
// Structural evidence only (provider object, wallet-backed classes and
// factories); variable names are never evidence.
const WALLET_CONNECTED = /\bethereum\b|\bBrowserProvider\b|\bWeb3Provider\b|\bJsonRpcSigner\b|\bgetSigner\s*\(|\bcreateWalletClient\s*\(|\bWalletConnectProvider\b|\bCoinbaseWalletSDK\b/;
const CONTRACT_CTOR = /\bnew\s+(?:[\w$]+\s*\.\s*)*Contract\s*\(([^()]{0,300})\)/;
const CODE_EXTENSION = /\.(?:m?js|cjs)$/i;
const MARKUP_EXTENSION = /\.(?:html?|svg)$/i;

function rpcKind(method) {
  if (["eth_requestAccounts", "eth_accounts", "wallet_requestPermissions"].includes(method)) return "wallet account access";
  if (method === "eth_sendTransaction" || method === "wallet_sendCalls") return "transaction submission";
  if (method.startsWith("wallet_")) return "wallet action";
  return "signing request";
}

// Comments and string contents blanked (offsets kept), so prose or strings
// never look like calls or bindings.
function codeOnly(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, (match) => match.replace(/[^\n]/g, " "));
}

function scriptRegions(filePath, content) {
  if (CODE_EXTENSION.test(filePath)) return [{ start: 0, text: content }];
  if (!MARKUP_EXTENSION.test(filePath)) return [];
  const regions = [];
  for (const match of content.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\bsrc\s*=/.test(match[1]) || /\btype\s*=\s*["']?(?:application\/(?:ld\+)?json|importmap|text\/template)/i.test(match[1])) continue;
    regions.push({ start: match.index + match[0].indexOf(">") + 1, text: match[2] });
  }
  return regions;
}

function lineColumn(content, offset) {
  const before = content.slice(0, offset);
  const line = before.split("\n").length;
  return { line, column: offset - before.lastIndexOf("\n") };
}

const escapeName = (name) => name.replace(/[$]/g, "\\$");

/**
 * Bounded binding resolution inside one script region (raw text, so string
 * arguments such as ethers' "eth_requestAccounts" stay visible; the binding
 * site itself must be in code). Returns the initializer / helper-body text of
 * the nearest binding of `name` before `before` (else the first one after),
 * or null.
 */
function bindingOf(region, name, before) {
  if (!/^[A-Za-z_$][\w$]*$/.test(name) || ["this", "super", "window", "globalThis", "self"].includes(name)) return null;
  const scan = region.raw.length > MAX_BINDING_SCAN ? region.raw.slice(0, MAX_BINDING_SCAN) : region.raw;
  const id = escapeName(name);
  // Groups: 1 a value binding (x = ...); otherwise a function: declaration,
  // arrow function or object-literal method shorthand (name(args) { ... }).
  const pattern = new RegExp(`((?:\\b(?:const|let|var)\\s+|[,;{(]\\s*|^\\s*)${id}\\s*=(?![=>])(?!\\s*(?:async\\s*)?(?:\\([^)]{0,120}\\)|[\\w$]+)\\s*=>))|\\bfunction\\s*\\*?\\s*${id}\\s*\\(|(?:\\b(?:const|let|var)\\s+|[,;{(]\\s*)${id}\\s*=\\s*(?:async\\s*)?(?:\\([^)]{0,120}\\)|[\\w$]+)\\s*=>|(?:^|[,{;}\\s])(?:async\\s+)?${id}\\s*\\([^()]{0,120}\\)\\s*\\{`, "gm");
  let best = null;
  let first = null;
  for (const match of scan.matchAll(pattern)) {
    if (region.code.slice(match.index, match.index + match[0].length).trim() !== match[0].trim()) continue; // inside a comment or string
    const raw = scan.slice(match.index + match[0].length, match.index + match[0].length + BINDING_TEXT);
    // A value binding is its first statement; a function is its bounded body.
    const found = { text: match[1] !== undefined ? raw.split(/;|\n/, 1)[0] : raw, isFunction: match[1] === undefined };
    first ??= found;
    if (match.index < before) best = found;
    else break;
  }
  return best ?? first;
}

/** Whether a value named `name` is demonstrably connected to the wallet (bounded, at most MAX_BINDING_DEPTH steps). */
function connected(region, name, before, depth = 0, seen = new Set()) {
  if (depth > MAX_BINDING_DEPTH || seen.has(name)) return false;
  seen.add(name);
  if (name === "ethereum") return true;
  const binding = bindingOf(region, name, before);
  if (binding === null) return false;
  const initializer = binding.text;
  if (WALLET_CONNECTED.test(initializer)) return true;
  if (binding.isFunction) {
    // A function returning the provider (or a connected value): follow its return.
    const returned = initializer.match(/\breturn\s+(?:await\s+)?([A-Za-z_$][\w$]*)/)?.[1]
      ?? initializer.match(/^[^{]*=>\s*(?:await\s+)?([A-Za-z_$][\w$]*)/)?.[1];
    return returned ? connected(region, returned, before, depth + 1, seen) : false;
  }
  const contract = initializer.match(CONTRACT_CTOR);
  if (contract) {
    const runner = contract[1].split(",").map((part) => part.trim()).at(-1) ?? "";
    if (WALLET_CONNECTED.test(runner)) return true;
    const runnerName = runner.match(/^[A-Za-z_$][\w$]*$/)?.[0];
    if (runnerName && connected(region, runnerName, before, depth + 1, seen)) return true;
  }
  // Follow simple derivations: x = y, x = await y.getSigner(), x = y(), x = y.connect(...).
  const head = initializer.match(/^\s*(?:await\s+)?(?:new\s+)?([A-Za-z_$][\w$]*)/)?.[1];
  return head ? connected(region, head, before, depth + 1, seen) : false;
}

/** Whether a helper named `name` routes its method argument through the wallet provider. */
function helperRoutesToWallet(region, name, before) {
  const binding = bindingOf(region, name, before);
  const body = binding?.text ?? null;
  if (body === null || !/\.\s*(?:request|send|sendAsync)\s*\(/.test(body)) return false;
  if (/\bethereum\b/.test(body)) return true;
  for (const match of body.matchAll(/([A-Za-z_$][\w$]*)\s*(?:\(\s*\))?\s*\??\.\s*(?:request|send|sendAsync)\s*\(/g)) {
    if (connected(region, match[1], before)) return true;
  }
  return false;
}

/**
 * Splits wallet evidence of one verified text into:
 *   application - attributable application wallet use (establishes YES);
 *   capability  - SDK presence, provider references, read-only queries and
 *                 library internals (never establishes YES);
 *   unresolved  - potentially wallet-authorised calls whose ownership could
 *                 not be established (never YES; prevents NO).
 */
export function classifyWalletUse({ filePath, content, walletUse = null }) {
  const source = String(content ?? "");
  const uses = walletUse ?? analyzeScrambledCode({ filePath, content: source }).walletUse;
  const application = [];
  const capability = [];
  const unresolved = [];
  const regions = scriptRegions(filePath, source).map((region) => ({ ...region, raw: region.text, code: codeOnly(region.text) }));
  const regionAt = (offset) => regions.find((region) => offset >= region.start && offset < region.start + region.raw.length) ?? null;
  const memberCalls = new Set(); // offsets of method names already decided below
  for (const use of uses) {
    const before = source.slice(Math.max(0, use.offset - 200), use.offset);
    if (use.kind === "wallet RPC method" && ACCOUNT_AND_ACTION_METHODS.has(use.detail)) {
      // A real provider request({ method }) / send(method, params) call with an
      // account or action method: the existing classifier already requires
      // that call shape, so the request itself is the evidence. Library
      // internals (on `this` / `super`) are capability.
      if (LIBRARY_INTERNAL_RPC.test(before)) capability.push(use);
      else application.push({ ...use, kind: rpcKind(use.detail), ownership: "application" });
    } else if (use.kind === "signing call") {
      // Decided by ownership below, with the other member calls.
      memberCalls.add(use.offset);
    } else {
      capability.push(use);
    }
  }
  for (const region of regions) {
    for (const match of region.code.matchAll(ACTION_CALLS)) {
      const receiver = match[1].replace(/\s+/g, "");
      const method = match[2];
      const offset = region.start + match.index + match[1].length;
      const local = match.index;
      const item = { offset, kind: ACTION_KIND[method], detail: `${receiver}${method}()`.slice(0, 60), ...lineColumn(source, offset) };
      memberCalls.delete(offset);
      if (TWO_ARGUMENT_CALLS.has(method) && !/^[^,]+,[^,]/.test(match[3] ?? "")) continue; // not a token approval shape
      if (/^(?:this|super)\??\./.test(receiver)) {
        capability.push({ ...item, ownership: "library-internal" });
        continue;
      }
      const context = region.raw.slice(Math.max(0, local - 300), local);
      if (LIBRARY_ASSERTION.test(context)) {
        capability.push({ ...item, ownership: "library-internal" });
        continue;
      }
      const parts = receiver.replace(/\??\.$/, "").split(/\??\./);
      const rootName = parts[0];
      const lastName = parts.at(-1);
      const isConnected = parts.includes("ethereum")
        || connected(region, lastName, local)
        || (rootName !== lastName && connected(region, rootName, local));
      if (isConnected) application.push({ ...item, ownership: "application" });
      else unresolved.push({ ...item, ownership: "unresolved" });
    }
  }
  // Signing calls the existing classifier saw but no member-call match
  // covered (unusual shapes) cannot be attributed: unresolved, not YES.
  for (const offset of memberCalls) {
    const use = uses.find((entry) => entry.offset === offset);
    const before = source.slice(Math.max(0, offset - 200), offset);
    if (THIS_RECEIVER.test(before)) capability.push(use);
    else unresolved.push({ ...use, ownership: "unresolved" });
  }
  // Helper calls: a wallet method passed to the application's own helper,
  // counted only when that helper demonstrably routes it through the wallet
  // provider; otherwise unresolved (a provider reference must be present).
  const providerHere = uses.some((use) => use.kind === "window.ethereum");
  const seen = new Set(application.map((use) => use.offset));
  for (const region of regions) {
    for (const match of region.raw.matchAll(WRAPPER_CALL)) {
      if (region.code.slice(match.index, match.index + match[1].length).trim() !== match[1].trim()) continue; // inside a comment or string
      const callee = match[1].replace(/\s+/g, "");
      const method = match[3];
      if (!ACCOUNT_AND_ACTION_METHODS.has(method)) continue;
      const onThis = /^(?:this|super)\??\./.test(callee);
      const offset = region.start + match.index + match[0].lastIndexOf(match[2]);
      if (seen.has(offset)) continue;
      seen.add(offset);
      const helper = callee.split(/\??\./).at(-1);
      const item = { offset, kind: rpcKind(method), detail: method, via: `${callee}()`.slice(0, 40), ...lineColumn(source, offset) };
      if (["request", "send", "sendAsync"].includes(helper)) continue; // a direct provider call: already decided above
      if (helperRoutesToWallet(region, helper, match.index)) application.push({ ...item, ownership: "application" });
      else if (onThis) capability.push({ ...item, ownership: "library-internal" }); // e.g. a bundled SDK's this.send("eth_accounts")
      else if (providerHere) unresolved.push({ ...item, ownership: "unresolved" });
    }
  }
  application.sort((left, right) => left.offset - right.offset);
  unresolved.sort((left, right) => left.offset - right.offset);
  return { application, capability, unresolved };
}
