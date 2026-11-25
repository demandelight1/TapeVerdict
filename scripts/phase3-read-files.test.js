import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyFile,
  compareFingerprint,
  decodeUtf8,
  expectedStoragePath,
  extractEmbeddedDeweb,
  extractHtmlTitle,
  FILE_DOWNLOAD_STATUS,
  getRemovedFiles,
  normalizeFingerprint,
  parseDewebJson,
  resolveStoredFilePath,
  sha256,
  verifyReadResult,
} from "../lib/phase3-files.js";
import { processSiteFiles, processSites } from "../lib/phase3-reader.js";

const bytes = (text) => new TextEncoder().encode(text);
const fingerprint = (text) => sha256(bytes(text));

function makeSite({ active = true, status = active ? "ok" : "unpaid", files = [], fallback = "index.html" } = {}) {
  const data = new Map(files.map(([filePath, content, contentType = "text/html"]) => [
    filePath,
    { bytes: bytes(content), contentType, sha: fingerprint(content) },
  ]));
  const calls = { get: 0, info: 0, infoPaths: [], getPaths: [] };
  const handle = {
    manifest: { paths: [...data.keys()], truncated: false, fallback },
    async info(filePath) {
      calls.info += 1;
      calls.infoPaths.push(filePath);
      const file = data.get(filePath);
      if (!file) throw new Error("not found");
      return { size: file.bytes.length, contentType: file.contentType, sha: file.sha, chunkCount: 1 };
    },
    async get(filePath) {
      calls.get += 1;
      calls.getPaths.push(filePath);
      const file = data.get(filePath);
      if (!file) return null;
      return {
        path: filePath,
        bytes: file.bytes,
        size: file.bytes.length,
        contentType: file.contentType,
        declaredSha: file.sha,
        sha256: file.sha,
        verified: true,
        status: "ok",
      };
    },
  };
  return {
    calls,
    kernel: {
      async resolve(address) {
        return {
          status,
          chainId: 196,
          container: "0x0000000000000000000000000000000000000001",
          paid: active,
          name: address,
        };
      },
      async openSite() {
        return handle;
      },
    },
  };
}

function memoryPrisma(initialFiles = []) {
  const files = initialFiles.map((file) => ({ ...file }));
  const siteUpdates = [];
  return {
    files,
    siteUpdates,
    file: {
      async findMany({ where }) {
        return files.filter((file) => file.siteId === where.siteId).map((file) => ({ ...file }));
      },
      async upsert({ where, create, update }) {
        const key = where.siteId_path;
        const found = files.find((file) => file.siteId === key.siteId && file.path === key.path);
        if (found) Object.assign(found, update);
        else files.push({ id: files.length + 1, ...create });
        return found || files.at(-1);
      },
      async updateMany({ where, data }) {
        const selected = files.filter((file) =>
          file.siteId === where.siteId && where.path.in.includes(file.path));
        for (const file of selected) Object.assign(file, data);
        return { count: selected.length };
      },
    },
    site: {
      async update({ where, data }) {
        siteUpdates.push({ id: where.id, data });
      },
    },
  };
}

const testSiteRecord = {
  id: 7,
  address: "1.2.344.tape",
  chain: 196,
  containerAddress: "0x0000000000000000000000000000000000000001",
  active: true,
  name: null,
};

