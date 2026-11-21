import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DANGER_CHECKS, detectY3 } from "../lib/phase4-checks.js";
import { scanVerifiedSiteFilesForY3 } from "../lib/phase4-y3.js";
import { expectedStoragePath, sha256 } from "../lib/phase3-files.js";
import { xlayerSettings } from "../config/settings.js";

const fixtureRoot = path.resolve("scripts/phase4-fixtures/y3");
const rpcUrl = xlayerSettings.rpcUrls[0];
const bytes = (value) => new TextEncoder().encode(value);

async function loadFixture(name) {
  const filename = path.join(fixtureRoot, name);
  return readFile(filename, "utf8");
}

function memoryPrisma(initialSigns = []) {
  const signs = initialSigns.map((sign) => ({ ...sign }));
  const sign = {
    async deleteMany({ where }) {
      const before = signs.length;
      for (let index = signs.length - 1; index >= 0; index -= 1) {
        if (signs[index].fileId === where.fileId && signs[index].checkId === where.checkId) {
          signs.splice(index, 1);
        }
      }
      return { count: before - signs.length };
    },
    async createMany({ data }) {
      signs.push(...data.map((row) => ({ ...row })));
      return { count: data.length };
    },
  };
  return {
    signs,
    async $transaction(callback) {
      const before = signs.map((row) => ({ ...row }));
      try {
        return await callback({ sign });
      } catch (error) {
        signs.splice(0, signs.length, ...before);
        throw error;
      }
    },
  };
}

test("registers every Phase 4 check with only Y3 implemented and exact reasons", () => {
  const expectedReasons = [
    ["This site asks for your secret recovery phrase or private key. No honest site needs this.", "此网站要求输入助记词或私钥。任何正规网站都不会这样做。"],
    ["This site hides its code on purpose, and that hidden code uses your wallet.", "此网站含有刻意混淆的代码，并且会调用钱包。"],
    ["This site changes what you copy or paste. It may swap a wallet address for another one.", "此网站会修改你复制或粘贴的内容，可能替换钱包地址。"],
    ["This site can ask for permission to spend unlimited tokens or all of your NFTs.", "此网站会请求无限额度的代币授权或全部 NFT 的授权。"],
    ["This site can ask your wallet to sign data you cannot read.", "此网站会请求钱包签署无法读懂的原始数据。"],
    ["This site connects to servers outside TapeOut.", "此网站会连接 TapeOut 之外的服务器。"],
    ["This site opens a live connection to an outside server. The TapeOut gateway cannot block this kind of connection.", "此网站会与外部服务器建立实时连接，网关无法拦截这类连接。"],
    ["This site hides some of its code on purpose.", "此网站含有刻意混淆的代码。"],
    ["This site uses hidden frames or sends you to another page without asking.", "此网站含有隐藏框架或强制跳转。"],
  ];
  assert.deepEqual(DANGER_CHECKS.map(({ id }) => id), [
    "R1", "R2", "R3", "Y1", "Y2", "Y3", "Y4", "Y5", "Y6",
  ]);
  assert.deepEqual(DANGER_CHECKS.map(({ reasonEn, reasonZh }) => [reasonEn, reasonZh]), expectedReasons);
  assert.equal(DANGER_CHECKS.filter((check) => check.implemented).length, 1);
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y3").level, "YELLOW");
});

test("planted fixture finds external resources and data requests with file-specific evidence", async () => {
  const names = [
    "planted/index.html",
    "planted/styles.css",
    "planted/client.js",
    "planted/data.json",
    "planted/vector.svg",
  ];
  const findings = [];
  for (const filePath of names) {
    const content = await loadFixture(filePath);
    findings.push(...detectY3({ filePath, content, rpcUrls: [rpcUrl] }));
  }
  const html = findings.filter((finding) => finding.filePath === "planted/index.html");
  assert.ok(html.some((finding) => finding.evidence.startsWith("script.src resource")));
  assert.ok(html.some((finding) => finding.evidence.startsWith("link.href resource")));
  assert.ok(html.some((finding) => finding.evidence.startsWith("img.src resource")));
  assert.ok(html.some((finding) => finding.evidence.startsWith("iframe.src resource")));
  assert.ok(html.some((finding) => finding.evidence.startsWith("form.action resource")));
  assert.ok(html.some((finding) => finding.evidence.startsWith("HTML meta refresh")));
  assert.ok(html.some((finding) => finding.evidence.startsWith("fetch request")));
  assert.ok(findings.some((finding) => finding.filePath === "planted/styles.css" && finding.evidence.startsWith("CSS @import")));
  assert.ok(findings.some((finding) => finding.filePath === "planted/styles.css" && finding.evidence.startsWith("CSS url()")));
  assert.ok(findings.some((finding) => finding.filePath === "planted/client.js" && finding.evidence.startsWith("XMLHttpRequest.open request")));
  assert.ok(findings.some((finding) => finding.filePath === "planted/client.js" && finding.evidence.startsWith("Axios get request")));
  assert.ok(findings.some((finding) => finding.filePath === "planted/data.json" && finding.evidence.startsWith("JSON url resource")));
  assert.ok(findings.some((finding) => finding.filePath === "planted/vector.svg" && finding.evidence.startsWith("image.href resource")));
  const svgFindings = detectY3({
    filePath: "planted/vector.svg",
    content: '<svg><use href="https://icons.example/sprite.svg#shape"/><script href="https://scripts.example/plugin.js"/></svg>',
  });
  assert.ok(svgFindings.some((finding) => finding.evidence.startsWith("use.href resource")));
  assert.ok(svgFindings.some((finding) => finding.evidence.startsWith("script.href resource")));
  for (const finding of findings) {
    assert.equal(finding.checkId, "Y3");
    assert.equal(finding.level, "YELLOW");
    assert.ok(finding.evidence.length <= 420);
    assert.match(finding.evidence, /line \d+, column \d+:/);
    assert.ok(finding.url.startsWith("https://"));
  }
});

