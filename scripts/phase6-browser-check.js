// Phase 6 real-browser check: drives headless Chrome (or Edge) through the
// DevTools protocol. Types into the search box, uses the filters, checks
// desktop and phone layouts for horizontal overflow and console errors, and
// saves screenshots. Read-only: it only loads pages. Needs the site running.
//
//   TAPEVERDICT_URL=http://localhost:3000 node scripts/phase6-browser-check.js [outDir]
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = (process.env.TAPEVERDICT_URL || "http://localhost:3000").replace(/\/$/, "");
const OUT = path.resolve(process.argv[2] || "docs/screenshots/phase-06");
const BROWSERS = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);
const browserPath = BROWSERS.find((candidate) => existsSync(candidate));
if (!browserPath) throw new Error("No Chrome or Edge found; set CHROME_PATH");
mkdirSync(OUT, { recursive: true });

const PORT = 9300 + Math.floor(Math.random() * 500);
const profile = mkdtempSync(path.join(os.tmpdir(), "tv-browser-"));
const browser = spawn(browserPath, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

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

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");

async function viewport(width, height, mobile) {
  await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  await send("Emulation.setTouchEmulationEnabled", { enabled: mobile });
}
async function open(url) {
  const loaded = waitFor("Page.loadEventFired");
  const started = performance.now();
  await send("Page.navigate", { url: `${BASE}${url}` });
  await loaded;
  // Streamed pages show the loading state first; wait until it is replaced.
  for (let i = 0; i < 100 && (await evaluate("!!document.querySelector('.loading')")); i++) await sleep(50);
  await sleep(150);
  return Math.round(performance.now() - started);
}
async function shot(name, fullPage = false) {
  let clip;
  if (fullPage) {
    const { cssContentSize } = await send("Page.getLayoutMetrics");
    clip = { x: 0, y: 0, width: cssContentSize.width, height: Math.min(cssContentSize.height, 6000), scale: 1 };
  }
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: fullPage, ...(clip ? { clip } : {}) });
  const file = path.join(OUT, `${name}.png`);
  writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}
const noOverflow = () => evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1");

try {
  for (const [label, width, height, mobile] of [["desktop", 1366, 900, false], ["mobile", 390, 844, true]]) {
    await viewport(width, height, mobile);

    const homeMs = await open("/sites");
    record(`${label}: home loads`, (await evaluate("document.querySelectorAll('.site-row').length")) === 126, `${homeMs} ms, 126 rows`);
    record(`${label}: home has no horizontal overflow`, await noOverflow());
    await shot(`${label}-home`);
    await shot(`${label}-home-full`, true);

    // Type a gateway link into the search box and press Enter, like a visitor.
    await evaluate("document.querySelector('#q').focus()");
    await send("Input.insertText", { text: "https://1-2-344.tapekit.org/" });
    const navigated = waitFor("Page.loadEventFired");
    const typedAt = performance.now();
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
    await navigated;
    const searchMs = Math.round(performance.now() - typedAt);
    record(`${label}: typing a gateway link opens the right report`, (await evaluate("location.pathname")) === "/site/1.2.344.tape" && (await evaluate("!!document.querySelector('.verdict')")), `${searchMs} ms`);
    record(`${label}: report has no horizontal overflow`, await noOverflow());
    await shot(`${label}-report-1.2.344`);

    // Filters: choose Yellow and apply.
    await open("/sites");
    await evaluate("document.querySelector('#f-colour').value = 'YELLOW'");
    const filtered = waitFor("Page.loadEventFired");
    await evaluate("document.querySelector('form.filters').requestSubmit()");
    await filtered;
    await sleep(150);
    const yellowRows = await evaluate("[...document.querySelectorAll('.site-row .rating')].map((el) => el.className)");
    record(`${label}: colour filter shows only yellow sites`, yellowRows.length === 12 && yellowRows.every((name) => name.includes("rating-yellow")), `${yellowRows.length} rows`);
    await shot(`${label}-filter-yellow`);

    // Reports: findings, grey with many findings, green, not checked, unknown.
    for (const [address, name] of [["1.2.223.tape", "report-yellow-findings"], ["1.2.282.tape", "report-green"], ["1.2.423.tape", "report-grey-135-findings"], ["6.2.212.tape", "report-not-checked"]]) {
      const ms = await open(`/site/${address}`);
      const ok = (await evaluate("!!document.querySelector('.verdict')")) && (await noOverflow());
      record(`${label}: ${address} report renders without overflow`, ok, `${ms} ms`);
      await shot(`${label}-${name}`);
      if (name === "report-yellow-findings") await shot(`${label}-${name}-full`, true);
    }
    const notChecked = await evaluate("document.querySelector('.verdict-meaning')?.textContent");
    record(`${label}: new site reads "Not yet checked."`, notChecked === "Not yet checked.");
    await open("/search?q=1.2.999999.tape");
    record(`${label}: unknown address shows a clear message`, (await evaluate("document.querySelector('h1')?.textContent")) === "Site not found" && (await noOverflow()));
    await shot(`${label}-unknown-address`);
  }
  record("no browser console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} finally {
  ws.close();
  browser.kill();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* profile cleanup is best effort */ }
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Screenshots: ${OUT}`);
process.exitCode = failed.length ? 1 : 0;
