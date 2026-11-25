import { xlayerSettings } from "../config/settings.js";
import { detectY3 } from "./phase4-checks.js";
import { detectY4 } from "./phase4-y4.js";
import { decodeEntities, isExecutableScript, isPunctuator, lineLocator, pairBrackets, parseTag, splitTopLevel, tokenize, unwrapRange } from "./phase4-y2.js";

// Static outside-reference assessment of stored files, one input to the
// "fully on-chain" report fact. It is not proof of the badge: the badge also
// needs runtime gateway evidence (assessFullyOnChain in phase4-site-rating.js).
//
// This is a descriptive fact, not a danger check. docs/04-FACTS-AND-LINKS.md:
// "Reading the blockchain through a wallet or the configured public nodes is
// allowed." The configured public nodes are the project's single source of
// truth, xlayerSettings.rpcUrls (TapeKit XLAYER_MAINNET.rpcs). Ordinary
// clickable links count as outside references here, even though Y3 excludes
// them. Static inspection only; nothing is fetched or executed.
//
// For each file it returns:
//  - references: supported outside references (resources, data requests,
//    form targets, links, live-connection endpoints, unconfigured RPC nodes);
//  - allowedNodes: blockchain reads from a configured public node (a request,
//    an RPC provider/transport, or a node URL in code or JSON configuration);
//  - unclassified: external URLs or endpoints whose role cannot be
//    established statically, including dynamic RPC endpoints. They make the
//    static assessment UNKNOWN rather than NONE_FOUND.
// Wallet-mediated reads (window.ethereum, providers built on it) need no URL
// and are never outside references.

