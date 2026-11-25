import { DANGER_CHECKS } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";

// Y2 — Asks the wallet to sign raw, unreadable data.
//
// Static detection only. A finding is raised for a wallet JSON-RPC call site
// whose method is statically established to be exactly "eth_sign". Nothing is
// executed, rendered, connected or signed, and no request payload is recorded.
// When the method cannot be established confidently, no finding is raised.

const Y2_CHECK = DANGER_CHECKS.find((check) => check.id === "Y2");
const RAW_SIGN_METHOD = "eth_sign";
const MAX_EVIDENCE_LENGTH = 280;
const MAX_RECEIVER_LENGTH = 80;
const MAX_NAME_LENGTH = 40;
const MAX_RECEIVER_PARTS = 12;
const MAX_ALIAS_DEPTH = 4;
// Upper bound on alias-resolution work per analysed code block. When it is
// exhausted, unresolved names stay unresolved, so no finding can be invented.
const RESOLUTION_BUDGET = 4_000_000;

const JAVASCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs"]);
const MARKUP_EXTENSIONS = new Set(["html", "htm", "svg"]);
const WALLET_CALL_METHODS = new Set(["request", "send", "sendAsync"]);
const DECLARATION_KEYWORDS = new Set(["const", "let", "var"]);
const BINDING_KINDS = new Set(["const", "let", "var"]);
const PAYLOAD_METHOD_KEYS = new Set(["method", "request"]);
const OPENERS = new Map([["(", ")"], ["[", "]"], ["{", "}"]]);
const CLOSERS = new Set([")", "]", "}"]);
const STATEMENT_END_VALUES = new Set([",", ";", ")", "}", "]"]);
const CONTROL_HEAD_KEYWORDS = new Set(["if", "while", "for", "with"]);
const REGEX_PREFIX_KEYWORDS = new Set([
  "return", "case", "throw", "typeof", "void", "delete", "yield", "await", "in", "of",
  "new", "else", "do", "instanceof", "extends",
]);
const NON_PARAMETER_CALL_KEYWORDS = new Set([
  "if", "for", "while", "switch", "with", "return", "typeof", "void", "delete",
  "await", "yield", "new", "in", "of", "instanceof", "do", "else", "case", "throw",
  "super", "import",
]);
const MULTI_CHARACTER_OPERATORS = [
  ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=",
  "=>", "==", "!=", "<=", ">=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=",
  "&&", "||", "??", "?.", "**", "++", "--", "<<", ">>",
];
const ASSIGNMENT_OPERATORS = new Set([
  "=", "+=", "-=", "*=", "/=", "%=", "**=", "<<=", ">>=", ">>>=", "&=", "|=", "^=",
  "&&=", "||=", "??=",
]);
// JavaScript MIME types from the HTML standard, plus "" and "module".
const JAVASCRIPT_SCRIPT_TYPES = new Set([
  "", "module", "application/ecmascript", "application/javascript", "application/x-ecmascript",
  "application/x-javascript", "text/ecmascript", "text/javascript", "text/javascript1.0",
  "text/javascript1.1", "text/javascript1.2", "text/javascript1.3", "text/javascript1.4",
  "text/javascript1.5", "text/jscript", "text/livescript", "text/x-ecmascript", "text/x-javascript",
]);
const HTML_RAW_TEXT_ELEMENTS = new Set([
  "script", "style", "textarea", "title", "xmp", "noscript", "iframe", "noembed", "noframes",
]);
const SVG_RAW_TEXT_ELEMENTS = new Set(["script", "style"]);
const JAVASCRIPT_URL_ATTRIBUTES = new Set(["href", "xlink:href", "src", "action", "formaction"]);
const EVENT_HANDLER_ATTRIBUTES = new Set(`
  onabort onactivate onafterprint onanimationcancel onanimationend onanimationiteration
  onanimationstart onauxclick onbeforecopy onbeforecut onbeforeinput onbeforematch
  onbeforepaste onbeforeprint onbeforetoggle onbeforeunload onbegin onblur oncancel
  oncanplay oncanplaythrough onchange onclick onclose oncontextlost oncontextmenu
  oncontextrestored oncopy oncuechange oncut ondblclick ondrag ondragend ondragenter
  ondragexit ondragleave ondragover ondragstart ondrop ondurationchange onemptied onend
  onended onerror onfocus onfocusin onfocusout onformdata onfullscreenchange
  onfullscreenerror ongotpointercapture onhashchange oninput oninvalid onkeydown
  onkeypress onkeyup onlanguagechange onload onloadeddata onloadedmetadata onloadend
  onloadstart onlostpointercapture onmessage onmessageerror onmousedown onmouseenter
  onmouseleave onmousemove onmouseout onmouseover onmouseup onmousewheel onoffline
  ononline onpagehide onpagereveal onpageshow onpageswap onpaste onpause onplay onplaying
  onpointercancel onpointerdown onpointerenter onpointerleave onpointermove onpointerout
  onpointerover onpointerrawupdate onpointerup onpopstate onprogress onratechange
  onrejectionhandled onrepeat onreset onresize onscroll onscrollend onsearch
  onsecuritypolicyviolation onseeked onseeking onselect onselectionchange onselectstart
  onslotchange onstalled onstorage onsubmit onsuspend ontimeupdate ontoggle
  ontouchcancel ontouchend ontouchmove ontouchstart ontransitioncancel ontransitionend
  ontransitionrun ontransitionstart onunhandledrejection onunload onvolumechange
  onwaiting onwebkitanimationend onwebkitanimationiteration onwebkitanimationstart
  onwebkittransitionend onwheel onzoom
`.trim().split(/\s+/));
const SIMPLE_ESCAPES = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" };
const LINE_BREAK = /[\n\r\u2028\u2029]/g;
const ID_START = /[\p{ID_Start}$_]/u;
const ID_CONTINUE = /[\p{ID_Continue}$\u200c\u200d]/u;

