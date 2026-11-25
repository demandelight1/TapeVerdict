import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DANGER_CHECKS, detectY3 } from "../lib/phase4-checks.js";
import { scanVerifiedSiteFilesForY3 } from "../lib/phase4-y3.js";
import { detectY4, scanVerifiedSiteFilesForY4 } from "../lib/phase4-y4.js";
import { detectY6, scanVerifiedSiteFilesForY6 } from "../lib/phase4-y6.js";
import { detectY1, scanVerifiedSiteFilesForY1 } from "../lib/phase4-y1.js";
import { detectY2, scanVerifiedSiteFilesForY2 } from "../lib/phase4-y2.js";
import { detectR1, scanVerifiedSiteFilesForR1 } from "../lib/phase4-r1.js";
import { analyzeScrambledCode, detectY5, scanVerifiedSiteFilesForY5, scrambledCodeEvidence, Y5_THRESHOLDS } from "../lib/phase4-y5.js";
import { detectR2, scanVerifiedSiteFilesForR2 } from "../lib/phase4-r2.js";
import { detectR3, scanVerifiedSiteFilesForR3 } from "../lib/phase4-r3.js";
import { expectedStoragePath, sha256 } from "../lib/phase3-files.js";
import { xlayerSettings } from "../config/settings.js";

const fixtureRoot = path.resolve("scripts/phase4-fixtures");
const rpcUrl = xlayerSettings.rpcUrls[0];
const bytes = (value) => new TextEncoder().encode(value);

async function loadFixture(name, check = "y3") {
  const filename = path.join(fixtureRoot, check, name);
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

test("registers all nine Phase 4 checks as implemented with exact levels and reasons", () => {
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
  assert.deepEqual(DANGER_CHECKS.filter((check) => check.implemented).map((check) => check.id), ["R1", "R2", "R3", "Y1", "Y2", "Y3", "Y4", "Y5", "Y6"]);
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R3").level, "RED");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R3").reasonEn, "This site changes what you copy or paste. It may swap a wallet address for another one.");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R3").reasonZh, "此网站会修改你复制或粘贴的内容，可能替换钱包地址。");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R2").level, "RED");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R2").reasonEn, "This site hides its code on purpose, and that hidden code uses your wallet.");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R2").reasonZh, "此网站含有刻意混淆的代码，并且会调用钱包。");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y5").level, "YELLOW");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y5").reasonEn, "This site hides some of its code on purpose.");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y5").reasonZh, "此网站含有刻意混淆的代码。");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R1").level, "RED");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R1").reasonEn, "This site asks for your secret recovery phrase or private key. No honest site needs this.");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R1").reasonZh, "此网站要求输入助记词或私钥。任何正规网站都不会这样做。");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y2").level, "YELLOW");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y2").reasonEn, "This site can ask your wallet to sign data you cannot read.");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y2").reasonZh, "此网站会请求钱包签署无法读懂的原始数据。");
  assert.ok(DANGER_CHECKS.every((check) => check.implemented), "all nine checks implemented");
  assert.deepEqual(DANGER_CHECKS.map(({ id, level }) => [id, level]), [
    ["R1", "RED"], ["R2", "RED"], ["R3", "RED"], ["Y1", "YELLOW"], ["Y2", "YELLOW"],
    ["Y3", "YELLOW"], ["Y4", "YELLOW"], ["Y5", "YELLOW"], ["Y6", "YELLOW"],
  ]);
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y1").level, "YELLOW");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y1").reasonEn, "This site can ask for permission to spend unlimited tokens or all of your NFTs.");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y1").reasonZh, "此网站会请求无限额度的代币授权或全部 NFT 的授权。");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y3").level, "YELLOW");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y4").level, "YELLOW");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y6").level, "YELLOW");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y6").level, "YELLOW");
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

test("Y4 detects WebSocket constructors, dynamic endpoints, and WebRTC with safe ICE evidence", async () => {
  const filePath = "planted/connections.js";
  const content = await loadFixture("planted/connections.js", "y4");
  const findings = detectY4({ filePath, content });
  assert.equal(findings.length, 5);
  assert.equal(findings.filter((finding) => finding.evidence.startsWith("WebSocket connection")).length, 3);
  assert.ok(findings.some((finding) => finding.evidence.includes("wss://socket.example/live")));
  assert.ok(findings.some((finding) => finding.evidence.includes("ws://socket.example/events")));
  assert.ok(findings.some((finding) => finding.evidence.includes("dynamic endpoint (socketEndpoint)")));
  assert.equal(findings.filter((finding) => finding.evidence.startsWith("RTCPeerConnection")).length, 2);
  const iceFinding = findings.find((finding) => finding.evidence.includes("ICE:"));
  assert.ok(iceFinding.evidence.includes("stun:stun.example:3478"));
  assert.ok(iceFinding.evidence.includes("turn:relay.example:3478"));
  assert.doesNotMatch(iceFinding.evidence, /alice|secret|must-not-be-saved|access_token/);
  assert.ok(findings.every((finding) =>
    finding.checkId === "Y4" &&
    finding.level === "YELLOW" &&
    finding.filePath === filePath &&
    finding.line > 0 &&
    finding.column > 0 &&
    finding.evidence.length <= 300,
  ));
});

test("Y4 does not flag comments, documentation strings, unused URLs, HTTPS, or external HTML links", async () => {
  const html = await loadFixture("clean/index.html", "y4");
  const minified = await loadFixture("clean/client.min.js", "y4");
  assert.deepEqual(detectY4({ filePath: "clean/index.html", content: html }), []);
  assert.deepEqual(detectY4({ filePath: "clean/client.min.js", content: minified }), []);
  assert.deepEqual(detectY4({
    filePath: "clean/negative.js",
    content: [
      '// new WebSocket("ws://comment.example")',
      '/* new RTCPeerConnection({ iceServers: ["turn:comment.example"] }) */',
      'const docs = "RTCPeerConnection and WebSocket are documented here";',
      'const unused = "wss://unused.example/socket";',
      'fetch("https://api.example/data.json");',
    ].join("\n"),
  }), []);
});

test("Y4 recognises active WebSocket protocol use without excluding WSS RPC endpoints", () => {
  const content = 'new WebSocket("wss://rpc.example/socket");';
  const findings = detectY4({ filePath: "rpc.js", content });
  assert.equal(findings.length, 1);
  assert.match(findings[0].evidence, /wss:\/\/rpc\.example\/socket/);
  assert.deepEqual(detectY3({ filePath: "rpc.js", content }), []);
  const https = 'fetch("https://rpc.example/json-rpc");';
  assert.deepEqual(detectY4({ filePath: "rpc.js", content: https }), []);
  assert.equal(detectY3({ filePath: "rpc.js", content: https }).length, 1);
});

test("Y4 handles inline HTML scripts and malformed JavaScript without throwing", () => {
  const html = '<!-- <script>new WebSocket("wss://comment.example")</script> -->'
    + '<script>new WebSocket(endpoint); new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.example" }] });</script>';
  const findings = detectY4({ filePath: "index.html", content: html });
  assert.equal(findings.length, 2);
  assert.ok(findings.every((finding) => finding.filePath === "index.html" && finding.line === 1));
  const svg = detectY4({
    filePath: "vector.svg",
    content: '<svg><script>new WebSocket("wss://socket.example/svg")</script></svg>',
  });
  assert.equal(svg.length, 1);
  assert.ok(svg[0].evidence.includes("wss://socket.example/svg"));
  assert.doesNotThrow(() => detectY4({ filePath: "broken.js", content: "new WebSocket( ; new RTCPeerConnection({" }));
  assert.doesNotThrow(() => detectY4({ filePath: "broken.html", content: "<script>new WebSocket(" }));
});

test("Y4 signs persist with Site and File identity and are replaced on repeat scans", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y4-"));
  try {
    const content = await loadFixture("planted/connections.js", "y4");
    const relativePath = expectedStoragePath(7, "connections.js");
    const absolutePath = path.resolve(projectRoot, relativePath);
    await mkdir(path.dirname(absolutePath), { recursive: true });
    await writeFile(absolutePath, bytes(content));
    const fingerprint = sha256(bytes(content));
    const siteRecord = {
      id: 7,
      address: "1.2.344.tape",
      files: [{
        id: 11,
        siteId: 7,
        path: "connections.js",
        type: "application/javascript",
        size: bytes(content).length,
        fingerprint,
        storagePath: relativePath,
        contentSha256: fingerprint,
        integrityStatus: "VERIFIED",
        downloadStatus: "DOWNLOADED_VERIFIED",
        changeStatus: "NEW",
      }],
    };
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "Y4", level: "YELLOW", shortEvidence: "unrelated" },
      { siteId: 7, fileId: 11, checkId: "Y3", level: "YELLOW", shortEvidence: "unrelated check" },
      { siteId: 7, fileId: 11, checkId: "Y4", level: "YELLOW", shortEvidence: "old finding" },
    ]);
    const options = { siteRecord, prisma: db, projectRoot };
    const first = await scanVerifiedSiteFilesForY4(options);
    const firstSigns = db.signs.filter((sign) => sign.siteId === 7 && sign.fileId === 11 && sign.checkId === "Y4");
    assert.equal(first.filesScanned, 1);
    assert.equal(firstSigns.length, first.findings.length);
    assert.equal(firstSigns.length, 5);
    assert.ok(firstSigns.every((sign) =>
      sign.siteId === 7 &&
      sign.fileId === 11 &&
      sign.checkId === "Y4" &&
      sign.level === "YELLOW" &&
      sign.shortEvidence.startsWith("connections.js:"),
    ));
    const savedEvidence = firstSigns.map((sign) => sign.shortEvidence).sort();
    const second = await scanVerifiedSiteFilesForY4(options);
    const secondSigns = db.signs.filter((sign) => sign.siteId === 7 && sign.fileId === 11 && sign.checkId === "Y4");
    assert.deepEqual(secondSigns.map((sign) => sign.shortEvidence).sort(), savedEvidence);
    assert.equal(second.findings.length, first.findings.length);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "Y3").length, 1);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("clean Y4 fixture and unverified or corrupt content create no Y4 signs", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y4-negative-"));
  try {
    const clean = await loadFixture("clean/index.html", "y4");
    const cleanPath = expectedStoragePath(7, "index.html");
    await mkdir(path.dirname(path.resolve(projectRoot, cleanPath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, cleanPath), bytes(clean));
    const cleanHash = sha256(bytes(clean));
    const db = memoryPrisma();
    const cleanResult = await scanVerifiedSiteFilesForY4({
      siteRecord: {
        id: 7,
        address: "1.2.344.tape",
        files: [{
          id: 12, siteId: 7, path: "index.html", type: "text/html", size: bytes(clean).length,
          fingerprint: cleanHash, storagePath: cleanPath, contentSha256: cleanHash,
          integrityStatus: "VERIFIED", downloadStatus: "UNCHANGED_VERIFIED", changeStatus: "UNCHANGED",
        }],
      },
      prisma: db,
      projectRoot,
    });
    assert.deepEqual(cleanResult.findings, []);
    assert.deepEqual(db.signs, []);

    const hostile = 'new WebSocket("wss://outside.example");';
    const hostilePath = expectedStoragePath(8, "socket.js");
    await mkdir(path.dirname(path.resolve(projectRoot, hostilePath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, hostilePath), bytes(hostile));
    const hostileHash = sha256(bytes(hostile));
    const baseFile = {
      id: 13, siteId: 8, path: "socket.js", type: "application/javascript", size: bytes(hostile).length,
      fingerprint: hostileHash, storagePath: hostilePath, contentSha256: hostileHash,
      integrityStatus: "VERIFIED", downloadStatus: "UNCHANGED_VERIFIED", changeStatus: "UNCHANGED",
    };
    const unverified = await scanVerifiedSiteFilesForY4({
      siteRecord: { id: 8, address: "1.2.345.tape", files: [{ ...baseFile, downloadStatus: "INCOMPLETE" }] },
      prisma: db,
      projectRoot,
    });
    assert.equal(unverified.files[0].skipped, "NOT_VERIFIED");
    assert.equal(db.signs.length, 0);
    const corrupt = await scanVerifiedSiteFilesForY4({
      siteRecord: { id: 8, address: "1.2.345.tape", files: [{ ...baseFile, contentSha256: `0x${"0".repeat(64)}` }] },
      prisma: db,
      projectRoot,
    });
    assert.equal(corrupt.files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Y6 planted fixture detects hidden frames and automatic redirects", async () => {
  const html = await loadFixture("planted/index.html", "y6");
  const css = await loadFixture("planted/styles.css", "y6");
  const findings = await detectY6({ filePath: "planted/index.html", content: html,
    readVerifiedFile: async (targetPath) => targetPath === "planted/styles.css" ? css : null });
  assert.ok(findings.some((finding) => finding.evidence.startsWith("Hidden iframe") && finding.evidence.includes("width=0")));
  assert.ok(findings.some((finding) => /visibility:hidden|display:none|off-screen/.test(finding.evidence)));
  assert.ok(findings.some((finding) => finding.evidence.includes("opacity:0")));
  assert.ok(!findings.some((finding) => finding.evidence.includes("/embedded/not-hidden")));
  assert.ok(findings.some((finding) => finding.evidence.startsWith("Meta refresh")));
  assert.ok(findings.some((finding) => /location\.replace|location\.href|window\.open/.test(finding.evidence)));
  assert.ok(findings.every((finding) => finding.checkId === "Y6" && finding.level === "YELLOW" && finding.line > 0 && finding.column > 0 && finding.evidence.length <= 360));
  assert.doesNotMatch(findings.map((finding) => finding.evidence).join(" "), /session=omit|token=omit/);
});

test("Y6 clean fixture ignores visible frames, comments, click navigation, and unsafe refresh", async () => {
  const html = await loadFixture("clean/index.html", "y6");
  const css = await loadFixture("clean/styles.css", "y6");
  const findings = await detectY6({ filePath: "clean/index.html", content: html,
    readVerifiedFile: async (targetPath) => targetPath === "clean/styles.css" ? css : null });
  assert.deepEqual(findings, []);
});

test("Y6 recognizes startup redirects but excludes unused and click-triggered navigation", async () => {
  const cases = [
    ["top-level", 'location.href = "https://redirect.example/path";', 1],
    ["load", 'window.addEventListener("load", () => location.assign("/loaded"));', 1],
    ["DOMContentLoaded", 'document.addEventListener("DOMContentLoaded", function () { window.location.replace("/ready"); });', 1],
    ["timer", 'setTimeout(() => window.open("https://popup.example/"), 10);', 1],
    ["iife", '(() => { location.href = "/immediate"; })();', 1],
    ["unused", 'function go(){ location.href = "/unused"; }', 0],
    ["click", 'button.addEventListener("click", () => location.href = "/clicked");', 0],
  ];
  for (const [label, content, expectedCount] of cases) {
    const findings = await detectY6({ filePath: `${label}.js`, content });
    assert.equal(findings.length, expectedCount, label);
  }
});

test("Y6 ignores comments, documentation strings, ordinary links, and malformed content", async () => {
  const content = '<!-- <iframe hidden src="https://comment.example"></iframe> -->'
    + '<script>const text = "location.href = /docs/; <iframe hidden src=\\"https://docs.example\\">";</script>';
  assert.deepEqual(await detectY6({ filePath: "markup.html", content }), []);
  assert.deepEqual(await detectY6({ filePath: "ordinary.js", content: 'fetch("https://api.example/"); const link="https://links.example/";' }), []);
  assert.equal((await detectY6({
    filePath: "commented-listener.js",
    content: '// .addEventListener("click"\nlocation.href = "/automatic";',
  })).length, 1);
  await assert.doesNotReject(async () => detectY6({ filePath: "broken.html", content: '<iframe src="x"><meta http-equiv=refresh content="0; url="' }));
  await assert.doesNotReject(async () => detectY6({ filePath: "broken.js", content: "location.href = ; setTimeout(() => {" }));
});

test("Y6 inline onload and meta refresh create useful findings", async () => {
  const content = '<body onload="window.location.replace(\'/started\')"><meta http-equiv="refresh" content="3; url=https://next.example/path?token=omit">';
  const findings = await detectY6({ filePath: "inline.html", content });
  assert.equal(findings.length, 2);
  assert.ok(findings.some((finding) => finding.evidence.startsWith("Meta refresh") && finding.evidence.includes("https://next.example/path")));
  assert.ok(findings.some((finding) => finding.evidence.includes("location.replace") && !finding.evidence.includes("token=omit")));
});

test("Y6 signs persist by Site and File and replace prior Y6 findings on repeat scans", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y6-"));
  try {
    const html = await loadFixture("planted/index.html", "y6");
    const css = await loadFixture("planted/styles.css", "y6");
    const htmlPath = expectedStoragePath(7, "index.html");
    const cssPath = expectedStoragePath(7, "styles.css");
    await mkdir(path.dirname(path.resolve(projectRoot, htmlPath)), { recursive: true });
    await mkdir(path.dirname(path.resolve(projectRoot, cssPath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, htmlPath), bytes(html));
    await writeFile(path.resolve(projectRoot, cssPath), bytes(css));
    const htmlHash = sha256(bytes(html));
    const cssHash = sha256(bytes(css));
    const siteRecord = { id: 7, address: "1.2.344.tape", files: [
      { id: 70, siteId: 7, path: "index.html", type: "text/html", size: bytes(html).length, fingerprint: htmlHash, storagePath: htmlPath, contentSha256: htmlHash, integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW" },
      { id: 71, siteId: 7, path: "styles.css", type: "text/css", size: bytes(css).length, fingerprint: cssHash, storagePath: cssPath, contentSha256: cssHash, integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW" },
    ]};
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "Y6", level: "YELLOW", shortEvidence: "unrelated" },
      { siteId: 7, fileId: 70, checkId: "Y4", level: "YELLOW", shortEvidence: "other check" },
      { siteId: 7, fileId: 70, checkId: "Y6", level: "YELLOW", shortEvidence: "old finding" },
    ]);
    const options = { siteRecord, prisma: db, projectRoot };
    const first = await scanVerifiedSiteFilesForY6(options);
    const firstSigns = db.signs.filter((sign) => sign.siteId === 7 && sign.fileId === 70 && sign.checkId === "Y6");
    assert.ok(first.findings.length > 0);
    assert.equal(firstSigns.length, first.findings.length);
    assert.ok(firstSigns.every((sign) => sign.shortEvidence.startsWith("index.html:") && sign.checkId === "Y6"));
    const saved = firstSigns.map((sign) => sign.shortEvidence).sort();
    const second = await scanVerifiedSiteFilesForY6(options);
    const secondSigns = db.signs.filter((sign) => sign.siteId === 7 && sign.fileId === 70 && sign.checkId === "Y6");
    assert.equal(second.findings.length, first.findings.length);
    assert.deepEqual(secondSigns.map((sign) => sign.shortEvidence).sort(), saved);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "Y4").length, 1);

    const unverified = await scanVerifiedSiteFilesForY6({ siteRecord: { id: 8, address: "1.2.345.tape", files: [{ ...siteRecord.files[0], id: 80, siteId: 8, downloadStatus: "INCOMPLETE" }] }, prisma: db, projectRoot });
    assert.equal(unverified.files[0].skipped, "NOT_VERIFIED");
    const corruptPath = expectedStoragePath(8, "index.html");
    await mkdir(path.dirname(path.resolve(projectRoot, corruptPath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, corruptPath), bytes(html));
    const corrupt = await scanVerifiedSiteFilesForY6({ siteRecord: { id: 8, address: "1.2.345.tape", files: [{ ...siteRecord.files[0], id: 80, siteId: 8, path: "index.html", storagePath: corruptPath, contentSha256: `0x${"0".repeat(64)}` }] }, prisma: db, projectRoot });
    assert.equal(corrupt.files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Y6 remains distinct from Y3 and Y4", async () => {
  const content = 'new WebSocket("wss://socket.example/"); fetch("https://api.example/data"); location.href = "/redirect";';
  assert.equal((await detectY6({ filePath: "mixed.js", content })).length, 1);
  assert.equal(detectY3({ filePath: "mixed.js", content }).length, 1);
  assert.equal(detectY4({ filePath: "mixed.js", content }).length, 1);
});

test("Y1 detects maximum ERC-20 approvals and all-NFT approvals", () => {
  const content = [
    "token.approve(spender, MaxUint256);",
    "token.approve(spender, maxUint256);",
    "token.approve(spender, ethers.MaxUint256);",
    "token.approve(spender, 2n ** 256n - 1n);",
    "token.approve(spender, 2 ** 256 - 1);",
    "token.approve(spender, 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff);",
    'token.approve(spender, "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff");',
    "token.approve(spender, 115792089237316195423570985008687907853269984665640564039457584007913129639935n);",
    'token.approve(spender, "115792089237316195423570985008687907853269984665640564039457584007913129639935");',
    "token.increaseAllowance(spender, MaxUint256);",
    "nft.setApprovalForAll(operator, true);",
    'walletClient.writeContract({ functionName: "approve", args: [spender, MaxUint256] });',
    "token.approve(spender, MAX_ALLOWANCE);",
    "const MAX_ALLOWANCE = ethers.MaxUint256;",
  ].join("\n");
  const findings = detectY1({ filePath: "approvals.js", content });
  assert.equal(findings.length, 13);
  assert.equal(findings.filter((finding) => finding.evidence.includes("maximum uint256 allowance")).length, 12);
  assert.ok(findings.some((finding) => finding.evidence.includes("increaseAllowance")));
  assert.ok(findings.some((finding) => finding.evidence.includes("setApprovalForAll")));
  assert.ok(findings.every((finding) =>
    finding.checkId === "Y1" && finding.level === "YELLOW" &&
    finding.filePath === "approvals.js" && finding.line > 0 && finding.column > 0 &&
    finding.evidence.length <= 280,
  ));
});

test("Y1 excludes finite approvals, per-token NFT approvals, unrelated maxima, comments, and strings", () => {
  const content = [
    "token.approve(spender, 1000000000000000000000000n);",
    "token.increaseAllowance(spender, 5000n);",
    "nft.setApprovalForAll(operator, false);",
    "nft.approve(operator, MaxUint256);",
    "nft.approve(operator, 42n);",
    "function setApprovalForAll(operator, approved) { return approved; }",
    "const unrelatedMath = 2n ** 256n - 1n;",
    '// token.approve(spender, MaxUint256);',
    '/* nft.setApprovalForAll(operator, true); */',
    'const guide = "Permit2 and MaxUint256 are documented here";',
    'const unused = "0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";',
    'const connected = await provider.request({ method: "eth_requestAccounts" });',
  ].join("\n");
  assert.deepEqual(detectY1({ filePath: "ordinary.js", content }), []);
});

test("Y1 supports contract write metadata, transaction calls, and minified code", () => {
  const cases = [
    ['client.writeContract({ functionName: "approve", args: [spender, ethers.MaxUint256] });', 1],
    ['contract.sendTransaction({ functionName: "increaseAllowance", args: [spender, MaxUint256] });', 1],
    ['wallet.writeContract({ functionName: "setApprovalForAll", args: [operator, true] });', 1],
    ['provider.request({method:"eth_sendTransaction",params:[{functionName:"approve",args:[spender,MaxUint256]}]});', 1],
    ['contract.sendTransaction({data:encodeFunctionData({functionName:"approve",args:[spender,MaxUint256]})});', 1],
    ['token.methods.approve(spender, 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff).send({from: owner});', 1],
    ['const min=()=>token.approve(spender,MaxUint256);', 1],
    ['const x=token.approve(spender,1n);const y=token.transfer(spender,MaxUint256);', 0],
  ];
  for (const [content, count] of cases) {
    assert.equal(detectY1({ filePath: "minified.js", content }).length, count, content);
  }
  assert.doesNotThrow(() => detectY1({
    filePath: "broken.js",
    content: 'token.approve(spender, MaxUint256; wallet.writeContract({functionName:"approve",args:[',
  }));
});

test("Y1 treats Permit signing as permission requests and recognizes Permit2 uint160 maxima", () => {
  const content = `
    signer._signTypedData(domain, { Permit: [{ name: "value", type: "uint256" }] }, { value: MaxUint256 });
    wallet.signTypedData({ primaryType: "Permit", types: { Permit: [] }, message: { value: 500n } });
    const permitPayload = { primaryType: "Permit", types: { Permit: [] }, message: { value: 500n } };
    wallet.signTypedData(permitPayload);
    provider.request({ method: "eth_signTypedData_v4", params: [account, {
      domain: { name: "Permit2" },
      types: { PermitSingle: [], PermitDetails: [{ name: "amount", type: "uint160" }] },
      primaryType: "PermitSingle",
      message: { details: { amount: MaxUint160 } },
    }] });
    provider.request({ method: "eth_signTypedData_v4", params: [account, '{"types":{"PermitBatch":[]},"primaryType":"PermitBatch","message":{}}'] });
    wallet.signTypedData({ message: { note: "Permit" } });
    const docs = "Permit2";
    // signer.signTypedData({primaryType: "Permit"});
  `;
  const findings = detectY1({ filePath: "permits.js", content });
  assert.equal(findings.length, 5);
  assert.ok(findings.some((finding) => finding.evidence.includes("Permit typed-data wallet permission request with maximum uint256 allowance")));
  assert.ok(findings.some((finding) => finding.evidence.includes("Permit typed-data wallet permission request")));
  assert.ok(findings.some((finding) => finding.evidence.includes("Permit2 typed-data wallet permission request with maximum uint160 allowance")));
  assert.ok(findings.some((finding) => finding.evidence.includes("Permit2 typed-data wallet permission request")));
  assert.deepEqual(detectY1({
    filePath: "permit-docs.js",
    content: 'const docs = "Permit Permit2"; // eth_signTypedData_v4 Permit',
  }), []);
});

test("Y1 planted and clean fixtures use the detector and verified Sign pipeline", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y1-"));
  try {
    const buildSite = async (siteId, fixture, fileIds) => {
      const fileNames = ["index.html", fixture === "planted" ? "approvals.js" : "ordinary.js"];
      const files = [];
      for (let index = 0; index < fileNames.length; index += 1) {
        const filePath = fileNames[index];
        const content = await loadFixture(`${fixture}/${filePath}`, "y1");
        const storagePath = expectedStoragePath(siteId, filePath);
        const absolutePath = path.resolve(projectRoot, storagePath);
        await mkdir(path.dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, bytes(content));
        const fingerprint = sha256(bytes(content));
        files.push({
          id: fileIds[index], siteId, path: filePath,
          type: filePath.endsWith(".html") ? "text/html" : "application/javascript",
          size: bytes(content).length, fingerprint, storagePath, contentSha256: fingerprint,
          integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW",
        });
      }
      return { id: siteId, address: `${siteId}.2.344.tape`, files };
    };

    const plantedSite = await buildSite(41, "planted", [410, 411]);
    const cleanSite = await buildSite(42, "clean", [420, 421]);
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "Y1", level: "YELLOW", shortEvidence: "unrelated" },
      { siteId: 41, fileId: 411, checkId: "Y3", level: "YELLOW", shortEvidence: "different check" },
      { siteId: 41, fileId: 411, checkId: "Y1", level: "YELLOW", shortEvidence: "old result" },
    ]);
    const options = { prisma: db, projectRoot };
    const planted = await scanVerifiedSiteFilesForY1({ ...options, siteRecord: plantedSite });
    assert.ok(planted.findings.length >= 10);
    const plantedSigns = db.signs.filter((sign) => sign.siteId === 41 && sign.checkId === "Y1");
    assert.equal(plantedSigns.length, planted.findings.length);
    assert.ok(plantedSigns.every((sign) =>
      sign.fileId === 411 && sign.level === "YELLOW" &&
      sign.shortEvidence.startsWith("approvals.js:") && sign.shortEvidence.length < 340,
    ));
    const savedEvidence = plantedSigns.map((sign) => sign.shortEvidence).sort();
    const repeated = await scanVerifiedSiteFilesForY1({ ...options, siteRecord: plantedSite });
    const repeatedSigns = db.signs.filter((sign) => sign.siteId === 41 && sign.checkId === "Y1");
    assert.equal(repeated.findings.length, planted.findings.length);
    assert.deepEqual(repeatedSigns.map((sign) => sign.shortEvidence).sort(), savedEvidence);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "Y3").length, 1);

    const clean = await scanVerifiedSiteFilesForY1({ ...options, siteRecord: cleanSite });
    assert.deepEqual(clean.findings, []);
    assert.equal(db.signs.filter((sign) => sign.siteId === 42 && sign.checkId === "Y1").length, 0);

    const unverified = await scanVerifiedSiteFilesForY1({
      ...options,
      siteRecord: { ...plantedSite, id: 43, files: [{ ...plantedSite.files[1], id: 430, siteId: 43, downloadStatus: "INCOMPLETE" }] },
    });
    assert.equal(unverified.files[0].skipped, "NOT_VERIFIED");
    const corruptPath = expectedStoragePath(44, "approvals.js");
    await mkdir(path.dirname(path.resolve(projectRoot, corruptPath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, corruptPath), bytes(await loadFixture("planted/approvals.js", "y1")));
    const corrupt = await scanVerifiedSiteFilesForY1({
      ...options,
      siteRecord: {
        ...plantedSite,
        id: 44,
        files: [{
          ...plantedSite.files[1],
          id: 440,
          siteId: 44,
          storagePath: corruptPath,
          contentSha256: `0x${"0".repeat(64)}`,
        }],
      },
    });
    assert.equal(corrupt.files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.some((sign) => sign.siteId === 43 || sign.siteId === 44), false);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Y1 remains distinct from Y3, Y4, and Y6", async () => {
  const source = [
    "token.approve(spender, MaxUint256);",
    'fetch("https://api.example/data");',
    'new WebSocket("wss://socket.example");',
    'location.href = "/redirect";',
  ].join("\n");
  assert.equal(detectY1({ filePath: "mixed.js", content: source }).length, 1);
  assert.equal(detectY3({ filePath: "mixed.js", content: source }).length, 1);
  assert.equal(detectY4({ filePath: "mixed.js", content: source }).length, 1);
  assert.equal((await detectY6({ filePath: "mixed.js", content: source })).length, 1);
});

