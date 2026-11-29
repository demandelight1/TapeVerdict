// Phase 8 real-browser check (headless Chrome or Edge, DevTools protocol).
//
// Run the server with TAPEVERDICT_ENABLE_ZH=1 (the Chinese release gate open).
// Like scripts/phase8-integration.js it needs an ISOLATED database: it submits
// one mistake report through the form and creates one temporary reviewed site
// for the screenshot, then deletes both. It refuses to run unless DATABASE_URL
// names tapeverdict_shadow (or PHASE8_TEST_DATABASE).
//
//   DATABASE_URL=<isolated> TAPEVERDICT_URL=http://127.0.0.1:3108 node scripts/phase8-browser-check.js [outDir]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.ts";
import { setReviewedOverride } from "../lib/phase8-overrides.js";

const BASE = (process.env.TAPEVERDICT_URL || "http://127.0.0.1:3108").replace(/\/$/, "");
const OUT = path.resolve(process.argv[2] || "docs/screenshots/phase-08");
const EXPECTED_DB = process.env.PHASE8_TEST_DATABASE || "tapeverdict_shadow";
const probe = new pg.Client({ connectionString: process.env.DATABASE_URL, options: "-c default_transaction_read_only=on" });
await probe.connect();
const identity = (await probe.query("SELECT current_database() AS db")).rows[0].db;
await probe.end();
if (identity !== EXPECTED_DB || identity === "tapeverdict") throw new Error(`Refusing to run: connected to "${identity}", expected the isolated "${EXPECTED_DB}"`);
const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });

const browserPath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].filter(Boolean).find((p) => existsSync(p));
if (!browserPath) throw new Error("No Chrome or Edge found; set CHROME_PATH");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

// A temporary reviewed site in the isolated database, for the override screenshot.
const DEMO = "9101.2.999.tape";
await prisma.site.deleteMany({ where: { chain: 196, address: DEMO } });
const demo = await prisma.site.create({
  data: {
    address: DEMO, chain: 196, containerAddress: `0x${"9".repeat(36)}9101`, name: "Phase 8 hand-review example (isolated test data)", active: true, colour: "GREY", autoColour: "GREY", inventoryStatus: "COMPLETE", lastChecked: new Date(),
    reportFacts: { version: 2, colourReason: "Could not check. Inspection was incomplete (1 problem).", automaticColour: "GREY", signCount: 0, historicalSignCount: 0,
      inspection: { status: "INCOMPLETE", complete: false, reasonCount: 1, incompleteReasons: [{ code: "FILE_TOO_LARGE", path: "big.js", message: "big.js exceeds the size limit and was not inspected" }] },
      facts: { usesWallet: { status: "UNKNOWN", evidence: [], note: "Inspection was incomplete, so wallet use could not be ruled out" }, fullyOnChain: { status: "UNKNOWN", evidence: [], note: "Inspection was incomplete, so outside references could not be ruled out", runtime: { status: "UNAVAILABLE" } }, files: { total: 1, checked: 0, binarySkipped: 0, notChecked: 1, checkedBytes: 0 } } },
    files: { create: [{ path: "big.js", type: "text/javascript", size: 3_000_000, fingerprint: "0xabc", downloadStatus: "SKIPPED_TOO_LARGE", integrityStatus: "NOT_CHECKED", changeStatus: "UNCHANGED" }] },
  },
});
await setReviewedOverride({ prisma, siteId: demo.id, colour: "YELLOW", note: "Isolated test example: the large file was reviewed by hand and asks for an unlimited token approval.", reviewer: "Test Reviewer" });
const reportsBefore = await prisma.mistakeReport.count();