// ---------------------------------------------------------------- locations

export function lineLocator(source) {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    if (code === 10 || code === 0x2028 || code === 0x2029) starts.push(index + 1);
    else if (code === 13) {
      if (source.charCodeAt(index + 1) === 10) index += 1;
      starts.push(index + 1);
    }
  }
  return (offset) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low + 1, column: offset - starts[low] + 1 };
  };
}

// ---------------------------------------------------------------- tokenizer

// Decodes JavaScript string escapes without evaluating anything, so escaped
// spellings such as "eth_sign" resolve to their real value.
export function decodeString(raw) {
  if (!raw.includes("\\")) return raw;
  let value = "";
  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] !== "\\") {
      value += raw[index];
      continue;
    }
    const next = raw[index + 1] ?? "";
    if (next in SIMPLE_ESCAPES && !(next === "0" && /\d/.test(raw[index + 2] ?? ""))) {
      value += SIMPLE_ESCAPES[next];
      index += 1;
    } else if (next === "x" && /^[\da-f]{2}$/i.test(raw.slice(index + 2, index + 4))) {
      value += String.fromCharCode(Number.parseInt(raw.slice(index + 2, index + 4), 16));
      index += 3;
    } else if (next === "u" && raw[index + 2] === "{") {
      const close = raw.indexOf("}", index + 3);
      const code = close < 0 ? Number.NaN : Number.parseInt(raw.slice(index + 3, close), 16);
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) {
        value += String.fromCodePoint(code);
        index = close;
      } else {
        value += next;
        index += 1;
      }
    } else if (next === "u" && /^[\da-f]{4}$/i.test(raw.slice(index + 2, index + 6))) {
      value += String.fromCharCode(Number.parseInt(raw.slice(index + 2, index + 6), 16));
      index += 5;
    } else if (next === "\r" || next === "\n" || next === "\u2028" || next === "\u2029") {
      if (next === "\r" && raw[index + 2] === "\n") index += 1;
      index += 1;
    } else {
      value += next;
      index += 1;
    }
  }
  return value;
}

function isLineTerminator(character) {
  return character === "\n" || character === "\r" || character === "\u2028" || character === "\u2029";
}

function nextLineBreak(source, from) {
  LINE_BREAK.lastIndex = from;
  const match = LINE_BREAK.exec(source);
  return match ? match.index : source.length;
}

function regexCanStartAfter(token) {
  if (!token) return true;
  if (token.type === "identifier") return REGEX_PREFIX_KEYWORDS.has(token.value);
  if (token.type !== "punctuator") return false;
  if (token.value === ")") return token.controlHead === true;
  if (token.value === "]" || token.value === "++" || token.value === "--") return false;
  return true;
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
    if (isLineTerminator(character)) return index;
    if (character === "[") inCharacterClass = true;
    else if (character === "]") inCharacterClass = false;
    else if (character === "/" && !inCharacterClass) {
      index += 1;
      while (/[a-z]/i.test(source[index] ?? "")) index += 1;
      return index;
    }
    index += 1;
  }
  return index;
}

function skipQuoted(source, start) {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    const character = source[index];
    if (character === "\\") {
      index += 2;
      continue;
    }
    if (character === quote) return index + 1;
    if (isLineTerminator(character)) return index;
    index += 1;
  }
  return index;
}

// Skips a template literal, including nested templates, strings and comments
// inside ${...} expressions. Iterative, so deep nesting cannot overflow.
function skipTemplate(source, start) {
  const stack = [{ template: true, depth: 0 }];
  let index = start + 1;
  let interpolated = false;
  while (index < source.length && stack.length) {
    const frame = stack[stack.length - 1];
    const character = source[index];
    if (frame.template) {
      if (character === "\\") index += 2;
      else if (character === "`") {
        stack.pop();
        index += 1;
      } else if (character === "$" && source[index + 1] === "{") {
        interpolated = true;
        stack.push({ template: false, depth: 0 });
        index += 2;
      } else index += 1;
      continue;
    }
    if (character === "'" || character === '"') index = skipQuoted(source, index);
    else if (character === "`") {
      stack.push({ template: true, depth: 0 });
      index += 1;
    } else if (source.startsWith("//", index)) index = nextLineBreak(source, index);
    else if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? source.length : end + 2;
    } else if (character === "{") {
      frame.depth += 1;
      index += 1;
    } else if (character === "}") {
      if (frame.depth === 0) stack.pop();
      else frame.depth -= 1;
      index += 1;
    } else index += 1;
  }
  return { end: Math.min(index, source.length), interpolated, closed: stack.length === 0 };
}

