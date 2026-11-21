import { xlayerSettings } from "../config/settings.js";

export const DANGER_CHECKS = Object.freeze([
  {
    id: "R1",
    level: "RED",
    reasonEn: "This site asks for your secret recovery phrase or private key. No honest site needs this.",
    reasonZh: "此网站要求输入助记词或私钥。任何正规网站都不会这样做。",
    description: "Asks for a secret recovery phrase or private key",
    implemented: false,
  },
  {
    id: "R2",
    level: "RED",
    reasonEn: "This site hides its code on purpose, and that hidden code uses your wallet.",
    reasonZh: "此网站含有刻意混淆的代码，并且会调用钱包。",
    description: "Scrambled code that also uses the wallet",
    implemented: false,
  },
  {
    id: "R3",
    level: "RED",
    reasonEn: "This site changes what you copy or paste. It may swap a wallet address for another one.",
    reasonZh: "此网站会修改你复制或粘贴的内容，可能替换钱包地址。",
    description: "Changes what the user copies or pastes",
    implemented: false,
  },
  {
    id: "Y1",
    level: "YELLOW",
    reasonEn: "This site can ask for permission to spend unlimited tokens or all of your NFTs.",
    reasonZh: "此网站会请求无限额度的代币授权或全部 NFT 的授权。",
    description: "Unlimited token or NFT permission",
    implemented: false,
  },
  {
    id: "Y2",
    level: "YELLOW",
    reasonEn: "This site can ask your wallet to sign data you cannot read.",
    reasonZh: "此网站会请求钱包签署无法读懂的原始数据。",
    description: "Raw, unreadable signing",
    implemented: false,
  },
  {
    id: "Y3",
    level: "YELLOW",
    reasonEn: "This site connects to servers outside TapeOut.",
    reasonZh: "此网站会连接 TapeOut 之外的服务器。",
    description: "Connects to servers outside TapeOut",
    implemented: true,
  },
  {
    id: "Y4",
    level: "YELLOW",
    reasonEn: "This site opens a live connection to an outside server. The TapeOut gateway cannot block this kind of connection.",
    reasonZh: "此网站会与外部服务器建立实时连接，网关无法拦截这类连接。",
    description: "Live socket connections to outside servers",
    implemented: false,
  },
  {
    id: "Y5",
    level: "YELLOW",
    reasonEn: "This site hides some of its code on purpose.",
    reasonZh: "此网站含有刻意混淆的代码。",
    description: "Scrambled code",
    implemented: false,
  },
  {
    id: "Y6",
    level: "YELLOW",
    reasonEn: "This site uses hidden frames or sends you to another page without asking.",
    reasonZh: "此网站含有隐藏框架或强制跳转。",
    description: "Hidden frames or forced redirects",
    implemented: false,
  },
]);

const IMPLEMENTED_CHECKS = new Map(
  DANGER_CHECKS.filter((check) => check.implemented).map((check) => [check.id, check]),
);
const MAX_EVIDENCE_URL_LENGTH = 180;
const MAX_EVIDENCE_LENGTH = 420;
const HTML_RESOURCE_ATTRIBUTES = new Map([
  ["script", ["src"]],
  ["img", ["src", "srcset"]],
  ["image", ["href", "xlink:href"]],
  ["source", ["src", "srcset"]],
  ["iframe", ["src"]],
  ["frame", ["src"]],
  ["audio", ["src"]],
  ["video", ["src", "poster"]],
  ["track", ["src"]],
  ["embed", ["src"]],
  ["object", ["data"]],
  ["input", ["src"]],
  ["button", ["formaction"]],
  ["input:submit", ["formaction"]],
  ["input:image", ["formaction"]],
  ["form", ["action"]],
]);
const CSS_REQUEST_METHODS = new Set([
  "delete",
  "get",
  "head",
  "options",
  "patch",
  "post",
  "put",
  "request",
]);
const JSON_RESOURCE_KEYS = new Set([
  "data",
  "dataurl",
  "endpoint",
  "endpointurl",
  "resource",
  "resourceurl",
  "src",
  "url",
]);

function maskComments(source, lineComments = false) {
  const chars = source.split("");
  let index = 0;
  while (index < source.length) {
    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      const stop = end < 0 ? source.length : end + 2;
      for (let cursor = index; cursor < stop; cursor += 1) {
        if (chars[cursor] !== "\n" && chars[cursor] !== "\r") chars[cursor] = " ";
      }
      index = stop;
      continue;
    }
    if (lineComments && source.startsWith("//", index)) {
      const end = source.indexOf("\n", index + 2);
      const stop = end < 0 ? source.length : end;
      for (let cursor = index; cursor < stop; cursor += 1) {
        if (chars[cursor] !== "\r") chars[cursor] = " ";
      }
      index = stop;
      continue;
    }
    index += 1;
  }
  return chars.join("");
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, decimal) => codePoint(decimal, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => codePoint(hex, 16));
}

