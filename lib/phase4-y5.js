import { DANGER_CHECKS } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";
import {
  expressionEnd,
  isExecutableScript,
  isPunctuator,
  lineLocator,
  pairBrackets,
  parseTag,
  splitTopLevel,
  tokenize,
  unwrapRange,
} from "./phase4-y2.js";

// Y5 — Scrambled code with no wallet use.
//
// Static inspection only. The shared analysis (analyzeScrambledCode) finds
// documented obfuscation clues and, separately, clear wallet use in the same
// file. Y5 raises a YELLOW sign only when the confidence rule is met and the
// file shows no wallet use; when both are present the analysis is preserved
// for the future R2 check and Y5 stays silent. Nothing is executed, decoded
// or evaluated, and no payload is ever stored as evidence.

const Y5_CHECK = DANGER_CHECKS.find((check) => check.id === "Y5");

export const Y5_THRESHOLDS = Object.freeze({
  // Strong B: literal character codes in one String.fromCharCode call.
  fromCharCodeArguments: 20,
  // Strong B: String.fromCharCode calls chained with "+".
  fromCharCodeChain: 8,
  // Obfuscator signature: distinct _0x… identifiers in the file.
  obfuscatorNames: 5,
  // Obfuscator signature: \xNN / \uNNNN escapes that hide printable ASCII.
  escapedAsciiCharacters: 40,
  // Strong A: base64 characters in a literal reaching a dynamic-execution sink.
  executedEncodedLength: 40,
  // Strong A: escape sequences in a literal reaching a dynamic-execution sink.
  executedEscapeCount: 10,
  // Strong A: string fragments concatenated into executed code.
  assembledFragments: 4,
  // Supporting: encoded literal passed straight to a decoder.
  decodedLiteralLength: 100,
  // Supporting: standalone encoded text block.
  longEncodedBlock: 500,
});

const MAX_EVIDENCE_LENGTH = 300;
const MAX_FINDINGS_PER_FILE = 20;
const MAX_SINKS = 2000;
const MAX_SCAN_TOKENS = 4000;
const MAX_BINDING_DEPTH = 2;
// Shared per-block budget of token visits for sink-argument scans. When it
// runs out, remaining arguments are treated as not concealed, so exhaustion
// can only suppress a finding, never invent one.
const CONCEALMENT_SCAN_BUDGET = 400_000;
const JAVASCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs"]);
const MARKUP_EXTENSIONS = new Set(["html", "htm", "svg"]);
const RAW_TEXT_ELEMENTS = new Set(["style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"]);
const OBFUSCATOR_NAME = /^_0x[\da-f]{3,8}$/i;
const EVAL_NAMES = new Set(["eval", "window.eval", "globalThis.eval", "self.eval", "top.eval", "parent.eval", "frames.eval"]);
const FUNCTION_NAMES = new Set(["Function", "window.Function", "globalThis.Function", "self.Function"]);
const TIMER_NAMES = new Set(["setTimeout", "setInterval", "window.setTimeout", "window.setInterval", "globalThis.setTimeout", "globalThis.setInterval"]);
const DECODER_NAMES = new Set([
  "atob", "window.atob", "globalThis.atob", "self.atob", "decodeURIComponent", "decodeURI", "unescape",
  "window.unescape", "String.fromCharCode", "String.fromCodePoint",
]);
const BASE64_ALPHABET_RUN = /ABCDEFGHIJ|abcdefghij|0123456789/;
const WALLET_RPC_METHODS = new Set([
  "eth_requestAccounts", "eth_accounts", "eth_sendTransaction", "eth_sign", "personal_sign",
  "eth_signTypedData", "eth_signTypedData_v3", "eth_signTypedData_v4", "eth_signTransaction",
  "wallet_requestPermissions", "wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_watchAsset",
]);
const SIGNING_METHODS = new Set(["signMessage", "signTransaction", "signTypedData", "_signTypedData", "personalSign"]);
const ETHEREUM_PROVIDER_MEMBERS = new Set([
  "request", "enable", "send", "sendAsync", "on", "removeListener", "isMetaMask", "selectedAddress",
  "providers", "chainId", "isConnected", "networkVersion",
]);
const GLOBAL_RECEIVERS = new Set(["window", "globalThis", "self", "top", "parent"]);
const WALLET_LIBRARY = /^(?:ethers(?:\/.*)?|web3(?:\/.*)?|viem(?:\/.*)?|wagmi(?:\/.*)?|web3modal|@wagmi\/.+|@web3modal\/.+|@walletconnect\/.+|@reown\/.+|@rainbow-me\/rainbowkit|@metamask\/.+|@solana\/web3\.js|@solana\/wallet-adapter.*|@coinbase\/wallet-sdk|@web3-react\/.+|@thirdweb-dev\/.+|thirdweb(?:\/.*)?)$/;
const WALLET_LIBRARY_SCRIPT = /(?:^|[/._-])(?:ethers|web3|viem|wagmi|walletconnect|web3modal|metamask)(?:[/._@-]|$)/i;
const ETHERS_MEMBERS = new Set(["BrowserProvider", "providers", "Wallet", "Contract", "JsonRpcSigner", "Web3Provider", "Signer"]);
const WALLET_CONSTRUCTORS = new Set(["Web3", "Web3Modal", "WalletConnectProvider", "CoinbaseWalletSDK"]);
const WALLET_FACTORIES = new Set(["createWalletClient", "createWeb3Modal", "getDefaultWallets", "connectorsForWallets"]);