export function tokenize(source) {
  const tokens = [];
  const parenIsControlHead = [];
  let index = 0;
  let newlineBefore = true;
  const push = (token) => {
    token.newlineBefore = newlineBefore;
    newlineBefore = false;
    tokens.push(token);
  };
  if (source.startsWith("#!")) index = nextLineBreak(source, 0);
  while (index < source.length) {
    const character = source[index];
    if (isLineTerminator(character)) {
      newlineBefore = true;
      index += 1;
      continue;
    }
    if (character === " " || character === "\t" || /\s/.test(character)) {
      index += 1;
      continue;
    }
    if (
      source.startsWith("//", index) ||
      source.startsWith("<!--", index) ||
      (newlineBefore && source.startsWith("-->", index))
    ) {
      index = nextLineBreak(source, index);
      continue;
    }
    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      const stop = end < 0 ? source.length : end + 2;
      LINE_BREAK.lastIndex = index;
      const lineBreak = LINE_BREAK.exec(source);
      if (lineBreak && lineBreak.index < stop) newlineBefore = true;
      index = stop;
      continue;
    }
    if (character === "/" && regexCanStartAfter(tokens.at(-1))) {
      const start = index;
      index = skipRegex(source, index);
      push({ type: "regex", value: "", start, end: index });
      continue;
    }
    if (character === "'" || character === '"') {
      const start = index;
      index = skipQuoted(source, index);
      const closed = source[index - 1] === character && index - 1 > start;
      push({ type: "string", value: decodeString(source.slice(start + 1, closed ? index - 1 : index)), start, end: index });
      continue;
    }
    if (character === "`") {
      const start = index;
      const template = skipTemplate(source, index);
      index = template.end;
      push({
        type: template.interpolated ? "dynamic-template" : "string",
        template: true,
        value: template.interpolated ? "" : decodeString(source.slice(start + 1, template.closed ? index - 1 : index)),
        start,
        end: index,
      });
      continue;
    }
    const codePoint = source.codePointAt(index);
    const symbol = String.fromCodePoint(codePoint);
    if (/[A-Za-z_$]/.test(character) || (codePoint > 127 && ID_START.test(symbol))) {
      const start = index;
      index += symbol.length;
      while (index < source.length) {
        const next = String.fromCodePoint(source.codePointAt(index));
        if (/[\w$]/.test(next) || (next.codePointAt(0) > 127 && ID_CONTINUE.test(next))) index += next.length;
        else break;
      }
      push({ type: "identifier", value: source.slice(start, index), start, end: index });
      continue;
    }
    if (/\d/.test(character)) {
      const start = index++;
      while (index < source.length && /[\w.]/.test(source[index])) index += 1;
      push({ type: "number", value: source.slice(start, index), start, end: index });
      continue;
    }
    const operator = MULTI_CHARACTER_OPERATORS.find((candidate) => source.startsWith(candidate, index));
    const value = operator && !(operator === "?." && /\d/.test(source[index + 2] ?? "")) ? operator : character;
    const token = { type: "punctuator", value, start: index, end: index + value.length };
    if (value === "(") {
      const previous = tokens.at(-1);
      parenIsControlHead.push(previous?.type === "identifier" && CONTROL_HEAD_KEYWORDS.has(previous.value));
    } else if (value === ")") {
      token.controlHead = parenIsControlHead.pop() === true;
    }
    push(token);
    index += value.length;
  }
  return tokens;
}

// ---------------------------------------------------------------- structure

export function isPunctuator(token, value) {
  return token?.type === "punctuator" && token.value === value;
}

// One linear pass pairing brackets. match[i] is the partner index or -1;
// parent[i] is the innermost unclosed opener enclosing token i, or -1.
export function pairBrackets(tokens) {
  const match = new Int32Array(tokens.length).fill(-1);
  const parent = new Int32Array(tokens.length).fill(-1);
  const stack = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    parent[index] = stack.length ? stack[stack.length - 1] : -1;
    if (token.type !== "punctuator") continue;
    if (OPENERS.has(token.value)) stack.push(index);
    else if (CLOSERS.has(token.value) && stack.length) {
      const top = stack[stack.length - 1];
      if (OPENERS.get(tokens[top].value) === token.value) {
        match[top] = index;
        match[index] = top;
        stack.pop();
        parent[index] = stack.length ? stack[stack.length - 1] : -1;
      }
    }
  }
  return { match, parent };
}

export function unwrapRange(context, start, end) {
  const { tokens, match } = context;
  while (end - start >= 2 && isPunctuator(tokens[start], "(") && match[start] === end - 1) {
    start += 1;
    end -= 1;
  }
  return [start, end];
}

export function splitTopLevel(context, start, end) {
  const { tokens, match } = context;
  const parts = [];
  let partStart = start;
  for (let index = start; index < end; index += 1) {
    const token = tokens[index];
    if (token.type !== "punctuator") continue;
    if (OPENERS.has(token.value) && match[index] > index && match[index] < end) {
      index = match[index];
    } else if (token.value === ",") {
      parts.push([partStart, index]);
      partStart = index + 1;
    }
  }
  parts.push([partStart, end]);
  return parts.filter(([partStart, partEnd]) => partEnd > partStart);
}

export function expressionEnd(context, start) {
  const { tokens, match } = context;
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type === "punctuator") {
      if (OPENERS.has(token.value)) {
        if (match[index] < 0) return index;
        index = match[index];
      } else if (CLOSERS.has(token.value) || token.value === "," || token.value === ";") return index;
    } else if (index > start && token.type === "identifier" && DECLARATION_KEYWORDS.has(token.value)) {
      return index;
    }
  }
  return tokens.length;
}

// A single literal, identifier or object literal followed by a statement end
// or (automatic semicolon insertion) by a line break and a token that cannot
// continue the expression ends there. Anything else extends to the next
// top-level comma or semicolon and will not resolve as an alias.
function initializerEnd(context, start) {
  const { tokens, match } = context;
  const first = tokens[start];
  if (!first) return start;
  let candidate = -1;
  if (first.type === "string" || first.type === "identifier") candidate = start + 1;
  else if (isPunctuator(first, "{") && match[start] >= 0) candidate = match[start] + 1;
  if (candidate >= 0) {
    const next = tokens[candidate];
    if (!next || (next.type === "punctuator" && STATEMENT_END_VALUES.has(next.value))) return candidate;
    if (
      next.newlineBefore &&
      (next.type === "identifier" || next.type === "number" || (next.type === "string" && !next.template)) &&
      !["in", "of", "instanceof"].includes(next.value)
    ) return candidate;
  }
  return expressionEnd(context, start);
}

