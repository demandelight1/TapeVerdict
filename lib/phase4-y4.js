import { DANGER_CHECKS } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";

const Y4_CHECK = DANGER_CHECKS.find((check) => check.id === "Y4");
const MAX_EVIDENCE_LENGTH = 300;
const JAVASCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs"]);

function locationAt(source, offset) {
  const before = source.slice(0, Math.max(0, offset));
  const line = before.split("\n").length;
  return { line, column: before.length - before.lastIndexOf("\n") };
}

function decodeString(raw, quote) {
  if (quote === "`") return raw.replace(/\\([\\`])/g, "$1");
  if (quote === '"') {
    try {
      return JSON.parse(`"${raw}"`);
    } catch {
      return raw;
    }
  }
  return raw.replace(/\\(['"\\])/g, "$1");
}

function regexCanStartAfter(token) {
  if (!token) return true;
  if (token.type === "identifier") {
    return ["return", "case", "throw", "typeof", "void", "delete", "yield", "await"].includes(token.value);
  }
  return token.type === "punctuator" && "=(:,[!&|?{};".includes(token.value);
}

function skipRegex(source, start) {
  let index = start + 1;
  let inCharacterClass = false;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === "[") inCharacterClass = true;
    else if (character === "]") inCharacterClass = false;
    else if (character === "/" && !inCharacterClass) {
      index += 1;
      while (/[a-z]/i.test(source[index] ?? "")) index += 1;
      return index;
    } else if (character === "\n" || character === "\r") {
      return index;
    }
    index += 1;
  }
  return index;
}

function tokenize(source) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (source.startsWith("//", index) || source.startsWith("<!--", index)) {
      const newline = source.indexOf("\n", index + 2);
      index = newline < 0 ? source.length : newline + 1;
      continue;
    }
    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? source.length : end + 2;
      continue;
    }
    if (character === "/" && regexCanStartAfter(tokens.at(-1))) {
      index = skipRegex(source, index);
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      const quote = character;
      const start = index++;
      let raw = "";
      let interpolated = false;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === "\\") {
          raw += source.slice(index, index + 2);
          index += 2;
          continue;
        }
        if (quote === "`" && source.startsWith("${", index)) interpolated = true;
        raw += source[index++];
      }
      if (source[index] === quote) index += 1;
      tokens.push({
        type: quote === "`" && interpolated ? "dynamic-template" : "string",
        value: decodeString(raw, quote),
        start,
        end: index,
      });
      continue;
    }
    if (/[A-Za-z_$]/.test(character)) {
      const start = index++;
      while (index < source.length && /[\w$]/.test(source[index])) index += 1;
      tokens.push({ type: "identifier", value: source.slice(start, index), start, end: index });
      continue;
    }
    tokens.push({ type: "punctuator", value: character, start: index, end: index + 1 });
    index += 1;
  }
  return tokens;
}

function findCallEnd(tokens, openIndex) {
  let depth = 0;
  for (let index = openIndex + 1; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (value === "(" || value === "[" || value === "{") depth += 1;
    else if (value === ")" && depth === 0) return index;
    else if (value === ")" || value === "]" || value === "}") depth -= 1;
  }
  return tokens.length;
}

function stringBindings(tokens) {
  const bindings = new Map();
  for (let index = 0; index + 3 < tokens.length; index += 1) {
    if (
      ["const", "let", "var"].includes(tokens[index].value) &&
      tokens[index + 1].type === "identifier" &&
      tokens[index + 2].value === "=" &&
      ["string", "dynamic-template"].includes(tokens[index + 3].type)
    ) {
      bindings.set(tokens[index + 1].value, tokens[index + 3].value);
    }
  }
  return bindings;
}

function socketEndpoint(argument, bindings) {
  for (let index = 0; index < argument.length; index += 1) {
    const token = argument[index];
    const candidate = token.type === "string"
      ? token.value
      : token.type === "identifier" ? bindings.get(token.value) : null;
    if (candidate && /^wss?:\/\//i.test(candidate)) return safeWebSocketEndpoint(candidate);
  }
  const firstIdentifier = argument.find((token) => token.type === "identifier");
  return firstIdentifier ? `dynamic endpoint (${firstIdentifier.value})` : "dynamic endpoint";
}

function safeWebSocketEndpoint(value) {
  try {
    const url = new URL(value);
    if (!["ws:", "wss:"].includes(url.protocol)) return "WebSocket endpoint";
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, 150);
  } catch {
    return "WebSocket endpoint";
  }
}

function safeIceEndpoint(value) {
  const match = value.match(/^(stuns?|turns?):(.*)$/i);
  if (!match) return null;
  let endpoint = match[2].split("?", 1)[0].trim();
  if (endpoint.includes("@")) endpoint = endpoint.slice(endpoint.lastIndexOf("@") + 1);
  return `${match[1].toLowerCase()}:${endpoint}`.slice(0, 100);
}

function iceServerEvidence(argumentsList) {
  const tokens = argumentsList.flat();
  let hasIceServers = false;
  const endpoints = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value === "iceServers") {
      hasIceServers = true;
    }
    if (
      ["url", "urls"].includes(tokens[index].value.toLowerCase()) &&
      tokens[index + 1]?.value === ":"
    ) {
      for (let next = index + 2; next < tokens.length && !["}", "]"].includes(tokens[next].value); next += 1) {
        if (tokens[next].type !== "string") continue;
        const endpoint = safeIceEndpoint(tokens[next].value);
        if (endpoint && !endpoints.includes(endpoint)) endpoints.push(endpoint);
      }
    }
  }
  if (!hasIceServers) return "";
  return endpoints.length ? `; ICE: ${endpoints.slice(0, 3).join(", ")}` : "; ICE servers configured";
}

