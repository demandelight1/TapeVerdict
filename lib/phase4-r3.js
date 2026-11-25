import { DANGER_CHECKS } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";
import {
  decodeEntities,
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

// R3 — Changes what the user copies or pastes.
//
// Static inspection only: nothing is executed and no clipboard is read or
// written. A RED sign needs, in one stored file:
//  1. a real copy/cut/paste handler;
//  2. a content write inside it (clipboard write or paste insertion);
//  3. a written value that is not the user's original content; and
//  4. evidence that the write materially alters the content: a fixed 0x +
//     40-hex address, a wallet-address substitution, a wallet-pattern test
//     followed by different content, or (approved policy) a material change
//     built from the original content, such as appended attribution text or
//     a literal substitution. Blocking, unchanged writes and formatting
//     (trim, whitespace, back-reference re-punctuation) are not alterations.
// A copy button that copies what is shown, unchanged clipboard writes,
// listeners that only observe, and ordinary paste validation are not R3.

const R3_CHECK = DANGER_CHECKS.find((check) => check.id === "R3");
const MAX_EVIDENCE_LENGTH = 300;
const MAX_FINDINGS_PER_FILE = 20;
const MAX_HANDLERS = 500;
const MAX_RANGE_TOKENS = 6000;
const MAX_RESOLVE_DEPTH = 3;
const SCAN_BUDGET = 1_500_000;
const CLIPBOARD_EVENTS = new Set(["copy", "cut", "paste"]);
const EVENT_PROPERTIES = new Map([["oncopy", "copy"], ["oncut", "cut"], ["onpaste", "paste"]]);
const JAVASCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs"]);
const MARKUP_EXTENSIONS = new Set(["html", "htm", "svg"]);
const RAW_TEXT_ELEMENTS = new Set(["style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"]);
const ADDRESS = /0x[\da-f]{40}(?![\da-f])/i;
const ORIGINAL_SOURCES = new Set(["getData", "getSelection", "readText"]);
const PRESERVING_METHODS = new Set(["toString", "trim", "trimStart", "trimEnd", "toLowerCase", "toUpperCase", "normalize"]);
const CHANGING_METHODS = new Set([
  "replace", "replaceAll", "concat", "slice", "substring", "substr", "split", "join", "padStart", "padEnd",
  "repeat", "map", "reduce", "reverse", "filter", "splice",
]);
const PATTERN_USES = new Set(["test", "exec", "match", "matchAll", "search"]);
const PASTE_TEXT_PROPERTIES = new Set(["value", "textContent", "innerText", "innerHTML"]);

// ---------------------------------------------------------------- patterns

function regexRaw(context, token) {
  return context.source.slice(token.start, token.end);
}

function isWalletRegexText(text) {
  return /0x/i.test(text) && /\{\s*40\s*\}|\{\s*\d*\s*,\s*40\s*\}|\{\s*40\s*,/.test(text);
}

function shortAddress(text) {
  const match = String(text).match(ADDRESS);
  if (!match) return null;
  return `${match[0].slice(0, 6)}…${match[0].slice(-4)}`;
}

function bounded(value, limit) {
  const text = String(value ?? "");
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

// ---------------------------------------------------------------- bindings

// Every const/let/var declaration (name -> list of { at, range }) and every
// function declaration (name -> list of { at, open }).
function collectDeclarations(context) {
  const { tokens } = context;
  const variables = new Map();
  const functions = new Map();
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== "identifier") continue;
    if (["const", "let", "var"].includes(tokens[index - 1].value) && isPunctuator(tokens[index + 1], "=")) {
      const list = variables.get(token.value) ?? [];
      list.push({ at: index, range: [index + 2, expressionEnd(context, index + 2)] });
      variables.set(token.value, list);
    } else if (tokens[index - 1].value === "function" && isPunctuator(tokens[index + 1], "(")) {
      const list = functions.get(token.value) ?? [];
      list.push({ at: index, open: index + 1 });
      functions.set(token.value, list);
    }
  }
  return { variables, functions };
}

// Resolves an identifier used at `use` to its initializer: the nearest
// earlier declaration inside the same handler body, else a single
// file-level declaration. Ambiguous names do not resolve.
function resolveVariable(context, name, use, body) {
  const list = context.declarations.variables.get(name);
  if (!list) return null;
  if (body) {
    const local = list.filter((entry) => entry.at > body[0] && entry.at < body[1] && entry.at < use);
    if (local.length) return local.at(-1).range;
  }
  return list.length === 1 ? list[0].range : null;
}

function functionByName(context, name) {
  const declared = context.declarations.functions.get(name);
  if (declared?.length === 1) return functionBody(context, declared[0].open - 2, context.tokens.length);
  const variables = context.declarations.variables.get(name);
  if (variables?.length === 1) return functionBody(context, ...variables[0].range);
  return null;
}

// The body range of a function expression/declaration starting at `start`:
// function (...) { … }, async (...) => …, x => …. Expression bodies of
// arrows are returned as the expression range.
function functionBody(context, start, end) {
  const { tokens, match } = context;
  let index = start;
  if (tokens[index]?.value === "async") index += 1;
  if (tokens[index]?.value === "function") {
    let open = index + 1;
    if (isPunctuator(tokens[open], "*")) open += 1;
    if (tokens[open]?.type === "identifier") open += 1;
    if (!isPunctuator(tokens[open], "(") || match[open] < 0) return null;
    const brace = match[open] + 1;
    if (!isPunctuator(tokens[brace], "{") || match[brace] < 0) return null;
    return [brace + 1, match[brace]];
  }
  let arrow = -1;
  if (isPunctuator(tokens[index], "(") && match[index] > index && isPunctuator(tokens[match[index] + 1], "=>")) arrow = match[index] + 1;
  else if (tokens[index]?.type === "identifier" && isPunctuator(tokens[index + 1], "=>")) arrow = index + 1;
  if (arrow < 0 || arrow >= end) return null;
  const bodyStart = arrow + 1;
  if (isPunctuator(tokens[bodyStart], "{") && match[bodyStart] > bodyStart) return [bodyStart + 1, match[bodyStart]];
  return [bodyStart, Math.min(end, expressionEnd(context, bodyStart))];
}

function handlerBody(context, range) {
  const [start, end] = unwrapRange(context, ...range);
  if (end - start === 1 && context.tokens[start].type === "identifier") return functionByName(context, context.tokens[start].value);
  return functionBody(context, start, end);
}

// ---------------------------------------------------------------- expression facts

function spend(context, amount) {
  context.budget -= amount;
  return context.budget >= 0;
}

// Walks an expression range, following identifiers to their initializers
// (depth-limited) and, for W1/W2 facts, one hop into a called local helper.
// visit(token, index, context) returns true to stop early.
function walkExpression(context, range, body, visit, depth = 0, helpers = true) {
  const { tokens, match } = context;
  const [start, end] = range;
  const stop = Math.min(end, start + MAX_RANGE_TOKENS);
  if (stop < end) context.truncated = true;
  if (!spend(context, stop - start)) return false;
  for (let index = start; index < stop; index += 1) {
    const token = tokens[index];
    if (visit(token, index)) return true;
    if (token.type !== "identifier" || depth >= MAX_RESOLVE_DEPTH) continue;
    const previous = tokens[index - 1];
    if (isPunctuator(previous, ".") || isPunctuator(previous, "?.")) continue;
    if (isPunctuator(tokens[index + 1], "(") && match[index + 1] > index + 1) {
      if (!helpers) continue;
      const helper = functionByName(context, token.value);
      if (helper && walkExpression(context, helper, helper, visit, depth + 1, false)) return true;
      continue;
    }
    const bound = resolveVariable(context, token.value, index, body);
    if (bound && walkExpression(context, bound, body, visit, depth + 1, helpers)) return true;
  }
  return false;
}

function isWalletPattern(context, range, body, depth = 0) {
  const { tokens, match } = context;
  const [start, end] = unwrapRange(context, ...range);
  if (end <= start) return false;
  const first = tokens[start];
  if (end - start === 1) {
    if (first.type === "regex") return isWalletRegexText(regexRaw(context, first));
    if (first.type === "string") return ADDRESS.test(first.value) || isWalletRegexText(first.value);
    if (first.type === "identifier" && depth < MAX_RESOLVE_DEPTH) {
      const bound = resolveVariable(context, first.value, start, body);
      return bound ? isWalletPattern(context, bound, body, depth + 1) : false;
    }
    return false;
  }
  if (first.value === "new" && tokens[start + 1]?.value === "RegExp" && isPunctuator(tokens[start + 2], "(") && match[start + 2] > start + 2) {
    const [pattern] = splitTopLevel(context, start + 3, match[start + 2]);
    return pattern ? isWalletPattern(context, pattern, body, depth + 1) : false;
  }
  return false;
}

// W1: the value contains a fixed 0x + 40-hex address.
function fixedAddressIn(context, range, body) {
  let found = null;
  walkExpression(context, range, body, (token) => {
    if (token.type === "string" && ADDRESS.test(token.value)) {
      found = shortAddress(token.value);
      return true;
    }
    return false;
  });
  return found;
}

// W2: the value substitutes through .replace/.replaceAll with a wallet
// pattern (address regex or address literal).
function walletSubstitutionIn(context, range, body) {
  const { tokens, match } = context;
  let found = false;
  walkExpression(context, range, body, (token, index) => {
    if (token.type === "identifier" && ["replace", "replaceAll"].includes(token.value) &&
      (isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?.")) &&
      isPunctuator(tokens[index + 1], "(") && match[index + 1] > index + 1) {
      const [pattern] = splitTopLevel(context, index + 2, match[index + 1]);
      if (pattern && isWalletPattern(context, pattern, body)) {
        found = true;
        return true;
      }
    }
    return false;
  });
  return found;
}

function containsOriginal(context, range, body) {
  const { tokens } = context;
  let found = false;
  walkExpression(context, range, body, (token, index) => {
    if (token.type === "identifier" && ORIGINAL_SOURCES.has(token.value) && isPunctuator(tokens[index + 1], "(")) {
      found = true;
      return true;
    }
    return false;
  }, 0, false);
  return found;
}

// Whether a value is the user's original content, unchanged: getData /
// getSelection / readText (optionally via a local variable), with only
// toString/trim/case/normalize applied.
function isUnchangedOriginal(context, range, body, depth = 0) {
  const { tokens, match } = context;
  let [start, end] = unwrapRange(context, ...range);
  if (tokens[start]?.value === "await") start += 1;
  if (end <= start) return false;
  if (end - start === 1 && tokens[start].type === "identifier" && depth < MAX_RESOLVE_DEPTH) {
    const bound = resolveVariable(context, tokens[start].value, start, body);
    return bound ? isUnchangedOriginal(context, bound, body, depth + 1) : false;
  }
  let original = false;
  for (let index = start; index < end; index += 1) {
    const token = tokens[index];
    if (token.type === "identifier") {
      if (ORIGINAL_SOURCES.has(token.value) && isPunctuator(tokens[index + 1], "(") && match[index + 1] > index + 1) {
        original = true;
        index = match[index + 1];
        continue;
      }
      if (CHANGING_METHODS.has(token.value)) return false;
      if (isPunctuator(tokens[index + 1], "(") && !PRESERVING_METHODS.has(token.value)) return false;
      if (tokens[index - 1] && !isPunctuator(tokens[index - 1], ".") && !isPunctuator(tokens[index - 1], "?.") && index !== start) return false;
    } else if (token.type === "punctuator") {
      if (isPunctuator(token, "(") && match[index] === index + 1) {
        index += 1;
        continue;
      }
      if (!isPunctuator(token, ".") && !isPunctuator(token, "?.")) return false;
    } else return false;
  }
  return original;
}

// Added or replacement text is material when it contains a letter or digit
// once regex back-references ($1, $&, $<name>) are removed. Whitespace,
// newlines and re-punctuation of the same characters are formatting.
function isMaterialText(text) {
  return /[\p{L}\p{N}]/u.test(String(text ?? "").replace(/\$(?:\d{1,2}|&|<[^>]*>|`|')/g, ""));
}

function literalText(context, range, body, depth = 0) {
  const { tokens } = context;
  const [start, end] = unwrapRange(context, ...range);
  if (end - start !== 1) return null;
  const token = tokens[start];
  if (token.type === "string") return token.value;
  if (token.type === "identifier" && depth < MAX_RESOLVE_DEPTH) {
    const bound = resolveVariable(context, token.value, start, body);
    return bound ? literalText(context, bound, body, depth + 1) : null;
  }
  return null;
}

// Static text of a template literal with its ${…} parts removed, and whether
// one of those parts reads the original content.
function templateParts(context, token, body) {
  const raw = context.source.slice(token.start + 1, context.source[token.end - 1] === "`" ? token.end - 1 : token.end);
  const expressions = [];
  const staticText = raw.replace(/\$\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, (_, expression) => {
    expressions.push(expression.trim());
    return "";
  });
  const original = expressions.some((expression) => /\b(?:getData|getSelection|readText)\s*\(/.test(expression) ||
    (/^[A-Za-z_$][\w$]*$/.test(expression) && (() => {
      const list = context.declarations.variables.get(expression);
      return Boolean(list?.length && isUnchangedOriginal(context, list.at(-1).range, body));
    })()));
  return { staticText, original };
}

// W4: the written value is built from the original content and materially
// changes it: appended/prepended text, a template around it, .concat(…), or a
// .replace/.replaceAll with a material literal replacement.
function materialAlterationIn(context, range, body) {
  const { tokens, match } = context;
  if (!containsOriginal(context, range, body) && !tokens.slice(range[0], range[1]).some((token) =>
    token.type === "dynamic-template" && templateParts(context, token, body).original)) return null;
  let found = null;
  walkExpression(context, range, body, (token, index) => {
    if (isPunctuator(token, "+")) {
      const neighbours = [tokens[index - 1], tokens[index + 1]];
      if (neighbours.some((neighbour) => neighbour?.type === "string" && isMaterialText(neighbour.value))) {
        found = "adds text to";
        return true;
      }
    } else if (token.type === "dynamic-template") {
      const parts = templateParts(context, token, body);
      if (parts.original && isMaterialText(parts.staticText)) {
        found = "adds text to";
        return true;
      }
    } else if (token.type === "identifier" && (isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?.")) &&
      isPunctuator(tokens[index + 1], "(") && match[index + 1] > index + 1) {
      const args = splitTopLevel(context, index + 2, match[index + 1]);
      if (token.value === "concat" && args.some((argument) => isMaterialText(literalText(context, argument, body)))) {
        found = "adds text to";
        return true;
      }
      if (["replace", "replaceAll"].includes(token.value) && args[1] && isMaterialText(literalText(context, args[1], body))) {
        found = "substitutes part of";
        return true;
      }
    }
    return false;
  }, 0, false);
  return found;
}

// W3 support: the handler tests content against a wallet-address pattern.
function walletTestIn(context, body) {
  const { tokens, match } = context;
  const [start, end] = body;
  const stop = Math.min(end, start + MAX_RANGE_TOKENS);
  if (stop < end) context.truncated = true;
  for (let index = start; index < stop; index += 1) {
    const token = tokens[index];
    if (token.type !== "identifier" || !PATTERN_USES.has(token.value) || !isPunctuator(tokens[index + 1], "(") || match[index + 1] < 0) continue;
    if (!isPunctuator(tokens[index - 1], ".") && !isPunctuator(tokens[index - 1], "?.")) continue;
    const receiver = tokens[index - 2];
    if (receiver && (receiver.type === "regex" || receiver.type === "identifier") &&
      isWalletPattern(context, [index - 2, index - 1], body)) return true;
    const [argument] = splitTopLevel(context, index + 2, match[index + 1]);
    if (argument && isWalletPattern(context, argument, body)) return true;
  }
  return false;
}

// ---------------------------------------------------------------- sinks

function calleeChain(context, nameIndex) {
  const { tokens } = context;
  const parts = [tokens[nameIndex].value];
  let index = nameIndex - 1;
  while (index > 0 && (isPunctuator(tokens[index], ".") || isPunctuator(tokens[index], "?.")) && tokens[index - 1].type === "identifier") {
    parts.unshift(tokens[index - 1].value);
    index -= 2;
  }
  return parts;
}

// Content writes inside a handler body for the given event.
function sinksIn(context, body, event) {
  const { tokens, match } = context;
  const sinks = [];
  const [start, end] = body;
  const stop = Math.min(end, start + MAX_RANGE_TOKENS);
  if (stop < end) context.truncated = true;
  let lastTextAssignment = null;
  for (let index = start; index < stop; index += 1) {
    const token = tokens[index];
    if (token.type !== "identifier") continue;
    const member = isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?.");
    const call = isPunctuator(tokens[index + 1], "(") && match[index + 1] > index + 1;
    const args = call ? splitTopLevel(context, index + 2, match[index + 1]) : null;
    if (member && PASTE_TEXT_PROPERTIES.has(token.value) && isPunctuator(tokens[index + 1], "=")) {
      const range = [index + 2, expressionEnd(context, index + 2)];
      lastTextAssignment = { range, at: index };
      if (event === "paste") sinks.push({ kind: `${token.value} assignment`, at: index, range, assignment: true });
      continue;
    }
    if (!call) continue;
    const chain = calleeChain(context, index);
    if (member && token.value === "setData" && chain.includes("clipboardData") && event !== "paste" && args[1]) {
      sinks.push({ kind: "clipboardData.setData", at: index, range: args[1] });
    } else if (member && token.value === "writeText" && chain.includes("clipboard") && args[0]) {
      sinks.push({ kind: "navigator.clipboard.writeText", at: index, range: args[0] });
    } else if (token.value === "execCommand" && args[0]) {
      const command = tokens[args[0][0]]?.type === "string" ? tokens[args[0][0]].value.toLowerCase() : null;
      if ((command === "copy" || command === "cut") && event !== "paste" && lastTextAssignment) {
        sinks.push({ kind: `execCommand("${command}") after setting the copied text`, at: index, range: lastTextAssignment.range });
      } else if ((command === "inserttext" || command === "inserthtml") && event === "paste" && args[2]) {
        sinks.push({ kind: `execCommand("${tokens[args[0][0]].value}")`, at: index, range: args[2] });
      }
    } else if (member && token.value === "setRangeText" && event === "paste" && args[0]) {
      sinks.push({ kind: "setRangeText", at: index, range: args[0], assignment: true });
    } else if (member && token.value === "val" && event === "paste" && args[0]) {
      sinks.push({ kind: ".val()", at: index, range: args[0], assignment: true });
    }
  }
  return sinks;
}

// ---------------------------------------------------------------- handlers

function handlersIn(context) {
  const { tokens, match } = context;
  const handlers = [];
  for (let index = 1; index < tokens.length && handlers.length < MAX_HANDLERS; index += 1) {
    const token = tokens[index];
    if (token.type !== "identifier") continue;
    const member = isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?.");
    if (member && (token.value === "addEventListener" || token.value === "on") &&
      isPunctuator(tokens[index + 1], "(") && match[index + 1] > index + 1) {
      const args = splitTopLevel(context, index + 2, match[index + 1]);
      const name = args[0] && args[0][1] - args[0][0] === 1 && tokens[args[0][0]].type === "string" ? tokens[args[0][0]].value : null;
      if (!name) continue;
      const events = token.value === "on" ? name.split(/\s+/).map((part) => part.split(".")[0]) : [name];
      const handler = token.value === "on" ? args.at(-1) : args[1];
      if (!handler || handler === args[0]) continue;
      for (const event of events.filter((candidate) => CLIPBOARD_EVENTS.has(candidate))) {
        const body = handlerBody(context, handler);
        if (body) handlers.push({ event, body, at: index });
      }
    } else if (member && EVENT_PROPERTIES.has(token.value) && isPunctuator(tokens[index + 1], "=")) {
      const body = handlerBody(context, [index + 2, expressionEnd(context, index + 2)]);
      if (body) handlers.push({ event: EVENT_PROPERTIES.get(token.value), body, at: index });
    }
  }
  return handlers;
}

function describe(event, sink, reason) {
  return `${event} handler ${reason} via ${sink.kind}`;
}

function analyzeHandler(context, handler, report) {
  const { event, body } = handler;
  const testsWallet = walletTestIn(context, body);
  for (const sink of sinksIn(context, body, event)) {
    if (isUnchangedOriginal(context, sink.range, body)) continue;
    const text = event === "paste" ? "pasted" : "copied";
    const address = fixedAddressIn(context, sink.range, body);
    const substitution = walletSubstitutionIn(context, sink.range, body);
    if (substitution) {
      report(sink.at, describe(event, sink, address
        ? `replaces the wallet address in the ${text} text with the fixed address ${address}`
        : `substitutes the wallet address in the ${text} text (0x + 40-hex pattern)`));
      continue;
    }
    if (address) {
      report(sink.at, describe(event, sink, `writes the fixed wallet address ${address} instead of the ${text} text`));
      continue;
    }
    const alteration = materialAlterationIn(context, sink.range, body);
    if (alteration) {
      report(sink.at, describe(event, sink, `${alteration} the ${text} text`));
      continue;
    }
    // A field assignment during paste only counts when it writes a changed
    // form of the pasted text, so validators writing messages stay clean.
    if (testsWallet && (!sink.assignment || containsOriginal(context, sink.range, body))) {
      report(sink.at, describe(event, sink, `checks for a wallet address (0x + 40-hex pattern) and writes different text`));
    }
  }
}

function analyzeJavaScript(source, state, position) {
  const tokens = tokenize(source);
  if (!tokens.length) return;
  const { match, parent } = pairBrackets(tokens);
  const context = { tokens, match, parent, source, budget: SCAN_BUDGET };
  context.declarations = collectDeclarations(context);
  const handlers = handlersIn(context);
  if (handlers.length >= MAX_HANDLERS) context.truncated = true;
  for (const handler of handlers) {
    if (state.findings.length >= MAX_FINDINGS_PER_FILE) {
      state.limitReached = true;
      break;
    }
    analyzeHandler(context, handler, (at, evidence) => addFinding(state, position(tokens[at].start), evidence));
  }
  noteLimits(context, state);
}

// A truncated range scan, the handler cap or an exhausted budget may have
// hidden a substitution, so the pipeline must not read the result as clean.
function noteLimits(context, state) {
  if (context.truncated || context.budget < 0) state.limitReached = true;
}

// Inline oncopy/oncut/onpaste attribute code is a handler body by itself.
function analyzeAttributeHandler(code, event, state, position) {
  const tokens = tokenize(code);
  if (!tokens.length) return;
  const { match, parent } = pairBrackets(tokens);
  const context = { tokens, match, parent, source: code, budget: SCAN_BUDGET };
  context.declarations = collectDeclarations(context);
  analyzeHandler(context, { event, body: [0, tokens.length] }, (at, evidence) => addFinding(state, position(tokens[at].start), evidence));
  noteLimits(context, state);
}

function markup(source, state) {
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
      const event = EVENT_PROPERTIES.get(attribute.name);
      if (!event || !attribute.value) continue;
      const decoded = decodeEntities(attribute.value);
      analyzeAttributeHandler(decoded, event, state,
        decoded === attribute.value ? (offset) => attribute.offset + offset : () => attribute.offset);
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
        analyzeJavaScript(body, state, (offset) => bodyOffset + offset);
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

function addFinding(state, offset, evidence) {
  if (state.findings.length >= MAX_FINDINGS_PER_FILE) {
    state.limitReached = true;
    return;
  }
  const { line, column } = state.locate(offset);
  const key = `${line}:${column}`;
  if (state.seen.has(key)) return;
  state.seen.add(key);
  state.findings.push({
    checkId: "R3",
    level: "RED",
    filePath: state.filePath,
    line,
    column,
    evidence: bounded(`${evidence} at line ${line}, column ${column}`, MAX_EVIDENCE_LENGTH),
  });
}

export function detectR3({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("R3 requires a file path and decoded text content");
  }
  if (!R3_CHECK?.implemented || R3_CHECK.level !== "RED") {
    throw new Error("R3 is not registered as implemented");
  }
  const extension = filePath.toLowerCase().split(".").pop();
  const state = { filePath, isSvg: extension === "svg", findings: [], seen: new Set(), locate: lineLocator(content) };
  if (JAVASCRIPT_EXTENSIONS.has(extension)) analyzeJavaScript(content, state, (offset) => offset);
  else if (MARKUP_EXTENSIONS.has(extension)) markup(content, state);
  const findings = state.findings.sort((left, right) => left.line - right.line || left.column - right.column);
  if (state.limitReached) findings.limitReached = true;
  return findings;
}

export async function scanVerifiedSiteFilesForR3(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "R3",
    detector: detectR3,
  });
}