test("clean fixture ignores links, relative URLs, RPCs, comments, unused strings, sockets, and minified code", async () => {
  const names = [
    "clean/index.html",
    "clean/styles.css",
    "clean/client.min.js",
    "clean/data.json",
    "clean/vector.svg",
  ];
  const findings = [];
  for (const filePath of names) {
    const content = (await loadFixture(filePath)).replaceAll("{{RPC_URL}}", rpcUrl);
    findings.push(...detectY3({ filePath, content, rpcUrls: xlayerSettings.rpcUrls }));
  }
  assert.deepEqual(findings, []);
});

test("catches individual request patterns, responsive sources, and ignores non-web schemes", () => {
  const cases = [
    ["page.html", '<img srcset="https://img.example/a.png 1x, //img.example/b.png 2x">', 2],
    ["page.html", '<link rel="preload" href="https://assets.example/font.woff2">', 1],
    ["page.html", '<link rel="manifest" href="https://assets.example/site.webmanifest">', 1],
    ["page.html", '<meta http-equiv="refresh" content="0; URL=\'https://next.example/\'">', 1],
    ["site.css", ".a{src:url(blob:https://local.example/id)} .b{src:url(./local.png)}", 0],
    ["app.js", 'fetch("wss://socket.example"); fetch("data:text/plain,x"); fetch("/local");', 0],
    ["app.js", 'fetch("https://rpc.example/");', 1],
    ["app.js", 'import "https://modules.example/app.js";', 1],
  ];
  for (const [filePath, content, expectedCount] of cases) {
    assert.equal(detectY3({ filePath, content, rpcUrls: ["https://configured.example/rpc"] }).length, expectedCount);
  }
  const rpcFindings = detectY3({
    filePath: "app.js",
    content: `fetch(${JSON.stringify(rpcUrl)});`,
    rpcUrls: xlayerSettings.rpcUrls,
  });
  assert.deepEqual(rpcFindings, []);
});

test("ignores same-site gateway references and only reports confident request expressions", () => {
  const content = [
    'fetch("https://1-2-387.tapekit.org/api.json");',
    'const note = "https://unused.example";',
    'const documentation = { url: "https://ordinary.example" };',
    'axios.get("/relative.json");',
  ].join("\n");
  assert.deepEqual(detectY3({ filePath: "app.js", content, siteAddress: "1.2.387.tape" }), []);
});

test("tracks repeated JSON resource values and CSS offsets after non-BMP text", () => {
  const json = [
    "{",
    '  "description": "https://same.example/data.json",',
    '  "dataSource": { "url": "https://same.example/data.json" },',
    '  "other": "https://same.example/data.json",',
    '  "sourceBackup": { "url": "https://same.example/data.json" }',
    "}",
  ].join("\n");
  const jsonFindings = detectY3({ filePath: "data.json", content: json });
  assert.equal(jsonFindings.length, 2);
  assert.deepEqual(jsonFindings.map(({ line }) => line), [3, 5]);

  const css = '/* 🛰️ https://ignored.example */\n.logo { background: url("https://cdn.example/logo.svg"); }';
  const [cssFinding] = detectY3({ filePath: "styles.css", content: css });
  assert.equal(cssFinding.line, 2);
  assert.equal(cssFinding.column, css.split("\n")[1].indexOf("url(") + 1);
});

test("malformed HTML, CSS, and JSON do not throw or prevent later file checks", () => {
  assert.doesNotThrow(() => detectY3({ filePath: "broken.html", content: '<script src="https://broken.example"' }));
  assert.doesNotThrow(() => detectY3({ filePath: "broken.css", content: "/* open comment url(https://hidden.example" }));
  assert.deepEqual(detectY3({ filePath: "broken.json", content: '{"dataSource":' }), []);
  assert.equal(
    detectY3({ filePath: "later.html", content: '<script src="https://later.example/a.js"></script>' }).length,
    1,
  );
});

