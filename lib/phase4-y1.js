import { DANGER_CHECKS } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";

const Y1_CHECK = DANGER_CHECKS.find((check) => check.id === "Y1");
const MAX_EVIDENCE_LENGTH = 280;
const JAVASCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs"]);
const UINT_MAX = {
  160: (1n << 160n) - 1n,
  256: (1n << 256n) - 1n,
};

function locationAt(source, offset) {
  const before = source.slice(0, Math.max(0, offset));
  const line = before.split("\n").length;
  return { line, column: before.length - before.lastIndexOf("\n") };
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
    if (source.startsWith("//", index)) {
      const newline = source.indexOf("\n", index + 2);
      index = newline < 0 ? source.length : newline + 1;
      continue;
    }
    if (source.startsWith("/*", index)) {
      const close = source.indexOf("*/", index + 2);
      index = close < 0 ? source.length : close + 2;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      const quote = character;
      const start = index++;
      let value = "";
      while (index < source.length && source[index] !== quote) {
        if (source[index] === "\\") {
          value += source[index + 1] ?? "";
          index += 2;
        } else {
          value += source[index++];
        }
      }
      if (source[index] === quote) index += 1;
      tokens.push({ type: "string", value, start, end: index });
      continue;
    }
    if (/[A-Za-z_$]/.test(character)) {
      const start = index++;
      while (index < source.length && /[\w$]/.test(source[index])) index += 1;
      tokens.push({ type: "identifier", value: source.slice(start, index), start, end: index });
      continue;
    }
    if (/\d/.test(character)) {
      const start = index;
      const numeric = source.slice(index).match(/^(?:0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\d[\d_]*)(?:n)?/);
      if (numeric) {
        index += numeric[0].length;
        tokens.push({ type: "number", value: numeric[0], start, end: index });
        continue;
      }
    }
    const operator = ["**", "=>", "?.", "...", "===", "=="].find((candidate) => source.startsWith(candidate, index));
    if (operator) {
      tokens.push({ type: "punctuator", value: operator, start: index, end: index + operator.length });
      index += operator.length;
      continue;
    }
    tokens.push({ type: "punctuator", value: character, start: index, end: index + 1 });
    index += 1;
  }
  return tokens;
}

function matchingToken(tokens, start, open, close) {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    if (tokens[index].value === open) depth += 1;
    if (tokens[index].value === close && --depth === 0) return index;
  }
  return tokens.length;
}

function unwrap(tokens) {
  let result = tokens;
  while (result[0]?.value === "(" && matchingToken(result, 0, "(", ")") === result.length - 1) {
    result = result.slice(1, -1);
  }
  return result;
}