test("classifies supported text, SVG, binary, and ambiguous types conservatively", () => {
  for (const [filePath, mime] of [
    ["index.html", "text/html"],
    ["app.js", "application/javascript"],
    ["site.css", "text/css"],
    ["deweb.json", "application/json"],
    ["vector.svg", "image/svg+xml"],
  ]) {
    assert.equal(classifyFile(filePath, mime).kind, "text");
  }
  for (const [filePath, mime] of [
    ["image.png", "image/png"],
    ["photo.jpeg", "image/jpeg"],
    ["site.woff2", "font/woff2"],
    ["clip.mp4", "video/mp4"],
    ["sound.mp3", "audio/mpeg"],
  ]) {
    assert.equal(classifyFile(filePath, mime).kind, "binary");
  }
  assert.equal(classifyFile("unknown.bin", "application/x-unrecognized").kind, "unknown");
  assert.equal(classifyFile("circuit.tpk", "application/octet-stream").kind, "binary");
  assert.equal(classifyFile("app.js", "application/octet-stream").kind, "text");
  assert.equal(classifyFile("site.webmanifest", "application/manifest+json").kind, "text");
  assert.equal(classifyFile("bundle.js.gz", "application/gzip").kind, "binary");
  assert.equal(classifyFile("app.js", "image/png").reason, "CONFLICTING_FILE_TYPE");
  assert.equal(classifyFile("app.js", "application/gzip").reason, "CONFLICTING_FILE_TYPE");
  assert.equal(classifyFile("app.txt", "application/javascript").kind, "unknown");
});

test("normalizes fingerprint and accepts only complete TapeKit ok reads with matching local SHA-256", () => {
  const content = bytes("verified");
  const sha = sha256(content);
  const metadata = { fingerprint: sha, size: content.length };
  const valid = {
    status: "ok",
    verified: true,
    bytes: content,
    size: content.length,
    declaredSha: sha,
    sha256: sha,
  };
  assert.equal(normalizeFingerprint(`0x${"0".repeat(64)}`), null);
  assert.deepEqual(verifyReadResult(valid, metadata), {
    ok: true,
    bytes: content,
    contentSha256: sha,
  });
  assert.equal(verifyReadResult({ ...valid, status: "no-hash" }, metadata).ok, false);
  assert.equal(verifyReadResult(valid, { ...metadata, fingerprint: null }).status, "no-hash");
  assert.equal(verifyReadResult({ ...valid, status: "incomplete" }, metadata).ok, false);
  assert.equal(verifyReadResult({ ...valid, bytes: bytes("wrong") }, metadata).status, "integrity-failed");
  assert.equal(verifyReadResult({ ...valid, status: "error" }, metadata).ok, false);
  assert.throws(() => normalizeFingerprint("NO_HASH"));
});

test("parses and bounds DeWEB JSON, embedded metadata, and homepage titles", () => {
  assert.deepEqual(parseDewebJson('{"name":"Name","description":"About","category":"tool"}'), {
    name: "Name",
    description: "About",
    category: "tool",
  });
  assert.equal(parseDewebJson("{not json"), null);
  assert.deepEqual(parseDewebJson('{"description":"Only description"}'), { description: "Only description" });
  assert.equal(parseDewebJson('{"name":""}'), null);
  assert.deepEqual(
    extractEmbeddedDeweb('<script type="application/deweb+json">{"name":"Embedded"}</script>'),
    { name: "Embedded" },
  );
  assert.equal(extractEmbeddedDeweb("<script>alert(1)</script>"), null);
  assert.equal(extractHtmlTitle("<title>Example &amp; Site</title>"), "Example & Site");
  assert.equal(extractHtmlTitle("<h1>No title</h1>"), null);
  assert.equal(extractHtmlTitle("<title>&#999999999;</title>"), null);
});

test("tracks new, changed, unchanged, and removed files without deleting history", () => {
  assert.equal(compareFingerprint(null, "0xabc", false), "NEW");
  assert.equal(compareFingerprint("0xabc", "0xabc", true), "UNCHANGED");
  assert.equal(compareFingerprint("0xabc", "0xdef", true), "CHANGED");
  assert.deepEqual(
    getRemovedFiles(["index.html"], [
      { path: "index.html" },
      { path: "old.js" },
      { path: "/index.html" },
      { path: "removed-before.js", changeStatus: "REMOVED" },
    ]),
    ["old.js", "/index.html"],
  );
});

test("uses a site ID and path hash for safe storage paths", () => {
  const relative = expectedStoragePath(7, "../../evil.js");
  assert.match(relative, /^\.tapeverdict-data[\\/]site-files[\\/]7[\\/][a-f0-9]{64}\.bin$/);
  assert.equal(resolveStoredFilePath("C:\\project", 7, "../../evil.js", relative).startsWith("C:\\project"), true);
  assert.equal(resolveStoredFilePath("C:\\project", 7, "../../evil.js", "..\\outside"), null);
  assert.throws(() => expectedStoragePath(0, "x"));
});