const PORT = 9300 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(path.join(os.tmpdir(), "tv-browser-"));
const browser = spawn(browserPath, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
let target;
for (let i = 0; i < 40 && !target; i++) {
  try { target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json(); } catch { await sleep(250); }
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
let nextId = 0;
const pending = new Map();
const listeners = new Set();
const consoleErrors = [];
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); return; }
  if (message.method === "Runtime.exceptionThrown") consoleErrors.push(message.params.exceptionDetails.text);
  // Expected: the deliberate visit to a missing page (404) and the deliberately invalid form submission (400).
  if (message.method === "Log.entryAdded" && message.params.entry.level === "error" && !String(message.params.entry.url ?? "").includes("/no-such-page") && !(String(message.params.entry.url ?? "").endsWith("/report-mistake/submit") && message.params.entry.text.includes("400"))) consoleErrors.push(`${message.params.entry.text} [${message.params.entry.url ?? "no url"}]`);
  for (const listener of listeners) listener(message);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const waitFor = (method, timeout = 15000) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => { listeners.delete(listener); reject(new Error(`timeout waiting for ${method}`)); }, timeout);
  const listener = (message) => { if (message.method === method) { clearTimeout(timer); listeners.delete(listener); resolve(message.params); } };
  listeners.add(listener);
});
const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result.value;
const settle = async () => { for (let i = 0; i < 100 && (await evaluate("!!document.querySelector('.loading')")); i++) await sleep(50); await sleep(200); };
async function open(url) {
  const loaded = waitFor("Page.loadEventFired");
  await send("Page.navigate", { url: url.startsWith("http") ? url : `${BASE}${url}` });
  await loaded;
  await settle();
}
const waitUntil = async (expression, timeout = 8000) => { for (let t = 0; t < timeout; t += 100) { if (await evaluate(expression)) return true; await sleep(100); } return false; };
async function shot(name, fullPage = false) {
  let clip;
  if (fullPage) {
    const { cssContentSize } = await send("Page.getLayoutMetrics");
    clip = { x: 0, y: 0, width: cssContentSize.width, height: Math.min(cssContentSize.height, 9000), scale: 1 };
  }
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: fullPage, ...(clip ? { clip } : {}) });
  writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, "base64"));
}
// Page overflow, plus content cut off at the right edge. Content inside its own
// scrolling box (code samples, wide tables) is not page overflow.
const noOverflow = () => evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1 && [...document.querySelectorAll('main *, header *')].filter((el) => !el.closest('pre, .table-wrap')).every((el) => el.getBoundingClientRect().right <= window.innerWidth + 1)");
const htmlLang = () => evaluate("document.documentElement.lang");

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
const PAGES = ["/", "/sites", "/how-we-check", "/report-mistake", "/badge?site=1.2.223.tape", "/developers", "/site/1.2.223.tape", `/site/${DEMO}`, "/lookup?q=1.2.999999.tape", "/no-such-page"];