function isParameterListOpen(context, open) {
  const { tokens, match } = context;
  const previous = tokens[open - 1];
  const beforePrevious = tokens[open - 2];
  if (!previous) return false;
  if (previous.value === "function") return true;
  if (previous.value === "*" && beforePrevious?.value === "function") return true;
  if (previous.type !== "identifier") return false;
  if (beforePrevious?.value === "function") return true;
  if (beforePrevious?.value === "*" && tokens[open - 3]?.value === "function") return true;
  if (previous.value === "catch") return true;
  if (NON_PARAMETER_CALL_KEYWORDS.has(previous.value)) return false;
  if (beforePrevious?.value === "." || beforePrevious?.value === "?.") return false;
  const close = match[open];
  return close >= 0 && isPunctuator(tokens[close + 1], "{");
}

function isFunctionBody(context, braceIndex) {
  const { tokens, match } = context;
  const previous = tokens[braceIndex - 1];
  if (isPunctuator(previous, "=>")) return true;
  if (!isPunctuator(previous, ")")) return false;
  const open = match[braceIndex - 1];
  return open >= 0 && tokens[open - 1]?.value !== "catch" && isParameterListOpen(context, open);
}

// ---------------------------------------------------------------- scopes

// Collects every binding with the token range in which it is visible.
// Kinds other than const/let/var (param, pattern, function, class, import)
// can shadow a name but never resolve to a value.
function collectDeclarations(context) {
  const { tokens, match, parent } = context;
  const count = tokens.length;
  const declarations = new Map();
  const occurrences = new Map();
  const declarationIndexes = new Set();
  const add = (name, kind, rangeStart, rangeEnd, initializer, at) => {
    const list = declarations.get(name) ?? [];
    list.push({ name, kind, rangeStart, rangeEnd, initializer, at });
    declarations.set(name, list);
    declarationIndexes.add(at);
  };
  const identifiersIn = (start, end, callback) => {
    for (let index = start; index < end; index += 1) {
      const token = tokens[index];
      const previous = tokens[index - 1]?.value;
      if (token.type === "identifier" && previous !== "." && previous !== "?.") callback(index);
    }
  };
  const addParameters = (open) => {
    const close = match[open];
    if (close < 0) return;
    const body = isPunctuator(tokens[close + 1], "{") && match[close + 1] >= 0 ? match[close + 1] : close;
    identifiersIn(open + 1, close, (index) => add(tokens[index].value, "param", open, body, null, index));
  };

  const scopes = [{ start: 0, end: count, functionScope: true }];
  for (let index = 0; index < count; index += 1) {
    while (scopes.length > 1 && scopes[scopes.length - 1].end < index) scopes.pop();
    const token = tokens[index];
    const previous = tokens[index - 1];

    if (isPunctuator(token, "{")) {
      scopes.push({ start: index, end: match[index] >= 0 ? match[index] : count, functionScope: isFunctionBody(context, index) });
    } else if (
      isPunctuator(token, "(") &&
      (previous?.value === "for" || (previous?.value === "await" && tokens[index - 2]?.value === "for"))
    ) {
      const close = match[index];
      const end = close >= 0 && isPunctuator(tokens[close + 1], "{") && match[close + 1] >= 0
        ? match[close + 1]
        : scopes[scopes.length - 1].end;
      scopes.push({ start: index, end, functionScope: false });
    } else if (isPunctuator(token, "=>")) {
      let parameterStart = -1;
      const names = [];
      if (previous?.type === "identifier") {
        parameterStart = index - 1;
        names.push(index - 1);
      } else if (isPunctuator(previous, ")") && match[index - 1] >= 0) {
        parameterStart = match[index - 1];
        identifiersIn(parameterStart + 1, index - 1, (position) => names.push(position));
      }
      if (parameterStart >= 0) {
        let end;
        if (isPunctuator(tokens[index + 1], "{") && match[index + 1] >= 0) end = match[index + 1];
        else {
          const group = parent[index];
          end = group >= 0 && match[group] >= 0 ? match[group] : scopes[scopes.length - 1].end;
        }
        for (const position of names) add(tokens[position].value, "param", parameterStart, end, null, position);
      }
      continue;
    }

    if (token.type !== "identifier") continue;
    if (previous?.value === "." || previous?.value === "?.") continue;
    const list = occurrences.get(token.value) ?? [];
    list.push(index);
    occurrences.set(token.value, list);

    const block = scopes[scopes.length - 1];
    let functionScope = scopes[0];
    for (let cursor = scopes.length - 1; cursor >= 0; cursor -= 1) {
      if (scopes[cursor].functionScope) {
        functionScope = scopes[cursor];
        break;
      }
    }
    const next = tokens[index + 1];

    if (DECLARATION_KEYWORDS.has(token.value) && next && !isPunctuator(next, ":") &&
      (next.type === "identifier" || isPunctuator(next, "{") || isPunctuator(next, "["))) {
      const kind = token.value;
      const scope = kind === "var" ? functionScope : block;
      let cursor = index + 1;
      while (cursor < count) {
        const name = tokens[cursor];
        if (isPunctuator(name, "{") || isPunctuator(name, "[")) {
          const close = match[cursor];
          identifiersIn(cursor + 1, close < 0 ? count : close,
            (position) => add(tokens[position].value, "pattern", scope.start, scope.end, null, position));
          cursor = close < 0 ? count : close + 1;
          if (isPunctuator(tokens[cursor], "=")) cursor = expressionEnd(context, cursor + 1);
        } else if (name.type === "identifier") {
          let initializer = null;
          let end = cursor + 1;
          if (isPunctuator(tokens[cursor + 1], "=")) {
            end = initializerEnd(context, cursor + 2);
            initializer = [cursor + 2, end];
          }
          add(name.value, kind, scope.start, scope.end, initializer, cursor);
          cursor = end;
        } else break;
        if (!isPunctuator(tokens[cursor], ",")) break;
        cursor += 1;
      }
    } else if (token.value === "function") {
      let cursor = index + 1;
      if (isPunctuator(tokens[cursor], "*")) cursor += 1;
      if (tokens[cursor]?.type === "identifier") {
        add(tokens[cursor].value, "function", functionScope.start, functionScope.end, null, cursor);
        cursor += 1;
      }
      if (isPunctuator(tokens[cursor], "(")) addParameters(cursor);
    } else if (token.value === "class" && next?.type === "identifier" && next.value !== "extends") {
      add(next.value, "class", block.start, block.end, null, index + 1);
    } else if (token.value === "import" && next && !isPunctuator(next, "(") && !isPunctuator(next, ".")) {
      for (let cursor = index + 1; cursor < count; cursor += 1) {
        const part = tokens[cursor];
        if (part.value === "from" || part.type === "string" || isPunctuator(part, ";")) break;
        if (part.type === "identifier" && part.value !== "as") add(part.value, "import", 0, count, null, cursor);
      }
    } else if (isPunctuator(next, "(") && previous?.value !== "function" && !isPunctuator(previous, "*") &&
      isParameterListOpen(context, index + 1)) {
      addParameters(index + 1);
    }
  }

  for (const list of declarations.values()) list.sort((left, right) => left.rangeStart - right.rangeStart || left.at - right.at);
  return { declarations, occurrences, declarationIndexes };
}

