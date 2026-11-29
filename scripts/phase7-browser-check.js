// Phase 7 real-browser check (headless Chrome or Edge via the DevTools
// protocol). Read-only: it only loads pages. Needs the site running (npm start).
//
//   TAPEVERDICT_URL=http://localhost:3000 node scripts/phase7-browser-check.js [outDir]
//
// The API test page is served from a separate origin (a tiny static server on
// port 3290) so it behaves like an outside app. A short-lived extra TapeVerdict
// server on port 3197 with a limit of 5 shows the 429 refusal.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";

const BASE = (process.env.TAPEVERDICT_URL || "http://localhost:3000").replace(/\/$/, "");
const OUT = path.resolve(process.argv[2] || "docs/screenshots/phase-07");
const browserPath = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].filter(Boolean).find((p) => existsSync(p));
if (!browserPath) throw new Error("No Chrome or Edge found; set CHROME_PATH");
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };

// Outside app: serves only the static test page files, from another origin.
const OUTSIDE_PORT = 3290;
// Extra pages for screenshots are served here too (Chrome blocks data: pages
// from loading images on 127.0.0.1).
const extraPages = new Map();
const outside = createServer((request, response) => {
  const pathname = new URL(request.url, "http://x").pathname;
  if (extraPages.has(pathname)) { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); response.end(extraPages.get(pathname)); return; }
  const file = pathname === "/api-demo.js" ? "api-demo.js" : "api-demo.html";
  response.writeHead(200, { "Content-Type": file.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" });
  response.end(readFileSync(path.join("public", file)));
}).listen(OUTSIDE_PORT, "127.0.0.1");

const limited = spawn(process.execPath, ["server.js"], { env: { ...process.env, PORT: "3197", HOST: "127.0.0.1", TAPEVERDICT_RATE_LIMIT_PER_CLIENT: "5" }, stdio: ["ignore", "pipe", "ignore"] });
await new Promise((resolve) => limited.stdout.on("data", (chunk) => String(chunk).includes("ready") && resolve()));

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
const requests = [];
const consoleErrors = [];
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); return; }
  if (message.method === "Network.requestWillBeSent") requests.push(message.params.request.url);
  if (message.method === "Runtime.exceptionThrown") consoleErrors.push(message.params.exceptionDetails.text);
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
  await send("Page.navigate", { url: url.startsWith("http") || url.startsWith("data:") ? url : `${BASE}${url}` });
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
const viewport = (width, height, mobile, scale = mobile ? 2 : 1) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: scale, mobile });
const waitUntil = async (expression, timeout = 8000) => { for (let t = 0; t < timeout; t += 100) { if (await evaluate(expression)) return true; await sleep(100); } return false; };

await send("Page.enable");
await send("Runtime.enable");
await send("Network.enable");
await send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: new URL(BASE).origin }).catch(() => {});

