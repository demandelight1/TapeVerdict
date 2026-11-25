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

// Removes enclosing parenthesis pairs that wrap the whole sequence. One linear
// pass pairs the parentheses (counting only "(" and ")", as matchingToken
// does), then layers are peeled while the outer pair encloses everything. This
// gives the same result as repeatedly calling matchingToken, without the
// quadratic cost on deeply parenthesized input.
function unwrap(tokens) {
  if (tokens[0]?.value !== "(") return tokens;
  const match = new Int32Array(tokens.length).fill(-1);
  const open = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value === "(") open.push(index);
    else if (tokens[index].value === ")" && open.length) match[open.pop()] = index;
  }
  let start = 0;
  let end = tokens.length - 1;
  while (start < end && tokens[start].value === "(" && match[start] === end) {
    start += 1;
    end -= 1;
  }
  return start === 0 ? tokens : tokens.slice(start, end + 1);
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

// Follows identifier bindings iteratively (a long chain of constants cannot
// exhaust the stack); each name is followed at most once, as before.
function isMaximumExpression(input, width, bindings) {
  const seen = new Set();
  let current = input;
  for (;;) {
    const result = maximumExpressionStep(current, width, bindings);
    if (result !== NEXT_BINDING) return result;
    const name = unwrap(current)[0].value;
    if (seen.has(name)) return false;
    seen.add(name);
    current = bindings.get(name);
  }
}

const NEXT_BINDING = Symbol("next binding");