function codePoint(value, radix) {
  const parsed = Number.parseInt(value, radix);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 0x10ffff
    ? String.fromCodePoint(parsed)
    : " ";
}

function configuredEndpoint(value) {
  try {
    const url = new URL(value);
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

function isExcludedEndpoint(url, rpcEndpoints, sameSiteHosts) {
  const normalized = `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  if (rpcEndpoints.has(normalized)) return true;
  return sameSiteHosts.has(url.hostname.toLowerCase());
}

function externalWebUrl(value, context) {
  const candidate = decodeHtmlEntities(String(value ?? "").trim()).replace(/^["']|["']$/g, "");
  if (!candidate || /^(?:data|blob|javascript|mailto|tel|file):/i.test(candidate)) return null;
  if (/^wss?:/i.test(candidate)) return null;
  if (!/^(?:https?:)?\/\//i.test(candidate)) return null;

  let url;
  try {
    url = new URL(candidate.startsWith("//") ? `https:${candidate}` : candidate);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol)) return null;
  if (isExcludedEndpoint(url, context.rpcEndpoints, context.sameSiteHosts)) return null;
  return url;
}

function formatEvidenceUrl(url) {
  const safe = new URL(url.href);
  safe.username = "";
  safe.password = "";
  safe.search = "";
  safe.hash = "";
  const value = `${safe.protocol}//${safe.host}${safe.pathname}`;
  return value.length > MAX_EVIDENCE_URL_LENGTH
    ? `${value.slice(0, MAX_EVIDENCE_URL_LENGTH - 1)}…`
    : value;
}

function locationAt(source, offset) {
  const before = source.slice(0, Math.max(0, offset));
  const line = before.split("\n").length;
  const lastNewline = before.lastIndexOf("\n");
  return { line, column: before.length - lastNewline };
}

function addFinding(findings, source, filePath, offset, value, kind, context) {
  const url = externalWebUrl(value, context);
  if (!url) return;
  const location = locationAt(source, offset);
  const evidence = `${kind} at line ${location.line}, column ${location.column}: ${formatEvidenceUrl(url)}`;
  findings.push({
    checkId: "Y3",
    level: "YELLOW",
    filePath,
    line: location.line,
    column: location.column,
    url: formatEvidenceUrl(url),
    evidence: evidence.slice(0, MAX_EVIDENCE_LENGTH),
  });
}

function parseAttributes(tagSource, sourceOffset) {
  const attributes = [];
  const head = tagSource.match(/^<\s*[^\s/>]+/);
  if (!head) return attributes;
  let index = head[0].length;
  while (index < tagSource.length) {
    while (/\s|\//.test(tagSource[index] ?? "")) index += 1;
    if (index >= tagSource.length || tagSource[index] === ">") break;
    const nameStart = index;
    while (index < tagSource.length && !/[\s=/>]/.test(tagSource[index])) index += 1;
    if (nameStart === index) {
      index += 1;
      continue;
    }
    const name = tagSource.slice(nameStart, index).toLowerCase();
    while (/\s/.test(tagSource[index] ?? "")) index += 1;
    if (tagSource[index] !== "=") {
      attributes.push({ name, value: "", valueOffset: sourceOffset + nameStart });
      continue;
    }
    index += 1;
    while (/\s/.test(tagSource[index] ?? "")) index += 1;
    const quote = tagSource[index] === '"' || tagSource[index] === "'" ? tagSource[index++] : null;
    const valueStart = index;
    if (quote) {
      while (index < tagSource.length && tagSource[index] !== quote) index += 1;
    } else {
      while (index < tagSource.length && !/[\s>]/.test(tagSource[index])) index += 1;
    }
    attributes.push({
      name,
      value: tagSource.slice(valueStart, index),
      valueOffset: sourceOffset + valueStart,
    });
    if (quote && tagSource[index] === quote) index += 1;
  }
  return attributes;
}

function scanHtmlTags(source, callback) {
  let index = 0;
  while (index < source.length) {
    const start = source.indexOf("<", index);
    if (start < 0) return;
    if (source.startsWith("<!--", start)) {
      const end = source.indexOf("-->", start + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    let cursor = start + 1;
    let quote = null;
    for (; cursor < source.length; cursor += 1) {
      const char = source[cursor];
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        break;
      }
    }
    if (cursor >= source.length) return;
    const raw = source.slice(start, cursor + 1);
    const match = raw.match(/^<\s*([^\s/>]+)/);
    if (!match || raw.startsWith("</") || raw.startsWith("<!") || raw.startsWith("<?")) {
      index = cursor + 1;
      continue;
    }
    const tagName = match[1].toLowerCase();
    const attributes = parseAttributes(raw, start);
    callback({ tagName, attributes, start, end: cursor + 1, raw });
    index = cursor + 1;
  }
}

function attributeFor(attributes, name) {
  return attributes.find((attribute) => attribute.name === name);
}

function resourceAttributes(tagName, attributes, svgDocument) {
  const selected = [...(HTML_RESOURCE_ATTRIBUTES.get(tagName) ?? [])];
  if (svgDocument && ["image", "use", "feimage"].includes(tagName)) {
    selected.push("href", "xlink:href");
  }
  if (svgDocument && tagName === "script") selected.push("href", "xlink:href");
  if (tagName === "link") {
    const rel = attributeFor(attributes, "rel")?.value.toLowerCase().split(/\s+/) ?? [];
    if (rel.some((value) => [
      "stylesheet", "preload", "modulepreload", "prefetch", "icon", "manifest", "preconnect", "dns-prefetch",
    ].includes(value))) {
      selected.push("href");
    }
  }
  if (tagName === "form") selected.push("action");
  if (tagName === "input") {
    const type = attributeFor(attributes, "type")?.value.toLowerCase();
    if (type === "image" || type === "submit") selected.push("formaction");
  }
  if (tagName === "source" || tagName === "img") selected.push("srcset");
  return [...new Set(selected)];
}

function scanSrcset(source, attribute, findings, filePath, context) {
  const candidates = attribute.value.split(",");
  let offset = attribute.valueOffset;
  for (const candidate of candidates) {
    const leading = candidate.search(/\S|$/);
    const url = candidate.trim().split(/\s+/, 1)[0];
    if (url) addFinding(findings, source, filePath, offset + leading, url, "Responsive resource", context);
    offset += candidate.length + 1;
  }
}

function scanCss(source, filePath, findings, context, sourceOffset = 0) {
  const masked = maskComments(source);
  const seen = new Set();
  const add = (offset, value, kind) => {
    if (seen.has(offset)) return;
    seen.add(offset);
    addFinding(findings, source, filePath, offset + sourceOffset, value, kind, context);
  };
  for (const match of masked.matchAll(/@import\s+(?:url\(\s*(['"]?)(.*?)\1\s*\)|(['"])(.*?)\3)/gi)) {
    add(match.index, match[2] ?? match[4], "CSS @import");
  }
  for (const match of masked.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) {
    add(match.index, match[2], "CSS url()");
  }
}

function tokenizeJavaScript(source) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    if (source.startsWith("//", index)) {
      const end = source.indexOf("\n", index + 2);
      index = end < 0 ? source.length : end;
      continue;
    }
    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      const start = index++;
      let value = "";
      let interpolated = false;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === "\\" && index + 1 < source.length) {
          const next = source[index + 1];
          value += next === "n" ? "\n" : next === "r" ? "\r" : next === "t" ? "\t" : next;
          index += 2;
          continue;
        }
        if (quote === "`" && source.startsWith("${", index)) interpolated = true;
        value += source[index++];
      }
      if (source[index] === quote) index += 1;
      tokens.push({ type: quote === "`" && interpolated ? "template-expression" : "string", value, start, end: index });
      continue;
    }
    if (/[A-Za-z_$]/.test(char)) {
      const start = index++;
      while (index < source.length && /[\w$]/.test(source[index])) index += 1;
      tokens.push({ type: "identifier", value: source.slice(start, index), start, end: index });
      continue;
    }
    tokens.push({ type: "punctuator", value: char, start: index, end: index + 1 });
    index += 1;
  }
  return tokens;
}

function splitCallArguments(tokens, openIndex) {
  const args = [];
  let start = openIndex + 1;
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (value === "(" || value === "[" || value === "{") depth += 1;
    else if (value === ")" && depth === 0) {
      args.push(tokens.slice(start, index));
      return args;
    } else if (value === ")" || value === "]" || value === "}") depth -= 1;
    else if (value === "," && depth === 0) {
      args.push(tokens.slice(start, index));
      start = index + 1;
    }
  }
  return args;
}

function directString(argument) {
  return argument?.length === 1 && argument[0].type === "string" ? argument[0] : null;
}

function objectUrl(tokens) {
  for (let index = 0; index < tokens.length - 2; index += 1) {
    if (
      tokens[index].type === "identifier" &&
      ["url", "endpoint", "dataUrl"].includes(tokens[index].value) &&
      tokens[index + 1].value === ":" &&
      tokens[index + 2].type === "string"
    ) return tokens[index + 2];
  }
  return null;
}

function scanJavaScript(source, filePath, findings, context, sourceOffset = 0) {
  const tokens = tokenizeJavaScript(source);
  const seen = new Set();
  const inspectCall = (openIndex, kind, argumentIndex = 0, objectArgument = false) => {
    const args = splitCallArguments(tokens, openIndex);
    const token = objectArgument ? objectUrl(args[0] ?? []) : directString(args[argumentIndex]);
    if (!token || seen.has(token.start)) return;
    seen.add(token.start);
    addFinding(findings, source, filePath, token.start + sourceOffset, token.value, kind, context);
  };

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.value === "fetch" && tokens[index + 1]?.value === "(") {
      inspectCall(index + 1, "fetch request");
    } else if (
      token.value === "open" &&
      tokens[index - 1]?.value === "." &&
      tokens[index + 1]?.value === "("
    ) {
      inspectCall(index + 1, "XMLHttpRequest.open request", 1);
    } else if (
      CSS_REQUEST_METHODS.has(token.value) &&
      tokens[index - 1]?.value === "." &&
      tokens[index + 1]?.value === "(" &&
      tokens.slice(Math.max(0, index - 4), index - 1).some((part) => part.value === "axios")
    ) {
      inspectCall(index + 1, `Axios ${token.value} request`, 0, token.value === "request");
    } else if (
      token.value === "axios" &&
      tokens[index + 1]?.value === "("
    ) {
      inspectCall(index + 1, "Axios request");
    } else if (
      token.value === "import" &&
      tokens[index + 1]?.value === "("
    ) {
      inspectCall(index + 1, "Dynamic module import");
    } else if (token.value === "import" && tokens[index + 1]?.type === "string") {
      const imported = tokens[index + 1];
      addFinding(findings, source, filePath, imported.start + sourceOffset, imported.value, "Static module import", context);
    } else if (
      ["sendBeacon", "importScripts"].includes(token.value) &&
      tokens[index + 1]?.value === "("
    ) {
      inspectCall(index + 1, `${token.value} request`);
    } else if (
      ["Worker", "SharedWorker", "EventSource"].includes(token.value) &&
      tokens[index - 1]?.value === "new" &&
      tokens[index + 1]?.value === "("
    ) {
      inspectCall(index + 1, `${token.value} resource`);
    }

    if (
      token.type === "string" &&
      ["src", "href"].includes(tokens[index - 1]?.value) &&
      tokens[index - 2]?.value === "."
    ) {
      const receiver = tokens[index - 3]?.value?.toLowerCase() ?? "";
      if (["script", "image", "img", "link", "frame", "iframe"].includes(receiver)) {
        if (!seen.has(token.start)) {
          seen.add(token.start);
          addFinding(findings, source, filePath, token.start + sourceOffset, token.value, `${receiver}.${tokens[index - 1].value} resource`, context);
        }
      }
    }
  }
}

function scanJson(source, filePath, findings, context) {
  let root;
  try {
    root = JSON.parse(source);
  } catch {
    return;
  }
  const usedOffsets = new Set();
  const visit = (value, parentKey = "") => {
    if (Array.isArray(value)) {
      for (const child of value) visit(child, parentKey);
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, child] of Object.entries(value)) {
      const normalizedKey = key.replace(/[-_]/g, "").toLowerCase();
      const resourceContext = /^(?:data|datasource|source|resource|request|endpoint|api|asset)/.test(parentKey);
      const isResourceKey = JSON_RESOURCE_KEYS.has(normalizedKey)
        && normalizedKey !== "url" || normalizedKey === "url" && resourceContext;
      if (typeof child === "string" && isResourceKey) {
        const offset = findJsonStringValue(source, key, child, usedOffsets);
        if (offset >= 0) addFinding(findings, source, filePath, offset, child, `JSON ${key} resource`, context);
      } else {
        visit(child, normalizedKey);
      }
    }
  };
  visit(root);
}