const MAX_RECORDED = 50;
const MAX_URL_LENGTH = 160;
const JAVASCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs"]);
const MARKUP_EXTENSIONS = new Set(["html", "htm", "svg"]);
const RAW_TEXT_ELEMENTS = new Set(["style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"]);
// Attributes whose absolute URL value is itself a reference.
const REFERENCE_ATTRIBUTES = new Set(["href", "xlink:href", "src", "action", "formaction", "data", "poster", "background", "cite", "manifest", "ping"]);
const ABSOLUTE_URL = /(?:\b(?:https?|wss?):)?\/\/[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+(?::\d+)?(?:[/?#][^\s"'<>`)]*)?/i;
const ABSOLUTE_URL_GLOBAL = new RegExp(ABSOLUTE_URL.source, "gi");
const URL_SCHEME_START = /^(?:https?:|wss?:)?\/\//i;
// Namespace and schema identifiers are names, not references.
const NAMESPACE_URLS = [
  /^https?:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml|xml\/1998\/namespace|2000\/xmlns\/?|1998\/math\/mathml)/i,
  /^https?:\/\/json-schema\.org\//i,
  /^https?:\/\/schema\.org\/?/i,
];

// Y3 reference kinds that are data requests (where a configured node can be a
// blockchain read). Script, image, frame, form and link references are not.
const NODE_READ_KINDS = /^(?:fetch request|XMLHttpRequest\.open request|Axios \w+ request|Axios request|JSON \w+ resource)$/;
// RPC providers and transports whose first argument is the node endpoint.
const RPC_PROVIDERS = new Set(["JsonRpcProvider", "StaticJsonRpcProvider", "JsonRpcBatchProvider", "WebSocketProvider", "WebsocketProvider", "HttpProvider", "Web3"]);
const RPC_TRANSPORTS = new Set(["http", "webSocket"]);

function nodeKey(url) {
  return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
}

function configuredNodeKeys(nodeUrls) {
  const keys = new Set();
  for (const value of nodeUrls ?? []) {
    const url = parseAbsolute(value);
    if (url) keys.add(nodeKey(url));
  }
  return keys;
}

function gatewayHost(siteAddress) {
  const match = String(siteAddress ?? "").match(/^(\d+)\.(\d+)\.(\d+)\.tape$/i);
  return match ? `${match[1]}-${match[2]}-${match[3]}.tapekit.org`.toLowerCase() : null;
}

function parseAbsolute(value) {
  const text = String(value ?? "").trim();
  if (!URL_SCHEME_START.test(text)) return null;
  try {
    const url = new URL(text.startsWith("//") ? `https:${text}` : text);
    return ["http:", "https:", "ws:", "wss:"].includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

// An absolute URL to another host. The site's own TapeOut gateway host,
// namespaces, relative paths, data:, blob:, mailto: and tel: are not outside
// references.
function outsideUrl(value, context) {
  const url = parseAbsolute(value);
  if (!url) return null;
  if (context.sameSiteHost && url.hostname.toLowerCase() === context.sameSiteHost) return null;
  if (NAMESPACE_URLS.some((pattern) => pattern.test(url.href))) return null;
  return url;
}

function safeUrl(url) {
  const value = `${url.protocol}//${url.host}${url.pathname}`;
  return value.length > MAX_URL_LENGTH ? `${value.slice(0, MAX_URL_LENGTH - 1)}…` : value;
}

function record(list, entry) {
  if (list.length < MAX_RECORDED) list.push(entry);
  return list.length;
}

function scanCodeStrings(source, state, offset) {
  for (const token of tokenize(source)) {
    if (token.type !== "string" && token.type !== "dynamic-template") continue;
    const text = token.type === "string" ? token.value : source.slice(token.start, token.end);
    for (const match of text.matchAll(ABSOLUTE_URL_GLOBAL)) {
      const url = outsideUrl(match[0], state.context);
      if (!url) continue;
      const location = state.locate(offset + token.start);
      const key = `${location.line}:${location.column}`;
      if (state.referenceLocations.has(key) || state.allowedLocations.has(key)) continue;
      // A configured public node named in code is a permitted blockchain read.
      if (state.isConfiguredNode(url)) {
        state.addAllowed({ kind: "configured public node in code", url: safeUrl(url), ...location });
      } else if (url.protocol === "ws:" || url.protocol === "wss:") {
        // A WebSocket URL literal in executable code is a live-connection endpoint.
        state.addReference({ kind: "live-connection endpoint", url: safeUrl(url), ...location });
      } else {
        state.addUnclassified({ kind: "URL in code", url: safeUrl(url), ...location });
      }
      break;
    }
  }
}

function literalUrl(context, range) {
  const { tokens } = context;
  const [start, end] = unwrapRange(context, ...range);
  if (end - start !== 1) return { kind: "dynamic" };
  const token = tokens[start];
  if (token.type === "string") return { kind: "literal", value: token.value };
  if (token.type === "dynamic-template") {
    const raw = context.source.slice(token.start + 1, token.end - 1);
    const prefix = raw.split("${")[0];
    if (!URL_SCHEME_START.test(prefix)) {
      // A template that starts as a relative path stays local.
      return /^(?:\.{0,2}\/(?!\/)|[\w-]+\.json)/.test(prefix) ? { kind: "local" } : { kind: "dynamic" };
    }
    const host = prefix.match(/^(?:[a-z]+:)?\/\/([^/${}]+)\//i);
    return host ? { kind: "literal", value: prefix } : { kind: "dynamic" };
  }
  return { kind: "dynamic" };
}

// RPC providers/transports and fetch calls whose endpoint is not a literal
// URL. A provider built on window.ethereum is a wallet-mediated read.
function scanEndpoints(source, state, offset) {
  const tokens = tokenize(source);
  if (!tokens.length) return;
  const { match, parent } = pairBrackets(tokens);
  const context = { tokens, match, parent, source };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== "identifier" || !isPunctuator(tokens[index + 1], "(") || match[index + 1] < 0) continue;
    const member = isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?.");
    const provider = RPC_PROVIDERS.has(token.value);
    const transport = RPC_TRANSPORTS.has(token.value) && !member;
    const request = token.value === "fetch" && (!member || ["window", "globalThis", "self"].includes(tokens[index - 2]?.value));
    if (!provider && !transport && !request) continue;
    const args = splitTopLevel(context, index + 2, match[index + 1]);
    const location = state.locate(offset + token.start);
    const key = `${location.line}:${location.column}`;
    if (request) {
      if (!args[0]) continue;
      const endpoint = literalUrl(context, args[0]);
      if (endpoint.kind === "local") continue;
      if (endpoint.kind === "dynamic") {
        state.addUnclassified({ kind: "dynamic request endpoint", url: null, ...location });
        continue;
      }
      const url = outsideUrl(endpoint.value, state.context);
      if (url && state.isConfiguredNode(url) && !state.allowedLocations.has(key)) {
        state.addAllowed({ kind: "configured public node request", url: safeUrl(url), ...location });
      }
      continue;
    }
    if (!args[0]) {
      state.addUnclassified({ kind: `${token.value}() without an explicit endpoint`, url: null, ...location });
      continue;
    }
    const argumentTokens = tokens.slice(args[0][0], args[0][1]);
    if (argumentTokens.some((part) => part.type === "identifier" && part.value === "ethereum")) continue;
    const endpoint = literalUrl(context, args[0]);
    if (endpoint.kind !== "literal") {
      state.addUnclassified({ kind: `dynamic RPC endpoint in ${token.value}()`, url: null, ...location });
      continue;
    }
    const url = outsideUrl(endpoint.value, state.context);
    if (!url) continue;
    if (state.isConfiguredNode(url)) state.addAllowed({ kind: `configured public node in ${token.value}()`, url: safeUrl(url), ...location });
    else state.addReference({ kind: `unconfigured RPC endpoint in ${token.value}()`, url: safeUrl(url), ...location });
  }
}

function scanMarkup(source, state) {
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
    for (const attribute of tag.attributes) {
      if (!attribute.value || attribute.name === "xmlns" || attribute.name.startsWith("xmlns:")) continue;
      const value = decodeEntities(attribute.value);
      const location = state.locate(attribute.offset);
      if (REFERENCE_ATTRIBUTES.has(attribute.name)) {
        const url = outsideUrl(value, state.context);
        if (url) state.addReference({ kind: `${tag.name}.${attribute.name}`, url: safeUrl(url), ...location });
      } else if (attribute.name === "srcset") {
        for (const candidate of value.split(",")) {
          const url = outsideUrl(candidate.trim().split(/\s+/, 1)[0], state.context);
          if (url) state.addReference({ kind: `${tag.name}.srcset`, url: safeUrl(url), ...location });
        }
      } else if (attribute.name === "content" && tag.name === "meta") {
        const url = outsideUrl(value.replace(/^\s*\d+\s*;\s*url\s*=\s*/i, ""), state.context);
        if (url) state.addReference({ kind: "meta.content", url: safeUrl(url), ...location });
      } else if (attribute.name !== "style") {
        const match = value.match(ABSOLUTE_URL);
        const url = match ? outsideUrl(match[0], state.context) : null;
        if (url) state.addUnclassified({ kind: `${tag.name}.${attribute.name}`, url: safeUrl(url), ...location });
      }
    }
    if (tag.name === "script") {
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
        scanEndpoints(body, state, bodyOffset);
        scanCodeStrings(body, state, bodyOffset);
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

function scanJson(content, state) {
  let root;
  try {
    root = JSON.parse(content);
  } catch {
    state.malformed = true;
    return;
  }
  const visit = (value) => {
    if (typeof value === "string") {
      const match = value.match(ABSOLUTE_URL);
      const url = match ? outsideUrl(match[0], state.context) : null;
      if (url) {
        const index = content.indexOf(JSON.stringify(value).slice(1, -1));
        const location = state.locate(Math.max(0, index));
        const key = `${location.line}:${location.column}`;
        if (state.referenceLocations.has(key) || state.allowedLocations.has(key)) return;
        // A configured public node in JSON configuration is a permitted read.
        if (state.isConfiguredNode(url)) state.addAllowed({ kind: "configured public node in JSON", url: safeUrl(url), ...location });
        else state.addUnclassified({ kind: "URL in JSON", url: safeUrl(url), ...location });
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  visit(root);
}

export function findOutsideReferences({ filePath, content, siteAddress, nodeUrls = xlayerSettings.rpcUrls } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Outside-reference analysis requires a file path and decoded text content");
  }
  const extension = filePath.toLowerCase().split(".").pop();
  const references = [];
  const unclassified = [];
  const allowedNodes = [];
  let referenceCount = 0;
  let unclassifiedCount = 0;
  let allowedNodeCount = 0;
  const referenceLocations = new Set();
  const allowedLocations = new Set();
  const nodes = configuredNodeKeys(nodeUrls);
  const state = {
    isSvg: extension === "svg",
    locate: lineLocator(content),
    context: { sameSiteHost: gatewayHost(siteAddress) },
    referenceLocations,
    allowedLocations,
    malformed: false,
    isConfiguredNode: (url) => nodes.has(nodeKey(url)),
    addReference(entry) {
      const key = `${entry.line}:${entry.column}`;
      if (referenceLocations.has(key)) return;
      referenceLocations.add(key);
      referenceCount += 1;
      record(references, entry);
    },
    addAllowed(entry) {
      const key = `${entry.line}:${entry.column}`;
      if (allowedLocations.has(key)) return;
      allowedLocations.add(key);
      allowedNodeCount += 1;
      record(allowedNodes, entry);
    },
    addUnclassified(entry) {
      unclassifiedCount += 1;
      record(unclassified, entry);
    },
  };

  // Y3 with no RPC exclusion finds every resource, data request, import and
  // form target. A data request to a configured public node is a permitted
  // blockchain read; every other Y3 reference is an outside reference.
  for (const finding of detectY3({ filePath, content, rpcUrls: [], siteAddress })) {
    const kind = finding.evidence.split(" at line ")[0].split(":")[0];
    const url = parseAbsolute(finding.url);
    const entry = { kind, url: finding.url, line: finding.line, column: finding.column };
    if (url && NODE_READ_KINDS.test(kind) && state.isConfiguredNode(url)) state.addAllowed({ ...entry, kind: `configured public node ${kind}` });
    else state.addReference(entry);
  }
  for (const finding of detectY4({ filePath, content })) {
    state.addReference({ kind: "live connection", url: null, line: finding.line, column: finding.column });
  }

  if (JAVASCRIPT_EXTENSIONS.has(extension)) {
    scanEndpoints(content, state, 0);
    scanCodeStrings(content, state, 0);
  } else if (MARKUP_EXTENSIONS.has(extension)) scanMarkup(content, state);
  else if (extension === "json" || extension === "webmanifest") scanJson(content, state);

  return {
    filePath,
    references,
    unclassified,
    allowedNodes,
    referenceCount,
    unclassifiedCount,
    allowedNodeCount,
    malformed: state.malformed,
  };
}
