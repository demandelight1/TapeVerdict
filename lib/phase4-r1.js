import { DANGER_CHECKS } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";
import {
  decodeEntities,
  decodeString,
  expressionEnd,
  isExecutableScript,
  isPunctuator,
  lineLocator,
  objectProperties,
  pairBrackets,
  parseTag,
  splitTopLevel,
  tokenize,
  unwrapRange,
} from "./phase4-y2.js";

// R1 — Asks for a secret recovery phrase or private key.
//
// Static detection only. A finding is raised for an editable user-entry field
// (or a 12/24-field word grid) that the page itself identifies as asking for a
// recovery phrase, seed phrase, secret phrase, mnemonic or private key. Pages
// are never rendered, executed, filled in or submitted, and no field value is
// ever read into evidence. When a clue is weak or unclear, no sign is raised.

const R1_CHECK = DANGER_CHECKS.find((check) => check.id === "R1");
const MAX_EVIDENCE_LENGTH = 300;
const MAX_SNIPPET_LENGTH = 60;
const MAX_NAME_LENGTH = 40;
const MAX_FIELDS = 5000;
const MAX_FINDINGS_PER_FILE = 100;
const MAX_TEXT_NODES = 4000;
const MAX_CONTAINER_CHARS = 4000;
const MAX_LABEL_CHARS = 300;
const MAX_LABELS_PER_FIELD = 3;
const MAX_ANCESTOR_WALK = 64;
// Shared per-file budget of node visits for label, context and button scans.
// Exhausting it only removes context, so it can suppress but never invent a sign.
const TEXT_SCAN_BUDGET = 1_500_000;
const MAX_VERB_GAP_WORDS = 6;
const GRID_SIZES = new Set([12, 24]);
const JAVASCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs"]);
const MARKUP_EXTENSIONS = new Set(["html", "htm", "svg"]);