function findJsonStringValue(source, key, value, usedOffsets) {
  const serializedKey = JSON.stringify(key);
  const escaped = JSON.stringify(value);
  let searchFrom = 0;
  while (searchFrom < source.length) {
    const keyIndex = source.indexOf(serializedKey, searchFrom);
    if (keyIndex < 0) return -1;
    let valueStart = keyIndex + serializedKey.length;
    while (/\s/.test(source[valueStart] ?? "")) valueStart += 1;
    if (source[valueStart] === ":") {
      valueStart += 1;
      while (/\s/.test(source[valueStart] ?? "")) valueStart += 1;
      if (source.startsWith(escaped, valueStart) && !usedOffsets.has(valueStart + 1)) {
        usedOffsets.add(valueStart + 1);
        return valueStart + 1;
      }
    }
    searchFrom = keyIndex + serializedKey.length;
  }
  return -1;
}

function gatewayHost(siteAddress) {
  const match = String(siteAddress ?? "").match(/^(\d+)\.(\d+)\.(\d+)\.tape$/i);
  return match ? `${match[1]}-${match[2]}-${match[3]}.tapekit.org`.toLowerCase() : null;
}

function makeContext({ rpcUrls, siteAddress }) {
  const rpcEndpoints = new Set((rpcUrls ?? xlayerSettings.rpcUrls).map(configuredEndpoint).filter(Boolean));
  const sameSiteHosts = new Set([gatewayHost(siteAddress)].filter(Boolean));
  return { rpcEndpoints, sameSiteHosts };
}