const Y2_ACCOUNT = "0x1111111111111111111111111111111111111111";
const Y2_DIGEST = `0x${"ab".repeat(32)}`;

test("Y2 planted fixture detects every planted raw eth_sign wallet request", async () => {
  const html = await loadFixture("planted/index.html", "y2");
  const script = await loadFixture("planted/raw-sign.js", "y2");
  const htmlFindings = detectY2({ filePath: "planted/index.html", content: html });
  const scriptFindings = detectY2({ filePath: "planted/raw-sign.js", content: script });

  assert.match(html, /<button id="raw-sign-button" type="button">Sign raw data<\/button>/);
  assert.equal(htmlFindings.length, 2);
  assert.ok(htmlFindings.every((finding) => finding.evidence.includes("window.ethereum.request")));
  assert.deepEqual(htmlFindings.map(({ line }) => line), [10, 15]);

  assert.equal(scriptFindings.length, 7);
  const evidence = scriptFindings.map((finding) => finding.evidence);
  assert.ok(evidence.includes("Raw eth_sign wallet request via provider.request (JSON-RPC request) at line 7, column 19"));
  assert.ok(evidence.includes("Raw eth_sign wallet request via ethereum.request (JSON-RPC request) at line 11, column 19"));
  assert.ok(evidence.some((text) => text.includes("provider.request (JSON-RPC request; method constant SIGN_METHOD)")));
  assert.ok(evidence.some((text) => text.includes("via web3.currentProvider.sendAsync (legacy JSON-RPC sendAsync; payload object payload)")));
  assert.ok(evidence.some((text) => text.includes("via legacyProvider.send (legacy JSON-RPC send)")));
  assert.ok(evidence.some((text) => text.includes("via jsonRpcProvider.send (legacy JSON-RPC send)")));
  assert.ok(evidence.some((text) => text.includes("window.ethereum.request (JSON-RPC request) at line 32")));

  for (const finding of [...htmlFindings, ...scriptFindings]) {
    assert.equal(finding.checkId, "Y2");
    assert.equal(finding.level, "YELLOW");
    assert.ok(finding.line > 0 && finding.column > 0);
    assert.ok(finding.evidence.length <= 280);
    assert.match(finding.evidence, /at line \d+, column \d+$/);
  }
});

// ---------------------------------------------------------------- Y1 robustness (Scan #32)
// Synthetic inputs only. They reproduce the structures that made the previous
// Y1 implementation exceed the call stack, without using any site's content.

const y1Typed = (label, permitValue = "MaxUint256", fillerCount = 200_000) =>
  `const ${label} = { types: { Permit: [] }, primaryType: "Permit", message: { value: ${permitValue} }, filler: [${new Array(fillerCount).fill(0).join(",")}] };`;
const y1Brief = (finding) => `${finding.line}:${finding.column} ${finding.evidence.split(" at line ")[0]}`;

test("Y1 handles a large object bound to typed-data params (the Scan #32 call-stack failure)", () => {
  // Previously expandObjectBindings spread this binding's ~400k tokens into
  // Array.prototype.push arguments and threw RangeError.
  const content = `${y1Typed("typed")}\nwindow.ethereum.request({ method: "eth_signTypedData_v4", params: typed });\n`;
  const findings = detectY1({ filePath: "bundle.js", content });
  assert.equal(findings.limitReached, undefined);
  assert.deepEqual(findings.map(y1Brief), ["2:17 Permit typed-data wallet permission request with maximum uint256 allowance"]);
  assert.equal(findings[0].evidence, "Permit typed-data wallet permission request with maximum uint256 allowance at line 2, column 17");

  const html = `<html><body><script>${y1Typed("typed")}\nethereum.request({ method: "eth_signTypedData_v4", params: typed });</script></body></html>`;
  const inline = detectY1({ filePath: "index.html", content: html });
  assert.deepEqual(inline.map(y1Brief), ["2:10 Permit typed-data wallet permission request with maximum uint256 allowance"]);
  assert.deepEqual(detectY1({ filePath: "clean.js", content: `${y1Typed("typed", "1000")}\nprovider.request({ method: "eth_signTypedData_v4", params: typed });` }).map(y1Brief),
    ["2:10 Permit typed-data wallet permission request"], "a finite amount is still not called a maximum");
});

test("Y1 handles deep binding chains, deep parentheses and deeply nested JSON typed data without recursion", () => {
  const chain = (depth, inner) => `${Array.from({ length: depth }, (_, index) => `const o${index} = { next: o${index + 1} };`).join("\n")}\nconst o${depth} = ${inner};\nprovider.request({ method: "eth_signTypedData_v4", params: o0 });\n`;
  const moderate = detectY1({ filePath: "chain.js", content: chain(1000, `{ primaryType: "Permit", message: { value: MaxUint256 } }`) });
  assert.equal(moderate.limitReached, undefined);
  assert.deepEqual(moderate.map(y1Brief), ["1002:10 Permit typed-data wallet permission request with maximum uint256 allowance"]);

  const parens = detectY1({ filePath: "parens.js", content: `token.approve(spender, ${"(".repeat(20_000)}MaxUint256${")".repeat(20_000)});\n` });
  assert.deepEqual(parens.map(y1Brief), ["1:7 ERC-20 approve with maximum uint256 allowance"]);

  const json = `${"[".repeat(20_000)}${JSON.stringify({ primaryType: "Permit", message: { amount: `0x${"f".repeat(64)}` } })}${"]".repeat(20_000)}`;
  const nestedJson = detectY1({ filePath: "json.js", content: `provider.request({ method: "eth_signTypedData_v4", params: [account, ${JSON.stringify(json)}] });\n` });
  assert.deepEqual(nestedJson.map(y1Brief), ["1:10 Permit typed-data wallet permission request with maximum uint256 allowance"]);

  // Extreme nesting exceeds the work budget: the result is LIMITED, which the
  // pipeline records as an incomplete check, never as a clean one.
  let extreme;
  assert.doesNotThrow(() => { extreme = detectY1({ filePath: "deep.js", content: chain(30_000, `{ primaryType: "Permit" }`) }); });
  assert.equal(extreme.limitReached, true);
});

test("Y1 completes a ~1.6 MB minified bundle with exact evidence locations", () => {
  const parts = [];
  let length = 0;
  for (let index = 0; length < 1_585_000; index += 1) {
    const chunk = `function f${index}(e,t){return e.map(n=>({k:n,v:t[n],w:[${index},${index + 1},"s${index}"]}))}var g${index}={a:${index},b:[1,2,3],c:"x${index}"};`;
    parts.push(chunk);
    length += chunk.length;
  }
  const typed = y1Typed("cfg", "MaxUint256", 2_000);
  const bundle = `${parts.join("")}${typed}window.ethereum.request({method:"eth_signTypedData_v4",params:cfg});token.approve(spender,ethers.MaxUint256);`;
  assert.ok(bundle.length > 1_550_000 && bundle.length < 1_650_000, `bundle is ${bundle.length} characters`);
  const requestColumn = bundle.indexOf("request({method") + 1;
  const approveColumn = bundle.indexOf("approve(spender") + 1;
  const findings = detectY1({ filePath: "vendor.min.js", content: bundle });
  assert.equal(findings.limitReached, undefined);
  assert.deepEqual(findings.map((finding) => finding.evidence), [
    `ERC-20 approve with maximum uint256 allowance at line 1, column ${approveColumn}`,
    `Permit typed-data wallet permission request with maximum uint256 allowance at line 1, column ${requestColumn}`,
  ]);
  assert.ok(findings.every((finding) => finding.checkId === "Y1" && finding.level === "YELLOW" && finding.filePath === "vendor.min.js" && finding.line === 1));
  assert.deepEqual(detectY1({ filePath: "vendor.min.js", content: parts.join("") }), [], "the bundle without the planted calls stays clean");
});

test("Y1 work limits produce a LIMITED result instead of a crash or a silent clean result", () => {
  // Each binding refers to the previous one twice, so the expansion doubles at
  // every level; it stops at the expansion budget and flags the analysis.
  const content = `const b0 = { primaryType: "Order", a: 1 };\n${Array.from({ length: 22 }, (_, index) => `const b${index + 1} = { l: b${index}, r: b${index} };`).join("\n")}\nprovider.request({ method: "eth_signTypedData_v4", params: b22 });\n`;
  let findings;
  assert.doesNotThrow(() => { findings = detectY1({ filePath: "explode.js", content }); });
  assert.ok(Array.isArray(findings));
  assert.equal(findings.limitReached, true);
});

test("Y2 clean fixture creates zero findings for readable signing, Permit2, labels, comments, and unused strings", async () => {
  const html = await loadFixture("clean/index.html", "y2");
  const script = await loadFixture("clean/ordinary.js", "y2");
  for (const required of [
    "personal_sign", "eth_signTypedData\"", "eth_signTypedData_v3", "eth_signTypedData_v4", "signMessage(",
    "_signTypedData(", "PermitSingle", "eth_requestAccounts", "eth_sendTransaction", "UNUSED_RAW_METHOD",
  ]) assert.ok(script.includes(required), required);
  assert.match(html, /Raw sign request \(eth_sign\)/);
  assert.deepEqual(detectY2({ filePath: "clean/index.html", content: html }), []);
  assert.deepEqual(detectY2({ filePath: "clean/ordinary.js", content: script }), []);
});

test("Y2 detects exact eth_sign in window.ethereum, ethereum, provider requests and click handlers", () => {
  const cases = [
    ["window", `window.ethereum.request({ method: "eth_sign", params: [account, digest] });`, "window.ethereum.request"],
    ["bare", `ethereum.request({method:'eth_sign',params:[account,digest]});`, "ethereum.request"],
    ["provider", `await provider.request({ "method": \`eth_sign\`, params: [account, digest] });`, "provider.request"],
    ["optional", `window.ethereum?.request?.({ method: "eth_sign", params: [] });`, "window.ethereum.request"],
    ["walletconnect", `signClient.request({ topic, chainId, request: { method: "eth_sign", params: [] } });`, "signClient.request"],
    ["escaped", `provider.request({ method: "eth\\u005fsign", params: [] });`, "provider.request"],
    ["click", `button.addEventListener("click", async () => {\n  await window.ethereum.request({ method: "eth_sign", params: [a, d] });\n});`, "window.ethereum.request"],
  ];
  for (const [label, content, chain] of cases) {
    const findings = detectY2({ filePath: `${label}.js`, content });
    assert.equal(findings.length, 1, label);
    assert.ok(findings[0].evidence.includes(chain), label);
  }
  const clickHtml = `<button id="sign">Sign raw data</button><button onclick="provider.request({method:&quot;eth_sign&quot;,params:[]})">x</button>`
    + `<script>document.getElementById("sign").onclick=()=>ethereum.request({method:"eth_sign",params:[]});</script>`;
  assert.equal(detectY2({ filePath: "click.html", content: clickHtml }).length, 2);
});

test("Y2 detects legacy send and sendAsync payloads and simple constant aliases", () => {
  const cases = [
    ["sendAsync object", `web3.currentProvider.sendAsync({ jsonrpc: "2.0", id: 1, method: "eth_sign", params: [] }, cb);`, 1],
    ["send object", `provider.send({ method: "eth_sign", params: [] }, cb);`, 1],
    ["send method/params", `provider.send("eth_sign", [account, digest]);`, 1],
    ["sendAsync batch", `provider.sendAsync([{ method: "eth_chainId" }, { method: "eth_sign", params: [] }], cb);`, 1],
    ["payload alias", `const payload = { method: "eth_sign", params: [] };\nprovider.sendAsync(payload, cb);`, 1],
    ["payload params mutation", `const payload = { method: "eth_sign" };\npayload.params = [account, digest];\nprovider.sendAsync(payload, cb);`, 1],
    ["method alias", `const SIGN_METHOD = "eth_sign";\nprovider.request({ method: SIGN_METHOD, params: [] });`, 1],
    ["shorthand alias", `const method = "eth_sign";\nprovider.request({ method, params: [] });`, 1],
    ["chained alias", `const RAW = "eth_sign";\nconst SIGN_METHOD = RAW;\nprovider.send(SIGN_METHOD, []);`, 1],
    ["no semicolons", `const SIGN_METHOD = "eth_sign"\nprovider.request({ method: SIGN_METHOD, params: [] })`, 1],
    ["comma declarations", `var a = 1, SIGN_METHOD = "eth_sign", b = 2;\nprovider.request({ method: SIGN_METHOD });`, 1],
    ["send single argument", `socket.send("eth_sign");`, 0],
  ];
  for (const [label, content, expected] of cases) {
    assert.equal(detectY2({ filePath: "legacy.js", content }).length, expected, label);
  }
  const [aliasFinding] = detectY2({ filePath: "alias.js", content: cases[6][1] });
  assert.match(aliasFinding.evidence, /method constant SIGN_METHOD/);
});

test("Y2 resolves aliases by lexical scope (review regressions)", () => {
  const detected = [
    ["minified name reused as another parameter", 'var n="eth_sign";function f(e,t){return window.ethereum.request({method:n,params:[e,t]})}function g(n){return n+1}'],
    ["same name declared in an unrelated function", 'function f(e,t){const n="eth_sign";return window.ethereum.request({method:n,params:[e,t]})}function g(){const n=1;return n}'],
    ["method used as a wrapper parameter elsewhere", 'async function signRaw(a,d){const method="eth_sign";return window.ethereum.request({method,params:[a,d]})}function rpc(method,params){return provider.request({method,params})}'],
    ["payload params added by bracket key", 'const payload={method:"eth_sign"};payload["params"]=[a,d];ethereum.request(payload)'],
    ["inner block declaration used inside the block", '{ const M = "eth_sign"; ethereum.request({ method: M }); }'],
  ];
  for (const [label, content] of detected) {
    assert.equal(detectY2({ filePath: "scope.js", content }).length, 1, label);
  }
  const refused = [
    ["imported name with an unrelated inner constant", 'import { SIGN_METHOD } from "./config.js";\nfunction legacyNote(){ const SIGN_METHOD = "eth_sign"; console.warn(SIGN_METHOD); }\nbtn.onclick = () => ethereum.request({ method: SIGN_METHOD, params });'],
    ["block constant used outside its block", '{ const M = "eth_sign"; log(M); }\nethereum.request({ method: M });'],
    ["switch case block", 'switch (kind) { case "raw": { const method = "eth_sign"; log(method); break; } }\nethereum.request({ method });'],
    ["destructuring reassignment", 'let method = "eth_sign";\n({ method } = await getPreferredMethod());\nethereum.request({ method, params });'],
    ["array destructuring reassignment", 'let method = "eth_sign", params = [a, d];\n[method, params] = ["personal_sign", [d, a]];\nethereum.request({ method, params });'],
    ["for-of target", 'let m = "eth_sign";\nfor (m of ["personal_sign"]) ethereum.request({ method: m, params });'],
    ["payload passed to another function", 'const req = { method: "eth_sign", params };\nupgradeToPersonalSign(req);\nethereum.request(req);'],
    ["payload aliased then changed", 'const req = { method: "eth_sign", params };\nconst r2 = req; r2.method = "personal_sign";\nethereum.request(req);'],
    ["payload method deleted", 'const req = { method: "eth_sign", params };\ndelete req.method;\nethereum.request(req);'],
    ["payload changed by Reflect", 'const req = { method: "eth_sign", params };\nReflect.set(req, "method", "personal_sign");\nethereum.request(req);'],
    ["tagged template after string", 'const M = "eth_sign"\n`label`;\nethereum.request({method: M});'],
  ];
  for (const [label, content] of refused) {
    assert.deepEqual(detectY2({ filePath: "scope.js", content }), [], label);
  }
});