// Strong terms name the secret outright. Weak terms ("mnemonic" alone, "12 words")
// also have honest non-wallet meanings, so they need wallet context or a
// phrase-shaped field (a textarea) before they count.
const SECRET_TERMS = [
  { term: "recovery phrase", strong: true, pattern: /\b(?:secret\s+)?recovery[\s-]*(?:phrase|words?|seed)\b/i },
  { term: "seed phrase", strong: true, pattern: /\bseed[\s-]*(?:phrase|words?)\b/i },
  { term: "secret phrase", strong: true, pattern: /\bsecret[\s-]*(?:phrase|words)\b/i },
  { term: "mnemonic phrase", strong: true, pattern: /\bmnemonic[\s-]*(?:phrase|words?|seed|code)\b/i },
  // Decision A: "private key" alone also means TLS/PEM/SSH/server keys, so it
  // counts only when wallet context establishes a wallet-control key.
  { term: "private key", strong: false, walletOnly: true, pattern: /\bprivate[\s-]*keys?\b/i },
  { term: "助记词", strong: true, pattern: /助\s*[记記]\s*[词詞]/ },
  { term: "私钥", strong: true, pattern: /私\s*[钥鑰]/ },
  { term: "mnemonic", strong: false, pattern: /\bmnemonics?\b/i },
  { term: "12 words", strong: false, pattern: /\b(?:12|twelve)(?:\s*\([^)]{0,24}\))?(?:\s*(?:or|\/|-)\s*(?:24|twenty[\s-]*four))?[\s-]*words?\b/i },
  { term: "24 words", strong: false, pattern: /\b(?:24|twenty[\s-]*four)[\s-]*words?\b/i },
  // "Secret key" is also an ordinary API credential, so it counts only with
  // explicit wallet context (wallet names, chains, seed/recovery wording).
  { term: "secret key", strong: false, walletOnly: true, pattern: /\bsecret[\s-]*keys?\b/i },
];
const ENTRY_VERB = String.raw`(?:enter|type|input|paste|import|restore|recover|provide|submit|fill(?:\s+in)?|verify|validate|confirm|sync|unlock|insert|write\s+in)`;
const ENTRY_VERBS = new RegExp(String.raw`\b${ENTRY_VERB}\b|输入|輸入|导入|導入|恢复|恢復|填写|填寫|粘贴|貼上|验证|驗證|提交`, "i");
const VERB_THEN_WORDS = new RegExp(String.raw`\b${ENTRY_VERB}\b((?:\s+[^\s]+){0,${MAX_VERB_GAP_WORDS}}?)\s*$`, "i");
const CHINESE_VERB_BEFORE_TERM = /(?:输入|輸入|导入|導入|恢复|恢復|填写|填寫|粘贴|貼上|验证|驗證|提交)[^。！？\n]{0,6}$/;
const OTHER_OBJECT_WORDS = /\b(?:e-?mail|address|name|user ?name|password|passcode|pin|code|number|details|information|info|comment|message|question|feedback|query|search|amount)\b/i;
const WARNING_WORDS = /\b(?:never|don['’]?t|do not|won['’]?t|will not|should not|shouldn['’]?t|must not|no one|nobody|beware|scam|phishing|not your|not a|not the|instead of|rather than|without)\b|不要|切勿|绝不|絕不|请勿|請勿|永远不|永遠不|谨防|謹防|诈骗|詐騙|不是/i;
const REVEAL_FLOW = /\b(?:reveal|show|view|export|display|see|copy|back\s*up|backup|download|print)\b/i;
const CREDENTIAL_WORDS = /\b(?:password|passphrase|passcode|pin(?:\s+code)?)\b|密码|密碼/i;
const TERM_MODIFIER_SUFFIX = /^[\s-]*(?:pass(?:word|phrase|code)?|pin|path|file(?:name)?|location|dir(?:ectory)?|id|length|size|format|type|hint|name|label|fingerprint|hash)\b/i;
const WALLET_CONTEXT = /\b(?:wallet|seed|recovery|phrase|bip-?39|crypto|metamask|trust\s*wallet|airdrop|claim|restore|import|validate|sync|ledger|trezor|phantom|coinbase)\b|钱包|錢包|导入|導入|恢复|恢復/i;
const NON_SECRET_PURPOSE = /\b(?:e-?mail|user ?name|username|login|first ?name|last ?name|full ?name|name|nick ?name|password|passcode|pin|otp|code|search|query|address|phone|mobile|tel|amount|price|quantity|qty|comment|message|subject|title|company|website|url|city|street|zip|postal|country|notes?|question|answer|feedback|tag|label|xpub|public|ens|domain|token|memo|description|recipient|to|from)\b/i;
const SEARCH_IDENTIFIER = /^(?:q|s|query|search|keywords?|term|terms|find)$|search/i;
const WORD_PREFIX = /\bwords?\b|单词|單詞|词|詞/i;
const ALLOWED_WORD_PREFIX = /^(?:(?:secret\s+|recovery\s+|seed\s+|mnemonic\s+)?(?:words?|phrase)|单词|單詞|词|詞|助记词|助記詞)?\s*(?:no\.?|#)?\s*$/i;
const GENERIC_IDENTIFIER = /^(?:input|field|text|value|entry|answer|data|words?|phrase|f|i|x)?[-_\s]*\d*$/i;
const IDENTIFIER_WORD = /(?:^|[-_.])(words?|mnemonics?|seeds?|phrases?|srp)(?:[-_.]?(?:input|field|box|item|cell))?(?:[-_.]?(\d{1,2}|#)|\[(\d{0,2}|#)\])?$/i;
const IDENTIFIER_SHORT_WORD = /^w[-_]?(\d{1,2}|#)$/i;
const NUMERIC_INPUT_MODES = new Set(["numeric", "decimal", "tel", "email", "url", "search"]);
const AUTOCOMPLETE_NEUTRAL = new Set(["", "on", "off"]);
const EXCLUDED_INPUT_TYPES = new Set([
  "hidden", "submit", "button", "reset", "image", "checkbox", "radio", "file", "range", "color",
  "date", "datetime-local", "month", "week", "time", "number", "email", "tel", "url", "search",
]);
const LABELABLE = new Set(["input", "textarea", "select", "button", "meter", "output", "progress"]);
const VOID_ELEMENTS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "meta", "param",
  "source", "track", "wbr",
]);
const RAW_TEXT_ELEMENTS = new Set(["script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript"]);
const SKIPPED_TEXT_ELEMENTS = new Set(["script", "style", "textarea", "select", "option", "template", "noscript"]);
const BLOCK_ELEMENTS = new Set([
  "address", "article", "aside", "blockquote", "br", "button", "caption", "dd", "details", "dialog", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr",
  "label", "legend", "li", "main", "nav", "ol", "p", "pre", "section", "summary", "table", "td", "th", "tr", "ul",
]);
const SEMANTIC_CONTAINERS = new Set(["fieldset", "dialog", "section", "article"]);
const CONTAINER_ROLES = /^(?:dialog|alertdialog|form|group|region)$/i;
const AUTO_CLOSING_SIBLINGS = new Set(["p", "li", "option", "dt", "dd", "tr", "td", "th"]);
const JQUERY_HTML_SINKS = new Set(["html", "append", "prepend", "after", "before", "replaceWith"]);
const SVELTE_HTML_SINKS = new Set(["template", "from_html", "ns_template", "from_svg"]);
const VNODE_CALLEES = new Set(["createElement", "jsx", "jsxs", "jsxDEV", "h", "createVNode", "createElementVNode", "createElementBlock", "createBlock"]);
const ARRAY_ITERATORS = new Set(["map", "forEach", "flatMap"]);
const DOM_PLACEMENT_CALLS = new Set([
  "append", "appendChild", "prepend", "insertBefore", "replaceChildren", "after", "before", "replaceWith",
  "insertAdjacentElement", "insert", "attr", "push", "add", "set", "mount", "assign", "setAttribute",
]);

// ---------------------------------------------------------------- text

function cleanText(value) {
  return String(value ?? "")
    .replace(/\p{Cf}/gu, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeIdentifier(value) {
  return cleanText(value)
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/[-_.[\]]+/g, " ")
    .trim()
    .toLowerCase();
}

function findTerm(text) {
  let best = null;
  for (const entry of SECRET_TERMS) {
    const match = entry.pattern.exec(text);
    if (!match) continue;
    if (!best || (entry.strong && !best.strong) || (entry.strong === best.strong && match.index < best.index)) {
      best = { term: entry.term, strong: entry.strong, walletOnly: Boolean(entry.walletOnly), index: match.index, end: match.index + match[0].length };
    }
  }
  return best;
}

function redact(text) {
  return text
    .replace(/"/g, "'")
    .replace(/(?:0x)?[\da-f]{16,}/gi, "…")
    .replace(/(?:[\da-f]{4,}[-:\s]){3,}[\da-f]{4,}/gi, "…")
    .replace(/[A-Za-z\d]{24,}/g, "…");
}

function bounded(text, limit = MAX_SNIPPET_LENGTH) {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

// Quotes site-authored UI text only up to and including the matched term, so
// example words a page places after "Seed phrase:" are never reproduced.
function termSnippet(text, match) {
  const start = Math.max(0, match.index - 40);
  const cut = start > 0 ? text.indexOf(" ", start) + 1 || start : 0;
  const quoted = text.slice(cut > match.index ? start : cut, match.end);
  return bounded(`${cut > 0 ? "…" : ""}${redact(quoted)}`);
}

function plainSnippet(value, limit = 24) {
  return bounded(redact(cleanText(value)), limit);
}

function safeName(value) {
  return String(value ?? "")
    .replace(/[^\p{L}\p{N}_$.:\-[\]]/gu, "")
    .replace(/[\da-f]{16,}/gi, "…")
    .replace(/[A-Za-z\d]{20,}/g, "…")
    .slice(0, MAX_NAME_LENGTH);
}

// Whether a piece of text asks for the secret rather than warning about it,
// describing it, or using the term as a modifier (private key path/password)
// or in a reveal/export flow (password to reveal your recovery phrase).
function requestTerm(text, { requireVerb = false } = {}) {
  const value = cleanText(text);
  const match = findTerm(value);
  if (!match || WARNING_WORDS.test(value)) return null;
  if (TERM_MODIFIER_SUFFIX.test(value.slice(match.end))) return null;
  if (REVEAL_FLOW.test(value) && (CREDENTIAL_WORDS.test(value) || /\b(?:reveal|show|view|export|display|copy|back\s*up|backup)\s+(?:your\s+|the\s+|my\s+)?(?:secret\s+)?(?:recovery|seed|private|mnemonic|secret)/i.test(value))) {
    return null;
  }
  if (requireVerb && !verbBeforeTerm(value, match)) return null;
  return { ...match, text: value };
}

// An entry verb shortly before the term, with no other object in between:
// "Enter your 12-word recovery phrase", "请输入助记词".
function verbBeforeTerm(text, match) {
  const before = text.slice(0, match.index);
  const latin = VERB_THEN_WORDS.exec(before);
  if (latin && !OTHER_OBJECT_WORDS.test(latin[1])) return true;
  return CHINESE_VERB_BEFORE_TERM.test(before);
}

// Text segments that request the secret: an entry verb before the term, or a
// short heading/label naming a strong term (e.g. "Secret Recovery Phrase").
function requestingSegment(segments, { allowHeading = true, requireStrong = false } = {}) {
  for (const text of segments) {
    const match = requestTerm(text);
    if (!match || (requireStrong && !match.strong)) continue;
    const words = match.text.split(/\s+/).length;
    if (verbBeforeTerm(match.text, match) || (allowHeading && match.strong && words <= 6)) return match;
  }
  return null;
}

const STRONG_WALLET_CONTEXT = /\b(?:wallets?|metamask|trust\s*wallet|phantom|ledger|trezor|coinbase\s+wallet|solana|ethereum|bitcoin|stellar|cryptocurrency|crypto\s+wallet|blockchain|web3|seed\s+phrase|recovery\s+phrase|bip-?39)\b|钱包|錢包/i;
// Developer-key qualifiers: a private or secret key described this way is a
// TLS/SSH/server/API credential, not a wallet key, even on a crypto page.
const DEVELOPER_KEY_CONTEXT = /\b(?:ssh|tls|ssl|pem|rsa|ecdsa\s+certificate|pgp|gpg|x\.?509|certificates?|csr|server|deploy(?:ment)?|api|vapid|jwt|webhook|stripe|aws|oauth|gcp|azure)\b/i;

// Whether a matched term is corroborated: strong terms always are; weak terms
// need a textarea, an entry verb before them, or wallet context; "secret key"
// needs explicit wallet context.
function corroborated(match, isTextarea, texts = []) {
  if (match.walletOnly) {
    // A developer qualifier on the field itself always wins; one in the
    // container wins unless the field itself names a wallet.
    if (DEVELOPER_KEY_CONTEXT.test(match.text)) return false;
    if (!STRONG_WALLET_CONTEXT.test(match.text) && texts.some((text) => DEVELOPER_KEY_CONTEXT.test(text ?? ""))) return false;
    return [match.text, ...texts].some((text) => STRONG_WALLET_CONTEXT.test(text ?? ""));
  }
  if (match.strong) return true;
  return isTextarea || verbBeforeTerm(match.text, match) || hasWalletContext([match.text, ...texts]);
}

function hasWalletContext(texts) {
  return texts.some((text) => WALLET_CONTEXT.test(text ?? ""));
}

// Parses "Word 3", "#3", "3.", "Recovery word 3", "word ${i + 1}" (static "#").
function wordNumber(text) {
  const value = cleanText(text);
  if (!value) return null;
  const match = value.match(/^(.*?)(\d{1,2}|#)\s*[.:)]?$/);
  if (!match) return null;
  const prefix = match[1].trim();
  if (prefix.length > 30 || !ALLOWED_WORD_PREFIX.test(prefix)) return null;
  return {
    number: match[2] === "#" ? null : Number(match[2]),
    wordPrefix: WORD_PREFIX.test(prefix) || /助[记記][词詞]/.test(prefix),
  };
}

function identifierWordNumber(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const short = text.match(IDENTIFIER_SHORT_WORD);
  if (short) return { number: short[1] === "#" ? null : Number(short[1]), wordPrefix: false };
  const match = text.match(IDENTIFIER_WORD);
  if (!match) return null;
  const digits = match[2] ?? match[3];
  return {
    number: digits === undefined || digits === "" || digits === "#" ? null : Number(digits),
    wordPrefix: true,
  };
}

// ---------------------------------------------------------------- fields

// Field model shared by markup and script analysis. Only site-authored
// descriptive attributes are kept; the value itself is reduced to a boolean.
function classifyField(field) {
  const type = cleanText(field.type).toLowerCase();
  if (field.kind === "input" && EXCLUDED_INPUT_TYPES.has(type)) return null;
  if (field.readOnly || field.disabled || field.prefilled || field.inSearch) return null;
  if (NUMERIC_INPUT_MODES.has(cleanText(field.inputMode).toLowerCase())) return null;
  if (Number.isFinite(field.maxLength) && field.maxLength > 0 && field.maxLength <= 2) return null;
  if (field.pattern && /^\^?(?:\\d|\[0-9\])[*+{]/.test(field.pattern)) return null;
  const autocomplete = cleanText(field.autocomplete).toLowerCase();
  if (/\bone-time-code\b/.test(autocomplete)) return null;
  if (SEARCH_IDENTIFIER.test(field.name ?? "") || SEARCH_IDENTIFIER.test(field.id ?? "")) return null;

  const direct = field.direct.map((part) => ({ ...part, text: cleanText(part.text) })).filter((part) => part.text);
  const own = direct.filter((part) => part.source !== "aria-describedby");
  if (own.some((part) => /^search\b/i.test(part.text))) return null;

  let directMatch = null;
  for (const part of own) {
    const match = requestTerm(part.text);
    if (match) {
      directMatch = { source: part.source, ...match };
      break;
    }
  }
  const identifiers = ["name", "id"].map((source) => ({ source, raw: field[source] ?? "", text: normalizeIdentifier(field[source]) }));
  let identifierMatch = null;
  for (const identifier of identifiers) {
    const match = identifier.text ? requestTerm(identifier.text) : null;
    if (match) {
      identifierMatch = { source: identifier.source, raw: identifier.raw, ...match };
      break;
    }
  }
  const purposeful = own.some((part) => !findTerm(part.text) && NON_SECRET_PURPOSE.test(part.text) && !wordNumber(part.text)) ||
    identifiers.some(({ raw, text }) => raw && !findTerm(text) && !identifierWordNumber(raw) &&
      !GENERIC_IDENTIFIER.test(raw) && NON_SECRET_PURPOSE.test(text)) ||
    !AUTOCOMPLETE_NEUTRAL.has(autocomplete);
  // aria-describedby is a description, not a name: it only counts when the
  // field has no other naming text and it explicitly requests the secret.
  if (!directMatch && !own.length && !purposeful) {
    const described = direct.find((part) => part.source === "aria-describedby");
    const match = described ? requestTerm(described.text, { requireVerb: true }) : null;
    if (match) directMatch = { source: "aria-describedby", ...match };
  }
  const identifierWord = identifierWordNumber(field.name) ?? identifierWordNumber(field.id);
  const word = (own.length ? wordNumber(own[0].text) ??
    wordNumber(own[0].text.replace(/\b(?:recovery|seed|secret|mnemonic)\b/gi, "")) : null) ?? identifierWord;
  const neutral = !directMatch && !identifierMatch && !purposeful && !own.some((part) => findTerm(part.text));
  return {
    field,
    type: field.kind === "textarea" ? "textarea" : type || "text",
    own,
    directMatch,
    identifierMatch,
    neutral,
    purposeful,
    word,
    wordCandidate: field.kind === "input" && !purposeful && (own.length === 0 || Boolean(word)) &&
      (Boolean(word) || !identifiers.some(({ raw }) => raw && !GENERIC_IDENTIFIER.test(raw) && !identifierWordNumber(raw))),
  };
}

function fieldTag(candidate) {
  const { field } = candidate;
  const parts = [candidate.type === "textarea" ? "<textarea" : `<input type=${safeName(candidate.type)}`];
  if (field.name) parts.push(`name="${safeName(field.name)}"`);
  else if (field.id) parts.push(`id="${safeName(field.id)}"`);
  return `${parts.join(" ")}>`;
}

const SOURCE_LABELS = {
  label: "label",
  "aria-labelledby": "aria-labelledby",
  "aria-label": "aria-label",
  placeholder: "placeholder",
  title: "title",
  "aria-describedby": "description",
};

// ---------------------------------------------------------------- findings

function addFinding(state, offset, evidence) {
  if (state.findings.length >= MAX_FINDINGS_PER_FILE) {
    state.limitReached = true;
    return;
  }
  const { line, column } = state.locate(offset);
  const key = `${line}:${column}:${evidence}`;
  if (state.seen.has(key)) return;
  state.seen.add(key);
  state.findings.push({
    checkId: "R1",
    level: "RED",
    filePath: state.filePath,
    line,
    column,
    evidence: `${evidence} at line ${line}, column ${column}`.slice(0, MAX_EVIDENCE_LENGTH),
  });
}

function singleEvidence(prefix, candidate, how) {
  return `${prefix ? `${prefix}secret` : "Secret"} entry field ${fieldTag(candidate)} with ${how}`;
}

// ---------------------------------------------------------------- markup tree

const closingPatterns = new Map();
function closingPattern(name) {
  if (!closingPatterns.has(name)) closingPatterns.set(name, new RegExp(`</${name}(?=[\\s/>])`, "gi"));
  return closingPatterns.get(name);
}

// Builds a lightweight element tree from markup text without rendering it.
function buildTree(source, isSvg) {
  const root = { tag: "#root", attributes: new Map(), parent: null, children: [], depth: 0, start: 0 };
  const stack = [root];
  const open = new Map();
  const fields = [];
  let fieldsTruncated = false;
  const ids = new Map();
  const labelsFor = new Map();
  const scripts = [];
  const endTag = /<\/([A-Za-z][^\s/>]*)[^>]*>/y;
  const top = () => stack[stack.length - 1];
  const pop = () => {
    const element = stack.pop();
    open.set(element.tag, open.get(element.tag) - 1);
  };
  const addText = (from, to) => {
    if (to <= from) return;
    const raw = source.slice(from, to);
    if (!raw.trim()) return;
    top().children.push({ text: decodeEntities(raw), start: from });
  };

  let index = 0;
  while (index < source.length) {
    const start = source.indexOf("<", index);
    if (start < 0) {
      addText(index, source.length);
      break;
    }
    addText(index, start);
    if (source.startsWith("<!--", start)) {
      const close = source.indexOf("-->", start + 4);
      if (close < 0) break;
      index = close + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", start)) {
      const close = source.indexOf("]]>", start + 9);
      if (close < 0) break;
      index = close + 3;
      continue;
    }
    if (source[start + 1] === "/") {
      endTag.lastIndex = start;
      const match = endTag.exec(source);
      if (!match) break;
      const name = match[1].toLowerCase();
      if ((open.get(name) ?? 0) > 0) {
        while (stack.length > 1 && top().tag !== name) pop();
        if (stack.length > 1) pop();
      }
      index = start + match[0].length;
      continue;
    }
    if (source[start + 1] === "!" || source[start + 1] === "?") {
      const close = source.indexOf(">", start + 2);
      if (close < 0) break;
      index = close + 1;
      continue;
    }
    const tag = parseTag(source, start);
    if (tag === undefined) {
      addText(start, start + 1);
      index = start + 1;
      continue;
    }
    if (tag === null) break;
    if (AUTO_CLOSING_SIBLINGS.has(tag.name) && top().tag === tag.name) pop();
    const attributes = new Map();
    for (const attribute of tag.attributes) {
      if (!attributes.has(attribute.name)) attributes.set(attribute.name, decodeEntities(attribute.value));
    }
    const element = { tag: tag.name, attributes, parent: top(), children: [], depth: top().depth + 1, start };
    top().children.push(element);
    const id = attributes.get("id");
    if (id && !ids.has(id)) ids.set(id, element);
    if (tag.name === "label" && attributes.has("for")) {
      const target = attributes.get("for");
      const list = labelsFor.get(target) ?? [];
      if (list.length < MAX_LABELS_PER_FIELD) list.push(element);
      labelsFor.set(target, list);
    }
    if (tag.name === "input" || tag.name === "textarea") {
      if (fields.length < MAX_FIELDS) fields.push(element);
      else fieldsTruncated = true;
    }
    index = tag.end;

    const rawText = isSvg ? tag.name === "script" || tag.name === "style" : RAW_TEXT_ELEMENTS.has(tag.name);
    if (rawText && !(isSvg && tag.selfClosing)) {
      const pattern = closingPattern(tag.name);
      pattern.lastIndex = index;
      const close = pattern.exec(source);
      const bodyEnd = close ? close.index : source.length;
      element.rawText = source.slice(index, bodyEnd);
      element.rawStart = index;
      if (tag.name === "script" && isExecutableScript(tag.attributes, isSvg)) scripts.push(element);
      if (!close) break;
      const closeEnd = source.indexOf(">", close.index);
      index = closeEnd < 0 ? source.length : closeEnd + 1;
      continue;
    }
    if (VOID_ELEMENTS.has(tag.name) || (isSvg && tag.selfClosing)) continue;
    stack.push(element);
    open.set(tag.name, (open.get(tag.name) ?? 0) + 1);
  }
  return { root, fields, ids, labelsFor, scripts, fieldsTruncated };
}

function createTextTools() {
  const textCache = new Map();
  const segmentCache = new Map();
  const buttonCache = new Map();
  const labelableCache = new Map();
  let budget = TEXT_SCAN_BUDGET;
  const visit = () => (budget -= 1) >= 0;

  const elementText = (element) => {
    if (textCache.has(element)) return textCache.get(element);
    let text = "";
    let nodes = 0;
    const stack = [element];
    while (stack.length && text.length < MAX_LABEL_CHARS && nodes < MAX_TEXT_NODES && visit()) {
      const node = stack.pop();
      nodes += 1;
      if (node.text !== undefined) {
        text += ` ${node.text.slice(0, MAX_LABEL_CHARS - text.length)}`;
        continue;
      }
      if (node !== element && SKIPPED_TEXT_ELEMENTS.has(node.tag)) continue;
      for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
    }
    const result = cleanText(text);
    textCache.set(element, result);
    return result;
  };

  // Text segments of a container, split at block-element boundaries,
  // excluding scripts, styles, select options and field contents.
  const segments = (container) => {
    if (segmentCache.has(container)) return segmentCache.get(container);
    let text = "";
    let nodes = 0;
    const stack = [container];
    while (stack.length && text.length < MAX_CONTAINER_CHARS && nodes < MAX_TEXT_NODES && visit()) {
      const node = stack.pop();
      nodes += 1;
      if (node === "\n") {
        text += "\n";
        continue;
      }
      if (node.text !== undefined) {
        text += ` ${node.text.slice(0, MAX_CONTAINER_CHARS - text.length)}`;
        continue;
      }
      if (node !== container && SKIPPED_TEXT_ELEMENTS.has(node.tag)) continue;
      const block = BLOCK_ELEMENTS.has(node.tag);
      if (block) {
        stack.push("\n");
        text += "\n";
      }
      for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
    }
    const result = text.split(/\n|(?<=[.!?。！？])\s+/).map(cleanText).filter(Boolean);
    segmentCache.set(container, result);
    return result;
  };

  const containsButton = (container) => {
    if (buttonCache.has(container)) return buttonCache.get(container);
    const stack = [container];
    let nodes = 0;
    let found = false;
    while (stack.length && nodes < MAX_TEXT_NODES && !found && visit()) {
      const node = stack.pop();
      nodes += 1;
      if (node.text !== undefined) continue;
      const type = (node.attributes.get("type") ?? "").toLowerCase();
      found = node.tag === "button" || (node.tag === "input" && ["submit", "button", "image"].includes(type));
      for (const child of node.children) stack.push(child);
    }
    buttonCache.set(container, found);
    return found;
  };

  // HTML: a <label> without for= labels only its first labelable descendant.
  const firstLabelable = (label) => {
    if (labelableCache.has(label)) return labelableCache.get(label);
    const stack = [...label.children].reverse();
    let nodes = 0;
    let found = null;
    while (stack.length && nodes < MAX_TEXT_NODES && !found && visit()) {
      const node = stack.pop();
      nodes += 1;
      if (node.text !== undefined) continue;
      if (LABELABLE.has(node.tag) && !(node.tag === "input" && (node.attributes.get("type") ?? "").toLowerCase() === "hidden")) {
        found = node;
        break;
      }
      for (let index = node.children.length - 1; index >= 0; index -= 1) stack.push(node.children[index]);
    }
    labelableCache.set(label, found);
    return found;
  };

  return { elementText, segments, containsButton, firstLabelable, exhausted: () => budget < 0 };
}

function isPageLevel(element) {
  return !element || ["#root", "html", "body"].includes(element.tag);
}

function nearestAncestor(element, predicate, limit = MAX_ANCESTOR_WALK) {
  let cursor = element.parent;
  for (let levels = 0; cursor && levels < limit; levels += 1) {
    if (predicate(cursor)) return cursor;
    cursor = cursor.parent;
  }
  return null;
}

// The form or nearby semantic container a field belongs to. Never the page.
function fieldContainer(element) {
  let cursor = element.parent;
  let fallback = null;
  for (let levels = 0; cursor && !isPageLevel(cursor) && levels < MAX_ANCESTOR_WALK; levels += 1) {
    if (cursor.tag === "form") return cursor;
    if (levels < 4 && (SEMANTIC_CONTAINERS.has(cursor.tag) || CONTAINER_ROLES.test(cursor.attributes.get("role") ?? ""))) {
      return cursor;
    }
    if (levels <= 1) fallback = cursor;
    cursor = cursor.parent;
  }
  return fallback;
}

function markupField(element, tree, tools, scriptState) {
  const attributes = element.attributes;
  const direct = [];
  const id = attributes.get("id");
  const labels = [];
  if (id && tree.ids.get(id) === element) labels.push(...(tree.labelsFor.get(id) ?? []));
  const wrapping = nearestAncestor(element, (node) => node.tag === "label" || isPageLevel(node), 6);
  if (wrapping?.tag === "label" && !wrapping.attributes.has("for") && tools.firstLabelable(wrapping) === element) labels.push(wrapping);
  for (const label of labels) direct.push({ source: "label", text: tools.elementText(label) });
  const referenced = (name) => (attributes.get(name) ?? "").split(/\s+/).filter(Boolean).slice(0, 5)
    .map((reference) => tree.ids.get(reference)).filter(Boolean).map((target) => tools.elementText(target)).join(" ");
  direct.push({ source: "aria-labelledby", text: referenced("aria-labelledby") });
  direct.push({ source: "aria-label", text: attributes.get("aria-label") });
  direct.push({ source: "placeholder", text: attributes.get("placeholder") });
  direct.push({ source: "title", text: attributes.get("title") });
  direct.push({ source: "aria-describedby", text: referenced("aria-describedby") });
  const maxLength = Number.parseInt(attributes.get("maxlength") ?? "", 10);
  const scripted = id ? scriptState.match(id) : null;
  return {
    kind: element.tag,
    type: element.tag === "input" ? attributes.get("type") ?? "" : "textarea",
    name: attributes.get("name") ?? "",
    id: id ?? "",
    autocomplete: attributes.get("autocomplete") ?? "",
    inputMode: attributes.get("inputmode") ?? "",
    pattern: attributes.get("pattern") ?? "",
    maxLength: Number.isFinite(maxLength) ? maxLength : null,
    readOnly: attributes.has("readonly") || (attributes.get("aria-readonly") ?? "").toLowerCase() === "true" || scripted?.readOnly,
    disabled: attributes.has("disabled") || (attributes.get("aria-disabled") ?? "").toLowerCase() === "true",
    prefilled: (element.tag === "textarea"
      ? Boolean((element.rawText ?? "").trim())
      : Boolean((attributes.get("value") ?? "").trim())) || Boolean(scripted?.filled),
    inSearch: Boolean(nearestAncestor(element, (node) => node.tag === "search" ||
      (node.attributes.get("role") ?? "").toLowerCase() === "search")),
    direct,
    element,
  };
}

// Ancestor membership counts for candidates, used for grids and peers.
function ancestorMembers(candidates) {
  const members = new Map();
  candidates.forEach((candidate, position) => {
    let cursor = candidate.field.element.parent;
    for (let levels = 0; cursor && levels < MAX_ANCESTOR_WALK; levels += 1) {
      const list = members.get(cursor) ?? [];
      list.push(position);
      members.set(cursor, list);
      cursor = cursor.parent;
    }
  });
  return members;
}

// Groups word-entry fields into 12/24-field grids by shared ancestry.
function findGrids(words) {
  const members = ancestorMembers(words);
  const groups = new Map();
  for (const [element, list] of members) {
    if (element.tag === "#root" || element.tag === "html") continue;
    if (!GRID_SIZES.has(list.length)) continue;
    const key = `${list[0]}:${list.at(-1)}:${list.length}`;
    const group = groups.get(key) ?? { list, deepest: element };
    if (element.depth > group.deepest.depth) group.deepest = element;
    groups.set(key, group);
  }
  const all = [...groups.values()];
  return all
    .filter((group) => !all.some((other) => other !== group && other.list.length > group.list.length &&
      group.list[0] >= other.list[0] && group.list.at(-1) <= other.list.at(-1)))
    .map((group) => ({ ...group, fields: group.list.map((position) => words[position]) }));
}

// Context containers: the base container up to its form, then at most two
// levels beyond the form when those levels hold no other fields. Never the page.
function contextSegments(base, tools, allMembers, sizeOf) {
  if (!base || isPageLevel(base)) return [];
  let container = base;
  let cursor = base;
  for (let levels = 0; levels < 3 && cursor.tag !== "form" && cursor.parent && !isPageLevel(cursor.parent); levels += 1) {
    cursor = cursor.parent;
    container = cursor;
  }
  const collected = [...tools.segments(container)];
  if (container.tag === "form" || nearestAncestor(container, (node) => node.tag === "form")) {
    const form = container.tag === "form" ? container : nearestAncestor(container, (node) => node.tag === "form");
    let outer = form;
    for (let levels = 0; levels < 2 && outer.parent && !isPageLevel(outer.parent); levels += 1) {
      if ((allMembers.get(outer.parent)?.length ?? 0) !== sizeOf(form)) break;
      outer = outer.parent;
    }
    if (outer !== form) collected.push(...tools.segments(outer));
  }
  return collected;
}

function collectScriptState(scripts) {
  const exact = new Map();
  const patterns = [];
  for (const script of scripts) collectScriptFills(script.rawText, exact, patterns);
  return {
    match(id) {
      const found = exact.get(id);
      if (found) return found;
      for (const pattern of patterns) if (pattern.regex.test(id)) return pattern.state;
      return null;
    },
  };
}

function analyzeMarkup(source, state, options) {
  const tree = buildTree(source, options.isSvg);
  const tools = createTextTools();
  const scriptState = options.fragment ? { match: () => null } : collectScriptState(tree.scripts);
  const candidates = tree.fields
    .map((element) => classifyField(markupField(element, tree, tools, scriptState)))
    .filter(Boolean);
  const prefix = options.fragment ? "HTML string builds a " : "";
  const position = (element) => options.position(element.start);
  const allMembers = ancestorMembers(candidates);
  const sizeOf = (element) => allMembers.get(element)?.length ?? 0;
  const walletTexts = (candidate, container) => [
    ...candidate.own.map((part) => part.text),
    ...(container ? contextSegments(container, tools, allMembers, sizeOf) : []),
  ];

  const gridded = new Set();
  const words = candidates.filter((candidate) => candidate.wordCandidate);
  for (const group of findGrids(words)) {
    const count = group.fields.length;
    const numbers = group.fields.map((candidate) => candidate.word?.number);
    const sequential = numbers.every((number) => Number.isInteger(number)) &&
      (numbers.every((number, index) => number === index + 1) || numbers.every((number, index) => number === index));
    const wordPrefixed = group.fields.filter((candidate) => candidate.word?.wordPrefix).length >= count / 2;
    const first = group.fields[0];
    let evidence = null;
    if (sequential && wordPrefixed) {
      const label = first.own[0]?.text || first.field.name || first.field.id;
      evidence = `${prefix}${count}-field recovery word grid of <input> with numbered labels "${plainSnippet(label)}" to ${count}`;
    } else {
      const segments = contextSegments(group.deepest, tools, allMembers, sizeOf);
      const match = requestingSegment(segments, { allowHeading: true });
      const strongEnough = match && (match.strong || verbBeforeTerm(match.text, match));
      if (strongEnough && (match.strong || hasWalletContext(segments)) && corroborated(match, false, segments)) {
        evidence = `${prefix}${count}-field recovery word grid of <input> under "${termSnippet(match.text, match)}" (${match.term})`;
      }
    }
    if (!evidence) continue;
    for (const candidate of group.fields) gridded.add(candidate);
    addFinding(state, position(first.field.element), evidence);
  }

  const neutralByContainer = new Map();
  for (const candidate of candidates) {
    if (!candidate.neutral || candidate.type === "password" || gridded.has(candidate)) continue;
    const container = fieldContainer(candidate.field.element);
    if (!container) continue;
    neutralByContainer.set(container, (neutralByContainer.get(container) ?? 0) + 1);
  }

  for (const candidate of candidates) {
    if (state.findings.length >= MAX_FINDINGS_PER_FILE) {
      state.limitReached = true;
      break;
    }
    if (gridded.has(candidate)) continue;
    const { field } = candidate;
    const container = fieldContainer(field.element);
    if (candidate.directMatch) {
      const match = candidate.directMatch;
      if (!corroborated(match, field.kind === "textarea", walletTexts(candidate, container))) continue;
      addFinding(state, position(field.element),
        singleEvidence(prefix, candidate, `${SOURCE_LABELS[match.source]} "${termSnippet(match.text, match)}" (${match.term})`));
      continue;
    }
    if (candidate.identifierMatch) {
      const match = candidate.identifierMatch;
      const form = nearestAncestor(field.element, (node) => node.tag === "form");
      const context = container ? contextSegments(container, tools, allMembers, sizeOf) : [];
      const entry = form || (container && (tools.containsButton(container) || requestingSegment(context)));
      if (entry && corroborated(match, field.kind === "textarea", walletTexts(candidate, container))) {
        addFinding(state, position(field.element),
          singleEvidence(prefix, candidate, `${match.source} "${safeName(match.raw)}" in an entry ${form ? "form" : "container"} (${match.term})`));
      }
      continue;
    }
    if (!candidate.neutral || !container) continue;
    if (candidate.type !== "password" && (neutralByContainer.get(container) ?? 0) > 1) continue;
    if (candidate.type === "password" && (neutralByContainer.get(container) ?? 0) > 0) continue;
    const segments = contextSegments(container, tools, allMembers, sizeOf);
    let match = requestingSegment(segments, { allowHeading: true });
    // A phrase-shaped field (textarea) in a wallet import form whose only
    // term is a weak hint such as "Typically 12 (sometimes 24) words".
    if (!match && field.kind === "textarea" && hasWalletContext(segments) && segments.some((text) => ENTRY_VERBS.test(text) && !WARNING_WORDS.test(text))) {
      match = segments.map((text) => requestTerm(text)).find(Boolean) ?? null;
    }
    if (!match) continue;
    const entry = verbBeforeTerm(match.text, match) || container.tag === "form" || tools.containsButton(container);
    if (entry && corroborated(match, field.kind === "textarea", segments)) {
      addFinding(state, position(field.element),
        singleEvidence(prefix, candidate, `${container.tag === "form" ? "form" : "container"} text "${termSnippet(match.text, match)}" (${match.term})`));
    }
  }

  if (!options.fragment) {
    for (const script of tree.scripts) {
      if (state.findings.length >= MAX_FINDINGS_PER_FILE) {
        state.limitReached = true;
        break;
      }
      const offset = script.rawStart;
      analyzeJavaScript(script.rawText, state, (local) => options.position(offset + local));
    }
  }
  // Fields beyond the cap or an exhausted text-scan budget may suppress signs.
  if (tree.fieldsTruncated || tools.exhausted()) state.limitReached = true;
}

// ---------------------------------------------------------------- scripts

function templateStaticText(source, token) {
  const end = source[token.end - 1] === "`" && token.end - 1 > token.start ? token.end - 1 : token.end;
  const raw = source.slice(token.start + 1, end);
  let text = "";
  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] === "\\") {
      text += raw.slice(index, index + 2);
      index += 1;
    } else if (raw[index] === "$" && raw[index + 1] === "{") {
      let depth = 0;
      let cursor = index + 2;
      for (; cursor < raw.length; cursor += 1) {
        const character = raw[cursor];
        if (character === "{") depth += 1;
        else if (character === "}") {
          if (depth === 0) break;
          depth -= 1;
        }
      }
      text += "#";
      index = cursor;
    } else text += raw[index];
  }
  return decodeString(text);
}

function splitOnPlus(context, start, end) {
  const { tokens, match } = context;
  const parts = [];
  let partStart = start;
  for (let index = start; index < end; index += 1) {
    const token = tokens[index];
    if (token.type !== "punctuator") continue;
    if ((token.value === "(" || token.value === "[" || token.value === "{") && match[index] > index && match[index] < end) {
      index = match[index];
    } else if (token.value === "+") {
      parts.push([partStart, index]);
      partStart = index + 1;
    }
  }
  parts.push([partStart, end]);
  return parts;
}

// Static text of an expression: a string, a template with interpolations
// shown as "#", or a concatenation in which non-literal parts become "#".
// The map links each part of the text back to its source offset; a part is
// exact only when it is a plain string literal without escapes.
function staticTextWithMap(context, range) {
  if (!range) return null;
  const parts = splitOnPlus(context, ...unwrapRange(context, ...range));
  let text = "";
  let literal = false;
  const map = [];
  for (const part of parts) {
    const [start, end] = unwrapRange(context, ...part);
    const token = context.tokens[start];
    const from = text.length;
    if (end - start === 1 && token.type === "string") {
      text += token.value;
      literal = true;
      const raw = context.source.slice(token.start + 1, token.end - 1);
      map.push({ from, to: text.length, source: token.start + (raw === token.value ? 1 : 0), exact: raw === token.value });
    } else if (end - start === 1 && token.type === "dynamic-template") {
      text += templateStaticText(context.source, token);
      literal = true;
      map.push({ from, to: text.length, source: token.start, exact: false });
    } else {
      text += "#";
      map.push({ from, to: text.length, source: token?.start ?? 0, exact: false });
    }
  }
  return literal ? { text, map } : null;
}

function staticText(context, range) {
  return staticTextWithMap(context, range)?.text ?? null;
}

function literalValue(context, range) {
  const [start, end] = unwrapRange(context, ...range);
  if (end - start !== 1) return { known: false };
  const token = context.tokens[start];
  if (token.type === "identifier" && (token.value === "true" || token.value === "false")) {
    return { known: true, value: token.value === "true" };
  }
  if (token.type === "string") return { known: true, value: token.value };
  if (token.type === "number") return { known: true, value: Number(token.value) };
  return { known: false };
}

function numberLiteral(token) {
  if (token?.type !== "number") return null;
  const value = Number(token.value);
  return Number.isInteger(value) ? value : null;
}

// Iteration count of a classic counted for-loop with literal bounds.
function forLoopCount(context, open) {
  const { tokens, match } = context;
  const close = match[open];
  if (close < 0) return null;
  const parts = [];
  let partStart = open + 1;
  for (let index = open + 1; index < close; index += 1) {
    if (tokens[index].type === "punctuator" && "([{".includes(tokens[index].value) && match[index] > index) {
      index = match[index];
    } else if (isPunctuator(tokens[index], ";")) {
      parts.push([partStart, index]);
      partStart = index + 1;
    }
  }
  parts.push([partStart, close]);
  if (parts.length !== 3) return null;
  let [initStart, initEnd] = parts[0];
  if (["let", "var", "const"].includes(tokens[initStart]?.value)) initStart += 1;
  if (initEnd - initStart !== 3 || !isPunctuator(tokens[initStart + 1], "=")) return null;
  const variable = tokens[initStart].value;
  const from = numberLiteral(tokens[initStart + 2]);
  const [testStart, testEnd] = parts[1];
  if (testEnd - testStart !== 3 || from === null) return null;
  let operator = tokens[testStart + 1].value;
  let bound;
  if (tokens[testStart].value === variable) bound = numberLiteral(tokens[testStart + 2]);
  else if (tokens[testStart + 2].value === variable) {
    bound = numberLiteral(tokens[testStart]);
    operator = { ">": "<", ">=": "<=" }[operator] ?? operator;
  }
  if (bound === null || bound === undefined) return null;
  const update = tokens.slice(parts[2][0], parts[2][1]).map((token) => token.value).join("");
  if (![`${variable}++`, `++${variable}`, `${variable}+=1`].includes(update)) return null;
  if (operator === "<" || operator === "!=" || operator === "!==") return bound - from;
  if (operator === "<=") return bound - from + 1;
  return null;
}

function arrayLengthBefore(context, end) {
  const { tokens, match } = context;
  const last = tokens[end];
  if (isPunctuator(last, ")") && match[end] >= 0) {
    const open = match[end];
    const callee = tokens[open - 1];
    if (callee?.value === "Array" && match[open] === open + 2) return numberLiteral(tokens[open + 1]);
    if (callee?.value === "from" && isPunctuator(tokens[open - 2], ".") && tokens[open - 3]?.value === "Array") {
      const [first] = splitTopLevel(context, open + 1, end);
      if (!first) return null;
      const [objectStart, objectEnd] = unwrapRange(context, ...first);
      if (!isPunctuator(tokens[objectStart], "{") || match[objectStart] !== objectEnd - 1) return null;
      const length = objectProperties(context, [objectStart, objectEnd]).get("length");
      return length && length[1] - length[0] === 1 ? numberLiteral(tokens[length[0]]) : null;
    }
    if (["fill", "keys"].includes(callee?.value) && isPunctuator(tokens[open - 2], ".")) {
      return arrayLengthBefore(context, open - 3);
    }
  }
  if (isPunctuator(last, "]") && match[end] >= 0) {
    let cursor = match[end] + 1;
    if (!isPunctuator(tokens[cursor], "...")) return null;
    cursor += 1;
    if (tokens[cursor]?.value === "new") cursor += 1;
    if (tokens[cursor]?.value === "Array" && isPunctuator(tokens[cursor + 1], "(") && isPunctuator(tokens[cursor + 3], ")")) {
      return numberLiteral(tokens[cursor + 2]);
    }
  }
  return null;
}

// Number of times code at `index` is repeated by an enclosing counted loop,
// Array.from({ length: N }, ...) or Array(N)/[...Array(N)].map(...).
function repetitionCount(context, index) {
  const { tokens, match, parent } = context;
  let group = parent[index];
  for (let levels = 0; group >= 0 && levels < 16; levels += 1) {
    const token = tokens[group];
    if (isPunctuator(token, "{") && isPunctuator(tokens[group - 1], ")")) {
      const open = match[group - 1];
      if (open >= 0 && tokens[open - 1]?.value === "for") return forLoopCount(context, open);
    } else if (isPunctuator(token, "(")) {
      const callee = tokens[group - 1];
      if (callee?.value === "from" && isPunctuator(tokens[group - 2], ".") && tokens[group - 3]?.value === "Array") {
        return arrayLengthBefore(context, match[group]);
      }
      if (ARRAY_ITERATORS.has(callee?.value) && (isPunctuator(tokens[group - 2], ".") || isPunctuator(tokens[group - 2], "?."))) {
        return arrayLengthBefore(context, group - 3);
      }
    }
    group = parent[group];
  }
  return null;
}

function scriptFieldProperty(field, rawName, valueText, literal) {
  const name = rawName.toLowerCase();
  switch (name) {
    case "placeholder":
    case "title":
      field.texts[name] = valueText;
      break;
    case "aria-label":
    case "arialabel":
      field.texts["aria-label"] = valueText;
      break;
    case "name":
    case "id":
    case "type":
    case "autocomplete":
    case "inputmode":
    case "pattern":
      field[{ inputmode: "inputMode" }[name] ?? name] = valueText ?? "";
      break;
    case "maxlength":
      field.maxLength = typeof literal.value === "number" ? literal.value : Number.parseInt(valueText ?? "", 10);
      break;
    case "readonly":
    case "aria-readonly":
    case "disabled":
    case "aria-disabled": {
      // Unknown or non-false values are treated as read-only/disabled, so an
      // uncertain field can never become a finding.
      const flag = !(literal.known && (literal.value === false || literal.value === "false"));
      if (name.includes("readonly")) field.readOnly = field.readOnly || flag;
      else field.disabled = field.disabled || flag;
      break;
    }
    case "value":
    case "defaultvalue":
    case "textcontent":
    case "innertext":
      field.valueAssigned = literal.known ? Boolean(String(literal.value).trim()) : "dynamic";
      break;
    default:
      break;
  }
}

function newScriptField(kind) {
  return { kind, texts: {}, type: kind === "textarea" ? "textarea" : "", name: "", id: "", autocomplete: "", inputMode: "", pattern: "" };
}

function finishScriptField(field, imperative) {
  return {
    ...field,
    // Imperatively assigning any value marks a display field (a generated
    // phrase). A vnode bound to state (value: phrase) is an entry field.
    prefilled: field.valueAssigned === true || (imperative && field.valueAssigned === "dynamic"),
    direct: ["aria-label", "placeholder", "title"].map((source) => ({ source, text: field.texts[source] })),
  };
}

function reportScriptField(context, state, field, at, position, kind) {
  if (field.uncertain) return;
  const candidate = classifyField(field);
  if (!candidate) return;
  const count = repetitionCount(context, at);
  const offset = position(context.tokens[at].start);
  const wordText = candidate.own[0]?.text ?? "";
  const repeated = GRID_SIZES.has(count) && field.kind === "input" && !candidate.purposeful &&
    (candidate.directMatch?.strong || wordNumber(wordText)?.wordPrefix ||
      identifierWordNumber(field.name)?.wordPrefix || identifierWordNumber(field.id)?.wordPrefix);
  if (repeated) {
    const label = wordText || field.name || field.id;
    addFinding(state, offset, `Script ${kind} builds a ${count}-field recovery word grid of <input> labelled "${plainSnippet(label)}"`);
    return;
  }
  const match = candidate.directMatch;
  if (match && corroborated(match, field.kind === "textarea")) {
    addFinding(state, offset, singleEvidence(`Script ${kind} builds a `, candidate, `${SOURCE_LABELS[match.source]} "${termSnippet(match.text, match)}" (${match.term})`));
  }
}

// Simple const/let/var string bindings declared once and never reassigned.
function stringBindings(context) {
  const { tokens } = context;
  const declared = new Map();
  const assigned = new Set();
  for (let index = 0; index + 2 < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.type !== "identifier" || isPunctuator(tokens[index - 1], ".") || isPunctuator(tokens[index - 1], "?.")) continue;
    if (!isPunctuator(tokens[index + 1], "=")) continue;
    if (["const", "let", "var"].includes(tokens[index - 1]?.value)) {
      const range = [index + 2, expressionEnd(context, index + 2)];
      const list = declared.get(token.value) ?? [];
      list.push(range);
      declared.set(token.value, list);
    } else assigned.add(token.value);
  }
  const bindings = new Map();
  for (const [name, list] of declared) if (list.length === 1 && !assigned.has(name)) bindings.set(name, list[0]);
  return bindings;
}

// Records markup fields that inline scripts fill (getElementById(id).value =)
// or make read-only, so a generator that displays a new phrase is excluded.
function collectScriptFills(source, exact, patterns) {
  const tokens = tokenize(source);
  if (!tokens.length) return;
  const { match, parent } = pairBrackets(tokens);
  const context = { tokens, match, parent, source };
  const record = (selector, effect) => {
    if (!selector) return;
    let id = selector.trim();
    if (id.startsWith("#")) id = id.slice(1);
    else if (selector.includes("[") || selector.includes(".") || selector.includes(" ")) return;
    if (!id) return;
    if (id.includes("#")) {
      const regex = new RegExp(`^${id.split("#").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\d{1,2}")}$`);
      patterns.push({ regex, state: { ...effect } });
      return;
    }
    exact.set(id, { ...(exact.get(id) ?? {}), ...effect });
  };
  const effectAt = (cursor) => {
    if (!isPunctuator(tokens[cursor], ".") || tokens[cursor + 1]?.type !== "identifier") return null;
    const property = tokens[cursor + 1].value.toLowerCase();
    if (isPunctuator(tokens[cursor + 2], "=")) {
      if (["value", "defaultvalue", "textcontent", "innertext"].includes(property)) return { filled: true };
      if (property === "readonly") return { readOnly: true };
    }
    if (property === "setattribute" && isPunctuator(tokens[cursor + 2], "(")) {
      const args = match[cursor + 2] > cursor + 2 ? splitTopLevel(context, cursor + 3, match[cursor + 2]) : [];
      const attribute = args[0] ? staticText(context, args[0])?.toLowerCase() : null;
      if (attribute === "readonly") return { readOnly: true };
      if (attribute === "value") return { filled: true };
    }
    if (property === "val" && isPunctuator(tokens[cursor + 2], "(") && match[cursor + 2] > cursor + 3) return { filled: true };
    return null;
  };
  const selectorCall = (index) => {
    const token = tokens[index];
    if (token.type === "identifier" && ["getElementById", "querySelector"].includes(token.value) &&
      isPunctuator(tokens[index + 1], "(") && match[index + 1] > index + 1) {
      const args = splitTopLevel(context, index + 2, match[index + 1]);
      const text = args[0] ? staticText(context, args[0]) : null;
      return { selector: token.value === "getElementById" && text ? `#${text}` : text, close: match[index + 1] };
    }
    if (token.type === "identifier" && ["$", "jQuery"].includes(token.value) && isPunctuator(tokens[index + 1], "(") && match[index + 1] > index + 1) {
      const args = splitTopLevel(context, index + 2, match[index + 1]);
      return { selector: args[0] ? staticText(context, args[0]) : null, close: match[index + 1] };
    }
    return null;
  };
  for (let index = 0; index < tokens.length; index += 1) {
    const call = selectorCall(index);
    if (!call) continue;
    const direct = effectAt(call.close + 1);
    if (direct) record(call.selector, direct);
    let chainStart = index;
    while (chainStart >= 2 && isPunctuator(tokens[chainStart - 1], ".") && tokens[chainStart - 2].type === "identifier") chainStart -= 2;
    if (!isPunctuator(tokens[chainStart - 1], "=") || tokens[chainStart - 2]?.type !== "identifier") continue;
    const binding = tokens[chainStart - 2].value;
    let group = parent[index];
    while (group >= 0 && !isPunctuator(tokens[group], "{")) group = parent[group];
    const blockEnd = group >= 0 && match[group] > group ? match[group] : tokens.length;
    for (let cursor = call.close + 1; cursor < blockEnd; cursor += 1) {
      if (tokens[cursor].type !== "identifier" || tokens[cursor].value !== binding) continue;
      if (isPunctuator(tokens[cursor - 1], ".")) continue;
      if (isPunctuator(tokens[cursor + 1], "=")) break;
      const effect = effectAt(cursor + 1);
      if (effect) record(call.selector, effect);
    }
  }
}

function analyzeJavaScript(source, state, position) {
  const tokens = tokenize(source);
  if (!tokens.length) return;
  const { match, parent } = pairBrackets(tokens);
  const context = { tokens, match, parent, source };
  const bindings = stringBindings(context);
  const callArgs = (open) => (match[open] > open ? splitTopLevel(context, open + 1, match[open]) : null);
  const fragment = (range, requireField) => {
    let resolved = staticTextWithMap(context, range);
    if (!resolved) {
      const [start, end] = unwrapRange(context, ...range);
      const binding = end - start === 1 && tokens[start].type === "identifier" ? bindings.get(tokens[start].value) : null;
      if (binding) resolved = staticTextWithMap(context, binding);
    }
    if (!resolved || (requireField && !/<(?:input|textarea)\b/i.test(resolved.text))) return;
    const { map } = resolved;
    analyzeMarkup(resolved.text, state, {
      isSvg: false,
      fragment: true,
      position: (local) => {
        const part = map.find((entry) => local >= entry.from && local < entry.to) ?? map[0];
        return position(part.exact ? part.source + (local - part.from) : part.source);
      },
    });
  };

  for (let index = 0; index < tokens.length; index += 1) {
    if (state.findings.length >= MAX_FINDINGS_PER_FILE) {
      state.limitReached = true;
      break;
    }
    const token = tokens[index];
    const previous = tokens[index - 1];
    const next = tokens[index + 1];
    const member = isPunctuator(previous, ".") || isPunctuator(previous, "?.");

    // HTML strings handed to DOM sinks.
    if (token.type === "identifier" && member && ["innerHTML", "outerHTML"].includes(token.value) &&
      (isPunctuator(next, "=") || isPunctuator(next, "+="))) {
      fragment([index + 2, expressionEnd(context, index + 2)], false);
      continue;
    }
    if (token.type === "identifier" && isPunctuator(next, "(")) {
      const args = callArgs(index + 1);
      if (args?.length) {
        if (member && token.value === "insertAdjacentHTML" && args[1]) fragment(args[1], false);
        else if (member && ["write", "writeln"].includes(token.value) && tokens[index - 2]?.value === "document") fragment(args[0], false);
        else if (member && SVELTE_HTML_SINKS.has(token.value) && tokens[index - 2]?.value === "$") fragment(args[0], true);
        else if (member && JQUERY_HTML_SINKS.has(token.value)) fragment(args[0], true);
        else if (!member && ["$", "jQuery"].includes(token.value)) fragment(args[0], true);
      }
    }
    if (token.type === "identifier" && token.value === "html" && !member &&
      (next?.type === "dynamic-template" || (next?.type === "string" && next.template))) {
      fragment([index + 1, index + 2], true);
    }

    // createElement / jsx / h / Vue vnode / Svelte element() creation.
    if (token.type !== "identifier") continue;
    const callee = token.value.replace(/^_+/, "");
    const svelteElement = callee === "element" && !member;
    if (!VNODE_CALLEES.has(callee) && !svelteElement) continue;
    let open = index + 1;
    if (isPunctuator(tokens[open], ")") && isPunctuator(tokens[open + 1], "(")) open += 1;
    if (!isPunctuator(tokens[open], "(")) continue;
    const args = callArgs(open);
    if (!args?.length) continue;
    const tagName = staticText(context, args[0])?.trim().toLowerCase();
    if (tagName !== "input" && tagName !== "textarea") continue;
    const field = newScriptField(tagName);
    const readProps = (range) => {
      const [propsStart, propsEnd] = unwrapRange(context, ...range);
      if (!isPunctuator(tokens[propsStart], "{") || match[propsStart] !== propsEnd - 1) return false;
      for (const [key, value] of objectProperties(context, [propsStart, propsEnd])) {
        if (!value) {
          if (/^(?:readonly|disabled)$/i.test(key)) field[key.toLowerCase() === "disabled" ? "disabled" : "readOnly"] = true;
          continue;
        }
        const literal = literalValue(context, value);
        const lower = key.toLowerCase();
        if ((lower === "value" || lower === "defaultvalue") && !literal.known) continue;
        scriptFieldProperty(field, key, staticText(context, value), literal);
      }
      return true;
    };

    if (args.length >= 2 && !svelteElement) {
      if (!readProps(args[1])) continue;
      reportScriptField(context, state, finishScriptField(field, false), index, position, "element factory");
      continue;
    }
    if (!(member && callee === "createElement") && !svelteElement) continue;

    let chainStart = index;
    while (chainStart >= 2 && (isPunctuator(tokens[chainStart - 1], ".") || isPunctuator(tokens[chainStart - 1], "?.")) &&
      tokens[chainStart - 2].type === "identifier") chainStart -= 2;
    // Object.assign(document.createElement("input"), { placeholder: ... })
    if (isPunctuator(tokens[chainStart - 1], "(") && tokens[chainStart - 2]?.value === "assign" &&
      tokens[chainStart - 4]?.value === "Object") {
      const assignArgs = callArgs(chainStart - 1);
      if (assignArgs?.[1] && readProps(assignArgs[1])) {
        reportScriptField(context, state, finishScriptField(field, true), index, position, "createElement");
      }
      continue;
    }
    if (!isPunctuator(tokens[chainStart - 1], "=") || tokens[chainStart - 2]?.type !== "identifier") continue;
    const binding = tokens[chainStart - 2].value;
    let group = parent[index];
    while (group >= 0 && !isPunctuator(tokens[group], "{")) group = parent[group];
    const blockEnd = group >= 0 && match[group] > group ? match[group] : tokens.length;
    for (let cursor = match[open] + 1; cursor < blockEnd; cursor += 1) {
      const use = tokens[cursor];
      if (use.type !== "identifier" || use.value !== binding) continue;
      const before = tokens[cursor - 1];
      if (isPunctuator(before, ".") || isPunctuator(before, "?.")) continue;
      const after = tokens[cursor + 1];
      if (isPunctuator(after, "=")) break;
      if (isPunctuator(after, ".") && tokens[cursor + 2]?.type === "identifier") {
        const property = tokens[cursor + 2].value;
        if (isPunctuator(tokens[cursor + 3], "=")) {
          const range = [cursor + 4, expressionEnd(context, cursor + 4)];
          scriptFieldProperty(field, property, staticText(context, range), literalValue(context, range));
        } else if (property === "setAttribute" && isPunctuator(tokens[cursor + 3], "(")) {
          const setArgs = callArgs(cursor + 3);
          const attribute = setArgs?.[0] ? staticText(context, setArgs[0]) : null;
          if (attribute && setArgs[1]) scriptFieldProperty(field, attribute, staticText(context, setArgs[1]), literalValue(context, setArgs[1]));
        }
        continue;
      }
      // Passed as an argument: attr(el, name, value) is read; known DOM
      // placement calls are harmless; any other function could change the
      // field (e.g. make it read-only), so the field becomes uncertain.
      const group = parent[cursor];
      if (group < 0 || !isPunctuator(tokens[group], "(")) continue;
      const calleeName = tokens[group - 1]?.value;
      if (calleeName === "attr" && isPunctuator(before, "(") && isPunctuator(after, ",")) {
        const attrArgs = callArgs(group);
        const attribute = attrArgs?.[1] ? staticText(context, attrArgs[1]) : null;
        if (attribute && attrArgs[2]) scriptFieldProperty(field, attribute, staticText(context, attrArgs[2]), literalValue(context, attrArgs[2]));
      } else if (calleeName === "assign" && tokens[group - 3]?.value === "Object") {
        const assignArgs = callArgs(group);
        if (assignArgs?.[1]) readProps(assignArgs[1]);
      } else if (!DOM_PLACEMENT_CALLS.has(calleeName)) {
        field.uncertain = true;
      }
    }
    reportScriptField(context, state, finishScriptField(field, true), index, position, svelteElement ? "element()" : "createElement");
  }
}

// ---------------------------------------------------------------- exports

export function detectR1({ filePath, content } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("R1 requires a file path and decoded text content");
  }
  if (!R1_CHECK?.implemented || R1_CHECK.level !== "RED") {
    throw new Error("R1 is not registered as implemented");
  }
  const state = { filePath, findings: [], seen: new Set(), locate: lineLocator(content) };
  const extension = filePath.toLowerCase().split(".").pop();
  if (JAVASCRIPT_EXTENSIONS.has(extension)) {
    analyzeJavaScript(content, state, (offset) => offset);
  } else if (MARKUP_EXTENSIONS.has(extension)) {
    analyzeMarkup(content, state, { isSvg: extension === "svg", fragment: false, position: (offset) => offset });
  }
  const findings = state.findings.sort((left, right) => left.line - right.line || left.column - right.column);
  if (state.limitReached) findings.limitReached = true;
  return findings;
}

export async function scanVerifiedSiteFilesForR1(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "R1",
    detector: detectR1,
  });
}
