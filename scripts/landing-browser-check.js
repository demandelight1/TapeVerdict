// Landing page check: real HTTP for every route, then headless Chrome (or
// Edge) at desktop and phone widths. Read-only: it only loads pages.
//
//   TAPEVERDICT_URL=http://localhost:3000 node scripts/landing-browser-check.js [outDir]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = (process.env.TAPEVERDICT_URL || "http://localhost:3000").replace(/\/$/, "");
const OUT = path.resolve(process.argv[2] || "docs/screenshots/landing-page");
const browserPath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].filter(Boolean).find((p) => existsSync(p));
if (!browserPath) throw new Error("No Chrome or Edge found; set CHROME_PATH");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

// ---------------------------------------------------------------- every route over HTTP
const routes = [
  ["/", 200, "Know what is behind a TapeOut site"], ["/sites", 200, "All sites"], ["/lookup?q=1.2.999999.tape", 200, "Site not found"],
  ["/site/1.2.344.tape", 200, "verdict verdict-"], ["/badge?site=1.2.344.tape", 200, "HTML snippet"], ["/developers", 200, "Public links for app builders"],
  ["/api-demo.html", 200, "Public link test page"], ["/api/v1/sites?perPage=1", 200, "\"version\":1"], ["/api/v1/sites/1.2.344.tape", 200, "\"rating\""],
  ["/api/v1/badge/1.2.344.tape.svg", 200, "<svg"],
];
for (const [route, status, text] of routes) {
  const response = await fetch(`${BASE}${route}`, { redirect: "manual" });
  const body = await response.text();
  record(`route ${route}`, response.status === status && body.includes(text), `HTTP ${response.status}`);
}
const search = await fetch(`${BASE}/search?q=${encodeURIComponent("1-2-344.tapekit.org")}`, { redirect: "manual" });
record("route /search redirects to the report", search.status === 303 && search.headers.get("location") === "/site/1.2.344.tape", `${search.status} ${search.headers.get("location")}`);
const landingHtml = await (await fetch(`${BASE}/`)).text();
record("landing page never says \"safe\"", !/\bsafe\b/i.test(landingHtml.replace(/<script[\s\S]*?<\/script>/g, "")));
record("landing page makes no audit or code-execution claim", !/security audit\b(?! )|executes site code|guarantee(s|d)? (a|the) site/i.test(landingHtml.replace(/not a complete security audit/g, "")));

// ---------------------------------------------------------------- browser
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
  if (message.method === "Log.entryAdded" && message.params.entry.level === "error") consoleErrors.push(message.params.entry.text);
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
async function open(url) {
  const loaded = waitFor("Page.loadEventFired");
  await send("Page.navigate", { url: `${BASE}${url}` });
  await loaded;
  for (let i = 0; i < 100 && (await evaluate("!!document.querySelector('.loading')")); i++) await sleep(50);
  await sleep(200);
}
async function shot(name, fullPage = false) {
  let clip;
  if (fullPage) {
    const { cssContentSize } = await send("Page.getLayoutMetrics");
    clip = { x: 0, y: 0, width: cssContentSize.width, height: Math.min(cssContentSize.height, 7000), scale: 1 };
  }
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: fullPage, ...(clip ? { clip } : {}) });
  writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, "base64"));
}
// Also catches content clipped past the right edge (not just scrollable overflow).
const noOverflow = () => evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1 && [...document.querySelectorAll('main *')].every((el) => el.getBoundingClientRect().right <= window.innerWidth + 1)");

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
try {
  for (const [label, width, height, mobile] of [["desktop", 1366, 900, false], ["mobile", 390, 844, true]]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
    await open("/");
    record(`${label}: landing headline`, (await evaluate("document.querySelector('h1')?.textContent")) === "Know what is behind a TapeOut site's rating.");
    const nav = await evaluate("[...document.querySelectorAll('.topnav a')].map((a) => a.textContent + ' ' + a.getAttribute('href') + (a.getAttribute('aria-current') ? ' current' : ''))");
    record(`${label}: navigation`, JSON.stringify(nav) === JSON.stringify(["Home / current", "Explore Sites /sites", "How We Check /how-we-check", "Get a Badge /badge", "Developers /developers", "Report a Mistake /report-mistake"]), nav.join(" | "));
    const cta = await evaluate("[...document.querySelectorAll('.cta-row a')].map((a) => a.textContent + ' ' + a.getAttribute('href'))");
    record(`${label}: calls to action`, JSON.stringify(cta) === JSON.stringify(["Explore Site Reports /sites", "How It Works #how-it-works"]) && (await evaluate("!!document.getElementById('how-it-works')")), cta.join(" | "));
    const states = await evaluate("[...document.querySelectorAll('.state-card')].map((c) => c.querySelector('.rating-label').textContent + ': ' + c.querySelector('.state-text').textContent)");
    record(`${label}: five rating states`, JSON.stringify(states) === JSON.stringify(["Green: No danger signs found.", "Yellow: Be careful.", "Red: Dangerous.", "Grey: Could not check.", "Not checked: No inspection has been completed yet."]), states.join(" | "));
    record(`${label}: three steps`, (await evaluate("[...document.querySelectorAll('.step h3')].map((h) => h.textContent).join('|')")) === "Inspect|Review evidence|Understand the result");
    const footer = await evaluate("[...document.querySelectorAll('.footer-links a')].map((a) => a.textContent + ' ' + a.getAttribute('href')).join(' | ')");
    record(`${label}: footer links`, footer === "Explore Sites /sites | How We Check /how-we-check | Get a Badge /badge | Developer API /developers | API Demo /api-demo.html | Report a Mistake /report-mistake", footer);
    record(`${label}: example badge renders`, await evaluate("document.querySelector('.badge-example img').naturalWidth > 0"));
    record(`${label}: landing has no horizontal overflow`, await noOverflow());
    await shot(`${label}-landing`);
    await shot(`${label}-landing-full`, true);

    // Landing search: type a gateway link and press Enter.
    await evaluate("document.querySelector('#q').focus()");
    await send("Input.insertText", { text: "https://1-2-344.tapekit.org/" });
    const navigated = waitFor("Page.loadEventFired");
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await navigated;
    for (let i = 0; i < 100 && (await evaluate("!!document.querySelector('.loading')")); i++) await sleep(50);
    record(`${label}: landing search opens the right report`, (await evaluate("location.pathname")) === "/site/1.2.344.tape" && (await evaluate("!!document.querySelector('.verdict')")));

    await open("/sites");
    record(`${label}: /sites dashboard lists all sites`, (await evaluate("document.querySelectorAll('.site-row').length")) === 126 && (await evaluate("document.querySelector('.topnav a[aria-current=page]')?.textContent")) === "Explore Sites");
    record(`${label}: /sites has no horizontal overflow`, await noOverflow());
    await shot(`${label}-sites-dashboard`);
  }
  record("no console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} finally {
  ws.close();
  browser.kill();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Screenshots: ${OUT}`);
process.exitCode = failed.length ? 1 : 0;