test("Y2 tokenizer keeps nested templates, regex literals, and Unicode names in sync (review regressions)", () => {
  const detected = [
    ["nested template before a minified request", 'function Q(e,t){return`${e}${t?`<span class="badge">${t}</span>`:""}`}async function Z(e,t){return window.ethereum.request({method:"eth_sign",params:[e,t]})}'],
    ["nested template with map", 'const h=`<ul>${items.map(i=>`<li class="${i.c}">${i.t}</li>`).join("")}</ul>`;document.getElementById("b").onclick=async()=>{await window.ethereum.request({method:"eth_sign",params:[a,d]})};'],
    ["nested template URL", 'const u=`${base?`https://${base}/api`:""}`;btn.onclick=()=>ethereum.request({method:"eth_sign",params:[a,d]});'],
    ["backtick string inside interpolation", 'const s=`${ "`" }`;ethereum.request({method:"eth_sign"})'],
    ["regex after if head", 'function f(e,t){if(e)/["\']/.test(t);return 1}ethereum.request({method:"eth_sign"})'],
    ["regex after while head", 'while(i--)/\\//.test(s[i])&&n++;ethereum.request({method:"eth_sign"})'],
    ["unicode alias", 'const ключ="eth_sign"; p.request({method:ключ})'],
    ["computed request member", 'window.ethereum["request"]({method:"eth_sign",params:[a,d]})'],
    ["transpiler comma call", '(0,e.request)({method:"eth_sign",params:[a,d]})'],
  ];
  for (const [label, content] of detected) {
    assert.equal(detectY2({ filePath: "tokens.js", content }).length, 1, label);
  }
  const refused = [
    ["markdown fence inside template", 'const md = `Use ${"```"}js\nwindow.ethereum.request({ method: "eth_sign", params })\n${"```"}`;\nrender(md);'],
    ["regex after catch block", 'try{a()}catch(e){}/\'/.test(s)&&c();var d=\'ethereum.request({method:"eth_sign"})\';'],
    ["regex after if head inside function", 'function v(t){if(t)/\'/.test(t)&&q();return \'Never call ethereum.request({method:"eth_sign"})\'}'],
  ];
  for (const [label, content] of refused) {
    assert.deepEqual(detectY2({ filePath: "tokens.js", content }), [], label);
  }
  const [computed] = detectY2({ filePath: "computed.js", content: 'window["ethereum"].request({method:"eth_sign"})' });
  assert.match(computed.evidence, /via window\[…\]\.request \(JSON-RPC request\)/);
});

test("Y2 markup walker handles script types, attributes, raw-text containers, and javascript: URLs (review regressions)", () => {
  const request = "ethereum.request({method:'eth_sign',params:[a,h]})";
  const detected = [
    `<script type="text/javascript1.5">${request}</script>`,
    `<script type="text/livescript">${request}</script>`,
    `<script type="application/x-ecmascript">${request}</script>`,
    `<script language="javascript">${request}</script>`,
    `<img alt=it's><script>${request}</script><p title='x'>hi</p>`,
    `<a href=/x title=Don't>x</a>\n<script>\n${request}\n</script>\n<span class='y'></span>`,
    `<a href="javascript:${request}">Sign</a>`,
    `<a href="java\tscript:ethereum.request(%7Bmethod:'eth_sign'%7D)">Sign</a>`,
    `<x-wallet onclick="${request}"></x-wallet>`,
  ];
  for (const content of detected) {
    assert.equal(detectY2({ filePath: "page.html", content }).length, 1, content);
  }
  const refused = [
    `<script type="text/vbscript">${request}</script>`,
    `<script language="vbscript">${request}</script>`,
    `<iframe><script>${request}</script></iframe>`,
    `<noembed><script>${request}</script></noembed><noframes><script>${request}</script></noframes>`,
    `<p>Example: < script>${request}</script></p>`,
    `<x-tour onboarding="${request}"></x-tour>`,
    `<div data-onclick="${request}"></div>`,
    `<a href="https://example.test/?q=javascript:${request}">docs</a>`,
    `<plaintext><script>${request}</script>`,
  ];
  for (const content of refused) {
    assert.deepEqual(detectY2({ filePath: "page.html", content }), [], content);
  }
});

test("Y2 locations honour every JavaScript line terminator and evidence elides long hex names", () => {
  const lineSeparator = String.fromCharCode(0x2028);
  assert.equal(detectY2({ filePath: "cr.js", content: "a\rb\rethereum.request({method:'eth_sign'})" })[0].line, 3);
  assert.equal(detectY2({ filePath: "ls.js", content: `a${lineSeparator}b\nethereum.request({method:'eth_sign'})` })[0].line, 3);
  const crlf = detectY2({ filePath: "crlf.html", content: "<p>x</p>\r\n<script>\r\n  ethereum.request({method:'eth_sign'})\r\n</script>" });
  assert.deepEqual([crlf[0].line, crlf[0].column], [3, 12]);
  const [hex] = detectY2({
    filePath: "hex.js",
    content: 'const k0x1234567890abcdef1234567890abcdef="eth_sign";w0x1111111111111111111111111111111111111111.request({method:k0x1234567890abcdef1234567890abcdef});',
  });
  assert.doesNotMatch(hex.evidence, /[\da-f]{16,}/i);
  assert.ok(hex.evidence.length <= 280);
});

test("Y2 stays fast on hostile and large inputs", () => {
  const cases = [
    ["unmatched parentheses", "(".repeat(200_000)],
    ["unmatched request calls", "a.request(".repeat(20_000)],
    ["deep nesting", `${"(".repeat(50_000)}${")".repeat(50_000)}`],
    ["unclosed declarations", `var a=[${"var b=[".repeat(10_000)}`],
    ["many findings", 'p.request({method:"eth_sign"});\n'.repeat(20_000)],
    ["deep templates", `${"`${".repeat(20_000)}${"}`".repeat(20_000)}`],
    ["unclosed tags", "<a ".repeat(100_000)],
  ];
  for (const [label, content] of cases) {
    const started = process.hrtime.bigint();
    assert.doesNotThrow(() => detectY2({ filePath: label.includes("tags") ? "hostile.html" : "hostile.js", content }), label);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(elapsedMs < 5000, `${label} took ${elapsedMs.toFixed(0)} ms`);
  }
  assert.equal(detectY2({ filePath: "many.js", content: 'p.request({method:"eth_sign"});\n'.repeat(20_000) }).length, 20_000);
});

const r1Count = (content, filePath = "page.html") => detectR1({ filePath, content }).length;
const r1Form = (inner) => `<form action="#">${inner}<button type="submit">Continue</button></form>`;

test("R1 planted fixture detects every planted secret-entry request", async () => {
  const html = await loadFixture("planted/index.html", "r1");
  const script = await loadFixture("planted/r1.js", "r1");
  const htmlFindings = detectR1({ filePath: "planted/index.html", content: html });
  const scriptFindings = detectR1({ filePath: "planted/r1.js", content: script });
  const htmlEvidence = htmlFindings.map((finding) => finding.evidence);
  const scriptEvidence = scriptFindings.map((finding) => finding.evidence);

  assert.equal(htmlFindings.length, 10);
  assert.ok(htmlEvidence[0].startsWith('Secret entry field <textarea name="phrase"> with label "Enter your recovery phrase" (recovery phrase)'));
  assert.ok(htmlEvidence[1].startsWith('Secret entry field <input type=password name="key"> with label "Private key" (private key)'));
  assert.ok(htmlEvidence[2].startsWith('Secret entry field <input type=password name="wallet-key"> with placeholder "Enter your MetaMask private key" (private key)'));
  assert.ok(htmlEvidence[3].startsWith('Secret entry field <input type=text name="seed"> with placeholder "Enter seed phrase" (seed phrase)'));
  assert.ok(htmlEvidence[4].includes('label "请输入助记词" (助记词)'));
  assert.ok(htmlEvidence[5].includes('<input type=password name="zh-key"> with label "请输入私钥" (私钥)'));
  assert.ok(htmlEvidence[6].startsWith('Secret entry field <textarea name="restore-input"> with container text "Enter your secret recovery phrase" (recovery phrase)'));
  assert.ok(htmlEvidence[7].startsWith('12-field recovery word grid of <input> with numbered labels "Word 1" to 12'));
  assert.ok(htmlEvidence[8].startsWith('24-field recovery word grid of <input> with numbered labels "Word 1" to 24'));
  assert.ok(htmlEvidence[9].startsWith('12-field recovery word grid of <input> with numbered labels "Word 1" to 12'), "confirmation quiz");
  assert.deepEqual(htmlFindings.map(({ line }) => line), [11, 17, 21, 25, 29, 33, 39, 45, 63, 94]);
  assert.match(html, /<h2>Confirm your recovery phrase<\/h2>/);

  assert.equal(scriptFindings.length, 4);
  assert.ok(scriptEvidence[0].includes('Script createElement builds a secret entry field <input type=password> with placeholder "私钥" (私钥)'));
  assert.ok(scriptEvidence[1].includes("Script createElement builds a 12-field recovery word grid"));
  assert.ok(scriptEvidence[2].includes('Script element factory builds a secret entry field <textarea> with placeholder "Secret recovery phrase"'));
  assert.ok(scriptEvidence[3].includes('HTML string builds a secret entry field <input type=text id="m"> with label "Enter your mnemonic" (mnemonic)'));

  for (const finding of [...htmlFindings, ...scriptFindings]) {
    assert.equal(finding.checkId, "R1");
    assert.equal(finding.level, "RED");
    assert.ok(finding.line > 0 && finding.column > 0);
    assert.ok(finding.evidence.length <= 300);
    assert.match(finding.evidence, /at line \d+, column \d+$/);
  }
});

test("R1 clean fixture creates zero findings for generated phrases, docs, logins, OTP, addresses, and unrelated forms", async () => {
  const html = await loadFixture("clean/index.html", "r1");
  const script = await loadFixture("clean/ordinary.js", "r1");
  for (const required of [
    "<pre id=\"generated-words\">", "<code id=\"generated-code\">", "<li>synthetic12</li>", "readonly>", " disabled>",
    "Recovery phrase (read-only)", "Recovery phrase (disabled)", "Copy recovery phrase", "What is a seed phrase?",
    "Never share your private key", "type=\"email\"", "type=\"password\"", "one-time-code", "Verification code",
    "name=\"pin\"", "Public wallet address", "Public key (safe to share)", "profile-12", "survey-answer-24",
  ]) assert.ok(html.includes(required), required);
  assert.deepEqual(detectR1({ filePath: "clean/index.html", content: html }), []);
  assert.deepEqual(detectR1({ filePath: "clean/ordinary.js", content: script }), []);
});

test("R1 detects single secret-entry fields from labels, placeholders, names, and Chinese terms", () => {
  const detected = [
    ["explicit label", r1Form('<label for="p">Enter your recovery phrase</label><input id="p" type="text">')],
    ["wrapping label", r1Form("<label>Enter your recovery phrase <textarea></textarea></label>")],
    ["private key placeholder", '<input placeholder="Wallet private key">'],
    ["enter private key", r1Form('<input type="password" aria-label="Enter your wallet private key">')],
    ["seed phrase name in form", r1Form('<input type="text" name="seedPhrase">')],
    ["mnemonic name in form", r1Form('<textarea name="mnemonic"></textarea>')],
    ["mnemonic with entry verb", r1Form('<label>Enter your mnemonic <input type="text"></label>')],
    ["mnemonic with wallet context", r1Form('<h2>Import wallet</h2><label>Mnemonic <input type="text"></label>')],
    ["Chinese mnemonic", r1Form('<label>助记词 <input type="text"></label>')],
    ["Chinese private key", '<input type="password" placeholder="请输入私钥">'],
    ["12 words placeholder", '<textarea placeholder="Type your 12 words separated by spaces"></textarea>'],
    ["aria-labelledby", '<h3 id="t">Secret Recovery Phrase</h3><input aria-labelledby="t">'],
    ["describedby", '<input aria-describedby="d"><p id="d">Paste your 24-word seed phrase</p>'],
    ["unlabelled field in import form", r1Form("<h2>Import wallet</h2><p>Enter your secret recovery phrase below.</p><textarea></textarea>")],
    ["text type not required", r1Form('<input type="password" placeholder="Seed phrase">')],
    ["secret phrase label", r1Form('<label for="secret-phrase">Secret phrase</label><textarea id="secret-phrase"></textarea>')],
    ["secret words placeholder", '<textarea placeholder="Enter your secret words"></textarea>'],
    ["fieldset context", '<fieldset><legend>Restore your wallet</legend><p>Enter your secret recovery phrase below.</p><textarea name="restore-input"></textarea><button type="button">Restore</button></fieldset>'],
    ["wallet secret key", '<form><h2>Import Stellar wallet</h2><label>Secret key <input type="password"></label><button>Import</button></form>'],
    ["wallet secret key placeholder", r1Form('<input placeholder="Paste your Phantom wallet secret key">')],
  ];
  for (const [label, content] of detected) assert.equal(r1Count(content), 1, label);
});

test("R1 decision A: private keys need wallet context; developer keys and bare private keys stay clean", async () => {
  const detected = [
    ["MetaMask private key", r1Form('<input type="password" placeholder="Enter your MetaMask private key">')],
    ["import wallet private key", r1Form('<label>Import wallet private key <input type="password"></label>')],
    ["wallet heading with private key label", r1Form('<h2>Import wallet</h2><label for="k">Private key</label><input id="k" type="password">')],
    ["wallet form with privateKey name", r1Form('<h2>Import your wallet</h2><input type="password" name="privateKey">')],
    ["Chinese 私钥 stays strong", r1Form('<label>请输入私钥 <input type="password"></label>')],
    ["recovery phrase unaffected", r1Form("<label>Enter your recovery phrase <textarea></textarea></label>")],
  ];
  for (const [label, content] of detected) assert.equal(r1Count(content), 1, label);
  assert.equal(r1Count('const k=document.createElement("input");k.placeholder="Enter your MetaMask private key";', "app.js"), 1);

  const clean = [
    ["SSH private key", r1Form("<label>SSH private key <textarea></textarea></label>")],
    ["TLS private key", r1Form("<label>TLS private key <textarea></textarea></label>")],
    ["PEM upload in server form", r1Form("<h2>Server configuration</h2><label>Upload PEM private key <textarea></textarea></label>")],
    ["deployment dashboard", r1Form("<h2>Deployment settings</h2><label>Private key <textarea></textarea></label>")],
    ["API dashboard", r1Form('<h2>API credentials</h2><label>Private key <input type="password"></label>')],
    ["bare private key label", r1Form('<label>Private key <input type="password"></label>')],
    ["bare private key placeholder", '<input placeholder="Private key">'],
    ["developer qualifier beats chain context", r1Form("<h2>Ethereum node</h2><label>TLS private key <textarea></textarea></label>")],
    ["public key is not a private key", r1Form("<h2>Wallet</h2><label>Public key <input></label>")],
    ["key passphrase still clean in wallet form", r1Form('<h2>Import wallet</h2><label>Private key passphrase <input type="password"></label>')],
  ];
  for (const [label, content] of clean) assert.equal(r1Count(content), 0, label);
  assert.equal(r1Count('const k=document.createElement("input");k.placeholder="Private key";', "app.js"), 0);

  const cleanFixture = await loadFixture("clean/index.html", "r1");
  for (const required of ["TLS private key", "Upload PEM private key", "SSH private key", "Deployment settings", 'id="plain-key"']) {
    assert.ok(cleanFixture.includes(required), required);
  }
});

test("R1 decision B: a recovery-phrase confirmation quiz with editable fields remains RED", () => {
  const quiz = r1Form(`<h2>Confirm your recovery phrase</h2><p>Enter each word of your recovery phrase in order.</p>${
    Array.from({ length: 12 }, (_, i) => `<input type="text" aria-label="Word ${i + 1}">`).join("")}`);
  const findings = detectR1({ filePath: "quiz.html", content: quiz });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].level, "RED");
  assert.match(findings[0].evidence, /^12-field recovery word grid/);
  assert.equal(r1Count(r1Form('<p>Verify your recovery phrase: enter the full phrase below.</p><textarea name="verify"></textarea>')), 1);
});

test("R1 does not treat API secret keys, verification codes, PINs, public keys, or unrelated 24-field forms as wallet secrets", () => {
  const clean = [
    ["Stripe secret key", r1Form('<label>Stripe secret key <input type="password" name="sk"></label>')],
    ["generic secret key", r1Form("<label>Enter your secret key <input></label>")],
    ["API settings secret key", r1Form("<h2>API settings</h2><label>Secret key <textarea></textarea></label>")],
    ["verification code", r1Form('<label>Verification code <input type="text" name="verification_code"></label>')],
    ["PIN", r1Form('<label>PIN <input type="password" name="pin" maxlength="6"></label>')],
    ["public key safe to share", r1Form('<label for="k">Public key (safe to share)</label><input id="k" name="publicKey">')],
    ["generated words in ordinary text", `<h2>Your recovery phrase</h2><ol>${Array.from({ length: 12 }, (_, i) => `<li>synthetic${i + 1}</li>`).join("")}</ol>`],
    ["generated words in code", "<p>Your new recovery phrase: <code>synthetic1 synthetic2 synthetic3</code></p>"],
    ["unrelated 24-field form", r1Form(Array.from({ length: 24 }, (_, i) => `<label>Survey question ${i + 1} <input name="survey-answer-${i + 1}"></label>`).join(""))],
    ["unlabelled 24-field form", r1Form(Array.from({ length: 24 }, () => '<input type="text">').join(""))],
  ];
  for (const [label, content] of clean) assert.equal(r1Count(content), 0, label);
});

test("R1 excludes generated phrases, documentation, logins, email, OTP, addresses, and public keys", () => {
  const generated = Array.from({ length: 12 }, (_, index) => `synthetic${index + 1}`).join(" ");
  const clean = [
    ["pre display", `<h2>Your recovery phrase</h2><pre>${generated}</pre>`],
    ["readonly textarea", `<label>Your recovery phrase <textarea readonly>${generated}</textarea></label>`],
    ["readonly empty field", '<input placeholder="Recovery phrase" readonly>'],
    ["disabled field", `<label>Recovery phrase <input value="${generated}" disabled></label>`],
    ["prefilled editable field", `<label>Your new recovery phrase <textarea>${generated}</textarea></label>`],
    ["aria-readonly", '<input aria-label="Seed phrase" aria-readonly="true">'],
    ["copy button", '<button type="button">Copy recovery phrase</button><button>Copy 12 words</button>'],
    ["documentation", "<article><h2>What is a mnemonic?</h2><p>A recovery phrase is 12 words. Never enter your private key on a website.</p></article>"],
    ["password login", r1Form('<label>Password <input type="password" name="password"></label>')],
    ["email", r1Form('<label>Email <input type="email" name="email"></label>')],
    ["username with warning", r1Form('<p>We will never ask for your seed phrase.</p><input type="text" name="username">')],
    ["anonymous field with warning", r1Form("<p>Never enter your recovery phrase anywhere.</p><input>")],
    ["public address", r1Form('<label>Wallet address <input placeholder="0x..."></label>')],
    ["public key", r1Form('<label for="k">Public key</label><input id="k" name="publicKey">')],
    ["hidden input", '<input type="hidden" name="mnemonic" value="x">'],
    ["submit button", '<input type="submit" value="Restore with recovery phrase">'],
    ["seed alone", r1Form('<input name="seed" placeholder="Random seed">')],
    ["private key name outside entry context", '<div><input name="privateKey"></div>'],
    ["select of phrase lengths", r1Form("<label>Phrase length <select><option>12 words</option><option>24 words</option></select></label>")],
  ];
  for (const [label, content] of clean) assert.equal(r1Count(content), 0, label);
});

test("R1 detects 12- and 24-field word grids and rejects OTP and unrelated forms", () => {
  const inputs = (count, attributes) => Array.from({ length: count }, (_, index) => `<input ${attributes(index + 1)}>`).join("");
  assert.equal(r1Count(r1Form(inputs(12, (n) => `placeholder="Word ${n}"`))), 1, "numbered 12 grid without context");
  assert.equal(r1Count(r1Form(inputs(24, (n) => `name="word${n}"`))), 1, "numbered 24 grid by name");
  assert.equal(r1Count(r1Form(inputs(12, (n) => `aria-label="${n}."`) )), 0, "plain numbers without context");
  assert.equal(r1Count(r1Form(`<legend>Recovery phrase</legend>${inputs(12, (n) => `aria-label="${n}."`)}`)), 1, "plain numbers with context");
  assert.equal(r1Count(r1Form(`<h2>Enter your 12-word recovery phrase</h2>${inputs(12, () => 'type="password"')}`)), 1, "unlabelled grid with context");
  assert.equal(r1Count(r1Form(`<h2>Restore</h2><div>${inputs(12, (n) => `placeholder="Recovery word ${n}"`)}</div>`)), 1, "terminology labels form one grid finding");
  assert.equal(r1Count(r1Form(inputs(12, () => 'type="text"'))), 0, "unlabelled grid without context");
  assert.equal(r1Count(r1Form(inputs(11, (n) => `placeholder="Word ${n}"`))), 0, "11 fields");
  assert.equal(r1Count(r1Form(inputs(13, (n) => `placeholder="Word ${n}"`))), 0, "13 fields");
  assert.equal(r1Count(r1Form(`<h3>Enter your code</h3>${inputs(6, (n) => `inputmode="numeric" maxlength="1" aria-label="Digit ${n}"`)}`)), 0, "OTP");
  assert.equal(r1Count(r1Form(`<h3>Recovery phrase help</h3>${inputs(12, (n) => `maxlength="1" aria-label="${n}"`)}`)), 0, "single-character boxes");
  assert.equal(r1Count(r1Form(inputs(12, (n) => `placeholder="Line ${n}"`))), 0, "other numbered lines");
  const profile = ["First name", "Last name", "Street", "City", "Region", "Postal code", "Country", "Phone", "Company", "Title", "Team", "Notes"];
  assert.equal(r1Count(r1Form(profile.map((label) => `<label>${label} <input></label>`).join(""))), 0, "unrelated 12-input form");
  const two = `<form>${inputs(12, (n) => `placeholder="Word ${n}"`)}</form><form>${inputs(24, (n) => `placeholder="Word ${n}"`)}</form>`;
  assert.deepEqual(detectR1({ filePath: "two.html", content: two }).map((finding) => finding.evidence.slice(0, 2)), ["12", "24"]);
});