try {
  for (const [label, width, height, mobile] of [["desktop", 1366, 900, false], ["mobile", 390, 844, true]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
    await send("Network.enable");
    await send("Network.clearBrowserCookies");

    // Every page offers both languages, in English by default.
    let missing = [];
    for (const page of PAGES) {
      await open(page);
      const options = await evaluate("[...document.querySelectorAll('.lang-switch a')].map((a) => a.getAttribute('lang') + ':' + a.textContent).join(',')");
      if (options !== "en:English,zh-Hans:中文" || (await htmlLang()) !== "en" || !(await noOverflow())) missing.push(page);
    }
    record(`${label}: every page offers English and Chinese (English by default), no overflow`, missing.length === 0, missing.join(", "));

    // Switch to Chinese with the visible control, then navigate and reload.
    await open("/");
    await waitUntil("(() => { const a = [...document.querySelectorAll('.lang-switch a')].find((x) => x.lang === 'zh-Hans'); a.click(); return document.documentElement.lang === 'zh-Hans'; })()", 10000);
    await waitUntil("document.querySelector('h1')?.textContent === '了解 TapeOut 网站评级背后的依据。'", 8000);
    record(`${label}: the language switch changes the page to Chinese in place`, (await evaluate("document.querySelector('h1').textContent")) === "了解 TapeOut 网站评级背后的依据。");
    await shot(`${label}-landing-zh`);
    missing = [];
    for (const page of PAGES) {
      await open(page);
      const current = await evaluate("document.querySelector('.lang-switch a[aria-current=true]')?.textContent");
      const hasChinese = await evaluate("/[\\u4e00-\\u9fff]/.test(document.querySelector('main').innerText) && /[\\u4e00-\\u9fff]/.test(document.querySelector('nav.topnav').innerText)");
      if ((await htmlLang()) !== "zh-Hans" || current !== "中文" || !hasChinese || !(await noOverflow())) missing.push(page);
    }
    record(`${label}: Chinese persists across navigation to every page`, missing.length === 0, missing.join(", "));
    await open("/how-we-check");
    const reloaded = waitFor("Page.loadEventFired");
    await send("Page.reload", { ignoreCache: true });
    await reloaded;
    await settle();
    record(`${label}: Chinese persists after a reload`, (await htmlLang()) === "zh-Hans" && (await evaluate("document.querySelector('h1').textContent")) === "TapeVerdict 如何检查网站");
    const checksZh = await evaluate("[...document.querySelectorAll('.check-card .check-id')].map((e) => e.textContent).join(',')");
    record(`${label}: How We Check (Chinese) lists all nine checks`, checksZh === "R1,R2,R3,Y1,Y2,Y3,Y4,Y5,Y6", checksZh);
    await shot(`${label}-how-we-check-zh`, !mobile);
    await open(`/site/${DEMO}`);
    record(`${label}: Chinese report keeps addresses, paths and the stored note unchanged`, (await evaluate("document.body.innerText.includes('9101.2.999.tape') && document.body.innerText.includes('big.js') && document.body.innerText.includes('Isolated test example: the large file')")));
    await shot(`${label}-report-override-zh`);
    await open("/api-demo.html?address=1.2.223.tape");
    await waitUntil("document.querySelector('#result')?.dataset.state === 'ok'");
    record(`${label}: API demo follows the Chinese choice; the API response stays English`, (await htmlLang()) === "zh-Hans" && (await evaluate("document.querySelector('#rating-meaning').textContent")) === "请小心。" && (await evaluate("document.querySelector('#rating-meaning').dataset.apiMeaning")) === "Be careful.");
    await shot(`${label}-api-demo-zh`);
    await open("/report-mistake");
    await shot(`${label}-report-mistake-zh`);

    // Back to English through the switch; the choice persists too.
    await waitUntil("(() => { const a = [...document.querySelectorAll('.lang-switch a')].find((x) => x.lang === 'en'); a.click(); return document.documentElement.lang === 'en'; })()", 10000);
    await open("/sites");
    record(`${label}: switching back to English persists`, (await htmlLang()) === "en" && (await evaluate("document.querySelector('h1').textContent")) === "Check a TapeOut site before you connect your wallet.");

    // English How We Check, override report and the mistake form.
    await open("/how-we-check");
    const checks = await evaluate("[...document.querySelectorAll('.check-card')].map((c) => c.querySelector('.check-id').textContent + ':' + (c.classList.contains('group-red') ? 'RED' : 'YELLOW')).join(',')");
    record(`${label}: How We Check lists all nine checks with their severity`, checks === "R1:RED,R2:RED,R3:RED,Y1:YELLOW,Y2:YELLOW,Y3:YELLOW,Y4:YELLOW,Y5:YELLOW,Y6:YELLOW", checks);
    record(`${label}: How We Check states what is not checked`, (await evaluate("document.querySelectorAll('.not-checked-list li').length")) === 6 && (await evaluate("document.body.innerText.includes('does not audit the smart contracts')")));
    await shot(`${label}-how-we-check`, !mobile);
    await open(`/site/${DEMO}`);
    record(`${label}: report shows the override colour, note, reviewer and still-incomplete inspection`, (await evaluate("!!document.querySelector('.verdict-yellow') && document.body.textContent.includes('Reviewed by hand') && document.body.textContent.includes('Test Reviewer') && document.body.textContent.includes('still incomplete')")));
    await shot(`${label}-report-override`, !mobile);

    await open(`/report-mistake?site=${DEMO}`);
    await waitUntil("!!document.querySelector('#m-message')");
    await evaluate("document.querySelector('#m-message').focus()");
    await send("Input.insertText", { text: `Browser test (${label}): this is isolated test data.` });
    await shot(`${label}-report-mistake`);
    await waitUntil("Object.keys(document.querySelector('.mistake-form') ?? {}).some((key) => key.startsWith('__react'))", 10000);
    await evaluate("document.querySelector('.mistake-form button').click()");
    await waitUntil("!!document.querySelector('[data-state=sent], [data-state=error]')", 8000);
    record(`${label}: the mistake form submits and confirms`, (await evaluate("document.querySelector('[data-state]')?.dataset.state")) === "sent");
    await shot(`${label}-report-mistake-sent`);
    await open("/report-mistake?site=nonsense");
    await evaluate("document.querySelector('#m-message').value = 'Long enough description.'");
    await waitUntil("Object.keys(document.querySelector('.mistake-form') ?? {}).some((key) => key.startsWith('__react'))", 10000);
    await evaluate("document.querySelector('.mistake-form button').click()");
    await waitUntil("!!document.querySelector('[data-state=error]')", 8000);
    record(`${label}: an invalid address shows a clear error in place`, (await evaluate("document.querySelector('[data-state=error]')?.innerText ?? ''")).includes("not a valid TapeOut site address"));
  }
  const reportsAfter = await prisma.mistakeReport.findMany({ where: { siteId: demo.id } });
  record("each browser submission was saved once in the isolated database", reportsAfter.length === 2 && (await prisma.mistakeReport.count()) === reportsBefore + 2);
  record("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} finally {
  ws.close();
  browser.kill();
  await prisma.site.deleteMany({ where: { chain: 196, address: DEMO } });
  record("temporary test site and its reports removed", (await prisma.site.count({ where: { address: DEMO } })) === 0 && (await prisma.mistakeReport.count()) === reportsBefore);
  await prisma.$disconnect();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Screenshots: ${OUT}`);
process.exitCode = failed.length ? 1 : 0;