function maximumExpressionStep(input, width, bindings) {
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
    return NEXT_BINDING;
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

// Replaces identifiers bound to object literals with their tokens, recursively,
// in source order; a binding is not re-expanded inside its own expansion.
// Iterative with an explicit stack, and without spreading arrays into call
// arguments, so neither a large binding nor a long chain of bindings can
// exhaust the call stack. Active bindings are counted per name, which is
// equivalent to the previous per-path "seen" set. If the expansion would grow
// past MAX_EXPANDED_TOKENS, it stops and marks the analysis limited, so the
// check is recorded as LIMITED (incomplete), never as a clean result.
const MAX_EXPANDED_TOKENS = 2_000_000;

function expandObjectBindings(tokens, bindings, state) {
  const expanded = [];
  const active = new Map();
  const stack = [{ tokens, index: 0, name: null }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.index >= frame.tokens.length) {
      stack.pop();
      if (frame.name !== null) active.set(frame.name, active.get(frame.name) - 1);
      continue;
    }
    const token = frame.tokens[frame.index];
    frame.index += 1;
    const replacement = token.type === "identifier" ? bindings.get(token.value) : null;
    if (!replacement || (active.get(token.value) ?? 0) > 0) {
      if (expanded.length >= MAX_EXPANDED_TOKENS) {
        state.limitReached = true;
        return expanded;
      }
      expanded.push(token);
      continue;
    }
    active.set(token.value, (active.get(token.value) ?? 0) + 1);
    stack.push({ tokens: replacement, index: 0, name: token.value });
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

function approvalFindings(source, filePath, sourceOffset, locationSource, findings, state) {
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
  permitFindings(tokens, bindings, source, filePath, sourceOffset, locationSource, findings, state);
}

function transactionMetadataFindings(tokens, bindings, source, filePath, sourceOffset, locationSource, findings) {
  for (let index = 0; index < tokens.length; index += 1) {
    if (!["sendTransaction", "eth_sendTransaction"].includes(tokens[index].value)) continue;
    if (tokens[index].value === "sendTransaction" && tokens[index + 1]?.value !== "(") continue;
    const openIndex = tokens[index].value === "sendTransaction" ? index + 1 : firstBraceAfterParams(tokens, index);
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

// The first "{" after index that is preceded (from index on) by a "params"
// token: the same position the previous findIndex/slice search returned, found
// in one linear scan instead of re-slicing for every brace.
function firstBraceAfterParams(tokens, index) {
  let sawParams = false;
  for (let tokenIndex = index; tokenIndex < tokens.length; tokenIndex += 1) {
    if (tokenIndex > index && sawParams && tokens[tokenIndex].value === "{") return tokenIndex;
    if (tokens[tokenIndex].value === "params") sawParams = true;
  }
  return -1;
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

// Brace pairs for the whole sequence in one pass (counting only "{" and "}",
// like matchingToken). An unmatched "{" maps to tokens.length, as
// matchingToken returns.
function braceMatches(tokens) {
  const match = new Int32Array(tokens.length).fill(tokens.length);
  const open = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value === "{") open.push(index);
    else if (tokens[index].value === "}" && open.length) match[open.pop()] = index;
  }
  return match;
}

// Total tokens permitType may examine across all objects it inspects. Deeply
// nested input makes the sum of object sizes grow quickly; past this budget
// the analysis is marked limited (LIMITED, incomplete) rather than continuing
// without bound or returning a clean result.
const MAX_PERMIT_WORK = 20_000_000;

function permitType(tokens, state) {
  const isPermitName = (value) => /^Permit(?:2|Single|Batch|Transfer|Witness|$)/i.test(value ?? "");
  const match = braceMatches(tokens);
  let work = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== "{") continue;
    const close = match[index];
    work += Math.min(close, tokens.length - 1) - index + 1;
    if (work > MAX_PERMIT_WORK) {
      state.limitReached = true;
      return null;
    }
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
  // Depth-first, pre-order walk with an explicit stack (children pushed in
  // reverse so they are visited in their original order): the same visiting
  // order and first match as the previous recursive walk, without recursion
  // depth limits on deeply nested JSON.
  const stack = [value];
  while (stack.length) {
    const item = stack.pop();
    if (Array.isArray(item)) {
      for (let index = item.length - 1; index >= 0; index -= 1) stack.push(item[index]);
      continue;
    }
    if (!item || typeof item !== "object") continue;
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
    const children = Object.values(item);
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
  }
  return null;
}

function permitFindings(tokens, bindings, source, filePath, sourceOffset, locationSource, findings, state) {
  const signMethods = new Set(["signTypedData", "_signTypedData"]);
  const objectValues = objectBindings(tokens);
  const seen = new Set();
  for (let index = 0; index < tokens.length; index += 1) {
    const method = tokens[index].value;
    if (!signMethods.has(method) || tokens[index].type !== "identifier" || tokens[index + 1]?.value !== "(") continue;
    const relevantTokens = expandObjectBindings(callArguments(tokens, index + 1).flat(), objectValues, state);
    addPermitFinding(tokens, bindings, relevantTokens, index, seen, source, filePath, sourceOffset, locationSource, findings, state);
  }

  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value !== "request" || tokens[index].type !== "identifier" || tokens[index + 1]?.value !== "(") continue;
    const request = objectProperties(callArguments(tokens, index + 1)[0] ?? []);
    const requestMethod = literalValue(request.get("method") ?? []);
    if (!/^eth_signTypedData(?:_v[34])?$/i.test(requestMethod ?? "")) continue;
    addPermitFinding(
      tokens,
      bindings,
      expandObjectBindings(request.get("params") ?? [], objectValues, state),
      index,
      seen,
      source,
      filePath,
      sourceOffset,
      locationSource,
      findings,
      state,
    );
  }
}

function addPermitFinding(tokens, bindings, relevantTokens, offsetIndex, seen, source, filePath, sourceOffset, locationSource, findings, state) {
  let permit = permitType(relevantTokens, state);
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

function analyzeJavaScript(source, filePath, findings, state, sourceOffset = 0, locationSource = source) {
  approvalFindings(source, filePath, sourceOffset, locationSource, findings, state);
}

export function detectY1({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Y1 requires a file path and decoded text content");
  }
  if (!Y1_CHECK?.implemented || Y1_CHECK.level !== "YELLOW") {
    throw new Error("Y1 is not registered as implemented");
  }
  const findings = [];
  const state = { limitReached: false };
  const extension = filePath.toLowerCase().split(".").pop();
  if (JAVASCRIPT_EXTENSIONS.has(extension)) {
    analyzeJavaScript(content, filePath, findings, state);
  } else if (["html", "htm", "svg"].includes(extension)) {
    for (const script of inlineScripts(content)) {
      analyzeJavaScript(script.content, filePath, findings, state, script.offset, content);
    }
  }
  // A work limit may have hidden a finding: the pipeline records LIMITED.
  if (state.limitReached) findings.limitReached = true;
  return findings;
}

export async function scanVerifiedSiteFilesForY1(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "Y1",
    detector: detectY1,
  });
}