export function detectY3({ filePath, content, rpcUrls, siteAddress } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Y3 requires a file path and decoded text content");
  }
  if (!IMPLEMENTED_CHECKS.has("Y3")) {
    throw new Error("Y3 is not registered as implemented");
  }
  const findings = [];
  const context = makeContext({ rpcUrls, siteAddress });
  const extension = filePath.toLowerCase().split(".").pop();

  if (["html", "htm", "svg"].includes(extension)) {
    scanHtmlTags(content, (tag) => {
      for (const attributeName of resourceAttributes(tag.tagName, tag.attributes, extension === "svg")) {
        const attribute = attributeFor(tag.attributes, attributeName);
        if (!attribute) continue;
        if (attributeName === "srcset") {
          scanSrcset(content, attribute, findings, filePath, context);
        } else {
          addFinding(findings, content, filePath, attribute.valueOffset, attribute.value, `${tag.tagName}.${attributeName} resource`, context);
        }
      }
      if (tag.tagName === "meta") {
        const equiv = attributeFor(tag.attributes, "http-equiv")?.value.toLowerCase().trim();
        const value = attributeFor(tag.attributes, "content");
        const refresh = value?.value.match(/(?:^|;)\s*url\s*=\s*(['"]?)(.*?)\1\s*$/i);
        if (equiv === "refresh" && value && refresh) {
          const relativeOffset = value.value.toLowerCase().lastIndexOf(refresh[2].toLowerCase());
          addFinding(findings, content, filePath, value.valueOffset + Math.max(0, relativeOffset), refresh[2], "HTML meta refresh", context);
        }
      }
      for (const attributeName of ["style", "fill", "filter", "mask", "clip-path", "cursor"]) {
        const attribute = attributeFor(tag.attributes, attributeName);
        if (attribute) scanCss(attribute.value, filePath, findings, context, attribute.valueOffset);
      }
      if (tag.tagName === "style" || tag.tagName === "script") {
        const closing = new RegExp(`<\\/\\s*${tag.tagName}\\s*>`, "ig");
        closing.lastIndex = tag.end;
        const match = closing.exec(content);
        const end = match ? match.index : content.length;
        const body = content.slice(tag.end, end);
        if (tag.tagName === "style") scanCss(body, filePath, findings, context, tag.end);
        else scanJavaScript(body, filePath, findings, context, tag.end);
      }
    });
  } else if (extension === "css") {
    scanCss(content, filePath, findings, context);
  } else if (["js", "mjs", "cjs"].includes(extension)) {
    scanJavaScript(content, filePath, findings, context);
  } else if (extension === "json" || extension === "webmanifest") {
    scanJson(content, filePath, findings, context);
  }

  return findings.filter((finding, index) =>
    findings.findIndex((other) =>
      other.filePath === finding.filePath &&
      other.line === finding.line &&
      other.column === finding.column &&
      other.url === finding.url,
    ) === index,
  );
}

export function getImplementedDangerChecks() {
  return DANGER_CHECKS.filter((check) => check.implemented);
}
