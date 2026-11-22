import path from "node:path";
import { DANGER_CHECKS } from "./phase4-checks.js";
import { scanVerifiedSiteFilesForCheck } from "./phase4-verified-files.js";

const Y6_CHECK = DANGER_CHECKS.find((check) => check.id === "Y6");
const MAX_EVIDENCE_LENGTH = 360;
const SCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs"]);

function locationAt(source, offset) {
  const before = source.slice(0, Math.max(0, offset));
  const line = before.split("\n").length;
  return { line, column: before.length - before.lastIndexOf("\n") };
}

function safeDestination(value) {
  const target = String(value ?? "").trim().replace(/^["']|["']$/g, "");
  if (!target || /[\u0000-\u0020\u007f]/.test(target) || /^(?:javascript|data|blob):/i.test(target)) return null;
  try {
    const url = new URL(target, "https://relative.invalid");
    if (!["http:", "https:"].includes(url.protocol)) return null;
    const isRelative = url.hostname === "relative.invalid";
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return (isRelative ? url.pathname : `${url.protocol}//${url.host}${url.pathname}`).slice(0, 130);
  } catch {
    return null;
  }
}

function parseAttributes(raw, offset) {
  const tagName = raw.match(/^<\s*([^\s/>]+)/)?.[1]?.toLowerCase();
  if (!tagName) return null;
  const attributes = new Map();
  const source = raw.replace(/^<\s*[^\s/>]+|\/?>$/g, "");
  const expression = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let match;
  while ((match = expression.exec(source))) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attributes.set(name, { value, offset: offset + match.index + match[0].indexOf(value) });
  }
  return { tagName, attributes };
}

function htmlTags(source) {
  const tags = [];
  const openElements = [];
  const voidElements = new Set([
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
    "param", "source", "track", "wbr",
  ]);
  const closeElement = (tagName) => {
    for (let elementIndex = openElements.length - 1; elementIndex >= 0; elementIndex -= 1) {
      if (openElements[elementIndex].tagName === tagName) {
        openElements.length = elementIndex;
        break;
      }
    }
  };
  let index = 0;
  while (index < source.length) {
    const start = source.indexOf("<", index);
    if (start < 0) break;
    if (source.startsWith("<!--", start)) {
      const end = source.indexOf("-->", start + 4);
      index = end < 0 ? source.length : end + 3;
      continue;
    }
    let cursor = start + 1;
    let quote = "";
    while (cursor < source.length) {
      const character = source[cursor];
      if (quote) {
        if (character === quote) quote = "";
      } else if (character === '"' || character === "'") {
        quote = character;
      } else if (character === ">") {
        break;
      }
      cursor += 1;
    }
    if (cursor >= source.length) break;
    const raw = source.slice(start, cursor + 1);
    const closingTag = raw.match(/^<\s*\/\s*([^\s/>]+)/);
    if (closingTag) {
      closeElement(closingTag[1].toLowerCase());
    } else if (!/^<\s*[!/?]/.test(raw)) {
      const parsed = parseAttributes(raw, start);
      if (parsed) {
        const tag = { ...parsed, start, end: cursor + 1, ancestors: [...openElements] };
        tags.push(tag);
        const selfClosing = /\/\s*>$/.test(raw);
        if (!selfClosing && !voidElements.has(parsed.tagName)) openElements.push(tag);
        if (["script", "style", "textarea", "title"].includes(parsed.tagName) && !/\/\s*>$/.test(raw)) {
          const close = source.slice(cursor + 1).match(new RegExp(`</${parsed.tagName}\\s*>`, "i"));
          if (close) {
            closeElement(parsed.tagName);
            index = cursor + 1 + close.index + close[0].length;
            continue;
          }
          index = source.length;
          continue;
        }
      }
    }
    index = cursor + 1;
  }
  return tags;
}

function meaningfulFrameSource(value, attributes) {
  if (attributes.has("srcdoc")) return false;
  const source = String(value ?? "").trim();
  return Boolean(source) && !/^about:blank$/i.test(source) && !/^javascript:/i.test(source) && !/^#/.test(source);
}

function declarationsHideFrame(style) {
  const declarations = new Map();
  for (const declaration of String(style ?? "").split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 0) continue;
    declarations.set(
      declaration.slice(0, separator).trim().toLowerCase(),
      declaration.slice(separator + 1).replace(/\s*!important\s*$/i, "").trim().toLowerCase(),
    );
  }
  if (declarations.get("display") === "none") return "display:none";
  if (declarations.get("visibility") === "hidden" || declarations.get("visibility") === "collapse") {
    return `visibility:${declarations.get("visibility")}`;
  }
  if (Number.parseFloat(declarations.get("opacity")) === 0) return "opacity:0";
  if (["width", "height"].some((key) => /^(?:0+(?:\.0+)?)(?:px|em|rem|%|vw|vh)?$/.test(declarations.get(key) ?? ""))) {
    return "zero CSS dimensions";
  }
  const position = declarations.get("position");
  if (["absolute", "fixed"].includes(position)) {
    for (const key of ["left", "top", "right", "bottom"]) {
      const match = declarations.get(key)?.match(/^(-?\d+(?:\.\d+)?)px$/);
      if (match && Math.abs(Number(match[1])) >= 1000) return `off-screen ${key}:${match[1]}px`;
    }
  }
  return null;
}

