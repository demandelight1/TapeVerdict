// Phase 8 unit tests: How we check, translations, mistake reports and the
// hand-review rules. Pure: no database, no network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DANGER_CHECKS } from "../lib/phase4-checks.js";
import { overrideContentDecision, reviewedContentDigest } from "../lib/phase8-overrides.js";
import { OperatorError, parseArgs } from "../lib/phase8-operator.js";
import { CHECK_ENTRIES } from "../lib/web/i18n-checks.js";
import { availableLangs, CONTEXT, formatDateIn, MESSAGES, safeNextPath, translator, zhEnabled } from "../lib/web/i18n.js";
import { cleanMessage, createMistakeLimiter, MISTAKE_LIMITS, readBodyLimited, terminalSafe, validateMistake } from "../lib/web/mistakes.js";
import { buildReviewDocument } from "./i18n-review-doc.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOC = readFileSync(path.join(ROOT, "docs", "03-DANGER-CHECKS.md"), "utf8");

// ---------------------------------------------------------------- How we check
test("all nine checks, with the documented IDs and severities, are explained", () => {
  const ids = DANGER_CHECKS.map((check) => `${check.id}:${check.level}`);
  assert.deepEqual(ids, ["R1:RED", "R2:RED", "R3:RED", "Y1:YELLOW", "Y2:YELLOW", "Y3:YELLOW", "Y4:YELLOW", "Y5:YELLOW", "Y6:YELLOW"]);
  for (const check of DANGER_CHECKS) {
    assert.match(DOC, new RegExp(`### ${check.id}\\.`), `${check.id} is in the documentation`);
    for (const part of ["title", "detects", "matters", "honest"]) {
      const key = `how.${check.id}.${part}`;
      assert.ok(MESSAGES.en[key]?.length > 10, `${key} (English)`);
      assert.ok(MESSAGES.zh[key]?.length > 3, `${key} (Chinese)`);
    }
  }
  assert.equal(Object.keys(CHECK_ENTRIES).filter((key) => /^how\.[RY]\d\./.test(key)).length, 9 * 4 + 1, "no invented checks (Y3 also lists what is not counted)");
});

test("check text follows docs/03-DANGER-CHECKS.md", () => {
  // Key clues from each documented "What to look for" appear in the explanation.
  const clues = { R1: ["recovery phrase", "private key", "24 words"], R2: ["window.ethereum", "eth_requestAccounts"], R3: ["clipboard", "0x"], Y1: ["MaxUint256", "setApprovalForAll", "Permit2"], Y2: ["eth_sign"], Y3: ["@import", "meta refresh"], Y4: ["WebSocket", "wss://", "RTCPeerConnection"], Y5: ["eval(", "String.fromCharCode", "_0x1a2b"], Y6: ["off-screen", "meta refresh"] };
  for (const [id, words] of Object.entries(clues)) for (const word of words) assert.ok(MESSAGES.en[`how.${id}.detects`].includes(word), `${id} mentions ${word}`);
  // The sentences shown on reports are the documented ones, in both languages.
  for (const check of DANGER_CHECKS) {
    assert.ok(DOC.includes(check.reasonEn), `${check.id} English sentence`);
    assert.ok(DOC.includes(check.reasonZh), `${check.id} Chinese draft sentence`);
  }
  for (const [colour, zh] of Object.entries({ GREEN: "未发现危险迹象。", YELLOW: "请小心。", RED: "危险。", GREY: "无法检查。" })) {
    assert.equal(MESSAGES.zh[`rating.meaning.${colour}`], zh, "colour text from the documentation");
    assert.ok(DOC.includes(`| ${zh} |`));
  }
});