function splitTopLevel(tokens, separator = ",") {
  const parts = [];
  let start = 0;
  let round = 0;
  let square = 0;
  let curly = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const value = tokens[index].value;
    if (value === "(") round += 1;
    else if (value === ")") round -= 1;
    else if (value === "[") square += 1;
    else if (value === "]") square -= 1;
    else if (value === "{") curly += 1;
    else if (value === "}") curly -= 1;
    else if (value === separator && round === 0 && square === 0 && curly === 0) {
      parts.push(tokens.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(tokens.slice(start));
  return parts;
}

function callArguments(tokens, openIndex) {
  if (tokens[openIndex]?.value !== "(") return [];
  const closeIndex = matchingToken(tokens, openIndex, "(", ")");
  return splitTopLevel(tokens.slice(openIndex + 1, closeIndex));
}

function objectProperties(tokens) {
  const object = unwrap(tokens);
  if (object[0]?.value !== "{") return new Map();
  const closeIndex = matchingToken(object, 0, "{", "}");
  const properties = new Map();
  for (const property of splitTopLevel(object.slice(1, closeIndex))) {
    const colon = property.findIndex((token) => token.value === ":");
    if (colon < 1) continue;
    const key = property[colon - 1].value;
    properties.set(key, property.slice(colon + 1));
  }
  return properties;
}

function arrayValues(tokens) {
  const value = unwrap(tokens);
  if (value[0]?.value !== "[") return [];
  return splitTopLevel(value.slice(1, matchingToken(value, 0, "[", "]")));
}

function literalBigInt(token) {
  if (!["number", "string"].includes(token?.type)) return null;
  const raw = token.type === "number"
    ? token.value.replaceAll("_", "").replace(/n$/, "")
    : token.value;
  if (!/^(?:0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+|\d+)$/.test(raw)) return null;
  try {
    return BigInt(raw);
  } catch {
    return null;
  }
}

function isMaximumExpression(input, width, bindings, seen = new Set()) {
  const tokens = unwrap(input);
  if (!tokens.length) return false;
  if (
    tokens.length === 1 &&
    tokens[0].type === "identifier" &&
    /^(?:ethers\.)?MaxUint(?:160|256)$/i.test(tokens[0].value)
  ) return tokens[0].value.toLowerCase().endsWith(String(width));

  if (tokens.length === 3 && tokens[0].type === "identifier" && tokens[1].value === "." &&
    /^(?:MaxUint160|MaxUint256)$/i.test(tokens[2].value)) {
    return tokens[2].value.toLowerCase().endsWith(String(width));
  }

  const expression = tokens.filter((token) => !["(", ")"].includes(token.value));
  if (expression.length === 1 && ["number", "string"].includes(expression[0].type)) {
    return literalBigInt(expression[0]) === UINT_MAX[width];
  }

  if (
    expression.length === 5 &&
    literalBigInt(expression[0]) === 2n &&
    expression[1].value === "**" &&
    literalBigInt(expression[2]) === 256n &&
    expression[3].value === "-" &&
    literalBigInt(expression[4]) === 1n
  ) return width === 256;

  if (
    expression.length === 5 &&
    literalBigInt(expression[0]) === 2n &&
    expression[1].value === "**" &&
    literalBigInt(expression[2]) === BigInt(width) &&
    expression[3].value === "-" &&
    literalBigInt(expression[4]) === 1n
  ) return true;

  if (tokens.length === 1 && tokens[0].type === "identifier" && bindings.has(tokens[0].value)) {
    const name = tokens[0].value;
    if (seen.has(name)) return false;
    const nextSeen = new Set(seen);
    nextSeen.add(name);
    return isMaximumExpression(bindings.get(name), width, bindings, nextSeen);
  }
  return false;
}

function constantBindings(tokens) {
  const bindings = new Map();
  for (let index = 0; index < tokens.length - 3; index += 1) {
    if (!["const", "let", "var"].includes(tokens[index].value) ||
      tokens[index + 1].type !== "identifier" || tokens[index + 2].value !== "=") continue;
    let end = index + 3;
    let depth = 0;
    for (; end < tokens.length; end += 1) {
      const value = tokens[end].value;
      if (["(", "[", "{"].includes(value)) depth += 1;
      else if ([")", "]", "}"].includes(value)) {
        if (depth === 0) break;
        depth -= 1;
      } else if ([";", ","].includes(value) && depth === 0) break;
    }
    const expression = tokens.slice(index + 3, end);
    if ([160, 256].some((width) => isMaximumExpression(expression, width, bindings))) {
      bindings.set(tokens[index + 1].value, expression);
    }
  }
  return bindings;
}

function objectBindings(tokens) {
  const bindings = new Map();
  for (let index = 0; index < tokens.length - 3; index += 1) {
    if (!["const", "let", "var"].includes(tokens[index].value) ||
      tokens[index + 1].type !== "identifier" ||
      tokens[index + 2].value !== "=" ||
      tokens[index + 3].value !== "{") continue;
    const close = matchingToken(tokens, index + 3, "{", "}");
    if (close < tokens.length) bindings.set(tokens[index + 1].value, tokens.slice(index + 3, close + 1));
  }
  return bindings;
}

function expandObjectBindings(tokens, bindings, seen = new Set()) {
  const expanded = [];
  for (const token of tokens) {
    const replacement = token.type === "identifier" ? bindings.get(token.value) : null;
    if (!replacement || seen.has(token.value)) {
      expanded.push(token);
      continue;
    }
    const nextSeen = new Set(seen);
    nextSeen.add(token.value);
    expanded.push(...expandObjectBindings(replacement, bindings, nextSeen));
  }
  return expanded;
}

function maximumWidth(tokens, bindings) {
  if (isMaximumExpression(tokens, 256, bindings)) return 256;
  if (isMaximumExpression(tokens, 160, bindings)) return 160;
  return null;
}

function literalValue(tokens) {
  const value = unwrap(tokens);
  if (value.length === 1 && value[0].type === "string") return value[0].value;
  if (value.length === 1 && value[0].type === "identifier") return value[0].value;
  return null;
}

function addFinding(findings, source, filePath, offset, description) {
  const { line, column } = locationAt(source, offset);
  findings.push({
    checkId: "Y1",
    level: "YELLOW",
    filePath,
    line,
    column,
    evidence: `${description} at line ${line}, column ${column}`.slice(0, MAX_EVIDENCE_LENGTH),
  });
}

function likelyNftReceiver(tokens, methodIndex) {
  const receiver = tokens[methodIndex - 2]?.value?.toLowerCase();
  return receiver === "nft" || receiver === "erc721" || receiver?.includes("erc721") || receiver?.includes("nft");
}

function approvalFindings(source, filePath, sourceOffset, locationSource, findings) {
  const tokens = tokenize(source);
  const bindings = constantBindings(tokens);
  for (let index = 0; index < tokens.length; index += 1) {
    const method = tokens[index].value;
    if (!["approve", "increaseAllowance", "setApprovalForAll"].includes(method) ||
      tokens[index + 1]?.value !== "(" || tokens[index - 1]?.value !== ".") continue;
    if (method === "approve" && likelyNftReceiver(tokens, index)) continue;
    const args = callArguments(tokens, index + 1);
    let evidence = "";
    if (method === "setApprovalForAll" && literalValue(args[1]) === "true") {
      evidence = "NFT setApprovalForAll(operator, true)";
    } else if (["approve", "increaseAllowance"].includes(method) && args[1]) {
      const width = maximumWidth(args[1], bindings);
      if (width === 256) evidence = `ERC-20 ${method} with maximum uint256 allowance`;
    }
    if (evidence) {
      addFinding(findings, locationSource, filePath, tokens[index].start + sourceOffset, evidence);
    }
  }

  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== "writeContract" || tokens[index + 1]?.value !== "(") continue;
    const args = callArguments(tokens, index + 1);
    const properties = objectProperties(args[0] ?? []);
    const method = literalValue(properties.get("functionName") ?? []);
    const values = arrayValues(properties.get("args") ?? []);
    let evidence = "";
    if (method === "setApprovalForAll" && literalValue(values[1]) === "true") {
      evidence = "NFT setApprovalForAll(operator, true) via writeContract";
    } else if (["approve", "increaseAllowance"].includes(method) && maximumWidth(values[1] ?? [], bindings) === 256) {
      evidence = `ERC-20 ${method} with maximum uint256 allowance via writeContract`;
    }
    if (evidence) addFinding(findings, locationSource, filePath, tokens[index].start + sourceOffset, evidence);
  }

  transactionMetadataFindings(tokens, bindings, source, filePath, sourceOffset, locationSource, findings);
  permitFindings(tokens, bindings, source, filePath, sourceOffset, locationSource, findings);
}