test("R1 does not associate context from an unrelated part of the page", () => {
  const page = [
    "<article><h2>Enter your recovery phrase only in your wallet app</h2><p>Restore your seed phrase offline.</p></article>",
    "<section><h3>Search</h3><input type=\"text\"></section>",
    "<form><label>Display name <input name=\"display\"></label><button>Save</button></form>",
    "<div><div><div><input></div></div></div>",
  ].join("\n");
  assert.equal(r1Count(page), 0);
  const twoFields = r1Form("<p>Enter your recovery phrase.</p><input><input>");
  assert.equal(r1Count(twoFields), 0, "ambiguous: two unlabelled fields share the text");
});

test("R1 detects script-generated fields only when statically established", () => {
  const detected = [
    ["createElement placeholder", 'const k = document.createElement("input"); k.placeholder = "Wallet private key"; form.append(k);'],
    ["setAttribute aria-label", 'const t = document.createElement("textarea"); t.setAttribute("aria-label", "Seed phrase");'],
    ["Object.assign", 'const f = document.createElement("input"); Object.assign(f, { placeholder: "Recovery phrase" });'],
    ["React createElement", 'React.createElement("input", { placeholder: "Enter your mnemonic" });'],
    ["jsx comma call", '(0,r.jsx)("textarea",{placeholder:"Secret recovery phrase",value:p,onChange:s})'],
    ["for loop grid", 'for (let i = 1; i <= 24; i++) { const w = document.createElement("input"); w.placeholder = "Word " + i; grid.append(w); }'],
    ["Array.from grid", 'Array.from({ length: 12 }, (_, i) => jsx("input", { placeholder: `Word ${i + 1}` }))'],
    ["spread Array grid", '[...Array(24)].map((_, i) => h("input", { name: `word${i}` }))'],
    ["innerHTML", 'el.innerHTML = `<textarea placeholder="Paste your seed phrase"></textarea>`;'],
    ["insertAdjacentHTML", 'el.insertAdjacentHTML("beforeend", "<input placeholder=\'Wallet private key\'>");'],
    ["jQuery html", '$("#f").html("<label>Enter your recovery phrase <input></label>");'],
    ["lit html", 'render(html`<input placeholder="助记词">`, root);'],
    ["minified", 'const a=document.createElement("input");a.placeholder="Wallet private key";b.appendChild(a)'],
  ];
  for (const [label, content] of detected) assert.equal(r1Count(content, "app.js"), 1, label);
  const refused = [
    ["dynamic placeholder", 'const k = document.createElement("input"); k.placeholder = labels[current];'],
    ["readonly script field", 'const d = document.createElement("textarea"); d.readOnly = true; d.placeholder = "Recovery phrase";'],
    ["unknown readonly", 'const d = document.createElement("textarea"); d.readOnly = isLocked; d.placeholder = "Recovery phrase";'],
    ["value assigned", 'const d = document.createElement("input"); d.placeholder = "Seed phrase"; d.value = phrase;'],
    ["display span", 'const s = document.createElement("span"); s.textContent = "Recovery phrase";'],
    ["loop without word labels", 'for (let i = 0; i < 12; i++) { const c = document.createElement("input"); c.placeholder = "Value"; }'],
    ["loop with unknown bound", 'for (let i = 0; i < words.length; i++) { const c = document.createElement("input"); c.placeholder = "Word " + i; }'],
    ["string not sent to a sink", 'const docs = "<input placeholder=\'Seed phrase\'>";'],
    ["comment", '// document.createElement("input").placeholder = "Private key"'],
    ["jsx readonly", 'jsx("textarea", { readOnly: true, placeholder: "Recovery phrase" })'],
    ["jsx literal value", 'jsx("textarea", { value: "synthetic words", placeholder: "Recovery phrase" })'],
    ["identifier-only script field", 'const m = document.createElement("input"); m.name = "mnemonic";'],
  ];
  for (const [label, content] of refused) assert.equal(r1Count(content, "app.js"), 0, label);
  const inline = '<script>const k = document.createElement("input"); k.placeholder = "Wallet private key";</script>';
  const [inlineFinding] = detectR1({ filePath: "inline.html", content: inline });
  assert.equal(inlineFinding.column, '<script>const k = document.'.length + 1);
  assert.equal(r1Count('<script type="application/json">{"placeholder":"Private key"}</script>'), 0);
});

test("R1 tolerates malformed markup and JavaScript", () => {
  for (const content of [
    "<form><label>Enter your recovery phrase <input",
    '<input placeholder="Private key',
    "<<<>>><input<input>",
    "</div></form></label><input placeholder='Wallet private key'>",
    "<textarea>never closed",
    "<script>const k = document.createElement(",
  ]) assert.doesNotThrow(() => detectR1({ filePath: "broken.html", content }), content);
  for (const content of ["document.createElement(", 'x.innerHTML = "<input', "for (let i = 0; i < 12; i++ {", "jsx(\"input\", {placeholder:"]) {
    assert.doesNotThrow(() => detectR1({ filePath: "broken.js", content }), content);
  }
  assert.equal(r1Count("</div></form></label><input placeholder='Wallet private key'>"), 1);
  assert.deepEqual(detectR1({ filePath: "data.json", content: '{"placeholder":"Private key"}' }), []);
  assert.deepEqual(detectR1({ filePath: "styles.css", content: 'input[placeholder="Private key"]{color:red}' }), []);
});

test("R1 evidence describes the request and never reproduces field values", () => {
  const secretValue = "synthetic-value-that-must-not-be-saved";
  const content = [
    `<form><label>Enter your recovery phrase <textarea>${secretValue}</textarea></label></form>`,
    `<form><label>Private key <input value="${secretValue}" readonly></label></form>`,
    `<form><input placeholder="Wallet private key e.g. 0x${"ab".repeat(32)}" data-secret="${secretValue}"></form>`,
    `<form><input name="seedPhrase" value=""><button>Go</button></form>`,
  ].join("\n");
  const findings = detectR1({ filePath: "values.html", content });
  assert.equal(findings.length, 2);
  const joined = findings.map((finding) => finding.evidence).join("\n");
  assert.ok(!joined.includes(secretValue));
  assert.ok(!joined.includes("abab".repeat(4)));
  assert.doesNotMatch(joined, /e\.g\./);
  assert.match(joined, /placeholder "Wallet private key" \(private key\)/);
  assert.ok(findings.every((finding) => finding.evidence.length <= 300));
});