function spend(context, amount = 1) {
  context.budget -= amount;
  return context.budget >= 0;
}

// The innermost binding of name visible at token index at. Ranges are nested,
// so scanning backwards from the last range that starts at or before `at`
// meets the innermost containing range first.
function innermostDeclaration(context, name, at) {
  const list = context.declarations.get(name);
  if (!list) return null;
  let low = 0;
  let high = list.length - 1;
  let last = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (list[middle].rangeStart <= at) {
      last = middle;
      low = middle + 1;
    } else high = middle - 1;
  }
  let best = null;
  let ambiguous = false;
  for (let index = last; index >= 0; index -= 1) {
    if (!spend(context)) return { exhausted: true };
    const declaration = list[index];
    if (best && declaration.rangeStart < best.rangeStart) break;
    if (declaration.rangeEnd < at) continue;
    if (!best || declaration.rangeEnd < best.rangeEnd) {
      best = declaration;
      ambiguous = false;
    } else if (declaration.rangeEnd === best.rangeEnd) {
      ambiguous = true;
    }
  }
  return best ? { declaration: best, ambiguous } : null;
}

function insideDestructuringAssignment(context, index) {
  const { tokens, match, parent } = context;
  let group = parent[index];
  while (group >= 0 && (isPunctuator(tokens[group], "{") || isPunctuator(tokens[group], "["))) {
    if (!spend(context)) return true;
    const close = match[group];
    if (close >= 0 && isPunctuator(tokens[close + 1], "=")) return true;
    group = parent[group];
  }
  return false;
}

// Whether a use of a bound name keeps the bound value trustworthy. Value
// aliases may only be read. Payload objects may be read, have keys other
// than method/request written, or be passed whole as a wallet call argument;
// any other use (passing elsewhere, aliasing, delete, spread) is untrusted.
function useKeepsBinding(context, index, mode) {
  const { tokens, match } = context;
  const previous = tokens[index - 1];
  const next = tokens[index + 1];
  if (next?.type === "punctuator" && (ASSIGNMENT_OPERATORS.has(next.value) || next.value === "++" || next.value === "--")) return false;
  if (isPunctuator(previous, "++") || isPunctuator(previous, "--") || previous?.value === "delete") return false;
  if (isPunctuator(previous, "(") && ["of", "in"].includes(next?.value) &&
    (tokens[index - 2]?.value === "for" || (tokens[index - 2]?.value === "await" && tokens[index - 3]?.value === "for"))) {
    return false;
  }
  if (insideDestructuringAssignment(context, index)) return false;
  if (mode === "value") return true;

  if (isPunctuator(next, ".") || isPunctuator(next, "?.") || isPunctuator(next, "[")) {
    let firstKey = null;
    let cursor = index + 1;
    while (cursor < tokens.length) {
      if ((isPunctuator(tokens[cursor], ".") || isPunctuator(tokens[cursor], "?.")) && tokens[cursor + 1]?.type === "identifier") {
        firstKey ??= tokens[cursor + 1].value;
        cursor += 2;
      } else if (isPunctuator(tokens[cursor], "[") && match[cursor] > cursor) {
        if (firstKey === null) {
          const key = tokens[cursor + 1];
          firstKey = match[cursor] === cursor + 2 && key?.type === "string" ? key.value : "[computed]";
        }
        cursor = match[cursor] + 1;
      } else break;
    }
    const after = tokens[cursor];
    const writes = after?.type === "punctuator" && (ASSIGNMENT_OPERATORS.has(after.value) || after.value === "++" || after.value === "--");
    return !writes || (firstKey !== null && firstKey !== "[computed]" && !PAYLOAD_METHOD_KEYS.has(firstKey));
  }
  return isPunctuator(previous, "(") && context.walletCallOpens.has(index - 1) &&
    (isPunctuator(next, ",") || isPunctuator(next, ")"));
}