function transactionMetadataFindings(tokens, bindings, source, filePath, sourceOffset, locationSource, findings) {
  for (let index = 0; index < tokens.length; index += 1) {
    if (!["sendTransaction", "eth_sendTransaction"].includes(tokens[index].value)) continue;
    if (tokens[index].value === "sendTransaction" && tokens[index + 1]?.value !== "(") continue;
    const openIndex = tokens[index].value === "sendTransaction" ? index + 1 : tokens.findIndex((token, tokenIndex) =>
      tokenIndex > index && token.value === "{" &&
      tokens.slice(index, tokenIndex).some((part) => part.value === "params"));
    if (openIndex < 0) continue;
    const args = tokens[index].value === "sendTransaction"
      ? callArguments(tokens, openIndex)
      : [tokens.slice(openIndex, matchingToken(tokens, openIndex, "{", "}") + 1)];
    const properties = objectProperties(args[0] ?? []);
    const method = literalValue(properties.get("functionName") ?? properties.get("method") ?? []);
    const values = arrayValues(properties.get("args") ?? []);
    const metadataEvidence = approvalMetadataEvidence(method, values, bindings, "in transaction request");
    const encodedEvidence = encodedApprovalEvidence(args[0] ?? [], bindings);
    const evidence = metadataEvidence || encodedEvidence;
    if (evidence) addFinding(findings, locationSource, filePath, tokens[index].start + sourceOffset, evidence);
  }
}