function addFinding(findings, source, filePath, offset, kind, detail = "") {
  const { line, column } = locationAt(source, offset);
  findings.push({
    checkId: "Y4",
    level: "YELLOW",
    filePath,
    line,
    column,
    evidence: `${kind} at line ${line}, column ${column}${detail}`.slice(0, MAX_EVIDENCE_LENGTH),
  });
}

function analyzeJavaScript(source, filePath, findings, sourceOffset = 0, locationSource = source) {
  const tokens = tokenize(source);
  const bindings = stringBindings(tokens);
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.value === "new") {
      let apiIndex = index + 1;
      if (
        ["window", "globalThis", "self"].includes(tokens[apiIndex]?.value) &&
        tokens[apiIndex + 1]?.value === "."
      ) apiIndex += 2;
      const api = tokens[apiIndex]?.value;
      const openIndex = apiIndex + 1;
      if (api === "WebSocket" && tokens[openIndex]?.value === "(") {
        const closeIndex = findCallEnd(tokens, openIndex);
        const args = tokens.slice(openIndex + 1, closeIndex);
        const firstArgument = [];
        let depth = 0;
        for (const argToken of args) {
          if (argToken.value === "," && depth === 0) break;
          if (["(", "[", "{"].includes(argToken.value)) depth += 1;
          else if ([")", "]", "}"].includes(argToken.value)) depth -= 1;
          firstArgument.push(argToken);
        }
        addFinding(
          findings,
          locationSource,
          filePath,
          token.start + sourceOffset,
          "WebSocket connection",
          ` (${socketEndpoint(firstArgument, bindings)})`,
        );
      } else if (api === "RTCPeerConnection" && tokens[openIndex]?.value === "(") {
        const closeIndex = findCallEnd(tokens, openIndex);
        const args = [tokens.slice(openIndex + 1, closeIndex)];
        addFinding(
          findings,
          locationSource,
          filePath,
          token.start + sourceOffset,
          "RTCPeerConnection",
          iceServerEvidence(args),
        );
      }
      continue;
    }

    if (
      token.value === "RTCPeerConnection" &&
      tokens[index - 1]?.value !== "new" &&
      tokens[index - 1]?.value !== "." &&
      tokens[index + 1]?.value === "("
    ) {
      const closeIndex = findCallEnd(tokens, index + 1);
      addFinding(
        findings,
        locationSource,
        filePath,
        token.start + sourceOffset,
        "RTCPeerConnection",
        iceServerEvidence([tokens.slice(index + 2, closeIndex)]),
      );
    }
  }
}

function inlineScripts(source) {
  const scripts = [];
  let index = 0;
  while (index < source.length) {
    const open = source.indexOf("<", index);
    if (open < 0) break;
    if (source.startsWith("<!--", open)) {
      const close = source.indexOf("-->", open + 4);
      index = close < 0 ? source.length : close + 3;
      continue;
    }
    const tag = source.slice(open).match(/^<script\b[^>]*>/i);
    if (!tag) {
      index = open + 1;
      continue;
    }
    const bodyStart = open + tag[0].length;
    const close = source.slice(bodyStart).match(/<\/script\s*>/i);
    if (!close) break;
    scripts.push({ content: source.slice(bodyStart, bodyStart + close.index), offset: bodyStart });
    index = bodyStart + close.index + close[0].length;
  }
  return scripts;
}

export function detectY4({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Y4 requires a file path and decoded text content");
  }
  if (!Y4_CHECK?.implemented || Y4_CHECK.level !== "YELLOW") {
    throw new Error("Y4 is not registered as implemented");
  }

  const findings = [];
  const extension = filePath.toLowerCase().split(".").pop();
  if (JAVASCRIPT_EXTENSIONS.has(extension)) {
    analyzeJavaScript(content, filePath, findings);
  } else if (["html", "htm", "svg"].includes(extension)) {
    for (const script of inlineScripts(content)) {
      analyzeJavaScript(script.content, filePath, findings, script.offset, content);
    }
  }
  return findings;
}

export async function scanVerifiedSiteFilesForY4(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "Y4",
    detector: detectY4,
  });
}
