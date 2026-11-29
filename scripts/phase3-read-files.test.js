import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import {
  assessPayloadConsumption,
  CANDIDATE_OUTCOMES,
  candidateStatus,
  classifyFile,
  classifyVerifiedContent,
  compareFingerprint,
  decodeUtf8,
  expectedStoragePath,
  extractEmbeddedDeweb,
  extractHtmlTitle,
  FILE_DOWNLOAD_STATUS,
  getRemovedFiles,
  isReadableText,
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
  // Priority 1 octet-stream policy (Phase 9): application/octet-stream is not
  // proof of binary content. Without a supported text extension the file is a
  // "candidate" whose verified bytes decide (see the content tests below).
  assert.equal(classifyFile("circuit.tpk", "application/octet-stream").kind, "candidate");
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

// ------------------------------------------------ Priority 1: octet-stream content classification

const octet = "application/octet-stream";
const u8 = (...values) => Uint8Array.from(values.flat());
const asc = (text) => [...text].map((character) => character.charCodeAt(0));
const SIG = {
  png: u8([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 13], asc("IHDR")),
  jpeg: u8([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], asc("JFIF"), [0]),
  gif: u8(asc("GIF89a"), [1, 0, 1, 0, 0x80, 0, 0]),
  webp: u8(asc("RIFF"), [0x24, 0, 0, 0], asc("WEBPVP8 "), [0, 0, 0, 0]),
  wav: u8(asc("RIFF"), [0x24, 0, 0, 0], asc("WAVEfmt "), [16, 0, 0, 0]),
  mp4: u8([0, 0, 0, 0x18], asc("ftypisom"), [0, 0, 2, 0]),
  webm: u8([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]),
  woff2: u8(asc("wOF2"), [0, 1, 0, 0, 0, 0, 0x10, 0]),
  ttf: u8([0, 1, 0, 0, 0, 0x0c, 0, 0x80]),
  otf: u8(asc("OTTO"), [0, 0x0c, 0, 0x80]),
  ogg: u8(asc("OggS"), [0, 2, 0, 0, 0, 0]),
  flac: u8(asc("fLaC"), [0, 0, 0, 0x22]),
  mp3: u8(asc("ID3"), [3, 0, 0, 0, 0, 0, 0x21]),
  pdf: u8(asc("%PDF-1.7\n%"), [0xe2, 0xe3, 0xcf, 0xd3, 0x0a]),
  ico: u8([0, 0, 1, 0, 1, 0, 16, 16, 0, 0]),
  dsStore: u8([0, 0, 0, 1], asc("Bud1"), [0, 0, 0x10, 0]),
  wasm: u8([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01]),
  zip: u8([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 8, 0]),
  random: u8([0x81, 0x02, 0xfe, 0x10, 0x9a, 0x77, 0xc3, 0x28, 0xff, 0x01, 0x80, 0x3f]),
};
const gzipOf = (text) => new Uint8Array(gzipSync(Buffer.from(text)));

test("octet-stream is not proof of binary: untyped files become content-checked candidates", () => {
  for (const name of ["deploy.sh", "LICENSE", "VERSION", "api.php", "db.sql", "main.ts", "README.md", "notes.txt",
    "g0.tpk", "app.mjs.gz.bin", "payload.bin", "photo.png", "font.woff2", "engine.wasm", "bundle.zip", "src.tgz", ".DS_Store"]) {
    assert.equal(classifyFile(name, octet).kind, "candidate", name);
  }
  // Supported text extensions still win over a generic MIME and are checked.
  assert.equal(classifyFile("app.js", octet).kind, "text");
  assert.equal(classifyFile("site.webmanifest", octet).kind, "text");
  // Specific declared binary types keep the intentional skip (not retrieved).
  for (const [name, mime] of [["photo.png", "image/png"], ["clip.mp4", "video/mp4"], ["song.mp3", "audio/mpeg"],
    ["font.woff2", "font/woff2"], ["doc.pdf", "application/pdf"], ["engine.wasm", "application/wasm"], ["bundle.js.gz", "application/gzip"]]) {
    assert.equal(classifyFile(name, mime).kind, "binary", name);
  }
  // text/plain stays unsupported (Phase 3 policy unchanged by this task).
  assert.equal(classifyFile("notes.txt", "text/plain").kind, "unknown");
});

test("classifyVerifiedContent identifies passive binary formats only from their bytes", () => {
  for (const [format, sample] of Object.entries({ png: SIG.png, jpeg: SIG.jpeg, gif: SIG.gif, webp: SIG.webp, wav: SIG.wav,
    "iso-media": SIG.mp4, matroska: SIG.webm, woff2: SIG.woff2, truetype: SIG.ttf, opentype: SIG.otf, ogg: SIG.ogg,
    flac: SIG.flac, mp3: SIG.mp3, pdf: SIG.pdf, ico: SIG.ico, "ds-store": SIG.dsStore })) {
    assert.deepEqual(classifyVerifiedContent("data.bin", sample), { contentClass: "passive-binary", format }, format);
  }
  assert.deepEqual(classifyVerifiedContent("engine.wasm", SIG.wasm), { contentClass: "executable", format: "wasm" });
  assert.deepEqual(classifyVerifiedContent("bundle.zip", SIG.zip), { contentClass: "archive", format: "zip" });
  assert.deepEqual(classifyVerifiedContent("src.tgz", gzipOf("x")), { contentClass: "archive", format: "tar+gzip" });
  assert.deepEqual(classifyVerifiedContent("app.mjs.gz.bin", gzipOf("export default 1")), { contentClass: "compressed", format: "gzip" });
  assert.deepEqual(classifyVerifiedContent("g0.tpk", gzipOf("TPK1")), { contentClass: "compressed", format: "gzip" });
});

test("classifyVerifiedContent treats text and code as text, never as passive binary", () => {
  const text = (value) => classifyVerifiedContent("x.bin", bytes(value)).contentClass;
  assert.equal(text("#!/bin/sh\nset -e\nnode build.js\n"), "text");
  assert.equal(text("<?php echo $_GET['q']; ?>"), "text");
  assert.equal(text("<script>fetch('https://x.example')</script>"), "text");
  assert.equal(text("MIT License\r\n\r\nCopyright\t(c) 2026 例子"), "text");
  assert.equal(text("﻿with a byte-order mark"), "text");
  // Misleading names: text named as an image is text; an image named as text is binary.
  assert.equal(classifyVerifiedContent("photo.png", bytes("not really a picture")).contentClass, "text");
  assert.equal(classifyVerifiedContent("notes.txt", SIG.png).contentClass, "passive-binary");
  // ASCII "magic" at the start of readable text never makes it binary.
  assert.equal(text("ID3 tag notes for the release"), "text");
  assert.equal(text("%PDF- is how PDF files start"), "text");
  assert.equal(text("OggS and fLaC are audio signatures"), "text");
  // Empty content is (trivially) text, so it is unsupported text, not harmless binary.
  assert.deepEqual(classifyVerifiedContent("empty.bin", new Uint8Array()), { contentClass: "text", format: "empty" });
  assert.equal(isReadableText(new Uint8Array()), true);
});

test("classifyVerifiedContent marks invalid, NUL-bearing and control-heavy content as ambiguous", () => {
  assert.equal(classifyVerifiedContent("encrypted-content.bin", SIG.random).contentClass, "ambiguous");
  assert.equal(classifyVerifiedContent("x.bin", bytes("plain\u0000text")).contentClass, "ambiguous");
  assert.equal(classifyVerifiedContent("x.bin", u8([0xc3, 0x28, 0x41])).contentClass, "ambiguous"); // invalid UTF-8
  assert.equal(classifyVerifiedContent("x.bin", u8([0xff, 0xfe], asc("h\0i\0"))).contentClass, "ambiguous"); // UTF-16LE
  assert.equal(classifyVerifiedContent("x.bin", bytes("ab\u0001\u0002\u0003\u0004cd")).contentClass, "ambiguous");
  assert.equal(candidateStatus("ambiguous"), FILE_DOWNLOAD_STATUS.SKIPPED_AMBIGUOUS);
  assert.equal(CANDIDATE_OUTCOMES.SKIPPED_AMBIGUOUS.effect, "incomplete");
  assert.throws(() => classifyVerifiedContent("x.bin", "not bytes"), TypeError);
});

test("assessPayloadConsumption requires both a reference and decoding machinery in verified code", () => {
  const loader = "const s=new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));";
  const both = new Map([["index.html", '<script>var TPK=["g0.tpk",1]</script>'], ["tpk-loader.js", loader]]);
  assert.equal(assessPayloadConsumption({ filePath: "g0.tpk", contentClass: "compressed", format: "gzip", codeTexts: both }).used, true);
  assert.match(assessPayloadConsumption({ filePath: "g0.tpk", contentClass: "compressed", format: "gzip", codeTexts: both }).evidence, /index\.html references "g0\.tpk"; tpk-loader\.js contains DecompressionStream\(/);
  const machineryOnly = new Map([["tpk-loader.js", loader]]);
  assert.equal(assessPayloadConsumption({ filePath: "g0.tpk", contentClass: "compressed", format: "gzip", codeTexts: machineryOnly }).used, false);
  const referenceOnly = new Map([["index.html", '<a href="g0.tpk">download</a>']]);
  assert.equal(assessPayloadConsumption({ filePath: "g0.tpk", contentClass: "compressed", format: "gzip", codeTexts: referenceOnly }).used, false);
  // Machinery inside data (JSON) is not code.
  const machineryInJson = new Map([["index.html", "g0.tpk"], ["notes.json", '{"x":"new DecompressionStream(1)"}']]);
  assert.equal(assessPayloadConsumption({ filePath: "g0.tpk", contentClass: "compressed", format: "gzip", codeTexts: machineryInJson }).used, false);
  // WebAssembly needs instantiation/compilation code; archives need extraction code.
  const wasm = new Map([["app.js", 'WebAssembly.instantiateStreaming(fetch(new URL("assets/engine.wasm", import.meta.url)))']]);
  assert.equal(assessPayloadConsumption({ filePath: "assets/engine.wasm", contentClass: "executable", format: "wasm", codeTexts: wasm }).used, true);
  const wasmUnused = new Map([["app.js", '"assets/engine.wasm"']]);
  assert.equal(assessPayloadConsumption({ filePath: "assets/engine.wasm", contentClass: "executable", format: "wasm", codeTexts: wasmUnused }).used, false);
  const zip = new Map([["app.js", 'const z = await JSZip.loadAsync(await (await fetch("bundle.zip")).arrayBuffer());']]);
  assert.equal(assessPayloadConsumption({ filePath: "bundle.zip", contentClass: "archive", format: "zip", codeTexts: zip }).used, true);
  const zipLink = new Map([["index.html", '<a href="bundle.zip" download>Source</a>']]);
  assert.equal(assessPayloadConsumption({ filePath: "bundle.zip", contentClass: "archive", format: "zip", codeTexts: zipLink }).used, false);
  // Passive binary and text have no consumption path.
  assert.equal(assessPayloadConsumption({ filePath: "a.bin", contentClass: "passive-binary", codeTexts: both }).used, false);
});

function makeByteSite({ active = true, entries }) {
  const data = new Map(entries.map((entry) => {
    const content = typeof entry.content === "string" ? bytes(entry.content) : entry.content;
    return [entry.path, { ...entry, bytes: content, sha: entry.sha ?? sha256(content), type: entry.type ?? "text/html" }];
  }));
  const calls = { getPaths: [] };
  const handle = {
    manifest: { paths: [...data.keys()], truncated: false, fallback: "index.html" },
    async info(filePath) {
      const file = data.get(filePath);
      return { size: file.bytes.length, contentType: file.type, sha: file.sha, chunkCount: 1 };
    },
    async get(filePath) {
      calls.getPaths.push(filePath);
      const file = data.get(filePath);
      if (file.getError) throw new Error(file.getError);
      const served = file.served ?? file.bytes;
      const actual = sha256(served);
      // A kernel that claims success while serving different bytes: only the
      // local re-hash in verifyReadResult can catch it.
      return { path: filePath, bytes: served, size: served.length, contentType: file.type, declaredSha: file.sha, sha256: actual, verified: true, status: "ok" };
    },
  };
  return {
    calls,
    kernel: {
      async resolve(address) {
        return { status: active ? "ok" : "unpaid", chainId: 196, container: "0x0000000000000000000000000000000000000001", paid: active, name: address };
      },
      async openSite() { return handle; },
    },
  };
}

async function runByteSite(entries, { active = true, maxTextFileBytes = 2 * 1024 * 1024, db = memoryPrisma(), projectRoot } = {}) {
  const root = projectRoot ?? await mkdtemp(path.join(os.tmpdir(), "tapeverdict-octet-"));
  const fake = makeByteSite({ active, entries });
  try {
    const result = await processSiteFiles({ siteRecord: { ...testSiteRecord, active }, kernel: fake.kernel, prisma: db, projectRoot: root, maxTextFileBytes, fileConcurrency: 3 });
    const byPath = Object.fromEntries(db.files.map((file) => [file.path, file]));
    return { result, byPath, calls: fake.calls, db, root };
  } finally {
    if (!projectRoot) await rm(root, { recursive: true, force: true });
  }
}

const cleanPage = { path: "index.html", content: "<!doctype html><title>t</title>" };

test("Phase 3 retrieves, verifies and classifies text stored as octet-stream as unsupported text (incomplete)", async () => {
  const { result, byPath } = await runByteSite([
    cleanPage,
    { path: "deploy.sh", content: "#!/bin/sh\nnpx tapeout deploy\n", type: octet },
    { path: "LICENSE", content: "MIT License\n", type: octet },
    { path: "api.php", content: "<?php echo 1;", type: octet },
  ]);
  for (const name of ["deploy.sh", "LICENSE", "api.php"]) {
    const file = byPath[name];
    assert.equal(file.downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED_TEXT, name);
    assert.equal(file.integrityStatus, "VERIFIED");
    assert.equal(file.contentSha256, file.fingerprint);
    assert.ok(file.storagePath, "verified bytes are kept for re-use");
    assert.match(file.downloadError, /^Content: text \(utf-8\)$/);
  }
  assert.equal(result.grey, true);
  assert.equal(result.stats.candidateFilesIncomplete, 3);
  assert.equal(result.stats.binaryFilesSkipped, 0);
  assert.ok(result.stats.warnings.some((warning) => /deploy\.sh/.test(warning.context ?? JSON.stringify(warning))));
});

test("Phase 3 keeps the intentional skip for octet-stream files proven to be passive binary", async () => {
  const { result, byPath } = await runByteSite([
    cleanPage,
    { path: "art/sprite.bin", content: SIG.png, type: octet },
    { path: ".DS_Store", content: SIG.dsStore, type: octet },
    { path: "font.woff2", content: SIG.woff2, type: octet },
  ]);
  for (const name of ["art/sprite.bin", ".DS_Store", "font.woff2"]) {
    assert.equal(byPath[name].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_BINARY_VERIFIED, name);
    assert.equal(byPath[name].integrityStatus, "VERIFIED");
  }
  assert.equal(result.grey, false);
  assert.equal(result.stats.candidateFilesBinary, 3);
});

test("Phase 3 never classifies candidate bytes that fail verification or retrieval", async () => {
  const { result, byPath } = await runByteSite([
    cleanPage,
    { path: "tampered.bin", content: SIG.png, served: bytes("<script>evil()</script>"), type: octet },
    { path: "lost.bin", content: SIG.png, getError: "node unreachable", type: octet },
  ]);
  assert.equal(byPath["tampered.bin"].downloadStatus, FILE_DOWNLOAD_STATUS.INTEGRITY_FAILED);
  assert.equal(byPath["tampered.bin"].storagePath, null);
  assert.equal(byPath["lost.bin"].downloadStatus, FILE_DOWNLOAD_STATUS.FAILED_RETRIEVAL);
  assert.equal(result.stats.candidateFilesClassified, 0);
  assert.equal(result.grey, true);
});

test("Phase 3 does not download an oversized candidate and keeps it incomplete", async () => {
  const big = new Uint8Array(4096).fill(0x41);
  const { result, byPath, calls } = await runByteSite([cleanPage, { path: "huge.part1", content: big, type: octet }], { maxTextFileBytes: 1024 });
  assert.equal(byPath["huge.part1"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_TOO_LARGE);
  assert.equal(byPath["huge.part1"].downloadError, "File exceeds the 1024-byte limit");
  assert.equal(calls.getPaths.includes("huge.part1"), false);
  assert.equal(result.grey, true);
});

test("Phase 3 marks .gz.bin and TapePack payloads incomplete only with verified loader evidence", async () => {
  const loaderPage = { path: "index.html", content: '<script id="release" type="application/json">{"path":"release/manifest.json.gz.bin"}</script><script src="runtime/loader.js"></script>' };
  const loader = { path: "runtime/loader.js", content: "const raw=new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'));", type: "text/javascript" };
  // The candidate is listed FIRST: the two-pass order still sees the loader.
  const used = await runByteSite([
    { path: "release/manifest.json.gz.bin", content: gzipOf("{}"), type: octet },
    { path: "code/arena.mjs.gz.bin", content: gzipOf("export{}"), type: octet },
    loaderPage, loader,
  ]);
  assert.equal(used.byPath["release/manifest.json.gz.bin"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_USED);
  assert.match(used.byPath["release/manifest.json.gz.bin"].downloadError, /used by the site's code: index\.html references/);
  // A payload only reachable through the (unread) compressed manifest has no direct evidence.
  assert.equal(used.byPath["code/arena.mjs.gz.bin"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED);
  assert.equal(used.result.grey, true);

  const tapePack = await runByteSite([
    { path: "index.html", content: '<script>var TPK=["index.html",""]</script><script src="tpk-loader.js"></script>' },
    { path: "tpk-loader.js", content: 'var G=[["g0.tpk",1]];function gunzip(u8){return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip")))}', type: "text/javascript" },
    { path: "g0.tpk", content: gzipOf("TPK1"), type: octet },
  ]);
  assert.equal(tapePack.byPath["g0.tpk"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED_USED);
  assert.equal(tapePack.result.grey, true);

  // The same .tpk with no loader evidence is a visible fact, not inferred from its extension.
  const orphan = await runByteSite([cleanPage, { path: "g0.tpk", content: gzipOf("TPK1"), type: octet }]);
  assert.equal(orphan.byPath["g0.tpk"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_COMPRESSED);
  assert.equal(orphan.result.grey, false);
});

test("Phase 3 records WASM and archives as facts unless verified code loads or extracts them", async () => {
  const facts = await runByteSite([
    cleanPage,
    { path: "assets/engine.wasm", content: SIG.wasm, type: octet },
    { path: "source.zip", content: SIG.zip, type: octet },
    { path: "src.tgz", content: gzipOf("tar"), type: octet },
  ]);
  assert.equal(facts.byPath["assets/engine.wasm"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE);
  assert.equal(facts.byPath["source.zip"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_ARCHIVE);
  assert.equal(facts.byPath["src.tgz"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_ARCHIVE);
  assert.equal(facts.result.grey, false);
  assert.equal(facts.result.stats.candidateFilesNotInspected, 3);

  const usedApp = { path: "app.js", type: "text/javascript", content: 'WebAssembly.instantiateStreaming(fetch("assets/engine.wasm"));const z=await JSZip.loadAsync(await (await fetch("source.zip")).arrayBuffer());' };
  const used = await runByteSite([
    cleanPage, usedApp,
    { path: "assets/engine.wasm", content: SIG.wasm, type: octet },
    { path: "source.zip", content: SIG.zip, type: octet },
  ]);
  assert.equal(used.byPath["assets/engine.wasm"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_EXECUTABLE_USED);
  assert.equal(used.byPath["source.zip"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_ARCHIVE_USED);
  assert.equal(used.result.grey, true);
});

test("Phase 3 treats opaque high-entropy .bin content as ambiguous, not passive binary", async () => {
  const { result, byPath } = await runByteSite([cleanPage, { path: "demo/encrypted-content.bin", content: SIG.random, type: octet }]);
  assert.equal(byPath["demo/encrypted-content.bin"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_AMBIGUOUS);
  assert.equal(result.grey, true);
});

test("Phase 3 re-uses verified stored candidate bytes on an unchanged second run", async () => {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-octet-reuse-"));
  try {
    const db = memoryPrisma();
    const entries = [cleanPage, { path: "deploy.sh", content: "#!/bin/sh\n", type: octet }];
    const first = await runByteSite(entries, { db, projectRoot });
    assert.equal(first.byPath["deploy.sh"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED_TEXT);
    const second = await runByteSite(entries, { db, projectRoot });
    assert.equal(second.calls.getPaths.includes("deploy.sh"), false, "unchanged candidate is not downloaded again");
    assert.equal(second.byPath["deploy.sh"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_UNSUPPORTED_TEXT);
    assert.equal(second.byPath["deploy.sh"].changeStatus, "UNCHANGED");
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});

test("Phase 3 does not read candidate content for an inactive site", async () => {
  const { byPath, calls } = await runByteSite([cleanPage, { path: "deploy.sh", content: "#!/bin/sh\n", type: octet }], { active: false });
  assert.equal(byPath["deploy.sh"].downloadStatus, FILE_DOWNLOAD_STATUS.SKIPPED_INACTIVE);
  assert.equal(calls.getPaths.length, 0);
});