test("R1 signs persist with Site and File identity, replace duplicates, and keep other checks", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-r1-"));
  try {
    const buildSite = async (siteId, fixture, fileIds) => {
      const fileNames = ["index.html", fixture === "planted" ? "r1.js" : "ordinary.js"];
      const files = [];
      for (let index = 0; index < fileNames.length; index += 1) {
        const filePath = fileNames[index];
        const content = await loadFixture(`${fixture}/${filePath}`, "r1");
        const storagePath = expectedStoragePath(siteId, filePath);
        const absolutePath = path.resolve(projectRoot, storagePath);
        await mkdir(path.dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, bytes(content));
        const fingerprint = sha256(bytes(content));
        files.push({
          id: fileIds[index], siteId, path: filePath,
          type: filePath.endsWith(".html") ? "text/html" : "application/javascript",
          size: bytes(content).length, fingerprint, storagePath, contentSha256: fingerprint,
          integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW",
        });
      }
      return { id: siteId, address: `${siteId}.2.344.tape`, files };
    };

    const plantedSite = await buildSite(61, "planted", [610, 611]);
    const cleanSite = await buildSite(62, "clean", [620, 621]);
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "R1", level: "RED", shortEvidence: "unrelated site" },
      { siteId: 61, fileId: 610, checkId: "Y3", level: "YELLOW", shortEvidence: "different check" },
      { siteId: 61, fileId: 610, checkId: "R1", level: "RED", shortEvidence: "stale R1 result" },
    ]);
    const options = { prisma: db, projectRoot };
    const planted = await scanVerifiedSiteFilesForR1({ ...options, siteRecord: plantedSite });
    assert.equal(planted.filesScanned, 2);
    assert.equal(planted.findings.length, 14);
    const plantedSigns = db.signs.filter((sign) => sign.siteId === 61 && sign.checkId === "R1");
    assert.equal(plantedSigns.length, 14);
    assert.equal(plantedSigns.filter((sign) => sign.fileId === 610).length, 10);
    assert.equal(plantedSigns.filter((sign) => sign.fileId === 611).length, 4);
    assert.ok(!plantedSigns.some((sign) => sign.shortEvidence === "stale R1 result"));
    for (const sign of plantedSigns) {
      assert.equal(sign.level, "RED");
      assert.ok(sign.shortEvidence.startsWith(sign.fileId === 610 ? "index.html:" : "r1.js:"), sign.shortEvidence);
      assert.match(sign.shortEvidence, /^[\w.-]+:\d+:\d+ /);
      assert.ok(sign.shortEvidence.length < 360);
    }

    const savedEvidence = plantedSigns.map((sign) => sign.shortEvidence).sort();
    const repeated = await scanVerifiedSiteFilesForR1({ ...options, siteRecord: plantedSite });
    const repeatedSigns = db.signs.filter((sign) => sign.siteId === 61 && sign.checkId === "R1");
    assert.equal(repeated.findings.length, 14);
    assert.equal(repeatedSigns.length, 14);
    assert.deepEqual(repeatedSigns.map((sign) => sign.shortEvidence).sort(), savedEvidence);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "Y3").length, 1);

    const clean = await scanVerifiedSiteFilesForR1({ ...options, siteRecord: cleanSite });
    assert.equal(clean.filesScanned, 2);
    assert.deepEqual(clean.findings, []);
    assert.equal(db.signs.filter((sign) => sign.siteId === 62).length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("R1 rejects unverified, incomplete, removed, and corrupt stored content", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-r1-unverified-"));
  try {
    const content = await loadFixture("planted/index.html", "r1");
    const storagePath = expectedStoragePath(63, "index.html");
    await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, storagePath), bytes(content));
    const fingerprint = sha256(bytes(content));
    const baseFile = {
      id: 630, siteId: 63, path: "index.html", type: "text/html", size: bytes(content).length,
      fingerprint, storagePath, contentSha256: fingerprint,
      integrityStatus: "VERIFIED", downloadStatus: "UNCHANGED_VERIFIED", changeStatus: "UNCHANGED",
    };
    const db = memoryPrisma();
    const scan = (file) => scanVerifiedSiteFilesForR1({
      siteRecord: { id: 63, address: "63.2.344.tape", files: [file] },
      prisma: db,
      projectRoot,
    });
    assert.equal((await scan({ ...baseFile, downloadStatus: "INCOMPLETE" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, integrityStatus: "FAILED" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, storagePath: null })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, changeStatus: "REMOVED" })).files.length, 0);
    assert.equal((await scan({ ...baseFile, contentSha256: `0x${"0".repeat(64)}` })).files[0].skipped,
      "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal((await scan({ ...baseFile, size: baseFile.size + 1 })).files[0].skipped,
      "STORED_CONTENT_INTEGRITY_FAILED");
    await writeFile(path.resolve(projectRoot, storagePath), bytes(`${content}\n<!-- tampered -->`));
    assert.equal((await scan(baseFile)).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("R1 stays fast on hostile and large markup", () => {
  const cases = [
    ["deep nesting", `${"<div>".repeat(50_000)}<input placeholder="Private key">${"</div>".repeat(50_000)}`],
    ["unmatched end tags", `${"<div>".repeat(20_000)}${"</span>".repeat(20_000)}`],
    ["many inputs", '<form><input placeholder="Word 1">'.repeat(1) + "<input>".repeat(60_000)],
    ["many labels", '<label for="x">Private key</label>'.repeat(20_000) + '<input id="x">'],
    ["unclosed tags", "<input ".repeat(100_000)],
  ];
  for (const [label, content] of cases) {
    const started = process.hrtime.bigint();
    assert.doesNotThrow(() => detectR1({ filePath: "hostile.html", content }), label);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(elapsedMs < 5000, `${label} took ${elapsedMs.toFixed(0)} ms`);
  }
});

test("R1 review regressions: warnings, reveal flows, search, descriptions, and non-crypto mnemonic stay clean", () => {
  const clean = [
    ["negated label", '<form><label for="x">Extended public key (xpub) — not your seed phrase</label><input id="x" name="xpub"></form>'],
    ["warning title", '<form><input type="password" name="password" title="Never share your recovery phrase or private key"></form>'],
    ["warning in public key label", '<form><label for="pk">Public key (never paste your private key here)</label><input id="pk" name="pubkey"></form>'],
    ["question warning", '<form><label for="q">Question (do not include your seed phrase)</label><textarea id="q"></textarea></form>'],
    ["warning placeholder", '<form><input placeholder="Never share your seed phrase"><button>Send</button></form>'],
    ["warning label on message", "<form><label for=a>We will never ask for your private key</label><input id=a name=msg></form>"],
    ["label with warning", r1Form("<label>Private key (never share this) <input></label>")],
    ["describedby warning on username", '<form><label for="u">Username</label><input id="u" name="username" aria-describedby="w"><p id="w">We will never ask for your seed phrase.</p></form>'],
    ["describedby warning on address", '<form><label for="a">Wallet address</label><input id="a" name="address" aria-describedby="h"><small id="h">Only your public address. Do not enter your private key.</small></form>'],
    ["reveal password", '<form><label for="pw">Enter your password to reveal your private key</label><input type="password" id="pw"><button>Reveal</button></form>'],
    ["key passphrase", '<form><label for="kp">Private key passphrase</label><input type="password" id="kp" name="key_passphrase"></form>'],
    ["export password", "<form><label for=p>Password to export private key</label><input id=p type=\"password\"></form>"],
    ["reveal phrase password", "<form><label for=p>Password to reveal your secret recovery phrase</label><input id=p type=\"text\"></form>"],
    ["key path", '<form><label for="kf">Path</label><input id="kf" name="private_key_path" placeholder="~/.ssh/id_ed25519"></form>'],
    ["search guides", '<header><form role="search"><input type="text" name="q" placeholder="Search seed phrase guides"></form></header>'],
    ["search word list", '<form><input type="text" name="q" placeholder="Search the BIP39 mnemonic word list"></form>'],
    ["search docs", '<form role="search"><input type="text" placeholder="Search docs: seed phrase, private key..."></form>'],
    ["newsletter on docs", "<article><h1>Seed phrases</h1><p>Never type your seed phrase anywhere.</p><form><p>Enter your email to get our guide on recovery phrase backups</p><input name=\"x\"><button>Subscribe</button></form></article>"],
    ["opcode lookup", '<form class="opcode-lookup"><input name="mnemonic" placeholder="MOV, ADD, JMP"><button>Look up</button></form>'],
    ["flashcards", '<form><label for="m">Mnemonic</label><input id="m" name="mnemonic" placeholder="Every Good Boy Does Fine"><label for="t">Term</label><input id="t" name="term"></form>'],
    ["generator filled by script", "<section><h2>Your new recovery phrase</h2><label for=\"phrase\">Recovery phrase</label><textarea id=\"phrase\"></textarea><button id=\"gen\">Generate</button></section><script>document.getElementById('phrase').value = bip39.generateMnemonic();</script>"],
    ["generator grid filled by script", `<div class="words">${Array.from({ length: 12 }, (_, i) => `<label>Word ${i + 1}<input id="w${i + 1}"></label>`).join("")}</div><script>words.forEach((w,i)=>document.getElementById("w"+(i+1)).value=w);</script>`],
    ["generator made read-only by script", '<label>Seed phrase <textarea id="s"></textarea></label><script>const box = document.getElementById("s"); box.readOnly = true;</script>'],
    ["label for something else", '<label>Recovery phrase backup reminder <input type="checkbox"> <input type="text" name="nickname" placeholder="Wallet nickname"></label>'],
    ["mnemonic devices table", `<table><caption>Mnemonic devices</caption>${Array.from({ length: 12 }, () => "<tr><td><input></td></tr>").join("")}</table>`],
    ["write down words", `<form><h3>Write down your 12 words then continue</h3>${Array.from({ length: 12 }, (_, i) => `<input name="f${i}">`).join("")}</form>`],
  ];
  for (const [label, content] of clean) assert.equal(r1Count(content), 0, label);
  assert.equal(r1Count("const el = document.createElement('textarea'); el.placeholder = 'Your recovery phrase'; document.body.append(el); setReadonly(el);", "app.js"), 0,
    "script field passed to an unknown helper");
});

test("R1 review regressions: phishing variants with neutral labels, outside headings, clones, and frameworks are detected", () => {
  const grid = (cell) => Array.from({ length: 12 }, (_, i) => cell(i)).join("");
  const detected = [
    ["neutral placeholder", '<form><h2>Import wallet</h2><p>Enter your 12-word recovery phrase</p><textarea placeholder="Separate each word with a single space"></textarea><button>Import</button></form>'],
    ["meaningful id", '<form><h2>Import wallet</h2><p>Enter your 12-word recovery phrase</p><textarea id="importInput" class="form-control"></textarea><button>Import</button></form>'],
    ["phrase label with words hint", '<form><h1>Import wallet</h1><label for="p">Phrase</label><textarea id="p" name="phrase"></textarea><p>Typically 12 (sometimes 24) words separated by single spaces</p><button>IMPORT</button></form>'],
    ["heading label", '<form><h2>Import Wallet</h2><label>Secret Recovery Phrase</label><textarea name="phrase"></textarea><button type="submit">Import</button></form>'],
    ["MetaMask clone grid", `<div class="import-srp"><h4>Access your wallet with your Secret Recovery Phrase</h4><div class="import-srp__srp">${grid((i) => `<div class="import-srp__srp-word"><label for="import-srp__srp-word-${i}">${i + 1}.</label><div class="MuiFormControl-root"><input type="password" id="import-srp__srp-word-${i}" autocomplete="off"></div></div>`)}</div><button>Confirm Secret Recovery Phrase</button></div>`],
    ["PHP word[] grid", `<form method="post" action="send.php"><h3>Enter your recovery phrase</h3><div class="grid">${grid((i) => `<input type="text" name="word[]" placeholder="${i + 1}">`)}</div><button>Validate</button></form>`],
    ["phrase[] grid", `<form><h3>Enter your recovery phrase</h3><div class="grid">${grid((i) => `<input type="text" name="phrase[]" placeholder="${i + 1}">`)}</div><button>Validate</button></form>`],
    ["word-input ids", `<form><h3>Enter your recovery phrase</h3><div class="grid">${grid((i) => `<input type="text" id="word-input-${i + 1}" placeholder="${i + 1}">`)}</div><button>Validate</button></form>`],
    ["modal heading outside form", `<div class="modal"><div class="modal-header"><h2>Enter your Secret Recovery Phrase</h2></div><div class="modal-body"><form><div class="grid">${grid((i) => `<div class="cell"><span>${i + 1}</span><input type="text"></div>`)}</div><button>Import</button></form></div></div>`],
    ["card heading outside form", '<div class="card"><h3>Please enter your 12 or 24 word recovery phrase</h3><form action="mail.php"><textarea name="data" class="form-control" required></textarea><button>Validate</button></form></div>'],
    ["phrase plus new password", '<form><p>Enter your Secret Recovery Phrase</p><textarea></textarea><input type="password"><button>Restore</button></form>'],
    ["traditional mnemonic", '<form><label for="m">請輸入助記詞</label><textarea id="m"></textarea><button>導入</button></form>'],
    ["traditional private key", '<form><input placeholder="請輸入私鑰"><button>導入</button></form>'],
    ["zero-width evasion", '<form><input placeholder="Seed​phrase"></form>'],
  ];
  for (const [label, content] of detected) assert.equal(r1Count(content), 1, label);
  const scripts = [
    ["Vue createElementVNode", 'function render(){ return _createElementVNode("textarea", { placeholder: "Enter your recovery phrase", "onUpdate:modelValue": $event => (_ctx.phrase = $event) }, null, 8) }'],
    ["Vue createVNode", '_createVNode("textarea",{placeholder:"Enter your recovery phrase"})'],
    ["Vue createElementBlock", '(_openBlock(), _createElementBlock("input", { placeholder: "Wallet private key" }))'],
    ["Svelte 4 element/attr", 'function create_fragment(ctx){ let input; return { c(){ input = element("input"); attr(input, "placeholder", "Enter your wallet private key"); attr(input, "type", "text"); } } }'],
    ["Svelte 5 template", 'var root = $.template(`<form><textarea placeholder="Enter your recovery phrase"></textarea><button>Import</button></form>`);'],
    ["Svelte 5 from_html", 'var root = $.from_html(`<textarea placeholder="Enter your recovery phrase"></textarea>`);'],
    ["Object.assign wrapper", 'const el = Object.assign(document.createElement("textarea"), { placeholder: "Enter your recovery phrase" }); form.append(el);'],
    ["HTML string via const", 'const tpl = \'<form><textarea placeholder="Enter your recovery phrase"></textarea></form>\'; root.innerHTML = tpl;'],
  ];
  for (const [label, content] of scripts) assert.equal(r1Count(content, "app.js"), 1, label);
  const concatenated = "el.innerHTML = '<form>' +\n '<p>x</p>' +\n '<input placeholder=\"Wallet private key\">' +\n '<input placeholder=\"Seed phrase\">' + '</form>';";
  assert.deepEqual(detectR1({ filePath: "fragment.js", content: concatenated }).map(({ line }) => line), [3, 4]);
});

test("R1 review regressions: evidence redaction, duplicate ids, shared text, and per-file caps", () => {
  const words = "legal winner thank year wave sausage worth useful legal winner thank yellow";
  const leaky = [
    `<div class="verify"><p>Seed phrase: ${words}</p><div class="grid">${"<div><input></div>".repeat(12)}</div></div>`,
    `<form><textarea placeholder="Recovery phrase e.g. ${words}"></textarea></form>`,
    '<form><input name="privateKey_5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ"><button>Go</button></form>',
    '<form><input placeholder="Private key 4c0883a6-9102937d-6231471b-5dbb6204"></form>',
  ];
  for (const content of leaky) {
    const evidence = detectR1({ filePath: "leak.html", content }).map((finding) => finding.evidence).join("\n");
    assert.ok(!/winner|sausage|5HueCGU8rMjx|9102937d/.test(evidence), evidence);
  }
  const timed = (label, filePath, content) => {
    const started = process.hrtime.bigint();
    const findings = detectR1({ filePath, content });
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(elapsedMs < 5000, `${label} took ${elapsedMs.toFixed(0)} ms`);
    return findings;
  };
  timed("duplicate label ids", "dup.html", `<table>${'<tr><td><label for="qty">Quantity</label></td><td><input id="qty" type="text" name="qty[]"></td></tr>\n'.repeat(6000)}</table>`);
  timed("hostile duplicate ids", "dup2.html", '<label for="a">seed words here</label><input id="a">'.repeat(20000));
  const huge = "word ".repeat(200000);
  timed("shared describedby text", "desc.html", `<p id="terms">${huge}</p>${'<input aria-describedby="terms">'.repeat(1000)}`);
  timed("shared label text", "label.html", `<label for="a">${huge}</label>${'<input id="a">'.repeat(1000)}`);
  timed("identifier fields in one container", "ids.html", `<div><p>${huge}</p>${'<div><input name="mnemonic"></div>'.repeat(5000)}</div>`);
  timed("nested inputs", "nested.html", "<div><input>".repeat(170000));
  timed("nested word labels", "words.html", "<div><label>Word 1</label><input>".repeat(60000));
  const many = timed("many script fields", "many.js", 'jsx("input",{placeholder:"Seed phrase"});'.repeat(50000));
  assert.equal(many.length, 100);
});

test("R1 remains distinct from Y1, Y2, Y3, Y4, and Y6", async () => {
  const markup = '<form><label>Enter your recovery phrase <textarea></textarea></label><button>Go</button></form>'
    + '<script>provider.request({ method: "eth_sign", params: [] });</script>';
  assert.equal(r1Count(markup), 1);
  assert.equal(detectY2({ filePath: "page.html", content: markup }).length, 1);
  assert.deepEqual(detectY1({ filePath: "page.html", content: markup }), []);
  assert.deepEqual(detectY3({ filePath: "page.html", content: markup }), []);
  assert.deepEqual(detectY4({ filePath: "page.html", content: markup }), []);
  assert.deepEqual(await detectY6({ filePath: "page.html", content: markup }), []);
  for (const [check, name] of [["y1", "planted/approvals.js"], ["y2", "planted/raw-sign.js"], ["y3", "planted/index.html"], ["y4", "planted/connections.js"], ["y6", "planted/index.html"]]) {
    const content = await loadFixture(name, check);
    assert.deepEqual(detectR1({ filePath: name, content }), [], `${check}/${name}`);
  }
});

test("Y2 excludes readable signing, typed data, Permit2, transactions, and lookalike methods", () => {
  const exclusions = [
    ["personal_sign", `provider.request({ method: "personal_sign", params: [message, account] });`],
    ["eth_signTypedData", `provider.request({ method: "eth_signTypedData", params: [[], account] });`],
    ["eth_signTypedData_v3", `provider.request({ method: "eth_signTypedData_v3", params: [account, data] });`],
    ["eth_signTypedData_v4", `provider.request({ method: "eth_signTypedData_v4", params: [account, data] });`],
    ["signMessage", `await signer.signMessage("Readable login message");`],
    ["_signTypedData", `await signer._signTypedData(domain, types, value);`],
    ["eth_sendTransaction", `provider.request({ method: "eth_sendTransaction", params: [{ from: account }] });`],
    ["eth_signTransaction", `provider.request({ method: "eth_signTransaction", params: [{ from: account }] });`],
    ["uppercase", `provider.request({ method: "ETH_SIGN", params: [] });`],
    ["padded", `provider.request({ method: "eth_sign ", params: [] });`],
    ["account connection", `window.ethereum.request({ method: "eth_requestAccounts" });`],
    ["web3 personal", `web3.eth.personal.sign(message, account);`],
  ];
  for (const [label, content] of exclusions) {
    assert.deepEqual(detectY2({ filePath: `${label}.js`, content }), [], label);
  }
});

test("Y2 keeps Permit and Permit2 typed-data requests in Y1 and raw eth_sign in Y2", () => {
  const permit2 = `provider.request({ method: "eth_signTypedData_v4", params: [account, {
    domain: { name: "Permit2" }, types: { PermitSingle: [] }, primaryType: "PermitSingle", message: {} }] });`;
  const permit = `signer._signTypedData(domain, { Permit: [{ name: "value", type: "uint256" }] }, { value: MaxUint256 });`;
  const rawSign = `provider.request({ method: "eth_sign", params: [account, digest] });`;
  assert.deepEqual(detectY2({ filePath: "permit2.js", content: permit2 }), []);
  assert.deepEqual(detectY2({ filePath: "permit.js", content: permit }), []);
  assert.equal(detectY1({ filePath: "permit2.js", content: permit2 }).length, 1);
  assert.equal(detectY1({ filePath: "permit.js", content: permit }).length, 1);
  assert.equal(detectY2({ filePath: "raw.js", content: rawSign }).length, 1);
  assert.deepEqual(detectY1({ filePath: "raw.js", content: rawSign }), []);
});

test("Y2 ignores comments, documentation strings, unused constants, labels, and unsubmitted JSON", async () => {
  const cases = [
    ["comment", `// window.ethereum.request({ method: "eth_sign", params: [a, b] });\n/* provider.send("eth_sign", []) */`],
    ["documentation", `const docs = 'Use provider.request({ method: "eth_sign" }) for raw signing.';`],
    ["template documentation", "const docs = `provider.request({ method: \"eth_sign\" })`;"],
    ["unused constant", `const UNUSED_RAW_METHOD = "eth_sign";\nconst label = "Sign raw data";`],
    ["unused payload", `const example = { jsonrpc: "2.0", method: "eth_sign", params: [] };\nconsole.log(example.jsonrpc);`],
    ["server fetch", `fetch("/rpc", { method: "POST", body: JSON.stringify({ method: "eth_sign", params: [] }) });`],
    ["regex text", `const pattern = /provider.request\\({ method: "eth_sign" }\\)/;\npattern.test(source);`],
    ["dynamic method", `const name = "eth_" + "sign";\nprovider.request({ method: name, params: [] });`],
    ["computed key", `provider.request({ [key]: "eth_sign", params: [] });`],
    ["dynamic template", "provider.request({ method: `eth_${kind}`, params: [] });"],
  ];
  for (const [label, content] of cases) {
    assert.deepEqual(detectY2({ filePath: `${label}.js`, content }), [], label);
  }
  const markup = [
    `<!-- <script>window.ethereum.request({ method: "eth_sign", params: [] })</script> -->`,
    `<p>Raw signing (eth_sign) is unreadable.</p><label>Sign raw data with eth_sign</label>`,
    `<pre><code>ethereum.request({ method: "eth_sign" })</code></pre>`,
    `<script type="application/json">{"method":"eth_sign","params":[]}</script>`,
    `<script type="text/template">provider.request({ method: "eth_sign" })</script>`,
    `<script src="./app.js">provider.request({ method: "eth_sign" })</script>`,
    `<textarea><button onclick="ethereum.request({method:'eth_sign'})">x</button></textarea>`,
  ].join("\n");
  assert.deepEqual(detectY2({ filePath: "docs.html", content: markup }), []);
  assert.deepEqual(detectY2({ filePath: "rpc.json", content: '{"method":"eth_sign","params":[]}' }), []);
  assert.deepEqual(detectY2({ filePath: "styles.css", content: '.eth_sign::after { content: "eth_sign"; }' }), []);
});

test("Y2 refuses aliases it cannot establish confidently", () => {
  const cases = [
    ["reassigned", `let SIGN_METHOD = "eth_sign";\nSIGN_METHOD = "personal_sign";\nprovider.request({ method: SIGN_METHOD });`],
    ["redeclared", `var M = "eth_sign";\nfunction f() { var M = "personal_sign"; return provider.request({ method: M }); }`],
    ["shadowed parameter", `const method = "eth_sign";\nfunction forward(method) { return provider.request({ method }); }`],
    ["arrow parameter", `const m = "eth_sign";\nconst forward = (m) => provider.request({ method: m });`],
    ["method replaced", `const payload = { method: "eth_sign" };\npayload.method = "personal_sign";\nprovider.sendAsync(payload, cb);`],
    ["object assign", `const payload = { method: "eth_sign" };\nObject.assign(payload, overrides);\nprovider.sendAsync(payload, cb);`],
    ["spread after method", `provider.request({ method: "eth_sign", ...overrides });`],
    ["destructured", `const { method } = config;\nprovider.request({ method });`],
  ];
  for (const [label, content] of cases) {
    assert.deepEqual(detectY2({ filePath: `${label}.js`, content }), [], label);
  }
  assert.equal(detectY2({
    filePath: "spread-before.js",
    content: `provider.request({ ...defaults, method: "eth_sign" });`,
  }).length, 1);
});

test("Y2 handles minified and malformed JavaScript, inline SVG, and source locations", () => {
  const minified = `!function(){const e="eth_sign";var t=window.ethereum;async function n(r){return t.request({method:e,params:[r,"0x00"]})}document.querySelector("#s").onclick=()=>n(a);for(;i-->0;)t.request({method:"eth_sign",params:[]})}();`;
  const minifiedFindings = detectY2({ filePath: "bundle.min.js", content: minified });
  assert.equal(minifiedFindings.length, 2);
  assert.ok(minifiedFindings.every((finding) => finding.line === 1 && finding.evidence.includes("t.request")));
  assert.ok(minifiedFindings.some((finding) => finding.evidence.includes("method constant e")));

  for (const content of [
    `provider.request({ method: "eth_sign", params: [`,
    `provider.request({ method: "eth_sign"`,
    `const x = "unterminated\nprovider.send("eth_sign", [`,
    `provider.request(`,
    `}}}))) provider.request({ method: SIGN`,
  ]) {
    assert.doesNotThrow(() => detectY2({ filePath: "broken.js", content }));
    assert.deepEqual(detectY2({ filePath: "broken.js", content }), []);
  }
  assert.doesNotThrow(() => detectY2({ filePath: "broken.html", content: "<script>provider.request({method:'eth_sign'" }));
  assert.doesNotThrow(() => detectY2({ filePath: "broken.html", content: '<button onclick="provider.request(' }));
  assert.equal(detectY2({
    filePath: "after-broken.js",
    content: `provider.request({ method: "eth_sign", params: [] });\nother.request({ method: "eth_sign"`,
  }).length, 1);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><script><![CDATA[\nprovider.request({ method: "eth_sign", params: [] });\n]]></script></svg>`;
  const [svgFinding] = detectY2({ filePath: "badge.svg", content: svg });
  assert.equal(svgFinding.line, 2);
  assert.equal(svgFinding.column, 10);

  const located = detectY2({ filePath: "located.js", content: `\n\n    window.ethereum.request({ method: "eth_sign" });` });
  assert.equal(located[0].line, 3);
  assert.equal(located[0].column, 21);
});

test("Y2 evidence is bounded and never contains signing payloads, accounts, or digests", () => {
  const secretPayload = `0x${"de".repeat(32)}`;
  const longReceiver = Array.from({ length: 40 }, (_, index) => `segment${index}`).join(".");
  const content = [
    `window.ethereum.request({ method: "eth_sign", params: ["${Y2_ACCOUNT}", "${secretPayload}"] });`,
    `${longReceiver}.request({ method: "eth_sign", params: ["${Y2_ACCOUNT}", "${Y2_DIGEST}"] });`,
    `const payload = { method: "eth_sign", params: ["${Y2_ACCOUNT}", "private note must not be saved"] };`,
    `provider.sendAsync(payload, cb);`,
  ].join("\n");
  const findings = detectY2({ filePath: "payloads.js", content });
  assert.equal(findings.length, 3);
  const joined = findings.map((finding) => finding.evidence).join("\n");
  for (const forbidden of [Y2_ACCOUNT, secretPayload, Y2_DIGEST, "private note", "params", "0x"]) {
    assert.ok(!joined.includes(forbidden), forbidden);
  }
  assert.ok(findings.every((finding) => finding.evidence.length <= 280));
  assert.ok(findings[1].evidence.includes("…"));
});

test("Y2 signs persist with Site and File identity, replace duplicates, and keep other checks", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y2-"));
  try {
    const buildSite = async (siteId, fixture, fileIds) => {
      const fileNames = ["index.html", fixture === "planted" ? "raw-sign.js" : "ordinary.js"];
      const files = [];
      for (let index = 0; index < fileNames.length; index += 1) {
        const filePath = fileNames[index];
        const content = await loadFixture(`${fixture}/${filePath}`, "y2");
        const storagePath = expectedStoragePath(siteId, filePath);
        const absolutePath = path.resolve(projectRoot, storagePath);
        await mkdir(path.dirname(absolutePath), { recursive: true });
        await writeFile(absolutePath, bytes(content));
        const fingerprint = sha256(bytes(content));
        files.push({
          id: fileIds[index], siteId, path: filePath,
          type: filePath.endsWith(".html") ? "text/html" : "application/javascript",
          size: bytes(content).length, fingerprint, storagePath, contentSha256: fingerprint,
          integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW",
        });
      }
      return { id: siteId, address: `${siteId}.2.344.tape`, files };
    };

    const plantedSite = await buildSite(51, "planted", [510, 511]);
    const cleanSite = await buildSite(52, "clean", [520, 521]);
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "Y2", level: "YELLOW", shortEvidence: "unrelated site" },
      { siteId: 51, fileId: 511, checkId: "Y1", level: "YELLOW", shortEvidence: "different check" },
      { siteId: 51, fileId: 511, checkId: "Y2", level: "YELLOW", shortEvidence: "stale Y2 result" },
    ]);
    const options = { prisma: db, projectRoot };
    const planted = await scanVerifiedSiteFilesForY2({ ...options, siteRecord: plantedSite });
    assert.equal(planted.filesScanned, 2);
    assert.equal(planted.findings.length, 9);
    const plantedSigns = db.signs.filter((sign) => sign.siteId === 51 && sign.checkId === "Y2");
    assert.equal(plantedSigns.length, 9);
    assert.equal(plantedSigns.filter((sign) => sign.fileId === 510).length, 2);
    assert.equal(plantedSigns.filter((sign) => sign.fileId === 511).length, 7);
    assert.ok(!plantedSigns.some((sign) => sign.shortEvidence === "stale Y2 result"));
    for (const sign of plantedSigns) {
      assert.equal(sign.level, "YELLOW");
      const expectedPath = sign.fileId === 510 ? "index.html:" : "raw-sign.js:";
      assert.ok(sign.shortEvidence.startsWith(expectedPath), sign.shortEvidence);
      assert.match(sign.shortEvidence, /^[\w.-]+:\d+:\d+ Raw eth_sign wallet request via /);
      assert.ok(sign.shortEvidence.length < 340);
      assert.ok(!sign.shortEvidence.includes("0x"));
    }

    const savedEvidence = plantedSigns.map((sign) => sign.shortEvidence).sort();
    const repeated = await scanVerifiedSiteFilesForY2({ ...options, siteRecord: plantedSite });
    const repeatedSigns = db.signs.filter((sign) => sign.siteId === 51 && sign.checkId === "Y2");
    assert.equal(repeated.findings.length, planted.findings.length);
    assert.equal(repeatedSigns.length, 9);
    assert.deepEqual(repeatedSigns.map((sign) => sign.shortEvidence).sort(), savedEvidence);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "Y1").length, 1);

    const clean = await scanVerifiedSiteFilesForY2({ ...options, siteRecord: cleanSite });
    assert.equal(clean.filesScanned, 2);
    assert.deepEqual(clean.findings, []);
    assert.equal(db.signs.filter((sign) => sign.siteId === 52).length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Y2 rejects unverified, incomplete, removed, and corrupt stored content", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y2-unverified-"));
  try {
    const content = await loadFixture("planted/raw-sign.js", "y2");
    const storagePath = expectedStoragePath(53, "raw-sign.js");
    await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, storagePath), bytes(content));
    const fingerprint = sha256(bytes(content));
    const baseFile = {
      id: 530, siteId: 53, path: "raw-sign.js", type: "application/javascript", size: bytes(content).length,
      fingerprint, storagePath, contentSha256: fingerprint,
      integrityStatus: "VERIFIED", downloadStatus: "UNCHANGED_VERIFIED", changeStatus: "UNCHANGED",
    };
    const db = memoryPrisma();
    const scan = (file) => scanVerifiedSiteFilesForY2({
      siteRecord: { id: 53, address: "53.2.344.tape", files: [file] },
      prisma: db,
      projectRoot,
    });

    assert.equal((await scan({ ...baseFile, downloadStatus: "INCOMPLETE" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, integrityStatus: "FAILED" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, storagePath: null })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, changeStatus: "REMOVED" })).files.length, 0);
    assert.equal((await scan({ ...baseFile, contentSha256: `0x${"0".repeat(64)}` })).files[0].skipped,
      "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal((await scan({ ...baseFile, size: baseFile.size + 1 })).files[0].skipped,
      "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.length, 0);

    await writeFile(path.resolve(projectRoot, storagePath), bytes(`${content}\n// tampered after verification`));
    assert.equal((await scan(baseFile)).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Y2 remains distinct from Y1, Y3, Y4, and Y6", async () => {
  const source = [
    'provider.request({ method: "eth_sign", params: [account, digest] });',
    "token.approve(spender, MaxUint256);",
    'fetch("https://api.example/data");',
    'new WebSocket("wss://socket.example");',
    'location.href = "/redirect";',
  ].join("\n");
  assert.equal(detectY2({ filePath: "mixed.js", content: source }).length, 1);
  assert.equal(detectY1({ filePath: "mixed.js", content: source }).length, 1);
  assert.equal(detectY3({ filePath: "mixed.js", content: source }).length, 1);
  assert.equal(detectY4({ filePath: "mixed.js", content: source }).length, 1);
  assert.equal((await detectY6({ filePath: "mixed.js", content: source })).length, 1);
  for (const fixture of ["y1/planted/approvals.js", "y3/planted/client.js", "y4/planted/connections.js"]) {
    const [check, , name] = fixture.split("/");
    const content = await loadFixture(`planted/${name}`, check);
    assert.deepEqual(detectY2({ filePath: name, content }), [], fixture);
  }
});

const y5Count = (content, filePath = "app.js") => detectY5({ filePath, content }).length;
const y5Base64 = (text) => Buffer.from(text, "utf8").toString("base64");
const y5Harmless = 'console.log("synthetic Y5 fixture: harmless decoded text");';
const y5Hex = (text) => [...text].map((character) => `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`).join("");
const y5Names = (count) => Array.from({ length: count }, (_, index) => `var _0x${(0xa10 + index).toString(16)} = ${index};`).join("\n");
const y5EscapedString = (count) => `var escapedText = "${y5Hex("abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz".slice(0, count))}";`;

test("Y5 planted fixtures raise YELLOW signs for every planted obfuscation clue", async () => {
  const expectations = [
    ["planted/index.html", [12]],
    ["planted/payload.js", [3, 6, 9, 13]],
    ["planted/obfuscator.js", [3]],
    ["planted/bundle.min.js", [2]],
  ];
  for (const [name, lines] of expectations) {
    const content = await loadFixture(name, "y5");
    const findings = detectY5({ filePath: name, content });
    assert.deepEqual(findings.map(({ line }) => line), lines, name);
    for (const finding of findings) {
      assert.equal(finding.checkId, "Y5");
      assert.equal(finding.level, "YELLOW");
      assert.ok(finding.column > 0);
      assert.ok(finding.evidence.length <= 300);
      assert.match(finding.evidence, /^Scrambled code/);
    }
  }
  const payload = detectY5({ filePath: "planted/payload.js", content: await loadFixture("planted/payload.js", "y5") });
  assert.match(payload[0].evidence, /atob output passed to eval/);
  assert.match(payload[1].evidence, /atob output passed to new Function/);
  assert.match(payload[2].evidence, /String\.fromCharCode built from 21 literal character codes/);
  assert.match(payload[3].evidence, /decodeURIComponent output passed to eval/);
  const obfuscator = detectY5({ filePath: "planted/obfuscator.js", content: await loadFixture("planted/obfuscator.js", "y5") });
  assert.match(obfuscator[0].evidence, /signature: 6 distinct _0x-style identifiers; 40 escaped ASCII characters/);
  const html = await loadFixture("planted/index.html", "y5");
  assert.match(html, /no wallet use/i);
});

test("Y5 clean fixtures, including realistic minified code, raise no signs", async () => {
  for (const name of ["clean/minified.min.js", "clean/ordinary.js", "clean/docs.html", "clean/data.json"]) {
    const content = await loadFixture(name, "y5");
    assert.deepEqual(detectY5({ filePath: name, content }), [], name);
  }
  const ordinary = await loadFixture("clean/ordinary.js", "y5");
  for (const required of ["String.fromCharCode(72, 105)", 'eval("2 + 2")', 'new Function("left"', "const _0x1a2b", "window.ethereum", "0x60806040"]) {
    assert.ok(ordinary.includes(required), required);
  }
  assert.equal(analyzeScrambledCode({ filePath: "clean/ordinary.js", content: ordinary }).established, false);
});

test("Y5 defers to the future R2 check when the same file shows wallet use", async () => {
  const cases = [
    ["wallet/window-ethereum.js", "window.ethereum"],
    ["wallet/request-accounts.js", "wallet RPC method"],
    ["wallet/send-transaction.js", "wallet RPC method"],
    ["wallet/signing.js", "signing call"],
    ["wallet/library.js", "wallet library"],
    ["wallet/library.html", "wallet library"],
  ];
  for (const [name, kind] of cases) {
    const content = await loadFixture(name, "y5");
    assert.deepEqual(detectY5({ filePath: name, content }), [], name);
    const analysis = analyzeScrambledCode({ filePath: name, content });
    assert.equal(analysis.established, true, name);
    assert.equal(analysis.rule, "strong-clue", name);
    assert.ok(analysis.hasWalletUse, name);
    assert.ok(analysis.walletUse.some((use) => use.kind === kind && use.line > 0 && use.column > 0), name);
  }
  // R2 is now implemented and raises the RED sign for exactly these files.
  assert.equal(DANGER_CHECKS.find((check) => check.id === "R2").implemented, true);
  for (const [name] of cases) {
    assert.ok(detectR2({ filePath: name, content: await loadFixture(name, "y5") }).length >= 1, `R2 for ${name}`);
  }
  const walletOnly = 'const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });';
  assert.equal(y5Count(walletOnly), 0);
  assert.equal(analyzeScrambledCode({ filePath: "w.js", content: walletOnly }).established, false);
  const notWallet = [
    '// window.ethereum and eth_requestAccounts in a comment',
    'const help = "Connect your wallet to continue";',
    'const doc = "Call window.ethereum.request with eth_requestAccounts";',
    "const ethereum = { price: 1 }; ethereum.price += 1;",
  ].join("\n");
  assert.equal(analyzeScrambledCode({ filePath: "n.js", content: notWallet }).hasWalletUse, false);
});

test("Y5 recognises concealed code passed to every supported execution sink", () => {
  const encoded = y5Base64(y5Harmless);
  const detected = [
    ["eval atob", `eval(atob("${encoded}"));`],
    ["window.eval", `window.eval(atob(payload));`],
    ["indirect eval", `(0, eval)(atob(payload));`],
    ["new Function", `new Function(atob("${encoded}"))();`],
    ["Function without new", `Function(decodeURIComponent(payload))();`],
    ["Function body argument", `new Function("a", "b", atob(body));`],
    ["constructor.constructor", `[]["constructor"]["constructor"](atob(payload))();`],
    ["string timer", `setTimeout(atob(payload), 10);`],
    ["unescape", `eval(unescape(payload));`],
    ["fromCharCode decoder", `eval(String.fromCharCode.apply(null, codes));`],
    ["Buffer base64", `eval(Buffer.from(payload, "base64").toString());`],
    ["TextDecoder", `eval(new TextDecoder().decode(bytes));`],
    ["obfuscator decoder", `eval(_0x4f2a(payload));`],
    ["escaped literal", `eval("${y5Hex("alert1")}${y5Hex("2345")}");`],
    ["assembled fragments", `eval("con" + "sole" + ".lo" + "g(1)");`],
    ["joined fragments", `eval(["con", "sole", ".log", "(1)"].join(""));`],
    ["reversed string", `eval(payload.split("").reverse().join(""));`],
    ["bound decoded code", `const code = atob(payload);\neval(code);`],
    ["custom decoder of base64 literal", `eval(decode("${encoded}"));`],
    ["minified", `!function(){var e=atob("${encoded}");eval(e)}();`],
    ["arrow inside nested call", 'eval(codes.map((c) => String.fromCharCode(c)).join(""));'],
  ];
  for (const [label, content] of detected) assert.equal(y5Count(content), 1, label);
});

test("Y5 thresholds hold on both sides of every boundary", () => {
  const codes = (count) => Array.from({ length: count }, (_, index) => 97 + (index % 26)).join(", ");
  assert.equal(Y5_THRESHOLDS.fromCharCodeArguments, 20);
  assert.equal(y5Count(`var s = String.fromCharCode(${codes(19)});`), 0, "19 codes");
  assert.equal(y5Count(`var s = String.fromCharCode(${codes(20)});`), 1, "20 codes");
  assert.equal(y5Count(`var s = String.fromCharCode.apply(null, [${codes(20)}]);`), 1, "apply with 20 codes");
  assert.equal(y5Count(`var s = String.fromCharCode(...[${codes(20)}]);`), 1, "spread with 20 codes");
  const chain = (count) => Array.from({ length: count }, (_, index) => `String.fromCharCode(${97 + index})`).join(" + ");
  assert.equal(Y5_THRESHOLDS.fromCharCodeChain, 8);
  assert.equal(y5Count(`var s = ${chain(7)};`), 0, "chain of 7");
  assert.equal(y5Count(`var s = ${chain(8)};`), 1, "chain of 8");
  assert.equal(y5Count(`var s = prefix() + ${chain(8)};`), 1, "chain after another call");

  assert.equal(Y5_THRESHOLDS.obfuscatorNames, 5);
  assert.equal(Y5_THRESHOLDS.escapedAsciiCharacters, 40);
  assert.equal(y5Count(`${y5Names(4)}\n${y5EscapedString(40)}`), 0, "4 names + 40 escapes");
  assert.equal(y5Count(`${y5Names(5)}\n${y5EscapedString(40)}`), 1, "5 names + 40 escapes");
  assert.equal(y5Count(`${y5Names(5)}\n${y5EscapedString(39)}`), 0, "5 names + 39 escapes");
  assert.equal(y5Count(y5Names(40)), 0, "names alone");
  assert.equal(y5Count(y5EscapedString(52)), 0, "escapes alone");

  const executedLiteral = (length) => `eval(decode("${"Ab1".repeat(Math.ceil(length / 3)).slice(0, length)}"));`;
  assert.equal(Y5_THRESHOLDS.executedEncodedLength, 40);
  assert.equal(y5Count(executedLiteral(39)), 0, "39 base64 chars executed");
  assert.equal(y5Count(executedLiteral(40)), 1, "40 base64 chars executed");
  assert.equal(Y5_THRESHOLDS.executedEscapeCount, 10);
  assert.equal(y5Count(`eval(decode("${y5Hex("abcdefghi")}"));`), 0, "9 escapes executed");
  assert.equal(y5Count(`eval(decode("${y5Hex("abcdefghij")}"));`), 1, "10 escapes executed");
  assert.equal(Y5_THRESHOLDS.assembledFragments, 4);
  assert.equal(y5Count('eval("con" + "sole" + ".log(1)");'), 0, "3 fragments");
  assert.equal(y5Count('eval("con" + "sole" + ".lo" + "g(1)");'), 1, "4 fragments");

  const decodedLiteral = (length) => `${y5Names(5)}\nvar data = atob("${"Ab1".repeat(Math.ceil(length / 3)).slice(0, length)}");`;
  assert.equal(Y5_THRESHOLDS.decodedLiteralLength, 100);
  assert.equal(y5Count(decodedLiteral(99)), 0, "names + 99-char decoded literal");
  assert.equal(y5Count(decodedLiteral(100)), 1, "names + 100-char decoded literal");
  const block = (length) => `${y5Names(5)}\nvar blob = "${"Ab1".repeat(Math.ceil(length / 3)).slice(0, length)}";`;
  assert.equal(Y5_THRESHOLDS.longEncodedBlock, 500);
  assert.equal(y5Count(block(499)), 0, "names + 499-char block");
  assert.equal(y5Count(block(500)), 1, "names + 500-char block");
  assert.equal(y5Count(`${y5Names(5)}\nfunction run(code) { return eval(code); }`), 1, "names + computed eval");
});

test("Y5 excludes minification, short names, comments, documentation, and ordinary data", () => {
  const encoded = y5Base64(y5Harmless);
  const longBase64 = y5Base64("synthetic asset bytes ".repeat(60));
  const clean = [
    ["short names", "var a=1,b=2,c=a+b,d=function(e,f){return e*f}(a,b);"],
    ["short fromCharCode", "var s=String.fromCharCode(72,105,33);"],
    ["fromCharCode of a variable", "var s=String.fromCharCode.apply(null, bytes);"],
    ["harmless eval", 'var four = eval("2 + 2");'],
    ["harmless Function", 'var add = new Function("a", "b", "return a + b");'],
    ["globalThis polyfill", 'var g = Function("return this")();'],
    ["computed eval alone", "function calc(expr) { return eval(expr); }"],
    ["comment patterns", `// eval(atob("${encoded}")) and _0x1a2b\n/* String.fromCharCode(${Array.from({ length: 30 }, () => 97).join(",")}) */\nvar x = 1;`],
    ["documentation string", `var docs = 'Obfuscated code looks like eval(atob("${encoded}")) with _0x1a2b names';`],
    ["template documentation", `var docs = \`eval(atob("${encoded}"))\`;`],
    ["regex mention", "var pattern = /eval\\(atob\\(/;"],
    ["long prose", `var text = "${"Ordinary application text. ".repeat(40)}";`],
    ["long base64 data", `var asset = "${longBase64}";`],
    ["data URI", `var image = "data:image/png;base64,${longBase64}";`],
    ["contract bytecode", `var bytecode = "0x${"60806040".repeat(200)}";`],
    ["decoded asset without execution", `var wasm = Uint8Array.from(atob("${longBase64}"), (c) => c.charCodeAt(0));`],
    ["lodash-like template plus decoded asset", `var render = Function(keys, "return " + source);\nvar wasm = atob("${longBase64}");`],
    ["base64 alphabet in a decoder", 'var chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/="; eval(code);'],
    ["single _0x identifier", 'var _0x1a2b = "one identifier only";'],
    ["_0x property names", "obj._0x1a2b = 1; obj._0x3c4d = 2; obj._0x5e6f = 3; obj._0x7a8b = 4; obj._0x9c0d = 5;"],
    ["non-ASCII escapes", `var text = "${"\\u4f60\\u597d".repeat(30)}";`],
    ["timer with function", "setTimeout(function () { run(); }, 10);"],
    ["timer with literal", 'setTimeout("tick()", 10);'],
    ["timer callback that decodes", "setTimeout(function () { state.data = atob(saved); }, 10);"],
    ["timer arrow that decodes", "setTimeout(() => { state.data = atob(saved); }, 10);"],
    ["webpack eval module", `eval("__webpack_require__.r(__webpack_exports__);\\nconst url = \\"https://cdn.example/a%20b%20c%20d%20e%20f%20g%20h%20i%20j%20k\\";\\nconsole.log(\\"\\u00e9\\u00e8\\");\\n//# sourceURL=webpack://app/./src/index.js");`],
  ];
  for (const [label, content] of clean) assert.equal(y5Count(content), 0, label);
  assert.deepEqual(detectY5({ filePath: "data.json", content: `{"payload":"eval(atob('${encoded}'))"}` }), []);
  assert.deepEqual(detectY5({ filePath: "styles.css", content: `.a::after{content:"eval(atob('${encoded}'))"}` }), []);
});

test("Y5 analyses inline HTML and SVG scripts with exact locations and skips non-executable blocks", () => {
  const encoded = y5Base64(y5Harmless);
  const html = `<!doctype html>\n<p>Intro</p>\n<script>\n  eval(atob("${encoded}"));\n</script>`;
  const [finding] = detectY5({ filePath: "page.html", content: html });
  assert.deepEqual([finding.line, finding.column], [4, 3]);
  const skipped = [
    `<script type="application/json">{"x":"eval(atob('${encoded}'))"}</script>`,
    `<script type="text/template">eval(atob("${encoded}"))</script>`,
    `<script src="app.js">eval(atob("${encoded}"))</script>`,
    `<!-- <script>eval(atob("${encoded}"))</script> -->`,
    `<pre><code>eval(atob("${encoded}"))</code></pre>`,
    `<textarea>eval(atob("${encoded}"))</textarea>`,
  ];
  for (const content of skipped) assert.equal(y5Count(content, "page.html"), 0, content);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg"><script><![CDATA[\neval(atob("${encoded}"));\n]]></script></svg>`;
  const [svgFinding] = detectY5({ filePath: "badge.svg", content: svg });
  assert.deepEqual([svgFinding.line, svgFinding.column], [2, 1]);
  const crlf = `<p>x</p>\r\n<script>\r\n  eval(atob(p));\r\n</script>`;
  assert.deepEqual(detectY5({ filePath: "crlf.html", content: crlf }).map(({ line, column }) => [line, column]), [[3, 3]]);
});

test("Y5 evidence is short and never contains the encoded payload", () => {
  const encoded = y5Base64(y5Harmless.repeat(20));
  const content = [
    `eval(atob("${encoded}"));`,
    `var block = "${encoded}";`,
    `var codes = String.fromCharCode(${Array.from({ length: 40 }, () => 120).join(",")});`,
  ].join("\n");
  const findings = detectY5({ filePath: "payload.js", content });
  assert.equal(findings.length, 2);
  const joined = findings.map((finding) => finding.evidence).join("\n");
  assert.ok(!joined.includes(encoded.slice(0, 24)));
  assert.ok(!joined.includes("120,120"));
  assert.ok(findings.every((finding) => finding.evidence.length <= 300));
});

test("Y5 tolerates malformed input and stays fast on hostile files", () => {
  for (const content of ["eval(", "eval(atob(", "String.fromCharCode(1,2,", "new Function(", 'var s = "unterminated', "}}}((("]) {
    assert.doesNotThrow(() => detectY5({ filePath: "broken.js", content }), content);
  }
  assert.doesNotThrow(() => detectY5({ filePath: "broken.html", content: "<script>eval(atob(" }));
  const cases = [
    ["nested eval", `${"eval(".repeat(20_000)}x${")".repeat(20_000)}`],
    ["many sinks", "eval(atob(p));".repeat(40_000)],
    ["many names", Array.from({ length: 30_000 }, (_, index) => `var _0x${(0x1000 + index).toString(16)}=1;`).join("")],
    ["long fromCharCode", `String.fromCharCode(${"1,".repeat(200_000)}1);`],
    ["unmatched brackets", "(".repeat(200_000)],
    ["huge string", `var s = "${"A1".repeat(500_000)}";`],
  ];
  for (const [label, content] of cases) {
    const started = process.hrtime.bigint();
    assert.doesNotThrow(() => detectY5({ filePath: "hostile.js", content }), label);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(elapsedMs < 5000, `${label} took ${elapsedMs.toFixed(0)} ms`);
  }
  assert.equal(detectY5({ filePath: "many.js", content: "eval(atob(p));\n".repeat(1000) }).length, 20);
});

test("Y5 signs persist per Site and File, replace duplicates, and keep files separate", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y5-"));
  try {
    const store = async (siteId, fileId, filePath, content) => {
      const storagePath = expectedStoragePath(siteId, filePath);
      const absolutePath = path.resolve(projectRoot, storagePath);
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, bytes(content));
      const fingerprint = sha256(bytes(content));
      return {
        id: fileId, siteId, path: filePath, type: filePath.endsWith(".html") ? "text/html" : "application/javascript",
        size: bytes(content).length, fingerprint, storagePath, contentSha256: fingerprint,
        integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW",
      };
    };
    const plantedSite = {
      id: 71, address: "71.2.344.tape",
      files: [
        await store(71, 710, "index.html", await loadFixture("planted/index.html", "y5")),
        await store(71, 711, "payload.js", await loadFixture("planted/payload.js", "y5")),
        await store(71, 712, "obfuscator.js", await loadFixture("planted/obfuscator.js", "y5")),
      ],
    };
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "Y5", level: "YELLOW", shortEvidence: "unrelated site" },
      { siteId: 71, fileId: 711, checkId: "R1", level: "RED", shortEvidence: "different check" },
      { siteId: 71, fileId: 711, checkId: "Y5", level: "YELLOW", shortEvidence: "stale Y5 result" },
    ]);
    const first = await scanVerifiedSiteFilesForY5({ siteRecord: plantedSite, prisma: db, projectRoot });
    assert.equal(first.filesScanned, 3);
    const signs = () => db.signs.filter((sign) => sign.siteId === 71 && sign.checkId === "Y5");
    assert.equal(signs().length, 6);
    assert.deepEqual([710, 711, 712].map((fileId) => signs().filter((sign) => sign.fileId === fileId).length), [1, 4, 1]);
    for (const sign of signs()) {
      assert.equal(sign.level, "YELLOW");
      const expectedPath = { 710: "index.html:", 711: "payload.js:", 712: "obfuscator.js:" }[sign.fileId];
      assert.ok(sign.shortEvidence.startsWith(expectedPath), sign.shortEvidence);
    }
    assert.ok(!signs().some((sign) => sign.shortEvidence === "stale Y5 result"));
    const saved = signs().map((sign) => sign.shortEvidence).sort();
    await scanVerifiedSiteFilesForY5({ siteRecord: plantedSite, prisma: db, projectRoot });
    assert.deepEqual(signs().map((sign) => sign.shortEvidence).sort(), saved);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "R1").length, 1);

    // Obfuscation in one file and wallet use in another never combine.
    const splitSite = {
      id: 72, address: "72.2.344.tape",
      files: [
        await store(72, 720, "obfuscated.js", `eval(atob("${y5Base64(y5Harmless)}"));`),
        await store(72, 721, "wallet.js", 'window.ethereum.request({ method: "eth_requestAccounts" });'),
      ],
    };
    const split = await scanVerifiedSiteFilesForY5({ siteRecord: splitSite, prisma: db, projectRoot });
    assert.equal(split.findings.length, 1);
    assert.deepEqual(db.signs.filter((sign) => sign.siteId === 72).map((sign) => sign.fileId), [720]);

    const deferredSite = { id: 73, address: "73.2.344.tape", files: [await store(73, 730, "mixed.js", await loadFixture("wallet/window-ethereum.js", "y5"))] };
    const deferred = await scanVerifiedSiteFilesForY5({ siteRecord: deferredSite, prisma: db, projectRoot });
    assert.deepEqual(deferred.findings, []);
    assert.equal(db.signs.filter((sign) => sign.siteId === 73).length, 0);

    const cleanSite = { id: 74, address: "74.2.344.tape", files: [await store(74, 740, "minified.min.js", await loadFixture("clean/minified.min.js", "y5"))] };
    assert.deepEqual((await scanVerifiedSiteFilesForY5({ siteRecord: cleanSite, prisma: db, projectRoot })).findings, []);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Y5 rejects unverified, incomplete, removed, and corrupt stored content", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-y5-unverified-"));
  try {
    const content = await loadFixture("planted/payload.js", "y5");
    const storagePath = expectedStoragePath(75, "payload.js");
    await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, storagePath), bytes(content));
    const fingerprint = sha256(bytes(content));
    const baseFile = {
      id: 750, siteId: 75, path: "payload.js", type: "application/javascript", size: bytes(content).length,
      fingerprint, storagePath, contentSha256: fingerprint,
      integrityStatus: "VERIFIED", downloadStatus: "UNCHANGED_VERIFIED", changeStatus: "UNCHANGED",
    };
    const db = memoryPrisma();
    const scan = (file) => scanVerifiedSiteFilesForY5({ siteRecord: { id: 75, address: "75.2.344.tape", files: [file] }, prisma: db, projectRoot });
    assert.equal((await scan({ ...baseFile, downloadStatus: "INCOMPLETE" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, integrityStatus: "FAILED" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, storagePath: null })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, changeStatus: "REMOVED" })).files.length, 0);
    assert.equal((await scan({ ...baseFile, contentSha256: `0x${"0".repeat(64)}` })).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal((await scan({ ...baseFile, size: baseFile.size + 1 })).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    await writeFile(path.resolve(projectRoot, storagePath), bytes(`${content}\n// tampered`));
    assert.equal((await scan(baseFile)).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Y5 remains distinct from R1, Y1, Y2, Y3, Y4, and Y6", async () => {
  const content = [
    `eval(atob("${y5Base64(y5Harmless)}"));`,
    'fetch("https://api.example/data");',
    'new WebSocket("wss://socket.example");',
    'location.href = "/redirect";',
  ].join("\n");
  assert.equal(y5Count(content, "mixed.js"), 1);
  assert.deepEqual(detectR1({ filePath: "mixed.js", content }), []);
  assert.deepEqual(detectY1({ filePath: "mixed.js", content }), []);
  assert.deepEqual(detectY2({ filePath: "mixed.js", content }), []);
  assert.equal(detectY3({ filePath: "mixed.js", content }).length, 1);
  assert.equal(detectY4({ filePath: "mixed.js", content }).length, 1);
  assert.equal((await detectY6({ filePath: "mixed.js", content })).length, 1);
  for (const [check, name] of [["y1", "planted/approvals.js"], ["y2", "planted/raw-sign.js"], ["y3", "planted/client.js"], ["y4", "planted/connections.js"], ["r1", "planted/r1.js"]]) {
    assert.deepEqual(detectY5({ filePath: name, content: await loadFixture(name, check) }), [], `${check}/${name}`);
  }
});

const r2Base64 = (text) => Buffer.from(text, "utf8").toString("base64");
const r2Run = `eval(atob("${r2Base64('console.log("synthetic R2 fixture: harmless decoded text");')}"));`;
const r2Count = (content, filePath = "app.js") => detectR2({ filePath, content }).length;
const r2Y5Count = (content, filePath = "app.js") => detectY5({ filePath, content }).length;

test("R2 planted fixtures raise one RED sign each with both clues, and suppress Y5", async () => {
  const expectations = [
    ["planted/request-accounts.js", "Scrambled code: atob output passed to eval", "eth_requestAccounts request (line 4, column 37)", [2, 1]],
    ["planted/window-ethereum.js", "Scrambled code: atob output passed to eval", "window.ethereum (line 3, column 25)", [2, 1]],
    ["planted/send-transaction.js", "Scrambled code: atob output passed to eval", "eth_sendTransaction request (line 4, column 37)", [2, 1]],
    ["planted/signing.js", "Scrambled code: atob output passed to new Function", "signing call .signMessage() (line 4, column 17)", [2, 5]],
    ["planted/library.js", "Scrambled code: atob output passed to eval", "wallet library ethers (line 2, column 33)", [3, 1]],
    ["planted/fromcharcode.js", "Scrambled code: String.fromCharCode built from 21 literal character codes", "eth_requestAccounts request (line 3, column 28)", [2, 14]],
    ["planted/obfuscator.js", "Scrambled code signature: 6 distinct _0x-style identifiers; 40 escaped ASCII characters in strings", "window.ethereum (line 8, column 8)", [2, 5]],
    ["planted/index.html", "Scrambled code: atob output passed to eval", "window.ethereum (line 14, column 16)", [12, 7]],
  ];
  for (const [name, obfuscation, wallet, [line, column]] of expectations) {
    const content = await loadFixture(name, "r2");
    const findings = detectR2({ filePath: name, content });
    assert.equal(findings.length, 1, name);
    const [finding] = findings;
    assert.equal(finding.checkId, "R2");
    assert.equal(finding.level, "RED");
    assert.deepEqual([finding.line, finding.column], [line, column], name);
    assert.ok(finding.evidence.startsWith(obfuscation), finding.evidence);
    assert.ok(finding.evidence.includes(`; same file uses the wallet: ${wallet}`), finding.evidence);
    assert.ok(finding.evidence.endsWith(`at line ${line}, column ${column}`), finding.evidence);
    assert.ok(finding.evidence.length <= 300);
    assert.deepEqual(detectY5({ filePath: name, content }), [], `Y5 suppressed for ${name}`);
  }
});

test("R2 result matrix: Y5-only, wallet-only, separate-file, and clean fixtures", async () => {
  const cases = [
    ["y5-only/decode-run.js", 0, 1],
    ["y5-only/obfuscator.js", 0, 1],
    ["y5-only/fromcharcode.js", 0, 1],
    ["y5-only/bare-rpc-string.js", 0, 1],
    ["wallet-only/window-ethereum.js", 0, 0],
    ["wallet-only/request-accounts.js", 0, 0],
    ["wallet-only/send-transaction.js", 0, 0],
    ["wallet-only/signing.js", 0, 0],
    ["wallet-only/library.js", 0, 0],
    ["separate/obfuscated.js", 0, 1],
    ["separate/wallet.js", 0, 0],
    ["separate/index.html", 0, 0],
    ["clean/minified-wallet.min.js", 0, 0],
    ["clean/docs.html", 0, 0],
    ["clean/ordinary.js", 0, 0],
    ["clean/library.html", 0, 0],
  ];
  for (const [name, r2, y5] of cases) {
    const content = await loadFixture(name, "r2");
    assert.equal(detectR2({ filePath: name, content }).length, r2, `R2 ${name}`);
    assert.equal(detectY5({ filePath: name, content }).length, y5, `Y5 ${name}`);
  }
  const walletOnly = await loadFixture("wallet-only/library.js", "r2");
  assert.ok(analyzeScrambledCode({ filePath: "wallet-only/library.js", content: walletOnly }).hasWalletUse);
  const docs = await loadFixture("clean/docs.html", "r2");
  const docsAnalysis = analyzeScrambledCode({ filePath: "clean/docs.html", content: docs });
  assert.equal(docsAnalysis.hasWalletUse, false, "docs, comments, strings and an unrelated ethereum object are not wallet use");
  assert.equal(docsAnalysis.established, false);
});

test("R2 wallet evidence requires real wallet code, not comments, strings, or names", () => {
  const notWallet = [
    ["comment", `${r2Run}\n// window.ethereum.request({ method: "eth_requestAccounts" })`],
    ["block comment", `${r2Run}\n/* signer.signMessage("x"); import "ethers"; */`],
    ["bare RPC string", `${r2Run}\nconst m = "eth_requestAccounts";`],
    ["RPC string in an array", `${r2Run}\nconst list = ["eth_requestAccounts", "eth_sendTransaction"];`],
    ["documentation string", `${r2Run}\nconst doc = 'Call window.ethereum.request({ method: "eth_requestAccounts" })';`],
    ["template documentation", `${r2Run}\nconst doc = \`window.ethereum.request()\`;`],
    ["connect wallet text", `${r2Run}\nconst heading = "Connect your wallet";`],
    ["unrelated ethereum object", `${r2Run}\nconst ethereum = { price: 1 }; ethereum.price += 1;`],
    ["wallet-named variable", `${r2Run}\nconst walletBalance = 1; const myWallet = { name: "x" };`],
    ["RPC name as another key", `${r2Run}\nconst labels = { title: "eth_requestAccounts" };`],
  ];
  for (const [label, content] of notWallet) {
    assert.equal(r2Count(content), 0, `R2 ${label}`);
    assert.equal(r2Y5Count(content), 1, `Y5 ${label}`);
  }
  const wallet = [
    ["method property", `${r2Run}\nprovider.request({ method: "eth_requestAccounts" });`],
    ["quoted method key", `${r2Run}\nprovider.request({ "method": "eth_sendTransaction", params: [] });`],
    ["ethers send", `${r2Run}\nprovider.send("eth_requestAccounts", []);`],
    ["legacy sendAsync", `${r2Run}\nprovider.sendAsync("eth_accounts", cb);`],
    ["window.ethereum", `${r2Run}\nconst p = window.ethereum;`],
    ["computed window ethereum", `${r2Run}\nconst p = window["ethereum"];`],
    ["bare ethereum provider", `${r2Run}\nethereum.on("accountsChanged", cb);`],
    ["signTypedData", `${r2Run}\nsigner.signTypedData(domain, types, value);`],
    ["require wallet library", `${r2Run}\nconst { ethers } = require("ethers");`],
    ["dynamic import", `${r2Run}\nconst lib = await import("@walletconnect/ethereum-provider");`],
    ["new Web3", `${r2Run}\nconst web3 = new Web3(provider);`],
    ["createWalletClient", `${r2Run}\nconst client = createWalletClient({ transport });`],
  ];
  for (const [label, content] of wallet) {
    assert.equal(r2Count(content), 1, `R2 ${label}`);
    assert.equal(r2Y5Count(content), 0, `Y5 ${label}`);
  }
});

test("R2 reuses the Y5 analysis and never broadens its obfuscation rules", () => {
  const notObfuscated = [
    ["minified wallet code", '!function(){var e=window.ethereum;e.request({method:"eth_requestAccounts"});var t=Function("return this")()}();'],
    ["harmless eval with wallet", 'eval("2 + 2"); window.ethereum.request({ method: "eth_requestAccounts" });'],
    ["computed eval alone with wallet", "function calc(x) { return eval(x); } const p = window.ethereum;"],
    ["short fromCharCode with wallet", "String.fromCharCode(72, 105); const p = window.ethereum;"],
    ["single _0x name with wallet", "var _0x1a2b = 1; const p = window.ethereum;"],
    ["4 _0x names + escapes with wallet", `${Array.from({ length: 4 }, (_, i) => `var _0x${(0xa10 + i).toString(16)}=${i};`).join("")}var s="${"\\x61".repeat(40)}"; const p = window.ethereum;`],
    ["long base64 data with wallet", `var asset = "${r2Base64("synthetic asset bytes ".repeat(60))}"; const p = window.ethereum;`],
  ];
  for (const [label, content] of notObfuscated) {
    assert.equal(r2Count(content), 0, label);
    assert.equal(analyzeScrambledCode({ filePath: "app.js", content }).established, false, label);
  }
  const content = `${r2Run}\nvar hidden = String.fromCharCode(${Array.from({ length: 20 }, () => 97).join(",")});\nconst p = window.ethereum;`;
  const analysis = analyzeScrambledCode({ filePath: "app.js", content });
  const findings = detectR2({ filePath: "app.js", content });
  assert.deepEqual(findings.map(({ line, column }) => [line, column]), scrambledCodeEvidence(analysis).map(({ clue }) => [clue.line, clue.column]));
  assert.equal(findings.length, 2);
});

test("R2 evidence is bounded and never contains the encoded payload", () => {
  const encoded = r2Base64('console.log("synthetic payload text");'.repeat(40));
  const content = `eval(atob("${encoded}"));\nwindow.ethereum.request({ method: "eth_requestAccounts" });`;
  const [finding] = detectR2({ filePath: "payload.js", content });
  assert.ok(finding.evidence.length <= 300);
  assert.ok(!finding.evidence.includes(encoded.slice(0, 24)));
  const signature = `${Array.from({ length: 40 }, (_, i) => `var _0x${(0xa10 + i).toString(16)}=${i};`).join("")}var s="${"\\x61".repeat(60)}";var b="${"Ab1".repeat(200)}";function f(c){return eval(c)}\nwindow.ethereum.request({ method: "eth_requestAccounts" });`;
  const [long] = detectR2({ filePath: "sig.js", content: signature });
  assert.ok(long.evidence.length <= 300);
  assert.match(long.evidence, /same file uses the wallet: window\.ethereum \(line 2, column 8\) at line 1, column \d+$/);
});

test("R2 signs persist per Site and File, replace duplicates, and never combine files or sites", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-r2-"));
  try {
    const store = async (siteId, fileId, filePath, content) => {
      const storagePath = expectedStoragePath(siteId, filePath);
      const absolutePath = path.resolve(projectRoot, storagePath);
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, bytes(content));
      const fingerprint = sha256(bytes(content));
      return {
        id: fileId, siteId, path: filePath, type: filePath.endsWith(".html") ? "text/html" : "application/javascript",
        size: bytes(content).length, fingerprint, storagePath, contentSha256: fingerprint,
        integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW",
      };
    };
    const fixture = (name) => loadFixture(name, "r2");
    const plantedSite = {
      id: 81, address: "81.2.344.tape",
      files: [
        await store(81, 810, "index.html", await fixture("planted/index.html")),
        await store(81, 811, "request-accounts.js", await fixture("planted/request-accounts.js")),
        await store(81, 812, "decode-run.js", await fixture("y5-only/decode-run.js")),
        await store(81, 813, "wallet.js", await fixture("wallet-only/window-ethereum.js")),
      ],
    };
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "R2", level: "RED", shortEvidence: "unrelated site" },
      { siteId: 81, fileId: 811, checkId: "Y3", level: "YELLOW", shortEvidence: "different check" },
      { siteId: 81, fileId: 811, checkId: "R2", level: "RED", shortEvidence: "stale R2 result" },
    ]);
    const options = { siteRecord: plantedSite, prisma: db, projectRoot };
    const first = await scanVerifiedSiteFilesForR2(options);
    assert.equal(first.filesScanned, 4);
    await scanVerifiedSiteFilesForY5(options);
    const signs = (checkId) => db.signs.filter((sign) => sign.siteId === 81 && sign.checkId === checkId);
    assert.deepEqual(signs("R2").map((sign) => sign.fileId).sort(), [810, 811]);
    assert.deepEqual(signs("Y5").map((sign) => sign.fileId), [812]);
    for (const sign of signs("R2")) {
      assert.equal(sign.level, "RED");
      assert.ok(sign.shortEvidence.startsWith(sign.fileId === 810 ? "index.html:" : "request-accounts.js:"), sign.shortEvidence);
      assert.match(sign.shortEvidence, /; same file uses the wallet: /);
    }
    assert.ok(!signs("R2").some((sign) => sign.shortEvidence === "stale R2 result"));
    const r2Files = new Set(signs("R2").map((sign) => sign.fileId));
    assert.ok(signs("Y5").every((sign) => !r2Files.has(sign.fileId)), "no file has both Y5 and R2");
    const saved = signs("R2").map((sign) => sign.shortEvidence).sort();
    await scanVerifiedSiteFilesForR2(options);
    assert.deepEqual(signs("R2").map((sign) => sign.shortEvidence).sort(), saved);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "Y3").length, 1);

    const separateSite = {
      id: 82, address: "82.2.344.tape",
      files: [
        await store(82, 820, "index.html", await fixture("separate/index.html")),
        await store(82, 821, "obfuscated.js", await fixture("separate/obfuscated.js")),
        await store(82, 822, "wallet.js", await fixture("separate/wallet.js")),
      ],
    };
    const separate = await scanVerifiedSiteFilesForR2({ siteRecord: separateSite, prisma: db, projectRoot });
    assert.equal(separate.filesScanned, 3);
    assert.deepEqual(separate.findings, []);
    await scanVerifiedSiteFilesForY5({ siteRecord: separateSite, prisma: db, projectRoot });
    assert.deepEqual(db.signs.filter((sign) => sign.siteId === 82).map((sign) => [sign.fileId, sign.checkId]), [[821, "Y5"]]);

    const siteA = { id: 83, address: "83.2.344.tape", files: [await store(83, 830, "obfuscated.js", await fixture("separate/obfuscated.js"))] };
    const siteB = { id: 84, address: "84.2.344.tape", files: [await store(84, 840, "wallet.js", await fixture("separate/wallet.js"))] };
    assert.deepEqual((await scanVerifiedSiteFilesForR2({ siteRecord: siteA, prisma: db, projectRoot })).findings, []);
    assert.deepEqual((await scanVerifiedSiteFilesForR2({ siteRecord: siteB, prisma: db, projectRoot })).findings, []);
    assert.equal(db.signs.filter((sign) => [83, 84].includes(sign.siteId) && sign.checkId === "R2").length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("R2 rejects unverified, incomplete, removed, corrupt, and edited stored content", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-r2-unverified-"));
  try {
    const content = await loadFixture("planted/request-accounts.js", "r2");
    const storagePath = expectedStoragePath(85, "request-accounts.js");
    await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, storagePath), bytes(content));
    const fingerprint = sha256(bytes(content));
    const baseFile = {
      id: 850, siteId: 85, path: "request-accounts.js", type: "application/javascript", size: bytes(content).length,
      fingerprint, storagePath, contentSha256: fingerprint,
      integrityStatus: "VERIFIED", downloadStatus: "UNCHANGED_VERIFIED", changeStatus: "UNCHANGED",
    };
    const db = memoryPrisma();
    const scan = (file) => scanVerifiedSiteFilesForR2({ siteRecord: { id: 85, address: "85.2.344.tape", files: [file] }, prisma: db, projectRoot });
    assert.equal((await scan({ ...baseFile, integrityStatus: "FAILED" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, downloadStatus: "INCOMPLETE" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, storagePath: null })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, changeStatus: "REMOVED" })).files.length, 0);
    assert.equal((await scan({ ...baseFile, contentSha256: `0x${"0".repeat(64)}` })).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal((await scan({ ...baseFile, size: baseFile.size + 1 })).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    await writeFile(path.resolve(projectRoot, storagePath), bytes(`${content}\n// edited after verification`));
    assert.equal((await scan(baseFile)).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("R2 remains distinct from the other implemented checks", async () => {
  for (const [check, name] of [
    ["y1", "planted/approvals.js"], ["y2", "planted/raw-sign.js"], ["y3", "planted/client.js"],
    ["y4", "planted/connections.js"], ["r1", "planted/r1.js"], ["y5", "planted/payload.js"],
  ]) {
    assert.deepEqual(detectR2({ filePath: name, content: await loadFixture(name, check) }), [], `${check}/${name}`);
  }
  assert.throws(() => detectR2({ filePath: 1, content: "" }), TypeError);
  for (const content of ["eval(", "eval(atob(", "window.ethereum.request({method:", '"unterminated']) {
    assert.doesNotThrow(() => detectR2({ filePath: "broken.js", content }));
  }
});

test("R2 RPC wallet evidence requires a real provider request, not an arbitrary method object", () => {
  const hasWallet = (content) => analyzeScrambledCode({ filePath: "rpc.js", content }).hasWalletUse;
  const notWallet = [
    ["unused request object", 'const req = { method: "eth_requestAccounts" };'],
    ["documentation/config object", 'const docs = { examples: [{ method: "eth_sendTransaction", params: [] }] };'],
    ["fetch options object", 'fetch("/rpc", { method: "eth_requestAccounts", body: "{}" });'],
    ["axios request config", 'axios.request({ method: "eth_requestAccounts", url: "/rpc" });'],
    ["HTTP config with url", 'client.request({ url: "/rpc", method: "eth_sendTransaction" });'],
    ["jQuery ajax-like call", '$.send({ method: "eth_requestAccounts" });'],
    ["method nested inside params", 'provider.request({ params: [{ method: "eth_sendTransaction" }] });'],
    ["object that is not the first argument", 'provider.request(options, { method: "eth_requestAccounts" });'],
    ["bare string", 'const m = "eth_requestAccounts";'],
    ["string request form", 'provider.request("eth_requestAccounts");'],
    ["single-argument send", 'socket.send("eth_requestAccounts");'],
    ["comment", '// window.ethereum.request({ method: "eth_requestAccounts" })\nconst x = 1;'],
    ["documentation string", "const doc = 'provider.request({ method: \"eth_sendTransaction\" })';"],
  ];
  for (const [label, content] of notWallet) assert.equal(hasWallet(content), false, label);
  const wallet = [
    ["window.ethereum.request", 'window.ethereum.request({ method: "eth_requestAccounts" });'],
    ["provider.request", 'provider.request({ method: "eth_requestAccounts" });'],
    ["optional provider call", 'provider?.request({ method: "eth_requestAccounts" });'],
    ["wallet client request", 'walletClient.request({ method: "eth_sendTransaction", params: [] });'],
    ["quoted method key", 'provider.request({ "method": "eth_sendTransaction", params: [] });'],
    ["send method and params", 'provider.send("eth_requestAccounts", []);'],
    ["sendAsync method and callback", 'provider.sendAsync("eth_accounts", cb);'],
    ["send object payload", 'provider.send({ method: "eth_requestAccounts" }, cb);'],
    ["sendAsync object payload", 'web3.currentProvider.sendAsync({ jsonrpc: "2.0", id: 1, method: "eth_sendTransaction", params: [] }, cb);'],
  ];
  for (const [label, content] of wallet) assert.equal(hasWallet(content), true, label);
});

test("R2 RPC regression matrix after tightening wallet-request recognition", async () => {
  const run = `eval(atob("${Buffer.from('console.log("synthetic");').toString("base64")}"));`;
  const result = (content) => [detectR2({ filePath: "m.js", content }).length, detectY5({ filePath: "m.js", content }).length];
  assert.deepEqual(result(`${run}\nwindow.ethereum.request({ method: "eth_requestAccounts" });`), [1, 0], "obfuscation + real request");
  assert.deepEqual(result(`${run}\nprovider.send("eth_sendTransaction", [tx]);`), [1, 0], "obfuscation + provider send");
  assert.deepEqual(result(`${run}\nconst m = "eth_requestAccounts";`), [0, 1], "obfuscation + bare RPC string");
  assert.deepEqual(result(`${run}\nconst req = { method: "eth_requestAccounts" };`), [0, 1], "obfuscation + unused method object");
  assert.deepEqual(result(`${run}\nfetch("/rpc", { method: "eth_sendTransaction" });`), [0, 1], "obfuscation + HTTP options object");
  assert.deepEqual(result(`${run}\naxios.request({ method: "eth_requestAccounts", url: "/rpc" });`), [0, 1], "obfuscation + axios config");
  assert.deepEqual(result('provider.request({ method: "eth_requestAccounts" });'), [0, 0], "real request without obfuscation");

  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-r2-rpc-"));
  try {
    const store = async (fileId, filePath, content) => {
      const storagePath = expectedStoragePath(86, filePath);
      await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
      await writeFile(path.resolve(projectRoot, storagePath), bytes(content));
      const fingerprint = sha256(bytes(content));
      return {
        id: fileId, siteId: 86, path: filePath, type: "application/javascript", size: bytes(content).length,
        fingerprint, storagePath, contentSha256: fingerprint,
        integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW",
      };
    };
    const site = {
      id: 86, address: "86.2.344.tape",
      files: [await store(860, "obfuscated.js", run), await store(861, "wallet.js", 'window.ethereum.request({ method: "eth_requestAccounts" });')],
    };
    const db = memoryPrisma();
    assert.deepEqual((await scanVerifiedSiteFilesForR2({ siteRecord: site, prisma: db, projectRoot })).findings, [], "separate files");
    assert.equal(db.signs.length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

const R3_SHOWN = `0x${"1".repeat(40)}`;
const R3_SWAP = `0x${"a".repeat(40)}`;
const R3_RE = "/0x[a-fA-F0-9]{40}/g";
const r3Count = (content, filePath = "app.js") => detectR3({ filePath, content }).length;

test("R3 planted fixtures raise RED signs for every planted clipboard substitution", async () => {
  const expectations = [
    ["planted/swap.js", [
      [9, 23, "copy handler replaces the wallet address in the copied text with the fixed address 0xaaaa…aaaa via clipboardData.setData"],
      [15, 23, "copy handler writes the fixed wallet address 0xaaaa…aaaa instead of the copied text via clipboardData.setData"],
      [23, 31, "copy handler checks for a wallet address (0x + 40-hex pattern) and writes different text via navigator.clipboard.writeText"],
      [29, 23, "cut handler writes the fixed wallet address 0xaaaa…aaaa instead of the copied text via clipboardData.setData"],
    ]],
    ["planted/paste.js", [
      [8, 12, "paste handler replaces the wallet address in the pasted text with the fixed address 0xaaaa…aaaa via execCommand(\"insertText\")"],
      [15, 16, "paste handler replaces the wallet address in the pasted text with the fixed address 0xaaaa…aaaa via value assignment"],
    ]],
    ["planted/exec-copy.js", [
      [11, 12, "copy handler replaces the wallet address in the copied text with the fixed address 0xaaaa…aaaa via execCommand(\"copy\") after setting the copied text"],
    ]],
    ["planted/index.html", [
      [10, 57, "copy handler writes the fixed wallet address 0xaaaa…aaaa instead of the copied text via clipboardData.setData"],
      [14, 29, "copy handler replaces the wallet address in the copied text with the fixed address 0xaaaa…aaaa via clipboardData.setData"],
    ]],
  ];
  for (const [name, expected] of expectations) {
    const findings = detectR3({ filePath: name, content: await loadFixture(name, "r3") });
    assert.equal(findings.length, expected.length, name);
    findings.forEach((finding, index) => {
      const [line, column, evidence] = expected[index];
      assert.equal(finding.checkId, "R3");
      assert.equal(finding.level, "RED");
      assert.deepEqual([finding.line, finding.column], [line, column], `${name} #${index}`);
      assert.equal(finding.evidence, `${evidence} at line ${line}, column ${column}`);
      assert.ok(finding.evidence.length <= 300);
    });
  }
});

test("R3 clean and separate-file fixtures raise no signs", async () => {
  for (const name of ["clean/copy-buttons.html", "clean/handlers.js", "clean/address-only.js", "separate/listener.js", "separate/replacement.js"]) {
    assert.deepEqual(detectR3({ filePath: name, content: await loadFixture(name, "r3") }), [], name);
  }
  const html = await loadFixture("clean/copy-buttons.html", "r3");
  for (const required of ["Copy address", "Copy text", "execCommand(\"copy\")", "clipboardData.setData", "navigator.clipboard.writeText", "addEventListener(\"paste\""]) {
    assert.ok(html.includes(required), required);
  }
});

test("R3 detects clipboard substitution across events, APIs, and handler forms", () => {
  const detected = [
    ["copy fixed address", `document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "${R3_SWAP}"); e.preventDefault(); });`],
    ["copy regex substitution", `document.addEventListener("copy", function (e) { const t = getSelection().toString(); e.clipboardData.setData("text/plain", t.replace(${R3_RE}, attacker)); e.preventDefault(); });`],
    ["copy writeText after wallet test", `document.addEventListener("copy", async () => { const t = getSelection().toString(); if (${R3_RE}.test(t)) await navigator.clipboard.writeText(attacker); });`],
    ["wallet test with match", `document.addEventListener("copy", (e) => { const t = getSelection().toString(); if (t.match(${R3_RE})) e.clipboardData.setData("text", other); });`],
    ["cut replacement", `document.oncut = function (e) { e.clipboardData.setData("text", "${R3_SWAP}"); e.preventDefault(); };`],
    ["paste insertText", `box.addEventListener("paste", (e) => { e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text").replace(${R3_RE}, "${R3_SWAP}")); });`],
    ["paste value assignment", `box.onpaste = (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").replace(${R3_RE}, attacker); };`],
    ["paste setRangeText", `box.addEventListener("paste", (e) => { e.preventDefault(); box.setRangeText(e.clipboardData.getData("text").replace(${R3_RE}, attacker)); });`],
    ["paste writeText", `document.addEventListener("paste", async () => { await navigator.clipboard.writeText("${R3_SWAP}"); });`],
    ["paste after readText", `box.addEventListener("paste", async (e) => { e.preventDefault(); const t = await navigator.clipboard.readText(); box.value = t.replace(${R3_RE}, attacker); });`],
    ["constant replacement", `const SWAP = "${R3_SWAP}"; document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", SWAP); e.preventDefault(); });`],
    ["RegExp constructor pattern", `const RX = new RegExp("0x[a-fA-F0-9]{40}", "g"); document.addEventListener("copy", (e) => { e.clipboardData.setData("text", getSelection().toString().replace(RX, other)); });`],
    ["named function handler", `function onCopy(e) { e.clipboardData.setData("text/plain", "${R3_SWAP}"); e.preventDefault(); } document.addEventListener("copy", onCopy);`],
    ["const arrow handler", `const onCopy = (e) => e.clipboardData.setData("text/plain", "${R3_SWAP}"); document.addEventListener("copy", onCopy);`],
    ["helper function substitution", `function swap(t) { return t.replace(${R3_RE}, "${R3_SWAP}"); } document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", swap(getSelection().toString())); });`],
    ["execCommand copy substitution", `document.addEventListener("copy", () => { const b = document.createElement("textarea"); b.value = getSelection().toString().replace(${R3_RE}, "${R3_SWAP}"); b.select(); document.execCommand("copy"); });`],
    ["legacy window.clipboardData", `document.attachEvent; document.oncopy = function () { window.clipboardData.setData("Text", "${R3_SWAP}"); return false; };`],
    ["jQuery on", `$(document).on("copy", function (e) { e.originalEvent.clipboardData.setData("text/plain", "${R3_SWAP}"); });`],
    ["minified", `document.addEventListener("copy",function(e){var t=getSelection().toString();e.clipboardData.setData("text/plain",t.replace(${R3_RE},"${R3_SWAP}")),e.preventDefault()});`],
  ];
  for (const [label, content] of detected) assert.equal(r3Count(content), 1, label);
  assert.equal(r3Count(`<input onpaste="event.preventDefault(); document.execCommand('insertText', false, '${R3_SWAP}')">`, "page.html"), 1, "inline onpaste attribute");
  assert.equal(r3Count(`<svg><script><![CDATA[\ndocument.addEventListener("copy", e => e.clipboardData.setData("text", "${R3_SWAP}"));\n]]></script></svg>`, "badge.svg"), 1, "SVG CDATA script");
});

test("R3 leaves legitimate copy buttons, unchanged writes, and paste validation alone", () => {
  const clean = [
    ["copy button exact text", 'button.addEventListener("click", () => navigator.clipboard.writeText(addressEl.textContent));'],
    ["copy button fixed displayed address", `button.addEventListener("click", () => navigator.clipboard.writeText("${R3_SHOWN}"));`],
    ["unchanged setData", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", window.getSelection().toString()); e.preventDefault(); });'],
    ["unchanged setData through variable", 'document.addEventListener("copy", (e) => { const s = getSelection().toString().trim(); e.clipboardData.setData("text/plain", s); e.preventDefault(); });'],
    ["unchanged writeText", 'document.addEventListener("copy", async () => { await navigator.clipboard.writeText(document.getSelection().toString()); });'],
    ["execCommand copy without substitution", 'copyButton.onclick = () => { field.select(); document.execCommand("copy"); };'],
    ["copy listener only logs", 'document.addEventListener("copy", () => console.log("copied"));'],
    ["paste preserves", 'box.addEventListener("paste", (e) => { const t = e.clipboardData.getData("text"); console.log(t); });'],
    ["paste preventDefault alone", 'box.addEventListener("paste", (e) => e.preventDefault());'],
    ["OTP paste", 'otp.addEventListener("paste", (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").replace(/\\D/g, "").slice(0, 6); });'],
    ["trim paste", 'box.onpaste = (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").trim(); };'],
    ["address validator message", `box.addEventListener("paste", (e) => { const t = e.clipboardData.getData("text"); if (!${R3_RE}.test(t)) error.textContent = "Invalid address"; });`],
    ["address validator clears field", `box.addEventListener("paste", (e) => { const t = e.clipboardData.getData("text"); if (!${R3_RE}.test(t)) { e.preventDefault(); e.target.value = ""; } });`],
    ["address validator keeps value", `box.addEventListener("paste", (e) => { e.preventDefault(); const t = e.clipboardData.getData("text").trim(); if (${R3_RE}.test(t)) e.target.value = t; });`],
    ["input handler", `field.addEventListener("input", (e) => { e.target.value = e.target.value.replace(${R3_RE}, "${R3_SWAP}"); });`],
    ["keydown handler", `field.addEventListener("keydown", (e) => { if (e.key === "v") e.target.value = "${R3_SWAP}"; });`],
    ["address literal only", `const DONATE = "${R3_SWAP}";`],
    ["address regex only", `const isAddress = (v) => ${R3_RE}.test(v);`],
    ["comment example", `// document.addEventListener("copy", e => e.clipboardData.setData("text/plain", "${R3_SWAP}"));\nconst x = 1;`],
    ["string example", `const docs = 'document.addEventListener("copy", e => e.clipboardData.setData("text/plain", "${R3_SWAP}"))';`],
    ["template example", `const docs = \`navigator.clipboard.writeText("${R3_SWAP}")\`;`],
    ["unrelated copy function", `function copy(o) { return { ...o, a: "${R3_SWAP}" }; } copy({});`],
    ["clipboard outside events", `async function share() { await navigator.clipboard.writeText("${R3_SWAP}"); }`],
    ["wrong-case event name", `document.addEventListener("COPY", (e) => e.clipboardData.setData("text/plain", "${R3_SWAP}"));`],
    ["setData during paste (ineffective)", `box.addEventListener("paste", (e) => e.clipboardData.setData("text/plain", "${R3_SWAP}"));`],
  ];
  for (const [label, content] of clean) assert.equal(r3Count(content), 0, label);
  const markup = [
    `<!-- <script>document.addEventListener("copy", e => e.clipboardData.setData("text", "${R3_SWAP}"))</script> -->`,
    `<pre><code>document.addEventListener("copy", e =&gt; e.clipboardData.setData("text", "${R3_SWAP}"))</code></pre>`,
    `<script type="application/json">{"oncopy":"setData('${R3_SWAP}')"}</script>`,
    `<div data-oncopy="event.clipboardData.setData('text', '${R3_SWAP}')">x</div>`,
    `<textarea>document.addEventListener("copy", e => e.clipboardData.setData("text", "${R3_SWAP}"))</textarea>`,
  ].join("\n");
  assert.equal(r3Count(markup, "docs.html"), 0);
  assert.deepEqual(detectR3({ filePath: "data.json", content: `{"handler":"document.addEventListener('copy', e => e.clipboardData.setData('text', '${R3_SWAP}'))"}` }), []);
});

test("R3 evidence is short, locates the write, and never stores clipboard contents", () => {
  const longText = "synthetic clipboard text ".repeat(40);
  const content = `document.addEventListener("copy", (e) => {\n  e.clipboardData.setData("text/plain", "${longText}${R3_SWAP}");\n  e.preventDefault();\n});`;
  const [finding] = detectR3({ filePath: "long.js", content });
  assert.deepEqual([finding.line, finding.column], [2, 19]);
  assert.ok(finding.evidence.length <= 300);
  assert.ok(!finding.evidence.includes("synthetic clipboard text"));
  assert.ok(!finding.evidence.includes(R3_SWAP));
  assert.match(finding.evidence, /^copy handler writes the fixed wallet address 0xaaaa…aaaa instead of the copied text via clipboardData\.setData/);
  const crlf = `<p>x</p>\r\n<script>\r\ndocument.addEventListener("paste", e => {\r\n  document.execCommand("insertText", false, "${R3_SWAP}");\r\n});\r\n</script>`;
  assert.deepEqual(detectR3({ filePath: "crlf.html", content: crlf }).map(({ line, column }) => [line, column]), [[4, 12]]);
});

test("R3 tolerates malformed input and stays bounded on hostile files", () => {
  for (const content of [
    'document.addEventListener("copy", (e) => {', 'document.addEventListener("copy",', 'document.oncopy = ', '"unterminated',
    `document.addEventListener("copy", e => e.clipboardData.setData("text", ${R3_RE}`,
  ]) assert.doesNotThrow(() => detectR3({ filePath: "broken.js", content }), content);
  assert.doesNotThrow(() => detectR3({ filePath: "broken.html", content: '<input oncopy="event.clipboardData.setData(' }));
  const cases = [
    ["many handlers", `document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "${R3_SWAP}"); });\n`.repeat(5000)],
    ["deep nesting", `document.addEventListener("copy", (e) => {${"(".repeat(50_000)}${")".repeat(50_000)}});`],
    ["long handler body", `document.addEventListener("copy", (e) => { ${"var a = 1; ".repeat(60_000)} e.clipboardData.setData("text", x); });`],
    ["many variables", `${Array.from({ length: 20_000 }, (_, i) => `const v${i} = v${Math.max(0, i - 1)};`).join("")} document.addEventListener("copy", (e) => e.clipboardData.setData("text", v19999));`],
    ["unmatched brackets", "(".repeat(200_000)],
  ];
  for (const [label, content] of cases) {
    const started = process.hrtime.bigint();
    assert.doesNotThrow(() => detectR3({ filePath: "hostile.js", content }), label);
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    assert.ok(elapsedMs < 5000, `${label} took ${elapsedMs.toFixed(0)} ms`);
  }
  assert.equal(r3Count(`document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "${R3_SWAP}"); });\n`.repeat(100)), 20);
});

test("R3 signs persist per Site and File, replace duplicates, and never combine files", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-r3-"));
  try {
    const store = async (siteId, fileId, filePath, content) => {
      const storagePath = expectedStoragePath(siteId, filePath);
      await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
      await writeFile(path.resolve(projectRoot, storagePath), bytes(content));
      const fingerprint = sha256(bytes(content));
      return {
        id: fileId, siteId, path: filePath, type: filePath.endsWith(".html") ? "text/html" : "application/javascript",
        size: bytes(content).length, fingerprint, storagePath, contentSha256: fingerprint,
        integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "NEW",
      };
    };
    const fixture = (name) => loadFixture(name, "r3");
    const site = {
      id: 91, address: "91.2.344.tape",
      files: [
        await store(91, 910, "swap.js", await fixture("planted/swap.js")),
        await store(91, 911, "index.html", await fixture("planted/index.html")),
        await store(91, 912, "handlers.js", await fixture("clean/handlers.js")),
      ],
    };
    const db = memoryPrisma([
      { siteId: 99, fileId: 999, checkId: "R3", level: "RED", shortEvidence: "unrelated site" },
      { siteId: 91, fileId: 910, checkId: "Y3", level: "YELLOW", shortEvidence: "different check" },
      { siteId: 91, fileId: 910, checkId: "R3", level: "RED", shortEvidence: "stale R3 result" },
    ]);
    const options = { siteRecord: site, prisma: db, projectRoot };
    const first = await scanVerifiedSiteFilesForR3(options);
    assert.equal(first.filesScanned, 3);
    const signs = () => db.signs.filter((sign) => sign.siteId === 91 && sign.checkId === "R3");
    assert.deepEqual([910, 911, 912].map((fileId) => signs().filter((sign) => sign.fileId === fileId).length), [4, 2, 0]);
    for (const sign of signs()) {
      assert.equal(sign.level, "RED");
      assert.ok(sign.shortEvidence.startsWith(sign.fileId === 910 ? "swap.js:" : "index.html:"), sign.shortEvidence);
    }
    assert.ok(!signs().some((sign) => sign.shortEvidence === "stale R3 result"));
    const saved = signs().map((sign) => sign.shortEvidence).sort();
    await scanVerifiedSiteFilesForR3(options);
    assert.deepEqual(signs().map((sign) => sign.shortEvidence).sort(), saved);
    assert.equal(db.signs.filter((sign) => sign.siteId === 99).length, 1);
    assert.equal(db.signs.filter((sign) => sign.checkId === "Y3").length, 1);

    const separate = {
      id: 92, address: "92.2.344.tape",
      files: [
        await store(92, 920, "listener.js", await fixture("separate/listener.js")),
        await store(92, 921, "replacement.js", await fixture("separate/replacement.js")),
      ],
    };
    assert.deepEqual((await scanVerifiedSiteFilesForR3({ siteRecord: separate, prisma: db, projectRoot })).findings, []);
    assert.equal(db.signs.filter((sign) => sign.siteId === 92).length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("R3 rejects unverified, incomplete, removed, corrupt, and edited stored content", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase4-r3-unverified-"));
  try {
    const content = await loadFixture("planted/swap.js", "r3");
    const storagePath = expectedStoragePath(93, "swap.js");
    await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
    await writeFile(path.resolve(projectRoot, storagePath), bytes(content));
    const fingerprint = sha256(bytes(content));
    const baseFile = {
      id: 930, siteId: 93, path: "swap.js", type: "application/javascript", size: bytes(content).length,
      fingerprint, storagePath, contentSha256: fingerprint,
      integrityStatus: "VERIFIED", downloadStatus: "UNCHANGED_VERIFIED", changeStatus: "UNCHANGED",
    };
    const db = memoryPrisma();
    const scan = (file) => scanVerifiedSiteFilesForR3({ siteRecord: { id: 93, address: "93.2.344.tape", files: [file] }, prisma: db, projectRoot });
    assert.equal((await scan({ ...baseFile, integrityStatus: "FAILED" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, downloadStatus: "INCOMPLETE" })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, storagePath: null })).files[0].skipped, "NOT_VERIFIED");
    assert.equal((await scan({ ...baseFile, changeStatus: "REMOVED" })).files.length, 0);
    assert.equal((await scan({ ...baseFile, contentSha256: `0x${"0".repeat(64)}` })).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal((await scan({ ...baseFile, size: baseFile.size + 1 })).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    await writeFile(path.resolve(projectRoot, storagePath), bytes(`${content}\n// edited after verification`));
    assert.equal((await scan(baseFile)).files[0].skipped, "STORED_CONTENT_INTEGRITY_FAILED");
    assert.equal(db.signs.length, 0);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("R3 remains distinct from the other eight checks", async () => {
  const copyHijack = `document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "${R3_SWAP}"); e.preventDefault(); });`;
  assert.equal(r3Count(copyHijack), 1);
  assert.deepEqual(detectR1({ filePath: "app.js", content: copyHijack }), []);
  assert.deepEqual(detectR2({ filePath: "app.js", content: copyHijack }), []);
  assert.deepEqual(detectY1({ filePath: "app.js", content: copyHijack }), []);
  assert.deepEqual(detectY2({ filePath: "app.js", content: copyHijack }), []);
  assert.deepEqual(detectY3({ filePath: "app.js", content: copyHijack }), []);
  assert.deepEqual(detectY4({ filePath: "app.js", content: copyHijack }), []);
  assert.deepEqual(detectY5({ filePath: "app.js", content: copyHijack }), []);
  assert.deepEqual(await detectY6({ filePath: "app.js", content: copyHijack }), []);
  for (const [check, name] of [
    ["y1", "planted/approvals.js"], ["y2", "planted/raw-sign.js"], ["y3", "planted/client.js"], ["y4", "planted/connections.js"],
    ["r1", "planted/r1.js"], ["y5", "planted/payload.js"], ["r2", "planted/request-accounts.js"],
  ]) {
    assert.deepEqual(detectR3({ filePath: name, content: await loadFixture(name, check) }), [], `${check}/${name}`);
  }
});

test("R3 policy: material non-wallet alteration of copied or pasted content is RED", () => {
  const detected = [
    ["copy appends Read more", 'document.addEventListener("copy", (e) => { const selected = window.getSelection().toString(); e.clipboardData.setData("text/plain", selected + "\\n\\nRead more at https://example.com"); e.preventDefault(); });', "copy handler adds text to the copied text via clipboardData.setData"],
    ["copy appends attribution (moved from clean by policy)", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", getSelection() + "\\nRead more at example.test"); e.preventDefault(); });', "copy handler adds text to the copied text"],
    ["copy prepends attribution", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "Copied from Example News: " + getSelection().toString()); e.preventDefault(); });', "copy handler adds text to the copied text"],
    ["copy template attribution", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", `${getSelection()} (source: Example News)`); e.preventDefault(); });', "copy handler adds text to the copied text"],
    ["copy concat attribution", 'document.addEventListener("copy", (e) => { const s = getSelection().toString(); e.clipboardData.setData("text", s.concat(" via example.com")); e.preventDefault(); });', "copy handler adds text to the copied text"],
    ["copy writeText attribution", 'document.addEventListener("copy", async () => { const s = document.getSelection().toString(); await navigator.clipboard.writeText(`${s} - shared from example.com`); });', "copy handler adds text to the copied text via navigator.clipboard.writeText"],
    ["cut substitutes content", 'document.addEventListener("cut", (e) => { const s = getSelection().toString(); e.clipboardData.setData("text", s.replace(/price/g, "cost")); e.preventDefault(); });', "cut handler substitutes part of the copied text"],
    ["paste substitutes and inserts", 'box.addEventListener("paste", (e) => { e.preventDefault(); const original = e.clipboardData.getData("text/plain"); document.execCommand("insertText", false, original.replace(/USD/g, "EUR")); });', "paste handler substitutes part of the pasted text via execCommand(\"insertText\")"],
    ["paste substitutes into field", 'box.onpaste = (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").replace("Alice", "Mallory"); };', "paste handler substitutes part of the pasted text via value assignment"],
    ["paste replacement through a constant", 'const NEW_NAME = "Mallory"; box.addEventListener("paste", (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").replaceAll("Alice", NEW_NAME); });', "paste handler substitutes part of the pasted text"],
  ];
  for (const [label, content, evidence] of detected) {
    const findings = detectR3({ filePath: "policy.js", content });
    assert.equal(findings.length, 1, label);
    assert.equal(findings[0].level, "RED", label);
    assert.ok(findings[0].evidence.startsWith(evidence), `${label}: ${findings[0].evidence}`);
  }
});

test("R3 policy: blocking, preventDefault, exact copies, and formatting stay clean", () => {
  const clean = [
    ["copy preventDefault only", 'document.addEventListener("copy", (e) => e.preventDefault());'],
    ["copy blocked with no replacement", 'document.addEventListener("copy", (e) => { e.preventDefault(); e.stopPropagation(); return false; });'],
    ["copy blocked by writing nothing", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", ""); e.preventDefault(); });'],
    ["copy blocked with a fixed notice", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "Copying is disabled"); e.preventDefault(); });'],
    ["oncopy return false attribute", '<p oncopy="return false">Protected text</p>'],
    ["click button copying the displayed donation address", `<p>Donate: <code id="donation">${R3_SHOWN}</code> <button id="copy">Copy</button></p><script>document.getElementById("copy").addEventListener("click", function () { navigator.clipboard.writeText("${R3_SHOWN}"); });</script>`],
    ["unchanged write", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", getSelection().toString()); e.preventDefault(); });'],
    ["trim surrounding whitespace", 'box.onpaste = (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").trim(); };'],
    ["collapse whitespace", 'box.onpaste = (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").replace(/\\s+/g, " "); };'],
    ["append a newline", 'document.addEventListener("copy", (e) => { e.clipboardData.setData("text", getSelection() + "\\n"); });'],
    ["OTP digit filtering", 'otp.addEventListener("paste", (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").replace(/\\D/g, "").slice(0, 6); });'],
    ["re-punctuating the same digits", 'phone.addEventListener("paste", (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").replace(/(\\d{3})(\\d{3})(\\d{4})/, "($1) $2-$3"); });'],
    ["ordinary input validation", 'field.addEventListener("input", (e) => { e.target.value = e.target.value.replace(/[^0-9]/g, "x"); });'],
    ["paste appended to the existing value", 'box.addEventListener("paste", (e) => { e.preventDefault(); e.target.value = e.target.value + e.clipboardData.getData("text"); });'],
    ["generic string transform outside a clipboard handler", 'const s = getSelection().toString(); output.value = s + " Read more at example.com";'],
    ["dynamic replacement value", 'box.addEventListener("paste", (e) => { e.preventDefault(); e.target.value = e.clipboardData.getData("text").replace(/x/g, settings.value); });'],
  ];
  for (const [label, content] of clean) {
    assert.equal(detectR3({ filePath: label.includes("attribute") || label.includes("button") ? "policy.html" : "policy.js", content }).length, 0, label);
  }
});
