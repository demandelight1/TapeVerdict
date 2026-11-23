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

test("registers every Phase 4 check with Y1, Y2, Y3, Y4, and Y6 implemented and exact reasons", () => {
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
  assert.deepEqual(DANGER_CHECKS.filter((check) => check.implemented).map((check) => check.id), ["Y1", "Y2", "Y3", "Y4", "Y6"]);
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y2").level, "YELLOW");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y2").reasonEn, "This site can ask your wallet to sign data you cannot read.");
  assert.equal(DANGER_CHECKS.find((check) => check.id === "Y2").reasonZh, "此网站会请求钱包签署无法读懂的原始数据。");
  for (const id of ["R1", "R2", "R3", "Y5"]) assert.equal(DANGER_CHECKS.find((check) => check.id === id).implemented, false, id);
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