test("downloads a verified text file once and detects an unchanged second run", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-"));
  try {
    const fake = makeSite({ files: [["index.html", "<title>Phase Three</title>"]] });
    const db = memoryPrisma();
    let time = new Date("2026-11-18T00:00:00.000Z");
    const run = () => processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 2 * 1024 * 1024,
      now: () => new Date(time),
    });

    const first = await run();
    assert.equal(first.stats.textFilesDownloaded, 1);
    assert.equal(db.files.length, 1);
    assert.equal(db.files[0].downloadStatus, FILE_DOWNLOAD_STATUS.DOWNLOADED_VERIFIED);
    assert.equal(db.files[0].changeStatus, "NEW");
    assert.equal(db.siteUpdates[0].data.name, "Phase Three");
    const contentPath = path.resolve(projectRoot, db.files[0].storagePath);
    assert.equal((await readFile(contentPath, "utf8")), "<title>Phase Three</title>");

    time = new Date("2026-11-18T00:01:00.000Z");
    const second = await run();
    assert.equal(second.stats.textFilesDownloaded, 0);
    assert.equal(second.stats.textFilesUnchanged, 1);
    assert.equal(db.files.length, 1);
    assert.equal(db.files[0].downloadStatus, FILE_DOWNLOAD_STATUS.UNCHANGED_VERIFIED);
    assert.equal(db.files[0].changeStatus, "UNCHANGED");
    assert.equal(db.files[0].lastSeen.toISOString(), time.toISOString());
    assert.equal(Object.hasOwn(db.siteUpdates[1].data, "lastChanged"), false);
    assert.equal(fake.calls.get, 1);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("normalizes duplicate manifest aliases and retains retired alias rows", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-alias-"));
  try {
    const fake = makeSite({ files: [["index.html", "<title>Canonical</title>"]] });
    const originalOpenSite = fake.kernel.openSite;
    fake.kernel.openSite = async () => ({
      ...await originalOpenSite(),
      manifest: { paths: ["/index.html", "index.html"], truncated: false, fallback: "index.html" },
    });
    const db = memoryPrisma([{
      id: 1,
      siteId: testSiteRecord.id,
      path: "/index.html",
      fingerprint: fingerprint("legacy"),
      changeStatus: "UNCHANGED",
    }]);
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.stats.filesDiscovered, 1);
    assert.equal(result.stats.manifestAliases, 1);
    assert.equal(result.stats.filesRemoved, 1);
    assert.equal(db.files.length, 2);
    assert.equal(db.files.find((file) => file.path === "/index.html").changeStatus, "REMOVED");
    assert.equal(db.files.find((file) => file.path === "index.html").downloadStatus, FILE_DOWNLOAD_STATUS.DOWNLOADED_VERIFIED);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("redownloads an unchanged file when its stored copy is missing", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-missing-"));
  try {
    const fake = makeSite({ files: [["index.html", "<title>Stored</title>"]] });
    const db = memoryPrisma();
    const options = {
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    };
    await processSiteFiles(options);
    const storedPath = path.resolve(projectRoot, db.files[0].storagePath);
    await rm(storedPath);
    const second = await processSiteFiles(options);
    assert.equal(second.stats.textFilesDownloaded, 1);
    assert.equal(fake.calls.get, 2);
    assert.equal(db.files.length, 1);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("downloads changed content, updates its fingerprint, and records the site change", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-changed-"));
  try {
    const first = makeSite({ files: [["index.html", "<title>Before</title>"]] });
    const db = memoryPrisma();
    const common = {
      siteRecord: testSiteRecord,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    };
    await processSiteFiles({ ...common, kernel: first.kernel });
    const oldFingerprint = db.files[0].fingerprint;

    const second = makeSite({ files: [["index.html", "<title>After</title>"]] });
    const changed = await processSiteFiles({ ...common, kernel: second.kernel });
    assert.equal(changed.changed, true);
    assert.equal(changed.stats.filesChanged, 1);
    assert.equal(changed.stats.textFilesDownloaded, 1);
    assert.equal(db.files[0].changeStatus, "CHANGED");
    assert.notEqual(db.files[0].fingerprint, oldFingerprint);
    assert.equal(db.siteUpdates[1].data.lastChanged instanceof Date, true);
    assert.equal(
      await readFile(path.resolve(projectRoot, db.files[0].storagePath), "utf8"),
      "<title>After</title>",
    );
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("reads DeWEB JSON metadata and fills missing fields from the homepage title", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-deweb-"));
  try {
    const fake = makeSite({
      files: [
        ["deweb.json", '{"description":"A description","category":"tool"}', "application/json"],
        ["index.html", "<title>Fallback name</title>"],
      ],
    });
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.deepEqual(result.metadata, {
      description: "A description",
      category: "tool",
      name: "Fallback name",
    });
    assert.deepEqual(
      {
        name: db.siteUpdates[0].data.name,
        description: db.siteUpdates[0].data.description,
        category: db.siteUpdates[0].data.category,
      },
      { name: "Fallback name", description: "A description", category: "tool" },
    );
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("uses the manifest fallback HTML title when index.html is absent", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-fallback-title-"));
  try {
    const fake = makeSite({
      files: [["pages/home.htm", "<title>Fallback homepage</title>"]],
    });
    const originalOpenSite = fake.kernel.openSite;
    fake.kernel.openSite = async () => ({
      ...await originalOpenSite(),
      manifest: {
        paths: ["pages/home.htm"],
        truncated: false,
        fallback: "pages/home.htm",
      },
    });
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.metadata.name, "Fallback homepage");
    assert.equal(db.siteUpdates[0].data.name, "Fallback homepage");
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("uses a verified v1/index.html title when no declared fallback or metadata name exists", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-v1-fallback-"));
  try {
    const title = "SafeRouter Receipt Desk";
    const content = "<html><head><title>  SafeRouter Receipt Desk  </title></head></html>";
    const fake = makeSite({
      files: [["v1/index.html", content]],
      fallback: "",
    });
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: { ...testSiteRecord, address: "2.2.409.tape" },
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.deepEqual(fake.calls.infoPaths, ["v1/index.html"]);
    assert.deepEqual(fake.calls.getPaths, ["v1/index.html"]);
    assert.equal(result.metadata.name, title);
    assert.equal(db.siteUpdates[0].data.name, title);
    assert.equal(db.files[0].downloadStatus, FILE_DOWNLOAD_STATUS.DOWNLOADED_VERIFIED);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("prefers a usable site metadata name over the verified homepage title", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-metadata-name-"));
  try {
    const fake = makeSite({
      files: [
        ["deweb.json", '{"name":"Metadata name","description":"Description","category":"tool"}', "application/json"],
        ["v1/index.html", "<title>Homepage title</title>"],
      ],
      fallback: "",
    });
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.metadata.name, "Metadata name");
    assert.equal(db.siteUpdates[0].data.name, "Metadata name");
    assert.equal(db.siteUpdates[0].data.description, "Description");
    assert.equal(db.siteUpdates[0].data.category, "tool");
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("does not replace an existing non-empty site name with the homepage title", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-existing-name-"));
  try {
    const fake = makeSite({
      files: [["v1/index.html", "<title>Fallback title</title>"]],
      fallback: "",
    });
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: { ...testSiteRecord, name: "Existing name" },
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.metadata, null);
    assert.equal(Object.hasOwn(db.siteUpdates[0].data, "name"), false);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("does not persist an empty homepage title as a site name", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-empty-title-"));
  try {
    const fake = makeSite({
      files: [["v1/index.html", "<title> \n\t </title>"]],
      fallback: "",
    });
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.metadata, null);
    assert.equal(Object.hasOwn(db.siteUpdates[0].data, "name"), false);
    assert.match(result.stats.warnings[0].reason, /No usable name/);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("does not use an unverified homepage to supply a site name", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-unverified-title-"));
  try {
    const fake = makeSite({
      files: [["v1/index.html", "<title>Unverified title</title>"]],
      fallback: "",
    });
    const originalOpenSite = fake.kernel.openSite;
    fake.kernel.openSite = async (...args) => {
      const handle = await originalOpenSite(...args);
      handle.get = async () => ({
        status: "no-hash",
        verified: false,
        bytes: bytes("<title>Unverified title</title>"),
      });
      return handle;
    };
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.metadata, null);
    assert.equal(Object.hasOwn(db.siteUpdates[0].data, "name"), false);
    assert.equal(db.files[0].downloadStatus, FILE_DOWNLOAD_STATUS.MISSING_FINGERPRINT);
    assert.equal(db.files[0].storagePath, null);
    assert.equal(result.grey, true);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("records an oversized text file without downloading and marks the site GREY", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-size-"));
  try {
    const fake = makeSite({ files: [["index.html", "<title>Large</title>"]] });
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 2,
    });
    assert.equal(fake.calls.get, 0);
    assert.equal(db.files[0].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_TOO_LARGE);
    assert.equal(db.files[0].size, "<title>Large</title>".length);
    assert.equal(result.grey, true);
    assert.equal(result.stats.oversizedFilesSkipped, 1);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("isolates file errors while continuing to retrieve the remaining files", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-file-failure-"));
  try {
    const fake = makeSite({
      files: [
        ["broken.js", "throw Error()", "application/javascript"],
        ["index.html", "<title>Works</title>"],
      ],
    });
    const originalGet = fake.kernel.openSite;
    fake.kernel.openSite = async (...args) => {
      const handle = await originalGet(...args);
      const originalFileGet = handle.get;
      handle.get = async (filePath) => {
        if (filePath === "broken.js") throw new Error("simulated RPC failure");
        return originalFileGet(filePath);
      };
      return handle;
    };
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.grey, true);
    assert.equal(result.stats.failedFileRetrievals, 1);
    assert.equal(db.files.find((file) => file.path === "index.html").downloadStatus, FILE_DOWNLOAD_STATUS.DOWNLOADED_VERIFIED);
    assert.equal(db.files.find((file) => file.path === "broken.js").downloadStatus, FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("retries transient TapeKit metadata and content errors with bounded backoff", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-retry-"));
  try {
    const fake = makeSite({ files: [["index.html", "<title>Retry</title>"]] });
    const originalOpenSite = fake.kernel.openSite;
    let openAttempts = 0;
    let getAttempts = 0;
    fake.kernel.openSite = async (...args) => {
      openAttempts += 1;
      if (openAttempts === 1) throw new Error("temporary quorum failure");
      const handle = await originalOpenSite(...args);
      const originalInfo = handle.info;
      let infoAttempts = 0;
      handle.info = async (filePath) => {
        infoAttempts += 1;
        if (infoAttempts === 1) throw new Error("temporary metadata failure");
        return originalInfo(filePath);
      };
      const originalGet = handle.get;
      handle.get = async (filePath) => {
        getAttempts += 1;
        if (getAttempts === 1) throw new Error("temporary content failure");
        if (getAttempts === 2) {
          const incomplete = await originalGet(filePath);
          return { ...incomplete, status: "incomplete", verified: false };
        }
        return originalGet(filePath);
      };
      return handle;
    };
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: testSiteRecord,
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.grey, false);
    assert.equal(result.stats.textFilesDownloaded, 1);
    assert.equal(openAttempts, 2);
    assert.equal(getAttempts, 3);
    assert.equal(db.files[0].downloadStatus, FILE_DOWNLOAD_STATUS.DOWNLOADED_VERIFIED);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("records inactive-site metadata, reports GREY, and does not read file contents", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-inactive-"));
  try {
    const fake = makeSite({ active: false, status: "unpaid", files: [["index.html", "<title>Inactive</title>"]] });
    const db = memoryPrisma();
    const result = await processSiteFiles({
      siteRecord: { ...testSiteRecord, active: false },
      kernel: fake.kernel,
      prisma: db,
      projectRoot,
      maxTextFileBytes: 1024,
    });
    assert.equal(result.active, false);
    assert.equal(result.grey, true);
    assert.equal(fake.calls.info, 1);
    assert.equal(fake.calls.get, 0);
    assert.equal(db.files[0].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_INACTIVE);
    assert.equal(db.siteUpdates[0].data.active, false);
    assert.equal(Object.hasOwn(db.siteUpdates[0].data, "colour"), false, "Phase 4, not Phase 3, sets the colour");
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("continues processing sites after a broken site", async () => {
  const sites = [{ id: 1, address: "broken" }, { id: 2, address: "working" }];
  const results = await processSites({
    sites,
    concurrency: 1,
    async processSite(site) {
      if (site.id === 1) throw new Error("site unavailable");
      return { siteId: site.id, address: site.address, active: true, changed: false, grey: false, stats: { errors: [], warnings: [] } };
    },
  });
  assert.equal(results.length, 2);
  assert.equal(results[0].grey, true);
  assert.match(results[0].stats.errors[0].reason, /site unavailable/);
  assert.equal(results[1].grey, false);
});

test("rejects malformed UTF-8 from otherwise fingerprint-verified text", () => {
  assert.deepEqual(decodeUtf8(bytes("valid")), { ok: true, text: "valid" });
  assert.equal(decodeUtf8(new Uint8Array([0xc3, 0x28])).ok, false);
});

// ---------------------------------------------------------------- Phase 5: ownership and inventory outcome

function assertNoRatingWrites(db, label) {
  for (const update of db.siteUpdates) {
    assert.equal(Object.hasOwn(update.data, "colour"), false, `${label}: Phase 3 never writes Site.colour`);
    assert.equal(Object.hasOwn(update.data, "lastChecked"), false, `${label}: Phase 3 never writes Site.lastChecked`);
  }
}

test("Phase 3 never writes Site.colour or Site.lastChecked, in any outcome", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-owner-"));
  try {
    const outcomes = [
      ["verified", makeSite({ files: [["index.html", "<title>Ok</title>"]] }), {}],
      ["inactive", makeSite({ active: false, status: "unpaid", files: [["index.html", "<title>x</title>"]] }), {}],
      ["unsupported", makeSite({ files: [["notes.txt", "hello", "text/plain"]] }), {}],
      ["empty", makeSite({ files: [] }), {}],
    ];
    for (const [label, fake] of outcomes) {
      const db = memoryPrisma();
      await processSiteFiles({ siteRecord: testSiteRecord, kernel: fake.kernel, prisma: db, projectRoot, maxTextFileBytes: 1024 });
      assert.ok(db.siteUpdates.length >= 1, label);
      assertNoRatingWrites(db, label);
    }
    // Resolution failure: only activity could ever be written, and here it is unknown.
    const failing = { async resolve() { throw new Error("provider down"); } };
    const db = memoryPrisma();
    const result = await processSiteFiles({ siteRecord: testSiteRecord, kernel: failing, prisma: db, projectRoot, maxTextFileBytes: 1024 });
    assert.equal(result.grey, true);
    assert.equal(db.siteUpdates.length, 0, "nothing is written when activity is unknown");
    // Identity known (unpaid) but the manifest cannot be opened.
    const noManifest = makeSite({ active: false, status: "unpaid" });
    noManifest.kernel.openSite = async () => { throw new Error("open failed"); };
    const db2 = memoryPrisma();
    await processSiteFiles({ siteRecord: testSiteRecord, kernel: noManifest.kernel, prisma: db2, projectRoot, maxTextFileBytes: 1024 });
    assert.deepEqual(db2.siteUpdates.map((update) => update.data), [{ active: false }]);
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Phase 3 returns an explicit inventory outcome separate from content verification", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-phase3-inventory-"));
  const run = (fake, db = memoryPrisma(), extra = {}) => processSiteFiles({ siteRecord: testSiteRecord, kernel: fake.kernel, prisma: db, projectRoot, maxTextFileBytes: 1024, ...extra });
  try {
    const complete = await run(makeSite({ files: [["index.html", "<title>Ok</title>"]] }));
    assert.deepEqual(complete.inventory, { enumeration: "COMPLETE", reconciliation: "COMPLETE", reason: null });

    const empty = await run(makeSite({ files: [] }));
    assert.equal(empty.inventory.enumeration, "EMPTY");
    assert.equal(empty.inventory.reconciliation, "COMPLETE");

    const truncatedSite = makeSite({ files: [["index.html", "x"]] });
    const handle = await truncatedSite.kernel.openSite();
    handle.manifest.truncated = true;
    const truncated = await run(truncatedSite);
    assert.equal(truncated.inventory.enumeration, "PARTIAL");

    const invalidSite = makeSite({ files: [["index.html", "x"]] });
    (await invalidSite.kernel.openSite()).manifest.paths.push("../escape.js");
    assert.equal((await run(invalidSite)).inventory.enumeration, "PARTIAL");

    const unresolved = await run({ kernel: { async resolve() { throw new Error("rpc refused"); } } });
    assert.deepEqual(unresolved.inventory, { enumeration: "FAILED", reconciliation: "NOT_RUN", reason: "The site could not be resolved or its manifest could not be read" });

    const unreadable = memoryPrisma();
    unreadable.file.findMany = async () => { throw new Error("db down"); };
    const recordsUnreadable = await run(makeSite({ files: [["index.html", "x"]] }), unreadable);
    assert.equal(recordsUnreadable.inventory.enumeration, "COMPLETE");
    assert.equal(recordsUnreadable.inventory.reconciliation, "FAILED");

    const unwritable = memoryPrisma();
    unwritable.file.upsert = async () => { throw new Error("write refused"); };
    assert.equal((await run(makeSite({ files: [["index.html", "x"]] }), unwritable)).inventory.reconciliation, "FAILED");

    const removedFails = memoryPrisma([{ id: 1, siteId: 7, path: "old.js", fingerprint: "a".repeat(64), changeStatus: "UNCHANGED" }]);
    removedFails.file.updateMany = async () => { throw new Error("update refused"); };
    assert.equal((await run(makeSite({ files: [["index.html", "x"]] }), removedFails)).inventory.reconciliation, "FAILED");

    const siteUpdateFails = memoryPrisma();
    siteUpdateFails.site.update = async () => { throw new Error("site update refused"); };
    assert.equal((await run(makeSite({ files: [["index.html", "x"]] }), siteUpdateFails)).inventory.reconciliation, "FAILED");

    // A fingerprint mismatch is a content failure on a fully enumerated inventory.
    const mismatch = makeSite({ files: [["index.html", "<title>real</title>"]] });
    const original = (await mismatch.kernel.openSite()).info;
    (await mismatch.kernel.openSite()).info = async (filePath) => ({ ...(await original(filePath)), sha: `0x${"b".repeat(64)}` });
    const db = memoryPrisma();
    const mismatched = await run(mismatch, db);
    assert.deepEqual(mismatched.inventory, { enumeration: "COMPLETE", reconciliation: "COMPLETE", reason: null });
    assert.equal(mismatched.grey, true);
    assert.equal(db.files[0].downloadStatus, FILE_DOWNLOAD_STATUS.INTEGRITY_FAILED);
    assert.equal(db.files[0].integrityStatus, "MISMATCH");
    assert.equal(db.files[0].storagePath ?? null, null, "unverified content is never stored");

    const dry = await run(makeSite({ files: [["index.html", "x"]] }), memoryPrisma(), { dryRun: true });
    assert.equal(dry.inventory.reconciliation, "NOT_RUN");

    const pooled = await processSites({ sites: [{ id: 1, address: "broken" }], concurrency: 1, async processSite() { throw new Error("boom"); } });
    assert.equal(pooled[0].inventory.enumeration, "FAILED");
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});