// ---------------------------------------------------------------- helpers

function bounded(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function rawString(source, token) {
  const end = token.end - 1 > token.start && source[token.end - 1] === source[token.start] ? token.end - 1 : token.end;
  return source.slice(token.start + 1, end);
}

// Escape sequences in a raw literal, counted only when they make up at least
// half of it: obfuscated strings are almost entirely escapes, while ordinary
// code (e.g. a webpack eval module with a few %20 or \u escapes) is not.
function countEscapes(raw) {
  const escapes = raw.match(/\\x[\da-f]{2}|\\u[\da-f]{4}|\\u\{[\da-f]{1,6}\}|%[\da-f]{2}/gi) ?? [];
  const escapedLength = escapes.reduce((total, escape) => total + escape.length, 0);
  return raw.length && escapedLength * 2 >= raw.length ? escapes.length : 0;
}

// Escapes that spell out printable ASCII. Honest code escapes non-ASCII text,
// control characters or quotes; obfuscators escape ordinary letters.
function countEscapedAscii(raw) {
  let count = 0;
  for (const match of raw.matchAll(/\\x([\da-f]{2})|\\u([\da-f]{4})/gi)) {
    const code = Number.parseInt(match[1] ?? match[2], 16);
    if (code >= 0x21 && code <= 0x7e && code !== 0x22 && code !== 0x27 && code !== 0x5c) count += 1;
  }
  return count;
}

// Encoded text in a literal: a base64 run (not a data: URI, not a 0x hex
// blob, not the base64 alphabet a decoder itself contains) or escape density.
function encodedLiteral(source, token) {
  if (token?.type !== "string") return null;
  const value = token.value;
  const escapes = countEscapes(rawString(source, token));
  if (escapes >= Y5_THRESHOLDS.executedEscapeCount) return { kind: "escaped", length: escapes };
  if (/^data:/i.test(value) || /^0x[\da-f]*$/i.test(value) || BASE64_ALPHABET_RUN.test(value)) return null;
  const compact = value.replace(/\s+/g, "");
  if (compact.length >= Y5_THRESHOLDS.executedEncodedLength && /^[A-Za-z\d+/_-]+={0,2}$/.test(compact) &&
    /[A-Za-z]/.test(compact) && /\d/.test(compact)) {
    return { kind: "base64", length: compact.length };
  }
  return null;
}

// Dotted callee name before a "(" token: "eval", "window.atob",
// "String.fromCharCode"; the indirect form (0, eval)(...) yields "eval".
function calleeName(context, open) {
  const { tokens, match } = context;
  let index = open - 1;
  if (isPunctuator(tokens[index], ")") && match[index] >= 0) {
    const group = match[index];
    if (tokens[group + 1]?.type === "number" && isPunctuator(tokens[group + 2], ",") && tokens[index - 1]?.type === "identifier") {
      index -= 1;
    } else return null;
  }
  const parts = [];
  while (index >= 0 && parts.length < 6) {
    const token = tokens[index];
    if (token.type === "identifier") {
      parts.unshift(token.value);
      if (isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?.")) {
        index -= 2;
        continue;
      }
    } else if (isPunctuator(token, "]") && match[index] === index - 2 && tokens[index - 1].type === "string") {
      parts.unshift(tokens[index - 1].value);
      index = index - 3;
      if (index >= 0 && (tokens[index].type === "identifier" || isPunctuator(tokens[index], "]"))) continue;
    }
    break;
  }
  return parts.length ? parts.join(".") : null;
}

// Index of the first token of the callee before "(" (e.g. "String" in
// String.fromCharCode(, "window" in window.eval().
function calleeStart(context, open) {
  const { tokens, match } = context;
  let index = open - 1;
  if (isPunctuator(tokens[index], ")") && match[index] >= 0) return match[index];
  for (let steps = 0; index > 0 && steps < 8; steps += 1) {
    if ((isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?.")) &&
      (tokens[index - 2]?.type === "identifier" || isPunctuator(tokens[index - 2], "]"))) {
      index = isPunctuator(tokens[index - 2], "]") && match[index - 2] >= 0 ? match[index - 2] - 1 : index - 2;
    } else if (isPunctuator(tokens[index], "]") && match[index] >= 0) {
      index = match[index] - 1;
    } else break;
  }
  return Math.max(0, index);
}

function decoderAt(context, open) {
  const { tokens } = context;
  const fullName = calleeName(context, open);
  if (!fullName) return null;
  // decoder.apply(...) / decoder.call(...) decode just like decoder(...).
  const name = fullName.replace(/\.(?:apply|call)$/, "");
  if (DECODER_NAMES.has(name)) return name;
  if (OBFUSCATOR_NAME.test(name)) return `${name}() decoder`;
  if (name === "Buffer.from" || name.endsWith(".Buffer.from")) {
    const args = splitTopLevel(context, open + 1, context.match[open]);
    const encoding = args[1] && args[1][1] - args[1][0] === 1 ? tokens[args[1][0]] : null;
    if (encoding?.type === "string" && /^(?:base64|base64url|hex)$/i.test(encoding.value)) return `Buffer.from(…, "${encoding.value}")`;
  }
  if (/(?:^|\.)decode$/.test(name)) {
    for (let index = open - 1; index >= Math.max(0, open - 8); index -= 1) {
      if (tokens[index].value === "TextDecoder") return "TextDecoder.decode";
    }
  }
  return null;
}

function sinkAt(context, open) {
  const { tokens } = context;
  const name = calleeName(context, open);
  if (name && EVAL_NAMES.has(name)) return { kind: "eval", label: name === "eval" && isPunctuator(tokens[open - 1], ")") ? "indirect eval" : name };
  if (name && FUNCTION_NAMES.has(name)) return { kind: "function", label: tokens[calleeStart(context, open) - 1]?.value === "new" ? "new Function" : "Function" };
  if (name && /(?:^|\.)constructor\.constructor$/.test(name)) return { kind: "function", label: "constructor.constructor" };
  if (name && TIMER_NAMES.has(name)) return { kind: "timer", label: name };
  return null;
}

// Simple once-declared bindings: name -> initializer range.
function collectBindings(context) {
  const { tokens } = context;
  const declared = new Map();
  for (let index = 1; index + 2 < tokens.length; index += 1) {
    if (!["const", "let", "var"].includes(tokens[index - 1].value) || tokens[index].type !== "identifier" ||
      !isPunctuator(tokens[index + 1], "=")) continue;
    const list = declared.get(tokens[index].value) ?? [];
    list.push([index + 2, expressionEnd(context, index + 2)]);
    declared.set(tokens[index].value, list);
  }
  const bindings = new Map();
  for (const [name, list] of declared) if (list.length === 1) bindings.set(name, list[0]);
  return bindings;
}

function splitOnPlus(context, start, end) {
  const { tokens, match } = context;
  const parts = [];
  let partStart = start;
  for (let index = start; index < end; index += 1) {
    const token = tokens[index];
    if (token.type !== "punctuator") continue;
    if ("([{".includes(token.value) && match[index] > index && match[index] < end) index = match[index];
    else if (token.value === "+") {
      parts.push([partStart, index]);
      partStart = index + 1;
    }
  }
  parts.push([partStart, end]);
  return parts;
}

// Whether an expression range is concealed code: decoded, encoded,
// assembled from fragments, or bound (once) to such an expression.
function concealment(context, range, depth = 0) {
  const { tokens, match, source, bindings } = context;
  const [start, end] = unwrapRange(context, ...range);
  if (end <= start) return null;
  // A function or arrow-function argument is a callback, not a code string.
  if (["function", "async"].includes(tokens[start].value)) return null;
  for (let index = start; index < end; index += 1) {
    if (tokens[index].type === "punctuator" && "([{".includes(tokens[index].value) && match[index] > index && match[index] < end) {
      index = match[index];
    } else if (isPunctuator(tokens[index], "=>")) return null;
  }
  const stop = Math.min(end, start + MAX_SCAN_TOKENS);
  // A truncated argument scan or an exhausted budget may hide concealment.
  if (stop < end && context.state) context.state.limitReached = true;
  if (context.scanBudget < stop - start) {
    if (context.state) context.state.limitReached = true;
    return null;
  }
  context.scanBudget -= stop - start;
  for (let index = start; index < stop; index += 1) {
    const token = tokens[index];
    if (isPunctuator(token, "(") && match[index] > index) {
      const decoder = decoderAt(context, index);
      if (decoder) return { kind: "decoded", detail: `${decoder} output` };
    }
    if (token.type === "string") {
      const encoded = encodedLiteral(source, token);
      if (encoded) return { kind: "encoded", detail: encoded.kind === "base64" ? `${encoded.length}-character base64 literal` : `literal with ${encoded.length} escape sequences` };
    }
  }
  const parts = splitOnPlus(context, start, end);
  const literalParts = parts.filter(([partStart, partEnd]) => partEnd - partStart === 1 && tokens[partStart].type === "string").length;
  if (literalParts >= Y5_THRESHOLDS.assembledFragments) return { kind: "assembled", detail: `${literalParts} concatenated string fragments` };
  for (let index = start; index < stop; index += 1) {
    if (tokens[index].value === "join" && isPunctuator(tokens[index - 1], ".") && isPunctuator(tokens[index + 1], "(")) {
      if (tokens.slice(start, index).some((token) => token.value === "reverse")) return { kind: "assembled", detail: "reversed and re-joined string" };
      const receiverEnd = index - 2;
      if (isPunctuator(tokens[receiverEnd], "]") && match[receiverEnd] >= start) {
        const items = splitTopLevel(context, match[receiverEnd] + 1, receiverEnd);
        const strings = items.filter(([itemStart, itemEnd]) => itemEnd - itemStart === 1 && tokens[itemStart].type === "string").length;
        if (strings >= Y5_THRESHOLDS.assembledFragments) return { kind: "assembled", detail: `${strings} joined string fragments` };
      }
    }
  }
  if (depth < MAX_BINDING_DEPTH && end - start === 1 && tokens[start].type === "identifier" && bindings.has(tokens[start].value)) {
    const inner = concealment(context, bindings.get(tokens[start].value), depth + 1);
    if (inner) return { ...inner, detail: `${inner.detail} via ${bounded(tokens[start].value, 24)}` };
  }
  return null;
}

function numericLiteralCount(context, items) {
  const { tokens } = context;
  return items.filter(([start, end]) => {
    for (let index = start; index < end; index += 1) {
      const token = tokens[index];
      if (token.type !== "number" && !(token.type === "punctuator" && "+-*^|&()".includes(token.value))) return false;
    }
    return end > start && tokens.slice(start, end).some((token) => token.type === "number");
  }).length;
}

// ---------------------------------------------------------------- wallet use

const RPC_CALL_METHODS = new Set(["request", "send", "sendAsync"]);
const HTTP_CLIENT_RECEIVERS = /^(?:axios|https?|\$http|\$|jquery|got|ky|superagent|xhr)$/i;
const HTTP_CONFIG_KEYS = new Set(["url", "baseURL"]);

// The call at an opening "(" if it is a supported wallet-provider RPC call:
// receiver.request( / .send( / .sendAsync(, not on a known HTTP client.
function rpcCallAt(context, open) {
  const { tokens } = context;
  const method = tokens[open - 1];
  if (method?.type !== "identifier" || !RPC_CALL_METHODS.has(method.value)) return null;
  if (!isPunctuator(tokens[open - 2], ".") && !isPunctuator(tokens[open - 2], "?.")) return null;
  const receiver = tokens[open - 3];
  if (receiver?.type === "identifier" && HTTP_CLIENT_RECEIVERS.test(receiver.value)) return null;
  return method.value;
}

// Whether the wallet RPC method name at string token `index` is actually
// requested from a wallet provider:
//  - provider.request|send|sendAsync({ method: "eth_…", … }) — the object must
//    be the call's first argument and must not be an HTTP config (url/baseURL);
//  - provider.send|sendAsync("eth_…", params) — with a second argument.
// An unused object, a documentation/config object, an HTTP options object
// passed elsewhere, or a bare string does not count.
function rpcRequestAt(context, index) {
  const { tokens, match, parent } = context;
  const previous = tokens[index - 1];
  if (isPunctuator(previous, ":") && tokens[index - 2]?.value === "method" && !isPunctuator(tokens[index - 3], ".")) {
    const object = parent[index];
    if (object < 0 || !isPunctuator(tokens[object], "{") || match[object] < 0) return false;
    if (!isPunctuator(tokens[object - 1], "(") || !rpcCallAt(context, object - 1)) return false;
    const afterObject = tokens[match[object] + 1];
    if (!isPunctuator(afterObject, ",") && !isPunctuator(afterObject, ")")) return false;
    const keys = splitTopLevel(context, object + 1, match[object])
      .filter(([start, end]) => end - start >= 2 && isPunctuator(tokens[start + 1], ":"))
      .map(([start]) => tokens[start].value);
    return !keys.some((key) => HTTP_CONFIG_KEYS.has(key));
  }
  if (isPunctuator(previous, "(") && isPunctuator(tokens[index + 1], ",")) {
    const call = rpcCallAt(context, index - 1);
    return call === "send" || call === "sendAsync";
  }
  return false;
}

function walletUseIn(context, add) {
  const { tokens, match } = context;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const previous = tokens[index - 1];
    const next = tokens[index + 1];
    const member = isPunctuator(previous, ".") || isPunctuator(previous, "?.");
    if (token.type === "identifier" && token.value === "ethereum") {
      if (member && GLOBAL_RECEIVERS.has(tokens[index - 2]?.value)) add(token.start, "window.ethereum", `${tokens[index - 2].value}.ethereum`);
      else if (!member && (isPunctuator(next, ".") || isPunctuator(next, "?.")) && ETHEREUM_PROVIDER_MEMBERS.has(tokens[index + 2]?.value)) {
        add(token.start, "window.ethereum", `ethereum.${tokens[index + 2].value}`);
      }
    } else if (token.type === "string") {
      if (token.value === "ethereum" && isPunctuator(previous, "[") && isPunctuator(next, "]") && GLOBAL_RECEIVERS.has(tokens[index - 2]?.value)) {
        add(token.start, "window.ethereum", `${tokens[index - 2].value}["ethereum"]`);
      } else if (WALLET_RPC_METHODS.has(token.value) && rpcRequestAt(context, index)) {
        add(token.start, "wallet RPC method", token.value);
      } else if (WALLET_LIBRARY.test(token.value) && (
        ["from", "import"].includes(previous?.value) ||
        (isPunctuator(previous, "(") && ["require", "import"].includes(tokens[index - 2]?.value) && isPunctuator(next, ")"))
      )) {
        add(token.start, "wallet library", token.value);
      }
    } else if (token.type === "identifier" && member && SIGNING_METHODS.has(token.value) && isPunctuator(next, "(")) {
      add(token.start, "signing call", `.${token.value}()`);
    } else if (token.type === "identifier" && !member) {
      if (token.value === "ethers" && isPunctuator(next, ".") && ETHERS_MEMBERS.has(tokens[index + 2]?.value)) {
        add(token.start, "wallet library", `ethers.${tokens[index + 2].value}`);
      } else if (WALLET_CONSTRUCTORS.has(token.value) && previous?.value === "new" && isPunctuator(next, "(")) {
        add(token.start, "wallet library", `new ${token.value}()`);
      } else if (WALLET_FACTORIES.has(token.value) && isPunctuator(next, "(") && match[index + 1] > index + 1) {
        add(token.start, "wallet library", `${token.value}()`);
      }
    }
  }
}

// ---------------------------------------------------------------- analysis

function analyzeBlock(source, offset, state) {
  const tokens = tokenize(source);
  if (!tokens.length) return;
  const { match, parent } = pairBrackets(tokens);
  const context = { tokens, match, parent, source, scanBudget: CONCEALMENT_SCAN_BUDGET, state };
  context.bindings = collectBindings(context);
  const at = (local) => offset + local;
  let sinks = 0;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "identifier" && OBFUSCATOR_NAME.test(token.value) &&
      !isPunctuator(tokens[index - 1], ".") && !isPunctuator(tokens[index - 1], "?.")) {
      if (!state.obfuscatorNames.has(token.value)) state.obfuscatorNames.set(token.value, at(token.start));
    }
    if (token.type === "string") {
      const raw = rawString(source, token);
      const escaped = countEscapedAscii(raw);
      if (escaped) {
        state.escapedAscii += escaped;
        state.firstEscape ??= at(token.start);
      }
      const value = token.value.replace(/\s+/g, "");
      if (value.length >= Y5_THRESHOLDS.longEncodedBlock && !/^data:/i.test(token.value) && !/^0x[\da-f]*$/i.test(value) &&
        /^[A-Za-z\d+/_-]+={0,2}$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value)) {
        state.supporting.push({ family: "encoded-payload", offset: at(token.start), detail: `${value.length}-character encoded text block` });
      }
    }
    if (!isPunctuator(token, "(") || match[index] < 0) continue;
    const close = match[index];

    // Strong B: String.fromCharCode with many literal codes, or a long chain.
    const name = calleeName(context, index);
    if (name === "String.fromCharCode" || name === "String.fromCharCode.apply" || name === "String.fromCharCode.call") {
      let items = splitTopLevel(context, index + 1, close);
      if (name !== "String.fromCharCode") items = items.slice(1);
      if (items.length === 1) {
        const [itemStart, itemEnd] = unwrapRange(context, ...items[0]);
        const spread = isPunctuator(tokens[itemStart], "...") ? itemStart + 1 : itemStart;
        if (isPunctuator(tokens[spread], "[") && match[spread] === itemEnd - 1) items = splitTopLevel(context, spread + 1, itemEnd - 1);
      }
      const codes = numericLiteralCount(context, items);
      const callStart = tokens[calleeStart(context, index)];
      if (codes >= Y5_THRESHOLDS.fromCharCodeArguments) {
        state.strong.push({ family: "fromcharcode", offset: at(callStart.start), detail: `String.fromCharCode built from ${codes} literal character codes` });
      }
      // Count a chain once, from its first call: skip a call preceded by
      // "+" and the closing ")" of another String.fromCharCode call.
      const previousClose = index - 5;
      const midChain = isPunctuator(tokens[index - 4], "+") && isPunctuator(tokens[previousClose], ")") &&
        match[previousClose] >= 0 && tokens[match[previousClose] - 1]?.value === "fromCharCode";
      if (name === "String.fromCharCode" && !midChain) {
        let chain = 1;
        let cursor = close;
        while (isPunctuator(tokens[cursor + 1], "+") && tokens[cursor + 2]?.value === "String" && isPunctuator(tokens[cursor + 3], ".") &&
          tokens[cursor + 4]?.value === "fromCharCode" && isPunctuator(tokens[cursor + 5], "(") && match[cursor + 5] > cursor + 5) {
          chain += 1;
          cursor = match[cursor + 5];
        }
        if (chain >= Y5_THRESHOLDS.fromCharCodeChain) {
          state.strong.push({ family: "fromcharcode", offset: at(callStart.start), detail: `chain of ${chain} String.fromCharCode calls` });
        }
      }
    }

    // Supporting: an encoded literal handed straight to a decoder.
    const decoder = decoderAt(context, index);
    if (decoder) {
      const [first] = splitTopLevel(context, index + 1, close);
      if (first) {
        const [argStart, argEnd] = unwrapRange(context, ...first);
        const literal = argEnd - argStart === 1 ? tokens[argStart] : null;
        const encoded = literal ? encodedLiteral(source, literal) : null;
        if (encoded && encoded.length >= (encoded.kind === "base64" ? Y5_THRESHOLDS.decodedLiteralLength : Y5_THRESHOLDS.executedEscapeCount)) {
          state.supporting.push({ family: "encoded-payload", offset: at(literal.start), detail: `encoded literal decoded by ${decoder}` });
        }
      }
    }

    // Strong A / supporting: dynamic execution.
    const sink = sinkAt(context, index);
    if (!sink) continue;
    if (sinks >= MAX_SINKS) {
      state.limitReached = true;
      continue;
    }
    sinks += 1;
    const args = splitTopLevel(context, index + 1, close);
    if (!args.length) continue;
    const executed = sink.kind === "function" ? args : [args[0]];
    let found = null;
    for (const range of executed) {
      found = concealment(context, range);
      if (found) break;
    }
    const sinkToken = tokens[calleeStart(context, index)];
    if (found) {
      state.strong.push({ family: "concealed-execution", offset: at(sinkToken.start), detail: `${found.detail} passed to ${sink.label}` });
    } else if (sink.kind !== "timer") {
      const literalOnly = executed.every(([argStart, argEnd]) => {
        const [s, e] = unwrapRange(context, argStart, argEnd);
        return e - s === 1 && tokens[s].type === "string";
      });
      if (!literalOnly) state.supporting.push({ family: "dynamic-execution", offset: at(sinkToken.start), detail: `${sink.label} with a computed argument` });
    }
  }

  walletUseIn(context, (local, kind, detail) => state.walletUse.push({ offset: at(local), kind, detail: bounded(detail, 60) }));
}