try {
  // ---------------------------------------------------------------- badge page
  await viewport(1366, 900, false);
  await open("/badge");
  await evaluate("document.querySelector('#site').focus()");
  await send("Input.insertText", { text: "https://1-2-223.tapekit.org/" });
  const submitted = waitFor("Page.loadEventFired");
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  await submitted;
  await waitUntil("(() => { const i = document.querySelector('.badge-preview img'); return i && i.complete && i.naturalWidth > 0; })()");
  const snippet = await evaluate("document.querySelector('#snippet')?.value");
  record("badge page: pasted gateway link shows the badge", await evaluate("document.querySelector('.badge-preview img')?.naturalWidth > 0"));
  record("badge page: snippet links the badge to the report", typeof snippet === "string" && snippet.includes("/site/1.2.223.tape") && snippet.includes("/api/v1/badge/1.2.223.tape.svg") && snippet.startsWith(`<a href="${new URL(BASE).origin}`), snippet);
  record("badge page: report link shown", await evaluate("[...document.querySelectorAll('.badge-result a')].some((a) => a.getAttribute('href') === '/site/1.2.223.tape')"));
  record("badge page: fully on-chain warning is shown", await waitUntil("document.body.textContent.includes('no longer count as fully on-chain')"));
  // The button works once React has hydrated; retry the click until it answers.
  await waitUntil("(document.querySelector('.copy button').click(), document.querySelector('.copy-status').textContent !== '')", 10000);
  const copyStatus = await evaluate("document.querySelector('.copy-status').textContent");
  record("badge page: copy button works", copyStatus === "Copied." || copyStatus.startsWith("Press Ctrl+C"), copyStatus);
  await shot("badge-page-valid-site", true);
  await open("/badge?site=1.2.999999.tape");
  record("badge page: unknown site message", await evaluate("document.body.innerText.includes('has no record of 1.2.999999.tape')"));
  await open("/badge?site=hello%20there");
  record("badge page: invalid input message", await evaluate("!!document.querySelector('.notice[role=status]')"));
  await viewport(390, 844, true);
  await open("/badge?site=1.2.223.tape");
  record("badge page: phone layout without horizontal overflow", await evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"));
  await shot("badge-page-mobile", true);

  // ---------------------------------------------------------------- rendered badges (real sites only)
  await viewport(900, 420, false, 2);
  const rows = [["1.2.401.tape", "GREEN site"], ["1.2.223.tape", "YELLOW site"], ["1.2.423.tape", "GREY site"], ["6.2.212.tape", "not yet checked"], ["1.2.999999.tape", "unknown address (404)"]];
  const html = `<!doctype html><body style="font-family:sans-serif;padding:24px;background:#fff;color:#111"><h2 style="margin-top:0">TapeVerdict badges served by /api/v1/badge (real stored ratings)</h2>${rows.map(([a, l]) => `<p style="display:flex;gap:16px;align-items:center"><img src="${BASE}/api/v1/badge/${a}.svg" alt=""><code>${a}</code> ${l}</p>`).join("")}<p style="color:#555">No site currently has a RED rating, so no RED badge is shown.</p></body>`;
  extraPages.set("/badges", html);
  await open(`http://127.0.0.1:${OUTSIDE_PORT}/badges`);
  await waitUntil("[...document.images].every((i) => i.complete)");
  record("badges render in a browser", await evaluate("[...document.images].every((i) => i.naturalWidth > 0)"));
  await shot("badges-rendered");
  await open("/api/v1/badge/1.2.223.tape.svg");
  await shot("badge-svg-direct");

  // ---------------------------------------------------------------- developers page
  await viewport(1366, 900, false);
  await open("/developers");
  record("developers page renders", await evaluate("document.querySelector('h1')?.textContent === 'Public links for app builders'"));
  await shot("developers-page");
  await shot("developers-page-full", true);

  // ---------------------------------------------------------------- outside test page (other origin)
  await viewport(1000, 860, false);
  requests.length = 0;
  await open(`http://127.0.0.1:${OUTSIDE_PORT}/api-demo.html?address=1.2.223.tape&api=${encodeURIComponent(BASE)}`);
  await waitUntil("document.querySelector('#result')?.dataset.state === 'ok'");
  const api = await (await fetch(`${BASE}/api/v1/sites/1.2.223.tape`)).json();
  const shown = await evaluate("({ value: document.querySelector('#rating-value')?.textContent, meaning: document.querySelector('#rating-meaning')?.textContent })");
  record("outside test page shows the rating from the public link", shown.value === api.rating.value && shown.meaning === api.rating.meaning, `${shown.value}: ${shown.meaning}`);
  const foreign = requests.filter((url) => !url.startsWith(`http://127.0.0.1:${OUTSIDE_PORT}/`) && !url.startsWith(`${BASE}/api/v1/sites/`));
  record("outside test page made no request except to the public link", foreign.length === 0 && requests.some((url) => url.startsWith(`${BASE}/api/v1/sites/`)), foreign.join(", "));
  await shot("api-test-page");
  await evaluate("document.querySelector('#address').value = '1.2.999999.tape'; document.querySelector('form').requestSubmit()");
  await waitUntil("document.querySelector('#result')?.dataset.state === 'error'");
  record("outside test page handles an unknown site", (await evaluate("document.querySelector('#result').innerText")).includes("Site not found (HTTP 404)"));
  await shot("api-test-page-unknown");
  await evaluate("document.querySelector('#address').value = 'not an address'; document.querySelector('form').requestSubmit()");
  await waitUntil("document.querySelector('#result').innerText.includes('HTTP 400')");
  record("outside test page handles an invalid address", (await evaluate("document.querySelector('#result').innerText")).includes("Invalid address (HTTP 400)"));

  // ---------------------------------------------------------------- 429
  for (let i = 0; i < 5; i++) await (await fetch("http://127.0.0.1:3197/api/v1/sites/1.2.344.tape")).text();
  await viewport(1000, 500, false);
  await open("http://127.0.0.1:3197/api/v1/sites/1.2.344.tape");
  const refusal = await evaluate("document.body.innerText");
  record("429 refusal shown in the browser", refusal.includes("rate_limited") && refusal.includes("Please wait"), refusal.slice(0, 120));
  await shot("rate-limit-429-json");
  extraPages.set("/badge-429", `<!doctype html><body style="padding:24px;background:#fff;font-family:sans-serif"><p>Badge after the limit is reached (HTTP 429):</p><img src="http://127.0.0.1:3197/api/v1/badge/1.2.344.tape.svg" alt=""></body>`);
  await open(`http://127.0.0.1:${OUTSIDE_PORT}/badge-429`);
  await waitUntil("document.images[0]?.complete");
  await shot("rate-limit-429-badge");

  record("no script errors in any page", consoleErrors.length === 0, consoleErrors.slice(0, 2).join(" | "));
} finally {
  ws.close();
  browser.kill();
  limited.kill();
  outside.close();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* best effort */ }
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Screenshots: ${OUT}`);
process.exitCode = failed.length ? 1 : 0;