test("limitations are stated without overclaiming", () => {
  const limits = ["contracts", "run", "media", "unknown", "wallet", "guarantee"].map((key) => MESSAGES.en[`how.not.${key}`]).join(" ");
  assert.match(limits, /does not audit the smart contracts/);
  assert.match(limits, /never runs a site's code or opens it in a browser/);
  assert.match(limits, /Only HTML, JavaScript, CSS, JSON and SVG/);
  assert.match(limits, /does not mean a site is guaranteed to be harmless/);
  for (const text of Object.values(MESSAGES.en)) {
    assert.doesNotMatch(text, /\bsafe(ly|ty)?\b/i, `"safe" in: ${text.slice(0, 60)}`);
    assert.doesNotMatch(text, /\bwe (execute|run) (the )?site|\bfull(y)? audit|\bguarantees? (that )?(a|the) site is/i, text.slice(0, 60));
  }
});

// ---------------------------------------------------------------- translations
const ALLOWED_SAME = new Set(["chain.196", "chain.56", "chain.8453", "dev.col.rating", "badge.snippetAlt"]);
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");

test("every English text has a Chinese draft with the same placeholders", () => {
  const keys = Object.keys(MESSAGES.en);
  assert.ok(keys.length > 300, `${keys.length} texts`);
  assert.deepEqual(Object.keys(MESSAGES.zh), keys);
  for (const key of keys) {
    const zh = MESSAGES.zh[key];
    assert.ok(typeof zh === "string" && zh.trim(), `${key} has Chinese`);
    assert.equal(placeholders(zh), placeholders(MESSAGES.en[key]), `${key} placeholders`);
    if (!ALLOWED_SAME.has(key)) assert.notEqual(zh, MESSAGES.en[key], `${key} is translated`);
    if (!ALLOWED_SAME.has(key) && !key.startsWith("note.") && !/^(chain|dev\.col)/.test(key)) assert.match(zh, /[一-鿿]/, `${key} contains Chinese characters`);
  }
});

test("translator fills placeholders, falls back to English, and refuses unknown keys", () => {
  const zh = translator("zh");
  assert.equal(zh("sites.showing", { shown: 3, total: 126 }), "显示 3 / 126 个网站");
  assert.equal(translator("fr")("nav.home"), "Home", "unknown languages use English");
  assert.throws(() => zh("no.such.key"));
  assert.equal(formatDateIn("en", new Date("2026-11-25T02:53:57Z")), "25 Nov 2026, 02:53 UTC");
  assert.match(formatDateIn("zh", new Date("2026-11-25T02:53:57Z")), /^2026年11月25日.*02:53 UTC$/);
});

test("the native-review document is complete and current", () => {
  const generated = buildReviewDocument();
  const saved = readFileSync(path.join(ROOT, "docs", "translations", "zh-review.md"), "utf8").replace(/\r\n/g, "\n");
  assert.equal(saved, generated, "run npm run i18n:review-doc after changing texts");
  for (const key of Object.keys(MESSAGES.en)) {
    assert.ok(saved.includes(`\`${key}\``), `${key} is listed`);
    assert.ok(saved.includes(MESSAGES.zh[key].replace(/\|/g, "\\|")), `${key} Chinese text is included`);
  }
  for (const check of DANGER_CHECKS) assert.ok(saved.includes(check.reasonZh), `${check.id} report sentence is included`);
  assert.match(saved, /Status: NOT YET REVIEWED/);
  assert.ok(Object.keys(CONTEXT).length > 20);
});

test("Chinese is gated until native review: off unless TAPEVERDICT_ENABLE_ZH=1", () => {
  assert.equal(zhEnabled({}), false);
  assert.equal(zhEnabled({ TAPEVERDICT_ENABLE_ZH: "true" }), false, "only the exact value 1 opens the gate");
  assert.equal(zhEnabled({ TAPEVERDICT_ENABLE_ZH: "1" }), true);
  assert.deepEqual(availableLangs({}), ["en"]);
  assert.deepEqual(availableLangs({ TAPEVERDICT_ENABLE_ZH: "1" }), ["en", "zh"]);
  assert.ok(MESSAGES.zh["landing.title"], "the translations are kept while the gate is closed");
});

test("language switch only redirects within the site", () => {
  for (const good of ["/", "/sites?colour=GREEN", "/site/1.2.344.tape"]) assert.equal(safeNextPath(good), good);
  for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "", null, "/a\nb"]) assert.equal(safeNextPath(bad), "/");
});