// Walks markup as text: executable inline scripts are analysed; wallet
// library <script src> URLs count as wallet use in the same file.
function markupScripts(source, state) {
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("<", index);
    if (open < 0) break;
    if (source.startsWith("<!--", open)) {
      const close = source.indexOf("-->", open + 4);
      if (close < 0) break;
      index = close + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", open)) {
      const close = source.indexOf("]]>", open + 9);
      if (close < 0) break;
      index = close + 3;
      continue;
    }
    if (["/", "!", "?"].includes(source[open + 1])) {
      const close = source.indexOf(">", open + 2);
      if (close < 0) break;
      index = close + 1;
      continue;
    }
    const tag = parseTag(source, open);
    if (tag === undefined) {
      index = open + 1;
      continue;
    }
    if (tag === null) break;
    index = tag.end;
    if (tag.name === "script") {
      const src = tag.attributes.find((attribute) => attribute.name === "src");
      if (src && WALLET_LIBRARY_SCRIPT.test(src.value.split(/[?#]/)[0])) {
        state.walletUse.push({ offset: src.offset, kind: "wallet library", detail: bounded(`<script src> ${src.value.split(/[?#]/)[0].split("/").pop()}`, 60) });
      }
      if (state.isSvg && tag.selfClosing) continue;
      const close = source.toLowerCase().indexOf("</script", index);
      const end = close < 0 ? source.length : close;
      if (isExecutableScript(tag.attributes, state.isSvg)) {
        let body = source.slice(index, end);
        let bodyOffset = index;
        const cdata = body.match(/^(\s*<!\[CDATA\[)([\s\S]*?)\]\]>\s*$/);
        if (cdata) {
          bodyOffset += cdata[1].length;
          body = cdata[2];
        }
        analyzeBlock(body, bodyOffset, state);
      }
      if (close < 0) break;
      const closeEnd = source.indexOf(">", close);
      index = closeEnd < 0 ? source.length : closeEnd + 1;
    } else if (RAW_TEXT_ELEMENTS.has(tag.name) && !(state.isSvg && tag.selfClosing)) {
      const close = source.toLowerCase().indexOf(`</${tag.name}`, index);
      if (close < 0) break;
      const closeEnd = source.indexOf(">", close);
      index = closeEnd < 0 ? source.length : closeEnd + 1;
    }
  }
}

/**
 * Shared obfuscation analysis for Y5 and the future R2 check.
 *
 * Returns every clue with its source location, whether the confidence rule
 * is met (and which rule), and the same file's wallet-use indicators.
 */
export function analyzeScrambledCode({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Scrambled-code analysis requires a file path and decoded text content");
  }
  const extension = filePath.toLowerCase().split(".").pop();
  const state = {
    isSvg: extension === "svg",
    strong: [],
    supporting: [],
    obfuscatorNames: new Map(),
    escapedAscii: 0,
    firstEscape: null,
    walletUse: [],
  };
  if (JAVASCRIPT_EXTENSIONS.has(extension)) analyzeBlock(content, 0, state);
  else if (MARKUP_EXTENSIONS.has(extension)) markupScripts(content, state);

  const signature = [];
  if (state.obfuscatorNames.size >= Y5_THRESHOLDS.obfuscatorNames) {
    signature.push({ family: "obfuscator-names", offset: Math.min(...state.obfuscatorNames.values()), detail: `${state.obfuscatorNames.size} distinct _0x-style identifiers` });
  }
  if (state.escapedAscii >= Y5_THRESHOLDS.escapedAsciiCharacters) {
    signature.push({ family: "escaped-ascii", offset: state.firstEscape, detail: `${state.escapedAscii} escaped ASCII characters in strings` });
  }
  const supportingFamilies = new Set([...signature, ...state.supporting].map((clue) => clue.family));
  const combination = signature.length > 0 && supportingFamilies.size >= 2;
  const rule = state.strong.length ? "strong-clue" : combination ? "signature-combination" : null;
  const locate = lineLocator(content);
  const located = (clue) => ({ ...clue, ...locate(clue.offset) });
  return {
    filePath,
    established: rule !== null,
    rule,
    strongClues: state.strong.map(located),
    signatureClues: signature.map(located),
    supportingClues: state.supporting.map(located),
    walletUse: state.walletUse.map(located),
    hasWalletUse: state.walletUse.length > 0,
    // True when a work budget, sink cap or scan truncation may have hidden a
    // clue, so "not established" must not be read as a complete clean result.
    limitReached: state.limitReached === true,
  };
}

function addFinding(findings, seen, filePath, clue, evidence) {
  const key = `${clue.line}:${clue.column}`;
  if (seen.has(key) || findings.length >= MAX_FINDINGS_PER_FILE) return;
  seen.add(key);
  findings.push({
    checkId: "Y5",
    level: "YELLOW",
    filePath,
    line: clue.line,
    column: clue.column,
    evidence: `${evidence} at line ${clue.line}, column ${clue.column}`.slice(0, MAX_EVIDENCE_LENGTH),
  });
}

export function detectY5({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Y5 requires a file path and decoded text content");
  }
  if (!Y5_CHECK?.implemented || Y5_CHECK.level !== "YELLOW") {
    throw new Error("Y5 is not registered as implemented");
  }
  const analysis = analyzeScrambledCode({ filePath, content });
  const findings = [];
  if (analysis.limitReached) findings.limitReached = true;
  // Wallet use in the same file defers to R2: no Y5 sign is raised.
  if (!analysis.established || analysis.hasWalletUse) return findings;
  const seen = new Set();
  const evidence = scrambledCodeEvidence(analysis);
  if (evidence.length > MAX_FINDINGS_PER_FILE) findings.limitReached = true;
  for (const { clue, summary } of evidence) addFinding(findings, seen, filePath, clue, summary);
  return findings.sort((left, right) => left.line - right.line || left.column - right.column);
}

/**
 * The obfuscation clues a sign is raised for, each with its location and a
 * short summary. Shared by Y5 and R2 so both describe the same evidence.
 * A strong-clue analysis yields one entry per strong clue; a signature
 * combination yields one entry at its earliest clue.
 */
export function scrambledCodeEvidence(analysis) {
  if (!analysis?.established) return [];
  if (analysis.rule === "strong-clue") {
    return analysis.strongClues.map((clue) => ({ clue, summary: `Scrambled code: ${clue.detail}` }));
  }
  const clues = [...analysis.signatureClues, ...analysis.supportingClues].sort((left, right) => left.offset - right.offset);
  const families = [...new Map(clues.map((clue) => [clue.family, clue])).values()].slice(0, 3);
  return [{ clue: clues[0], summary: `Scrambled code signature: ${families.map((clue) => clue.detail).join("; ")}` }];
}

export async function scanVerifiedSiteFilesForY5(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "Y5",
    detector: detectY5,
  });
}