test("persists one Y3 sign per finding and replaces prior Y3 results on repeat processing", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y3-"));
  try {
    const page = await loadFixture("planted/index.html");
    const relativePath = expectedStoragePath(7, "index.html");
    const absolutePath = path.resolve(projectRoot, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, bytes(page));
    const fingerprint = sha256(bytes(page));
    const siteRecord = {
      id: 7,
      address: "1.2.344.tape",
      files: [{
        id: 10,
        siteId: 7,
        path: "index.html",
        type: "text/html",
        size: bytes(page).length,
        fingerprint,
        storagePath: relativePath,
        contentSha256: fingerprint,
        integrityStatus: "VERIFIED",
        downloadStatus: "DOWNLOADED_VERIFIED",
        changeStatus: "NEW",
      }],
    };
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "Y3", level: "YELLOW", shortEvidence: "unrelated existing sign" },
      { siteId: 7, fileId: 10, checkId: "Y4", level: "YELLOW", shortEvidence: "reserved for Y4" },
      { siteId: 7, fileId: 10, checkId: "Y3", level: "YELLOW", shortEvidence: "old Y3 result" },
    ]);
    const options = { siteRecord, prisma: db, projectRoot, rpcUrls: [rpcUrl] };
    const first = await scanVerifiedSiteFilesForY3(options);
    const firstY3 = db.signs.filter((sign) => sign.siteId === 7 && sign.fileId === 10 && sign.checkId === "Y3");
    assert.equal(first.filesScanned, 1);
    assert.ok(firstY3.length > 0);
    assert.ok(firstY3.every((sign) =>
      sign.siteId === 7 &&
      sign.fileId === 10 &&
      sign.checkId === "Y3" &&
      sign.level === "YELLOW" &&
      sign.shortEvidence.includes("index.html:"),
    ));
    const firstEvidence = firstY3.map((sign) => sign.shortEvidence).sort();
    const second = await scanVerifiedSiteFilesForY3(options);
    const secondY3 = db.signs.filter((sign) => sign.siteId === 7 && sign.fileId === 10 && sign.checkId === "Y3");
    assert.equal(second.findings.length, first.findings.length);
    assert.deepEqual(secondY3.map((sign) => sign.shortEvidence).sort(), firstEvidence);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "Y4").length, 1);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("does not analyze or persist signs from unverified or corrupt stored content", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y3-unverified-"));
  try {
    const content = '<script src="https://outside.example/a.js"></script>';
    const relativePath = expectedStoragePath(7, "index.html");
    const absolutePath = path.resolve(projectRoot, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, bytes(content));
    const fingerprint = sha256(bytes(content));
    const db = memoryPrisma();
    const base = {
      id: 10,
      siteId: 7,
      path: "index.html",
      type: "text/html",
      size: bytes(content).length,
      fingerprint,
      storagePath: relativePath,
      contentSha256: fingerprint,
      integrityStatus: "VERIFIED",
      downloadStatus: "UNCHANGED_VERIFIED",
      changeStatus: "UNCHANGED",
    };
    const skipped = await scanVerifiedSiteFilesForY3({
      siteRecord: { id: 7, address: "1.2.344.tape", files: [{ ...base, downloadStatus: "INCOMPLETE" }] },
      prisma: db,
      projectRoot,
    });
    assert.equal(skipped.filesSkipped, 1);
    assert.equal(db.signs.length, 0);
    const corrupt = await scanVerifiedSiteFilesForY3({
      siteRecord: { id: 7, address: "1.2.344.tape", files: [{ ...base, contentSha256: `0x${"0".repeat(64)}` }] },
      prisma: db,
      projectRoot,
    });
    assert.equal(corrupt.filesSkipped, 1);
    assert.equal(corrupt.files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("a clean fixture persists zero Y3 signs", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y3-clean-"));
  try {
    const page = (await loadFixture("clean/index.html")).replaceAll("{{RPC_URL}}", rpcUrl);
    const relativePath = expectedStoragePath(7, "index.html");
    const absolutePath = path.resolve(projectRoot, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, bytes(page));
    const fingerprint = sha256(bytes(page));
    const db = memoryPrisma();
    const result = await scanVerifiedSiteFilesForY3({
      siteRecord: {
        id: 7,
        address: "1.2.344.tape",
        files: [{
          id: 10, siteId: 7, path: "index.html", type: "text/html", size: bytes(page).length,
          fingerprint, storagePath: relativePath, contentSha256: fingerprint, integrityStatus: "VERIFIED",
          downloadStatus: "UNCHANGED_VERIFIED", changeStatus: "UNCHANGED",
        }],
      },
      prisma: db,
      projectRoot,
      rpcUrls: xlayerSettings.rpcUrls,
    });
    assert.deepEqual(result.findings, []);
    assert.deepEqual(db.signs, []);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});