// Resolves name at token index `at` to a trusted const/let/var binding, or null.
function trustedBinding(context, name, at) {
  const found = innermostDeclaration(context, name, at);
  if (!found || found.exhausted || found.ambiguous) return null;
  const { declaration } = found;
  if (!BINDING_KINDS.has(declaration.kind) || !declaration.initializer) return null;
  if (context.trusted.has(declaration)) return context.trusted.get(declaration) ? declaration : null;

  const [initStart, initEnd] = unwrapRange(context, ...declaration.initializer);
  const first = context.tokens[initStart];
  let mode = null;
  if (initEnd - initStart === 1 && (first.type === "string" || first.type === "identifier")) mode = "value";
  else if (isPunctuator(first, "{") && context.match[initStart] === initEnd - 1) mode = "object";

  let trusted = mode !== null;
  const uses = context.occurrences.get(name) ?? [];
  let low = 0;
  let high = uses.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (uses[middle] < declaration.rangeStart) low = middle + 1;
    else high = middle;
  }
  for (let cursor = low; trusted && cursor < uses.length && uses[cursor] <= declaration.rangeEnd; cursor += 1) {
    const use = uses[cursor];
    if (use === declaration.at) continue;
    if (!spend(context)) {
      trusted = false;
      break;
    }
    const owner = innermostDeclaration(context, name, use);
    if (owner?.exhausted) {
      trusted = false;
      break;
    }
    if (owner?.declaration !== declaration) continue;
    if (context.declarationIndexes.has(use)) continue;
    if (!useKeepsBinding(context, use, mode)) trusted = false;
  }
  context.trusted.set(declaration, trusted);
  return trusted ? declaration : null;
}

function resolveString(context, range, depth = 0) {
  const [start, end] = unwrapRange(context, ...range);
  if (end - start !== 1) return null;
  const token = context.tokens[start];
  if (token.type === "string") return { value: token.value, alias: null };
  if (token.type !== "identifier" || depth >= MAX_ALIAS_DEPTH) return null;
  const binding = trustedBinding(context, token.value, start);
  if (!binding) return null;
  const resolved = resolveString(context, binding.initializer, depth + 1);
  return resolved ? { value: resolved.value, alias: token.value } : null;
}

function resolveObject(context, range, depth = 0) {
  const [start, end] = unwrapRange(context, ...range);
  const token = context.tokens[start];
  if (isPunctuator(token, "{") && context.match[start] === end - 1) return { range: [start, end], alias: null };
  if (end - start !== 1 || token?.type !== "identifier" || depth >= MAX_ALIAS_DEPTH) return null;
  const binding = trustedBinding(context, token.value, start);
  if (!binding) return null;
  const resolved = resolveObject(context, binding.initializer, depth + 1);
  return resolved ? { range: resolved.range, alias: token.value } : null;
}

// Top-level properties of an object literal range. A property that a later
// spread or computed key could override, or a getter/method, is opaque (null).
export function objectProperties(context, [start, end]) {
  const { tokens } = context;
  const properties = new Map();
  for (const [partStart, partEnd] of splitTopLevel(context, start + 1, end - 1)) {
    const first = tokens[partStart];
    if (isPunctuator(first, "...") || isPunctuator(first, "[")) {
      for (const key of properties.keys()) properties.set(key, null);
      continue;
    }
    if ((first.type === "identifier" || first.type === "string") && isPunctuator(tokens[partStart + 1], ":")) {
      properties.set(first.value, [partStart + 2, partEnd]);
    } else if (partEnd - partStart === 1 && first.type === "identifier") {
      properties.set(first.value, [partStart, partEnd]);
    } else if (first.type === "identifier") {
      const key = tokens[partStart + 1]?.type === "identifier" ? tokens[partStart + 1].value : first.value;
      properties.set(key, null);
    }
  }
  return properties;
}

// Describes the payload when an object literal is a JSON-RPC request whose
// method is statically "eth_sign". One level of nesting is accepted for wallet
// SDKs that wrap the RPC as { request: { method, params } } (WalletConnect).
function rawSignPayload(context, range, nested = false) {
  const properties = objectProperties(context, range);
  if (properties.has("method")) {
    const value = properties.get("method");
    if (!value) return null;
    const resolved = resolveString(context, value);
    return resolved?.value === RAW_SIGN_METHOD ? { methodAlias: resolved.alias } : null;
  }
  if (!nested && properties.get("request")) {
    const inner = resolveObject(context, properties.get("request"));
    if (inner) return rawSignPayload(context, inner.range, true);
  }
  return null;
}

// ---------------------------------------------------------------- evidence

function safeName(name) {
  return String(name ?? "")
    .replace(/[^\p{ID_Continue}$]/gu, "")
    .replace(/[\da-f]{16,}/gi, "…")
    .slice(0, MAX_NAME_LENGTH);
}

function receiverChain(context, methodIndex, computed) {
  const { tokens, match } = context;
  const method = safeName(tokens[methodIndex].value);
  let text = computed ? `["${method}"]` : `.${method}`;
  let cursor = computed ? methodIndex - 2 : methodIndex - 2;
  if (computed && (isPunctuator(tokens[cursor], "?."))) cursor -= 1;
  let parts = 0;
  let complete = false;
  while (cursor >= 0 && parts < MAX_RECEIVER_PARTS) {
    const token = tokens[cursor];
    parts += 1;
    if (token.type === "identifier") {
      text = `${safeName(token.value)}${text}`;
      const before = tokens[cursor - 1];
      if (isPunctuator(before, ".") || isPunctuator(before, "?.")) {
        text = `.${text}`;
        cursor -= 2;
        continue;
      }
      complete = true;
      break;
    }
    if (isPunctuator(token, "]") && match[cursor] >= 0) {
      text = `[…]${text}`;
      cursor = match[cursor] - 1;
      if (isPunctuator(tokens[cursor], "?.")) cursor -= 1;
      continue;
    }
    break;
  }
  if (!complete) text = `…${text}`;
  text = text.replace(/^\./, "");
  return text.length > MAX_RECEIVER_LENGTH ? `…${text.slice(-(MAX_RECEIVER_LENGTH - 1))}` : text;
}

