// Official TapeVerdict brand assets in the website: the header wordmark, the
// favicon and platform icons (Next.js metadata file conventions) and the web
// manifest. Static checks only; no server, no network.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import manifest from "../app/manifest.js";
import { MESSAGES } from "../lib/web/i18n.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => readFileSync(path.join(ROOT, relative));
const text = (relative) => read(relative).toString("utf8");

// Width and height from a PNG's IHDR chunk.
function pngSize(relative) {
  const bytes = read(relative);
  assert.equal(bytes.subarray(1, 4).toString("latin1"), "PNG", `${relative} is a PNG`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test("header: the official SVG wordmark, accessible, proportional and linked home", () => {
  const ui = text("app/_components/ui.js");
  const header = ui.slice(ui.indexOf("export function SiteHeader"), ui.indexOf("export function SiteFooter"));
  assert.match(header, /<Link className="wordmark" href="\/" aria-label=\{t\("nav\.homeLabel"\)\}>/, "the existing home link and its label are kept");
  assert.match(header, /<img className="wordmark-logo" src="\/brand\/tapeverdict-logo\.svg" alt="TapeVerdict" width="150" height="36" \/>/);
  assert.doesNotMatch(header, /wordmark-mark|>T<\/span>|<span>TapeVerdict<\/span>/, "the old text-only wordmark is gone");
  assert.equal((ui.match(/src="\/brand\/tapeverdict-logo\.svg"/g) ?? []).length, 1, "one logo, not a second competing component");
  // 150 x 36 is exactly the artwork's 1500 x 360 viewBox ratio.
  const svg = text("public/brand/tapeverdict-logo.svg");
  const [, , , vw, vh] = svg.match(/viewBox="(\d+) (\d+) (\d+) (\d+)"/).map(Number);
  assert.equal(150 / 36, vw / vh);
  const css = text("app/globals.css");
  assert.match(css, /\.wordmark-logo \{ display: block; width: 150px; height: 36px; \}/);
  assert.doesNotMatch(css, /\.wordmark-mark/, "no dead styles for the old mark");
  assert.equal(MESSAGES.en["nav.homeLabel"], "TapeVerdict home");
});

test("wordmark is outlined: no live text or font dependency, original colours and artwork", () => {
  const svg = text("public/brand/tapeverdict-logo.svg");
  assert.doesNotMatch(svg, /<text|font-family|font-face|<style/i, "renders identically without Inter installed");
  assert.match(svg, /<path aria-hidden="true" fill="#F5F8FC" d="M/, "white \"Tape\" outlines");
  assert.match(svg, /<path aria-hidden="true" fill="url\(#word\)" d="M/, "gradient \"Verdict\" outlines");
  assert.match(svg, /width="1500" height="360" viewBox="0 0 1500 360"/);
  assert.match(svg, /<linearGradient id="brand"[^>]*><stop stop-color="#38F0C0"\/><stop offset="\.52" stop-color="#18CDBD"\/><stop offset="1" stop-color="#328BFF"\/><\/linearGradient>/);
  assert.match(svg, /<linearGradient id="word"[^>]*><stop stop-color="#42EDBE"\/><stop offset="1" stop-color="#2C9BFF"\/><\/linearGradient>/);
  assert.match(svg, /<g transform="translate\(18 8\) scale\(\.66\)">/, "shield and checkmark group unchanged");
  assert.ok(Buffer.byteLength(svg) < 16_000, "stays small");
});

test("brand SVGs are plain artwork: no script, handlers, links or embedded content", () => {
  for (const file of ["public/brand/tapeverdict-logo.svg", "public/brand/tapeverdict-icon.svg"]) {
    const svg = text(file);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/, file);
    assert.doesNotMatch(svg, /<script|\son[a-z]+=|href=|<foreignObject|<image|url\(\s*["']?https?:/i, file);
  }
});

test("favicons: Next.js file conventions only, at the expected sizes, with no duplicates", () => {
  assert.equal(read("app/favicon.ico").readUInt16LE(2), 1, "favicon.ico is an icon resource");
  assert.ok(read("app/favicon.ico").readUInt16LE(4) >= 3, "favicon.ico holds several sizes");
  assert.deepEqual(pngSize("app/icon1.png"), { width: 16, height: 16 });
  assert.deepEqual(pngSize("app/icon2.png"), { width: 32, height: 32 });
  assert.deepEqual(pngSize("app/icon3.png"), { width: 48, height: 48 });
  assert.deepEqual(pngSize("app/apple-icon.png"), { width: 180, height: 180 });
  const appIcons = readdirSync(path.join(ROOT, "app")).filter((name) => /^(favicon|icon|apple-icon)[^/]*\.(ico|png|jpe?g|svg|js|ts|tsx)$/i.test(name)).sort();
  assert.deepEqual(appIcons, ["apple-icon.png", "favicon.ico", "icon1.png", "icon2.png", "icon3.png"], "no second icon source (the old icon.svg is gone)");
  const publicRoot = readdirSync(path.join(ROOT, "public"));
  assert.equal(publicRoot.filter((name) => /^(favicon|apple-touch-icon|icon)\./i.test(name)).length, 0, "no duplicate favicon in public/");
  // No hand-written icon declarations that would duplicate the conventions.
  const layout = text("app/layout.js");
  assert.doesNotMatch(layout, /icons\s*:|rel="icon"|apple-touch-icon/);
  assert.match(text("public/api-demo.html"), /<link rel="icon" href="\/favicon\.ico" sizes="any">/, "the static demo page points at the real favicon");
  assert.doesNotMatch(text("public/api-demo.html"), /\/icon\.svg/);
});

test("manifest: one manifest, valid Android icons, existing title and description kept", () => {
  const manifests = [
    ...readdirSync(path.join(ROOT, "app")).filter((name) => /^manifest\./.test(name)),
    ...readdirSync(path.join(ROOT, "public")).filter((name) => /manifest/i.test(name)),
  ];
  assert.deepEqual(manifests, ["manifest.js"]);
  const m = manifest();
  assert.equal(m.name, "TapeVerdict");
  assert.equal(m.description, MESSAGES.en["meta.description"]);
  assert.equal(m.start_url, "/");
  assert.equal(m.theme_color, "#090c0c");
  assert.match(text("app/layout.js"), /themeColor: "#090c0c"/, "matches the existing viewport theme colour");
  const expected = { "/icons/android-chrome-192.png": 192, "/icons/android-chrome-512.png": 512 };
  for (const [src, size] of Object.entries(expected)) {
    const entry = m.icons.find((icon) => icon.src === src);
    assert.ok(entry, src);
    assert.equal(entry.sizes, `${size}x${size}`);
    assert.deepEqual(pngSize(`public${src}`), { width: size, height: size });
  }
  for (const icon of m.icons) assert.ok(existsSync(path.join(ROOT, "public", icon.src)), `${icon.src} exists`);
  // The existing title metadata is unchanged.
  assert.match(text("app/layout.js"), /title: \{ default: t\("meta\.title"\), template: "%s · TapeVerdict" \}, description: t\("meta\.description"\)/);
});

test("the pitch outro is not part of the website", () => {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (["node_modules", ".git", ".tapeverdict-data", "generated"].includes(name) || name.startsWith(".next")) continue;
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/outro|\.mp4$|\.gif$/i.test(name)) found.push(path.relative(ROOT, full));
    }
  };
  walk(ROOT);
  assert.deepEqual(found, []);
});