function approvalMetadataEvidence(method, values, bindings, suffix) {
  if (method === "setApprovalForAll" && literalValue(values[1]) === "true") {
    return `NFT setApprovalForAll(operator, true) ${suffix}`;
  }
  if (["approve", "increaseAllowance"].includes(method) && maximumWidth(values[1] ?? [], bindings) === 256) {
    return `ERC-20 ${method} with maximum uint256 allowance ${suffix}`;
  }
  return "";
}

function encodedApprovalEvidence(tokens, bindings) {
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== "encodeFunctionData" || tokens[index + 1]?.value !== "(") continue;
    const options = objectProperties(callArguments(tokens, index + 1)[0] ?? []);
    const method = literalValue(options.get("functionName") ?? []);
    const values = arrayValues(options.get("args") ?? []);
    const evidence = approvalMetadataEvidence(method, values, bindings, "in encoded transaction data");
    if (evidence) return evidence;
  }
  return "";
}

function permitType(tokens) {
  const isPermitName = (value) => /^Permit(?:2|Single|Batch|Transfer|Witness|$)/i.test(value ?? "");
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== "{") continue;
    const close = matchingToken(tokens, index, "{", "}");
    const properties = objectProperties(tokens.slice(index, close + 1));
    const primaryType = literalValue(properties.get("primaryType") ?? []);
    if (isPermitName(primaryType)) return /^Permit(?:2|Single|Batch|Transfer|Witness)/i.test(primaryType) ? "Permit2" : "Permit";
    const types = objectProperties(properties.get("types") ?? []);
    const typedPermit = [...types.keys()].find(isPermitName);
    if (typedPermit) return /^Permit(?:2|Single|Batch|Transfer|Witness)/i.test(typedPermit) ? "Permit2" : "Permit";
    const directPermit = [...properties.keys()].find(isPermitName);
    if (directPermit) return /^Permit(?:2|Single|Batch|Transfer|Witness)/i.test(directPermit) ? "Permit2" : "Permit";
  }
  return null;
}