function frameSource(tag) {
  return tag.attributes.get("src")?.value ?? "";
}

function frameMatchesSelector(tag, selector) {
  const normalized = selector.trim();
  if (!normalized || /[+~:]|\/\*/.test(normalized)) return false;
  const parts = normalized.replace(/\s*>\s*/g, " > ").split(/\s+/);
  const compounds = [];
  const combinators = [];
  for (const part of parts) {
    if (part === ">") {
      if (!compounds.length || combinators.length >= compounds.length) return false;
      combinators.push("child");
    } else {
      if (compounds.length && combinators.length < compounds.length) combinators.push("descendant");
      compounds.push(part);
    }
  }
  if (!compounds.length || combinators.length !== compounds.length - 1) return false;

  const matchesCompound = (element, compound) => {
    if (!element) return false;
    let remaining = compound;
    const typeMatch = remaining.match(/^(?:[A-Za-z][\w-]*|\*)/);
    if (typeMatch) {
      if (typeMatch[0] !== "*" && element.tagName !== typeMatch[0].toLowerCase()) return false;
      remaining = remaining.slice(typeMatch[0].length);
    }
    const tokens = /([#.])([\w-]+)|\[([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\]/g;
    let consumed = "";
    let token;
    while ((token = tokens.exec(remaining))) {
      if (remaining.slice(consumed.length, token.index).trim()) return false;
      consumed = remaining.slice(0, token.index + token[0].length);
      if (token[1] === "#") {
        if (element.attributes.get("id")?.value !== token[2]) return false;
      } else if (token[1] === ".") {
        if (!(element.attributes.get("class")?.value ?? "").split(/\s+/).includes(token[2])) return false;
      } else {
        const attribute = element.attributes.get(token[3].toLowerCase());
        const expected = token[4] ?? token[5] ?? token[6];
        if (!attribute || (expected !== undefined && attribute.value !== expected)) return false;
      }
    }
    return remaining.slice(consumed.length).trim() === "";
  };

  const matchesAt = (element, compoundIndex) => {
    if (!matchesCompound(element, compounds[compoundIndex])) return false;
    if (compoundIndex === 0) return true;
    const ancestors = element.ancestors ?? [];
    if (combinators[compoundIndex - 1] === "child") {
      return matchesAt(ancestors.at(-1), compoundIndex - 1);
    }
    for (let ancestorIndex = ancestors.length - 1; ancestorIndex >= 0; ancestorIndex -= 1) {
      if (matchesAt(ancestors[ancestorIndex], compoundIndex - 1)) return true;
    }
    return false;
  };

  return matchesAt(tag, compounds.length - 1);
}

function cssHidingRules(css) {
  const rules = [];
  const commentMasked = String(css).replace(/\/\*[\s\S]*?\*\//g, (comment) =>
    comment.replace(/[^\r\n]/g, " "));
  for (const match of commentMasked.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const reason = declarationsHideFrame(match[2]);
    if (!reason) continue;
    const selectors = match[1].split(",").map((selector) => selector.trim());
    const { line, column } = locationAt(commentMasked, match.index);
    rules.push({ selectors, reason, line, column });
  }
  return rules;
}

function safeFrameDestination(source) {
  const target = String(source ?? "").trim();
  try {
    const url = new URL(target, "https://relative.invalid");
    if (!["http:", "https:"].includes(url.protocol)) return null;
    const isRelative = url.hostname === "relative.invalid";
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return (isRelative ? url.pathname : `${url.protocol}//${url.host}${url.pathname}`).slice(0, 130);
  } catch {
    return null;
  }
}

function addFinding(findings, source, filePath, offset, description) {
  const { line, column } = locationAt(source, offset);
  findings.push({
    checkId: "Y6",
    level: "YELLOW",
    filePath,
    line,
    column,
    evidence: `${description} at line ${line}, column ${column}`.slice(0, MAX_EVIDENCE_LENGTH),
  });
}

async function findHiddenFrames({ content, filePath, readVerifiedFile }) {
  const tags = htmlTags(content);
  const frames = tags.filter(({ tagName }) => tagName === "iframe" || tagName === "frame");
  if (!frames.length) return [];
  const styleSources = [];

  for (const tag of tags.filter(({ tagName }) => tagName === "style")) {
    const close = content.slice(tag.end).match(/<\/style\s*>/i);
    if (!close) continue;
    const start = tag.end;
    styleSources.push({ path: filePath, text: content.slice(start, start + close.index), offset: start });
  }

  for (const link of tags.filter(({ tagName }) => tagName === "link")) {
    const rel = (link.attributes.get("rel")?.value ?? "").toLowerCase().split(/\s+/);
    if (!rel.includes("stylesheet")) continue;
    const href = link.attributes.get("href")?.value;
    if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) continue;
    const base = path.posix.dirname(filePath);
    const targetPath = href.startsWith("/")
      ? path.posix.normalize(href.slice(1))
      : path.posix.normalize(path.posix.join(base, href.split(/[?#]/, 1)[0]));
    if (targetPath === ".." || targetPath.startsWith("../")) continue;
    const css = await readVerifiedFile?.(targetPath);
    if (css !== null && css !== undefined) styleSources.push({ path: targetPath, text: css, offset: 0 });
  }

  const rules = styleSources.flatMap((style) =>
    cssHidingRules(style.text).map((rule) => ({ ...rule, source: style })),
  );
  const findings = [];
  for (const frame of frames) {
    const source = frameSource(frame);
    if (!meaningfulFrameSource(source, frame.attributes)) continue;
    const reasons = [];
    if (frame.attributes.has("hidden")) reasons.push("hidden attribute");
    for (const dimension of ["width", "height"]) {
      const value = frame.attributes.get(dimension)?.value.trim();
      if (value && Number(value) === 0) reasons.push(`${dimension}=0`);
    }
    const inlineStyle = frame.attributes.get("style");
    if (inlineStyle) {
      const reason = declarationsHideFrame(inlineStyle.value);
      if (reason) reasons.push(reason);
    }
    const applicableRules = rules.filter((rule) =>
      rule.selectors.some((selector) => frameMatchesSelector(frame, selector)));
    if (!reasons.length && !applicableRules.length) continue;
    const destination = safeFrameDestination(source);
    const reason = [...new Set(reasons.concat(applicableRules.map((rule) => rule.reason)))].slice(0, 4).join(", ");
    const cssEvidence = applicableRules[0]
      ? `; CSS ${applicableRules[0].source.path}:${applicableRules[0].line} ${applicableRules[0].reason}`
      : "";
    addFinding(
      findings,
      content,
      filePath,
      frame.start,
      `Hidden ${frame.tagName} (${reason})${destination ? ` loading ${destination}` : ""}${cssEvidence}`,
    );
  }
  return findings;
}

function parseRefresh(tag) {
  if (tag.tagName !== "meta") return null;
  const equiv = tag.attributes.get("http-equiv")?.value.trim().toLowerCase();
  if (equiv !== "refresh") return null;
  const content = tag.attributes.get("content")?.value ?? "";
  const match = content.match(/^\s*\d+(?:\.\d+)?\s*;\s*url\s*=\s*(?:"([^"]+)"|'([^']+)'|(.+?))\s*;?\s*$/i);
  const destination = (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
  return safeDestination(destination) ? { destination, offset: tag.start } : null;
}

function tokenizeJavaScript(source) {
  const tokens = [];
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (source.startsWith("//", index)) {
      const end = source.indexOf("\n", index + 2);
      index = end < 0 ? source.length : end + 1;
      continue;
    }
    if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      index = end < 0 ? source.length : end + 2;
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
    if (source.startsWith("=>", index)) {
      tokens.push({ type: "punctuator", value: "=>", start: index, end: index + 2 });
      index += 2;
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
  return tokens.length - 1;
}

function callbackRange(tokens, start) {
  let arrow = -1;
  for (let index = start; index < tokens.length; index += 1) {
    if (tokens[index].value === "=>") {
      arrow = index;
      break;
    }
    if (tokens[index].value === "function") {
      const body = tokens.findIndex((token, tokenIndex) => tokenIndex > index && token.value === "{");
      if (body < 0) return null;
      return { start: body + 1, end: matchingToken(tokens, body, "{", "}") };
    }
    if ([",", ";"].includes(tokens[index].value)) return null;
  }
  if (arrow < 0) return null;
  if (tokens[arrow + 1]?.value === "{") {
    return { start: arrow + 2, end: matchingToken(tokens, arrow + 1, "{", "}") };
  }
  let end = arrow + 1;
  let depth = 0;
  for (; end < tokens.length; end += 1) {
    if (["(", "[", "{"].includes(tokens[end].value)) depth += 1;
    if ([")", "]", "}"].includes(tokens[end].value)) {
      if (depth === 0) break;
      depth -= 1;
    }
    if (tokens[end].value === "," && depth === 0) break;
  }
  return { start: arrow + 1, end };
}

function functionRanges(tokens) {
  const ranges = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (tokens[index].value === "function") {
      const body = tokens.findIndex((token, tokenIndex) => tokenIndex > index && token.value === "{");
      if (body >= 0) ranges.push({ start: body + 1, end: matchingToken(tokens, body, "{", "}") });
    }
    if (tokens[index].value === "=>") {
      if (tokens[index + 1]?.value === "{") {
        ranges.push({ start: index + 2, end: matchingToken(tokens, index + 1, "{", "}") });
      } else {
        let end = index + 1;
        let depth = 0;
        for (; end < tokens.length; end += 1) {
          if (["(", "[", "{"].includes(tokens[end].value)) depth += 1;
          else if ([")", "]", "}"].includes(tokens[end].value)) {
            if (depth === 0) break;
            depth -= 1;
          } else if ([",", ";"].includes(tokens[end].value) && depth === 0) {
            break;
          }
        }
        ranges.push({ start: index + 1, end });
      }
    }
  }
  return ranges;
}

function immediatelyInvokedRanges(tokens) {
  return functionRanges(tokens).filter((range) =>
    tokens[range.end + 1]?.value === ")" && tokens[range.end + 2]?.value === "("
    || tokens[range.end + 1]?.value === "(");
}

function containsIndex(range, index) {
  return index >= range.start && index < range.end;
}

function callArguments(tokens, openIndex) {
  const end = matchingToken(tokens, openIndex, "(", ")");
  const args = [];
  let start = openIndex + 1;
  let depth = 0;
  for (let index = start; index < end; index += 1) {
    if (["(", "[", "{"].includes(tokens[index].value)) depth += 1;
    else if ([")", "]", "}"].includes(tokens[index].value)) depth -= 1;
    else if (tokens[index].value === "," && depth === 0) {
      args.push({ start, end: index });
      start = index + 1;
    }
  }
  if (start < end) args.push({ start, end });
  return args;
}

function startupRanges(tokens, isAutomatic) {
  const ranges = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (!isAutomatic(index)) continue;
    const isOnloadAssignment = ["window", "document", "self", "globalThis"].includes(tokens[index].value)
      && tokens[index + 1]?.value === "."
      && tokens[index + 2]?.value === "onload"
      && tokens[index + 3]?.value === "=";
    if (isOnloadAssignment) {
      const range = callbackRange(tokens, index + 4);
      if (range) ranges.push(range);
    }

    const isAddEventListener = tokens[index].value === "addEventListener"
      && tokens[index - 1]?.value === "."
      && tokens[index + 1]?.value === "(";
    const isTimer = ["setTimeout", "setInterval"].includes(tokens[index].value)
      && tokens[index + 1]?.value === "(";
    if (!isAddEventListener && !isTimer) continue;
    const args = callArguments(tokens, index + 1);
    if (!args.length) continue;
    if (isAddEventListener) {
      const event = tokens[args[0].start]?.value?.toLowerCase();
      if (!["load", "domcontentloaded"].includes(event)) continue;
      if (args[1]) {
        const range = callbackRange(tokens, args[1].start);
        if (range) ranges.push(range);
      }
    } else {
      const range = callbackRange(tokens, args[0].start);
      if (range) ranges.push(range);
    }
  }
  return ranges;
}

function redirectCandidates(tokens) {
  const candidates = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (
      token.value === "location" &&
      tokens[index - 1]?.value !== "." &&
      tokens[index + 1]?.value === "="
    ) {
      candidates.push({ index, kind: "location assignment", valueIndex: index + 2 });
      continue;
    }
    if (
      token.value === "location" &&
      tokens[index - 1]?.value !== "." &&
      tokens[index + 1]?.value === "." &&
      ["href", "assign", "replace"].includes(tokens[index + 2]?.value)
    ) {
      const property = tokens[index + 2].value;
      if (property === "href" && tokens[index + 3]?.value === "=") {
        candidates.push({ index, kind: "location.href assignment", valueIndex: index + 4 });
      } else if (["assign", "replace"].includes(property) && tokens[index + 3]?.value === "(") {
        candidates.push({ index, kind: `location.${property}()`, valueIndex: index + 4 });
      }
      continue;
    }
    const windowLocation = ["window", "self", "globalThis", "document"].includes(token.value)
      && tokens[index + 1]?.value === "."
      && tokens[index + 2]?.value === "location";
    if (windowLocation) {
      const endIndex = index + 3;
      if (tokens[endIndex]?.value === "=") {
        candidates.push({ index, kind: "location assignment", valueIndex: endIndex + 1 });
      } else if (tokens[endIndex]?.value === "." && tokens[endIndex + 1]?.value === "href" && tokens[endIndex + 2]?.value === "=") {
        candidates.push({ index, kind: "location.href assignment", valueIndex: endIndex + 3 });
      } else if (
        tokens[endIndex]?.value === "." &&
        ["assign", "replace"].includes(tokens[endIndex + 1]?.value) &&
        tokens[endIndex + 2]?.value === "("
      ) {
        candidates.push({
          index,
          kind: `location.${tokens[endIndex + 1].value}()`,
          valueIndex: endIndex + 3,
        });
      }
      continue;
    }
    const windowOpen = ["window", "self", "globalThis"].includes(token.value)
      && tokens[index + 1]?.value === "."
      && tokens[index + 2]?.value === "open"
      && tokens[index + 3]?.value === "(";
    if (windowOpen) candidates.push({ index, kind: "window.open()", valueIndex: index + 4 });
  }
  return candidates;
}

function redirectFindings(source, filePath, sourceOffset = 0, inlineOnload = false, locationSource = source) {
  const tokens = tokenizeJavaScript(source);
  const excludedRanges = functionRanges(tokens);
  const invokedRanges = immediatelyInvokedRanges(tokens);
  const clickRanges = [];
  for (let index = 0; index < tokens.length - 3; index += 1) {
    const clickProperty = ["onclick", "onpointerdown", "onpointerup", "onmousedown", "onmouseup", "ontouchstart", "ontouchend"]
      .includes(tokens[index].value.toLowerCase());
    if (clickProperty && tokens[index - 1]?.value === "." && tokens[index + 1]?.value === "=") {
      const range = callbackRange(tokens, index + 2);
      if (range) clickRanges.push(range);
    }
    if (tokens[index].value !== "addEventListener" || tokens[index - 1]?.value !== ".") continue;
    const args = callArguments(tokens, index + 1);
    if (!args.length) continue;
    const event = tokens[args[0].start]?.value?.toLowerCase();
    if (!["click", "pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend"].includes(event)) continue;
    if (args[1]) clickRanges.push({ start: args[1].start, end: args[1].end });
  }
  const inFunction = (index) => excludedRanges.some((range) => containsIndex(range, index))
    && !invokedRanges.some((range) => containsIndex(range, index))
    || clickRanges.some((range) => containsIndex(range, index));
  const isAutomatic = (index) => inlineOnload || !inFunction(index);
  const automaticHandlers = startupRanges(tokens, isAutomatic);
  const findings = [];
  const seenCandidates = new Set();
  for (const candidate of redirectCandidates(tokens)) {
    const key = `${candidate.index}:${candidate.kind}:${candidate.valueIndex}`;
    if (seenCandidates.has(key)) continue;
    seenCandidates.add(key);
    if (!isAutomatic(candidate.index) && !automaticHandlers.some((range) => containsIndex(range, candidate.index))) {
      continue;
    }
    const value = tokens[candidate.valueIndex];
    const destination = value?.type === "string" ? safeDestination(value.value) : null;
    addFinding(
      findings,
      locationSource,
      filePath,
      tokens[candidate.index].start + sourceOffset,
      `${candidate.kind}${destination ? ` to ${destination}` : " without a statically resolved destination"}`,
    );
  }
  return findings;
}

export async function detectY6({ filePath, content, readVerifiedFile } = {}) {
  if (typeof filePath !== "string" || typeof content !== "string") {
    throw new TypeError("Y6 requires a file path and decoded text content");
  }
  if (!Y6_CHECK?.implemented || Y6_CHECK.level !== "YELLOW") {
    throw new Error("Y6 is not registered as implemented");
  }
  const findings = [];
  const extension = filePath.toLowerCase().split(".").pop();
  if (!["html", "htm", "svg"].includes(extension) && !SCRIPT_EXTENSIONS.has(extension)) return findings;

  if (SCRIPT_EXTENSIONS.has(extension)) return redirectFindings(content, filePath);

  const tags = htmlTags(content);
  const hiddenFrames = await findHiddenFrames({ content, filePath, readVerifiedFile });
  findings.push(...hiddenFrames);
  for (const tag of tags) {
    const refresh = parseRefresh(tag);
    if (refresh) {
      const destination = safeDestination(refresh.destination);
      addFinding(
        findings,
        content,
        filePath,
        refresh.offset,
        `Meta refresh${destination ? ` to ${destination}` : ""}`,
      );
    }
    const onload = tag.attributes.get("onload");
    if (onload) findings.push(...redirectFindings(onload.value, filePath, onload.offset, true, content));
    if (tag.tagName !== "script") continue;
    const close = content.slice(tag.end).match(/<\/script\s*>/i);
    if (!close) continue;
    const start = tag.end;
    findings.push(...redirectFindings(content.slice(start, start + close.index), filePath, start, false, content));
  }
  return findings;
}

export async function scanVerifiedSiteFilesForY6(options) {
  return scanVerifiedSiteFilesForCheck({
    ...options,
    checkId: "Y6",
    detector: detectY6,
  });
}