function describe(call, payload, payloadAlias, batch = false) {
  const kind = call.method === "request" ? "JSON-RPC request" : `legacy JSON-RPC ${call.method}${batch ? " batch" : ""}`;
  const details = [kind];
  if (payload?.methodAlias) details.push(`method constant ${safeName(payload.methodAlias)}`);
  if (payloadAlias) details.push(`payload object ${safeName(payloadAlias)}`);
  return `Raw eth_sign wallet request via ${call.chain} (${details.join("; ")})`;
}

function addFinding(findings, seen, locate, filePath, offset, description) {
  const { line, column } = locate(offset);
  const key = `${line}:${column}`;
  if (seen.has(key)) return;
  seen.add(key);
  findings.push({
    checkId: "Y2",
    level: "YELLOW",
    filePath,
    line,
    column,
    evidence: `${description} at line ${line}, column ${column}`.slice(0, MAX_EVIDENCE_LENGTH),
  });
}

// ---------------------------------------------------------------- analysis

function walletCalls(context) {
  const { tokens, match } = context;
  const calls = [];
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    let computed = false;
    let after;
    if (token.type === "identifier" && WALLET_CALL_METHODS.has(token.value) &&
      (isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?."))) {
      after = index + 1;
    } else if (token.type === "string" && WALLET_CALL_METHODS.has(token.value) &&
      isPunctuator(tokens[index - 1], "[") && match[index - 1] === index + 1 && index >= 2) {
      computed = true;
      after = index + 2;
    } else continue;
    let open = after;
    if (isPunctuator(tokens[open], "?.")) open += 1;
    // Transpiler call form (0, receiver.request)(payload).
    if (!computed && isPunctuator(tokens[open], ")") && isPunctuator(tokens[open + 1], "(")) {
      const group = match[open];
      if (group >= 0 && tokens[group + 1]?.type === "number" && tokens[group + 1].value === "0" &&
        isPunctuator(tokens[group + 2], ",")) open += 1;
    }
    if (!isPunctuator(tokens[open], "(") || match[open] < 0) continue;
    calls.push({ method: token.value, at: index, open, close: match[open], chain: receiverChain(context, index, computed) });
  }
  return calls;
}

function analyzeJavaScript(source, filePath, findings, seen, locate, position) {
  const tokens = tokenize(source);
  const { match, parent } = pairBrackets(tokens);
  const context = { tokens, match, parent, budget: RESOLUTION_BUDGET, trusted: new Map() };
  const calls = walletCalls(context);
  if (!calls.length) return;
  context.walletCallOpens = new Set(calls.map((call) => call.open));
  Object.assign(context, collectDeclarations(context));

  for (const call of calls) {
    const args = splitTopLevel(context, call.open + 1, call.close);
    if (!args.length) continue;
    const report = (description) => addFinding(findings, seen, locate, filePath, position(tokens[call.at].start), description);

    const objectArgument = resolveObject(context, args[0]);
    if (objectArgument) {
      const payload = rawSignPayload(context, objectArgument.range);
      if (payload) report(describe(call, payload, objectArgument.alias));
      continue;
    }
    if (call.method !== "request") {
      const [batchStart, batchEnd] = unwrapRange(context, ...args[0]);
      if (isPunctuator(tokens[batchStart], "[") && match[batchStart] === batchEnd - 1) {
        const payload = splitTopLevel(context, batchStart + 1, batchEnd - 1)
          .map((item) => resolveObject(context, item))
          .filter(Boolean)
          .map((item) => rawSignPayload(context, item.range))
          .find(Boolean);
        if (payload) report(describe(call, payload, null, true));
        continue;
      }
    }
    // ethers/web3 style provider.send("eth_sign", [account, data]).
    if (call.method === "send" && args.length >= 2) {
      const method = resolveString(context, args[0]);
      if (method?.value === RAW_SIGN_METHOD) report(describe(call, { methodAlias: method.alias }, null));
    }
  }
  // An exhausted resolution budget can leave names unresolved and so suppress
  // a finding; the pipeline reads this flag to avoid reporting a clean result.
  if (context.budget < 0) findings.limitReached = true;
}

// ---------------------------------------------------------------- markup

export function decodeEntities(value) {
  if (!value.includes("&")) return value;
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);?/g, (original, digits) => safeCodePoint(original, digits, 10))
    .replace(/&#x([0-9a-f]+);?/gi, (original, digits) => safeCodePoint(original, digits, 16))
    .replace(/&amp;/gi, "&");
}

function safeCodePoint(original, digits, radix) {
  const parsed = Number.parseInt(digits, radix);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 0x10ffff ? String.fromCodePoint(parsed) : original;
}

function percentDecode(value) {
  if (!value.includes("%")) return value;
  const decoder = new TextDecoder("utf-8");
  return value.replace(/(?:%[\da-f]{2})+/gi, (run) =>
    decoder.decode(Uint8Array.from(run.match(/%([\da-f]{2})/gi), (part) => Number.parseInt(part.slice(1), 16))));
}