// ---------------------------------------------------------------- mistake reports
test("valid mistake reports are accepted and cleaned", () => {
  const ok = validateMistake({ site: " https://1-2-344.tapekit.org/ ", message: "The Y3 finding is our own\r\nprice feed.‮", contact: "  me@example.org  " });
  assert.deepEqual(ok, { ok: true, spam: false, value: { chain: 196, address: "1.2.344.tape", message: "The Y3 finding is our own\nprice feed.", contact: "me@example.org" } });
  assert.equal(validateMistake({ site: "1.2.344.tape", message: "x".repeat(10) }).value.contact, null, "contact is optional");
  assert.equal(validateMistake({ site: "1.2.344.tape", message: "x".repeat(10), website: "http://spam" }).spam, true, "honeypot");
  assert.equal(cleanMessage("a\n\n\n\nb\t c"), "a\n\nb  c");
});

test("invalid and oversized mistake reports are refused with a reason", () => {
  const code = (fields) => validateMistake(fields).error?.code;
  assert.equal(code({ message: "long enough text" }), "site_required");
  assert.equal(code({ site: "not a site", message: "long enough text" }), "site_invalid");
  assert.equal(code({ site: `0x${"a".repeat(40)}`, message: "long enough text" }), "site_invalid", "containers are not accepted");
  assert.equal(code({ site: "x".repeat(301), message: "long enough text" }), "site_invalid");
  assert.equal(code({ site: "1.2.344.tape", message: "short" }), "message_short");
  assert.equal(code({ site: "1.2.344.tape", message: "y".repeat(MISTAKE_LIMITS.messageMax + 1) }), "message_long");
  assert.equal(code({ site: "1.2.344.tape", message: "long enough text", contact: "c".repeat(201) }), "contact_long");
  assert.equal(code({ site: "1.2.344.tape", message: { toString: () => "object" } }), "message_short", "non-string values are ignored");
});

test("request bodies are capped while reading", async () => {
  const stream = (bytes) => new Request("http://x/", { method: "POST", body: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }), duplex: "half" });
  assert.equal(await readBodyLimited(stream(new TextEncoder().encode("site=1.2.344.tape")), 100), "site=1.2.344.tape");
  await assert.rejects(readBodyLimited(stream(new Uint8Array(101)), 100), { code: "too_large" });
  await assert.rejects(readBodyLimited(new Request("http://x/", { method: "POST", body: "x", headers: { "content-length": "9000" } }), 8192), { code: "too_large" });
  await assert.rejects(readBodyLimited(stream(Uint8Array.from([0xff, 0xfe])), 100), { code: "bad_request" });
});

test("mistake submissions have a strict per-caller and global limit", () => {
  let now = 0;
  const { limiter, limits } = createMistakeLimiter({}, () => now);
  assert.deepEqual(limits, { perClient: 5, global: 100, windowSeconds: 3600 });
  assert.deepEqual(Array.from({ length: 6 }, () => limiter.check("a").allowed), [true, true, true, true, true, false]);
  const refused = limiter.check("a");
  assert.equal(refused.retryAfter, 3600);
  assert.equal(limiter.check("b").allowed, true, "another caller is independent");
  now += 3_600_001;
  assert.equal(limiter.check("a").allowed, true, "the window resets");
});

test("operator output cannot carry terminal control sequences", () => {
  assert.equal(terminalSafe("ok\u001B[31mred\u001B[0m\u0007‮end"), "okredend");
  assert.equal(terminalSafe("line1\nline2"), "line1\nline2");
  assert.deepEqual(parseArgs(["set", "1.2.344.tape", "YELLOW", "--note", "n", "--yes"], ["note"]), { positionals: ["set", "1.2.344.tape", "YELLOW"], flags: { note: "n", yes: true } });
  assert.throws(() => parseArgs(["--note"], ["note"]), OperatorError);
});