function parseJsonString(token) {
  if (token?.type !== "string" || !/^\s*[{[]/.test(token.value)) return null;
  try {
    return JSON.parse(token.value);
  } catch {
    return null;
  }
}

function jsonPermitType(value) {
  if (!value || typeof value !== "object") return null;
  const isPermitName = (name) => /^Permit(?:2|Single|Batch|Transfer|Witness|$)/i.test(name ?? "");
  const inspect = (item) => {
    if (Array.isArray(item)) {
      for (const child of item) {
        const found = inspect(child);
        if (found) return found;
      }
      return null;
    }
    if (!item || typeof item !== "object") return null;
    if (isPermitName(item.primaryType)) {
      return /^Permit(?:2|Single|Batch|Transfer|Witness)/i.test(item.primaryType) ? "Permit2" : "Permit";
    }
    if (item.types && typeof item.types === "object") {
      const type = Object.keys(item.types).find(isPermitName);
      if (type) return /^Permit(?:2|Single|Batch|Transfer|Witness)/i.test(type) ? "Permit2" : "Permit";
    }
    if (item.domain?.name === "Permit2" && typeof item.message === "object") {
      return "Permit2";
    }
    for (const child of Object.values(item)) {
      const found = inspect(child);
      if (found) return found;
    }
    return null;
  };
  const found = inspect(value);
  if (found) return found;
  return null;
}

function permitFindings(tokens, bindings, source, filePath, sourceOffset, locationSource, findings) {
  const signMethods = new Set(["signTypedData", "_signTypedData"]);
  const objectValues = objectBindings(tokens);
  const seen = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    const method = tokens[index].value;
    if (!signMethods.has(method) || tokens[index].type !== "identifier" || tokens[index + 1]?.value !== "(") continue;
    const relevantTokens = expandObjectBindings(callArguments(tokens, index + 1).flat(), objectValues);
    addPermitFinding(tokens, bindings, relevantTokens, index, seen, source, filePath, sourceOffset, locationSource, findings);
  }

  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== "request" || tokens[index].type !== "identifier" || tokens[index + 1]?.value !== "(") continue;
    const request = objectProperties(callArguments(tokens, index + 1)[0] ?? []);
    const requestMethod = literalValue(request.get("method") ?? []);
    if (!/^eth_signTypedData(?:_v[34])?$/i.test(requestMethod ?? "")) continue;
    addPermitFinding(
      tokens,
      bindings,
      expandObjectBindings(request.get("params") ?? [], objectValues),
      index,
      seen,
      source,
      filePath,
      sourceOffset,
      locationSource,
      findings,
    );
  }
}

function addPermitFinding(tokens, bindings, relevantTokens, offsetIndex, seen, source, filePath, sourceOffset, locationSource, findings) {
  let permit = permitType(relevantTokens);
  if (!permit) {
    for (const token of relevantTokens) {
      const parsed = jsonPermitType(parseJsonString(token));
      if (parsed) {
        permit = parsed;
        break;
      }
    }
  }
  if (!permit) return;

  let allowance = "";
  for (let tokenIndex = 0; tokenIndex < relevantTokens.length; tokenIndex += 1) {
    const token = relevantTokens[tokenIndex];
    if (!["amount", "value"].includes(token.value) || relevantTokens[tokenIndex + 1]?.value !== ":") continue;
    let end = tokenIndex + 2;
    while (end < relevantTokens.length && ![",", "}", "]"].includes(relevantTokens[end].value)) end += 1;
    const width = maximumWidth(relevantTokens.slice(tokenIndex + 2, end), bindings);
    if (width) allowance = ` with maximum uint${width} allowance`;
  }
  for (const token of relevantTokens) {
    const parsed = jsonPermitType(parseJsonString(token));
    if (!parsed) continue;
    if (/"amount"\s*:\s*"?0x[fF]{40}"?/i.test(token.value)) allowance = " with maximum uint160 allowance";
    if (/"(?:amount|value)"\s*:\s*"?0x[fF]{64}"?/i.test(token.value)) allowance = " with maximum uint256 allowance";
  }
  const key = `${tokens[offsetIndex].start}:${permit}`;
  if (seen.has(key)) return;
  seen.add(key);
  addFinding(
    findings,
    locationSource,
    filePath,
    tokens[offsetIndex].start + sourceOffset,
    `${permit} typed-data wallet permission request${allowance}`,
  );
}

function inlineScripts(source) {
  const scripts = [];
  const pattern = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let match;
  while ((match = pattern.exec(source))) {
    const preceding = source.slice(0, match.index);
    if ((preceding.match(/<!--/g)?.length ?? 0) > (preceding.match(/-->/g)?.length ?? 0)) continue;
    scripts.push({ content: match[1], offset: match.index + match[0].indexOf(match[1]) });
  }
  return scripts;
}

function analyzeJavaScript(source, filePath, findings, sourceOffset = 0, locationSource = source) {
  approvalFindings(source, filePath, sourceOffset, locationSource, findings);
}

export function detectY1({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Y1 requires a file path and decoded text content");
  }
  if (!Y1_CHECK?.implemented || Y1_CHECK.level !== "YELLOW") {
    throw new Error("Y1 is not registered as implemented");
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

export async function scanVerifiedSiteFilesForY1(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "Y1",
    detector: detectY1,
  });
}