// Parses one start tag as text. Returns undefined when `<` does not begin a
// tag, and null when the tag never ends (the rest of the file is the tag).
export function parseTag(source, open) {
  if (!/[A-Za-z]/.test(source[open + 1] ?? "")) return undefined;
  const length = source.length;
  let index = open + 1;
  const nameStart = index;
  while (index < length && !/[\s/>]/.test(source[index])) index += 1;
  const name = source.slice(nameStart, index).toLowerCase();
  const attributes = [];
  while (index < length) {
    while (index < length && /[\s/]/.test(source[index])) index += 1;
    if (index >= length) return null;
    if (source[index] === ">") return { name, attributes, end: index + 1, selfClosing: source[index - 1] === "/" };
    const attributeStart = index;
    index += 1;
    while (index < length && !/[\s/>=]/.test(source[index])) index += 1;
    const attributeName = source.slice(attributeStart, index).toLowerCase();
    let cursor = index;
    while (cursor < length && /\s/.test(source[cursor])) cursor += 1;
    if (source[cursor] !== "=") {
      attributes.push({ name: attributeName, value: "", offset: attributeStart });
      index = cursor;
      continue;
    }
    cursor += 1;
    while (cursor < length && /\s/.test(source[cursor])) cursor += 1;
    if (source[cursor] === '"' || source[cursor] === "'") {
      const close = source.indexOf(source[cursor], cursor + 1);
      if (close < 0) return null;
      attributes.push({ name: attributeName, value: source.slice(cursor + 1, close), offset: cursor + 1 });
      index = close + 1;
    } else {
      const valueStart = cursor;
      while (cursor < length && !/[\s>]/.test(source[cursor])) cursor += 1;
      attributes.push({ name: attributeName, value: source.slice(valueStart, cursor), offset: valueStart });
      index = cursor;
    }
  }
  return null;
}

export function isExecutableScript(attributes, isSvg) {
  const sourceAttributes = isSvg ? ["src", "href", "xlink:href"] : ["src"];
  if (attributes.some((attribute) => sourceAttributes.includes(attribute.name))) return false;
  const type = attributes.find((attribute) => attribute.name === "type");
  if (type) return JAVASCRIPT_SCRIPT_TYPES.has(type.value.trim().toLowerCase());
  const language = attributes.find((attribute) => attribute.name === "language");
  if (language && language.value !== "") return JAVASCRIPT_SCRIPT_TYPES.has(`text/${language.value.trim().toLowerCase()}`);
  return true;
}

function javascriptUrlCode(attribute) {
  const decoded = decodeEntities(attribute.value);
  const stripped = decoded.replace(/[\t\n\r]/g, "").replace(/^[\u0000- ]+/, "");
  if (!/^javascript:/i.test(stripped)) return null;
  const code = percentDecode(stripped.slice("javascript:".length));
  const exact = /^javascript:/i.test(attribute.value) && attribute.value.slice("javascript:".length) === code;
  return { content: code, offset: attribute.offset + (exact ? "javascript:".length : 0), exact };
}

const closingTagPatterns = new Map();
function closingTagPattern(name) {
  if (!closingTagPatterns.has(name)) closingTagPatterns.set(name, new RegExp(`</${name}(?=[\\s/>])`, "gi"));
  return closingTagPatterns.get(name);
}

// Walks markup as text without rendering it. Collects executable inline
// script bodies, inline event-handler code and javascript: URLs; skips
// comments, non-JavaScript script types, script bodies ignored because of a
// src attribute, and raw-text elements whose contents are not markup.
function markupCode(source, isSvg) {
  const blocks = [];
  const rawText = isSvg ? SVG_RAW_TEXT_ELEMENTS : HTML_RAW_TEXT_ELEMENTS;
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
    for (const attribute of tag.attributes) {
      if (EVENT_HANDLER_ATTRIBUTES.has(attribute.name) && attribute.value) {
        const decoded = decodeEntities(attribute.value);
        blocks.push({ content: decoded, offset: attribute.offset, exact: decoded === attribute.value });
      } else if (JAVASCRIPT_URL_ATTRIBUTES.has(attribute.name)) {
        const code = javascriptUrlCode(attribute);
        if (code) blocks.push(code);
      }
    }
    index = tag.end;
    if (!isSvg && tag.name === "plaintext") break;
    if (!rawText.has(tag.name) || (isSvg && tag.selfClosing)) continue;
    const pattern = closingTagPattern(tag.name);
    pattern.lastIndex = index;
    const closeMatch = pattern.exec(source);
    const bodyEnd = closeMatch ? closeMatch.index : source.length;
    if (tag.name === "script" && isExecutableScript(tag.attributes, isSvg)) {
      let content = source.slice(index, bodyEnd);
      let offset = index;
      const cdata = content.match(/^(\s*<!\[CDATA\[)([\s\S]*?)\]\]>\s*$/);
      if (cdata) {
        offset += cdata[1].length;
        content = cdata[2];
      }
      // XML (SVG) decodes character references in non-CDATA script text.
      const decoded = isSvg && !cdata ? decodeEntities(content) : content;
      blocks.push({ content: decoded, offset, exact: decoded === content });
    }
    if (!closeMatch) break;
    const closeEnd = source.indexOf(">", closeMatch.index);
    index = closeEnd < 0 ? source.length : closeEnd + 1;
  }
  return blocks;
}

// ---------------------------------------------------------------- exports

export function detectY2({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Y2 requires a file path and decoded text content");
  }
  if (!Y2_CHECK?.implemented || Y2_CHECK.level !== "YELLOW") {
    throw new Error("Y2 is not registered as implemented");
  }
  const findings = [];
  const seen = new Set();
  const extension = filePath.toLowerCase().split(".").pop();
  if (JAVASCRIPT_EXTENSIONS.has(extension)) {
    analyzeJavaScript(content, filePath, findings, seen, lineLocator(content), (offset) => offset);
  } else if (MARKUP_EXTENSIONS.has(extension)) {
    const locate = lineLocator(content);
    // Exact columns are only claimed when decoding left the code unchanged;
    // otherwise the start of the script, attribute or URL is reported.
    for (const block of markupCode(content, extension === "svg")) {
      analyzeJavaScript(block.content, filePath, findings, seen, locate,
        block.exact ? (offset) => block.offset + offset : () => block.offset);
    }
  }
  return findings.sort((left, right) => left.line - right.line || left.column - right.column);
}

export async function scanVerifiedSiteFilesForY2(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "Y2",
    detector: detectY2,
  });
}