// ---------------------------------------------------------------- hand review rules
const file = (filePath, fingerprint, extra = {}) => ({ path: filePath, fingerprint, changeStatus: "UNCHANGED", downloadStatus: "UNCHANGED_VERIFIED", contentSha256: `0x${fingerprint}`, ...extra });
const FILES = [file("index.html", "aa"), file("app.js", "bb"), file("logo.png", "cc", { downloadStatus: "SKIPPED_BINARY", contentSha256: null })];
const BASELINE = reviewedContentDigest(FILES).digest;
const reviewed = (extra = {}) => ({ id: 1, active: true, overrideColour: "YELLOW", overrideContentDigest: BASELINE, ...extra });
const phase3 = (extra = {}) => ({ active: true, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE" }, ...extra });

test("the reviewed-content digest covers every current file and its on-chain fingerprint", () => {
  assert.equal(reviewedContentDigest([...FILES].reverse()).digest, BASELINE, "order does not matter");
  assert.equal(reviewedContentDigest(FILES.map((f) => ({ ...f, fingerprint: f.fingerprint.toUpperCase() }))).digest, BASELINE, "case does not matter");
  assert.equal(reviewedContentDigest([...FILES, file("old.js", "dd", { changeStatus: "REMOVED" })]).digest, BASELINE, "removed history is excluded");
  assert.equal(reviewedContentDigest(FILES.map((f) => ({ ...f, downloadStatus: "FAILED_RETRIEVAL", contentSha256: null, storagePath: null }))).digest, BASELINE, "retrieval results are excluded");
  assert.notEqual(reviewedContentDigest([...FILES, file("new.js", "ee")]).digest, BASELINE, "an added file changes it");
  assert.notEqual(reviewedContentDigest(FILES.slice(1)).digest, BASELINE, "a removed file changes it");
  assert.notEqual(reviewedContentDigest([file("index.html", "a2"), ...FILES.slice(1)]).digest, BASELINE, "changed content changes it");
  assert.equal(reviewedContentDigest([file("x", null)]).complete, false);
});

test("a hand review is cleared only by a confirmed content change", () => {
  const decide = (site, files, result) => overrideContentDecision({ site, files, phase3Result: result }).action;
  assert.equal(decide({ overrideColour: null }, FILES, phase3()), "NONE");
  assert.equal(decide(reviewed(), FILES, phase3()), "KEEP", "unchanged content");
  assert.equal(decide(reviewed(), [...FILES, file("new.js", "ee")], phase3()), "INVALIDATE", "file added");
  assert.equal(decide(reviewed(), [FILES[0], { ...FILES[1], changeStatus: "REMOVED" }, FILES[2]], phase3()), "INVALIDATE", "file removed");
  assert.equal(decide(reviewed(), [file("index.html", "a2"), ...FILES.slice(1)], phase3()), "INVALIDATE", "file content changed");
  const changed = [file("index.html", "a2"), ...FILES.slice(1)];
  assert.equal(decide(reviewed(), FILES.map((f) => ({ ...f, downloadStatus: "FAILED_RETRIEVAL", contentSha256: null })), phase3()), "KEEP", "retrieval failure is not a change");
  assert.equal(decide(reviewed(), changed, phase3({ inventory: { enumeration: "FAILED", reconciliation: "NOT_RUN" } })), "KEEP", "failed inventory");
  assert.equal(decide(reviewed(), changed, phase3({ inventory: { enumeration: "PARTIAL", reconciliation: "COMPLETE" } })), "KEEP", "partial inventory");
  assert.equal(decide(reviewed(), changed, phase3({ inventory: { enumeration: "COMPLETE", reconciliation: "FAILED" } })), "KEEP", "reconciliation failed");
  assert.equal(decide(reviewed({ active: false }), changed, phase3()), "KEEP", "inactive site");
  assert.equal(decide(reviewed(), changed, phase3({ active: false })), "KEEP", "not confirmed active in this scan");
  assert.equal(decide(reviewed(), changed, undefined), "KEEP", "Phase 3 did not run");
  assert.equal(decide(reviewed({ overrideContentDigest: null }), changed, phase3()), "KEEP", "no recorded baseline");
  assert.equal(decide(reviewed(), [file("index.html", null), ...FILES.slice(1)], phase3()), "KEEP", "missing fingerprint");
});
