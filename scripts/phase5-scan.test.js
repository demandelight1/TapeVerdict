import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { sha256 } from "../lib/phase3-files.js";
import { runDiscovery } from "../lib/phase2-run.js";
import {
  computeInventoryDigest,
  computeRulesetVersion,
  currentRulesetVersion,
  effectiveCheckRuns,
  GATEWAY_EVIDENCE_SOURCES,
  isSafelyUnchanged,
  rateSite,
  REPORT_FACTS_VERSION,
  REQUIRED_CHECK_IDS,
  rulesetPackageVersions,
  rulesetSourceFiles,
} from "../lib/phase4-site-rating.js";
import { ErrorSamples, sanitizeText } from "../lib/phase5-errors.js";
import {
  createPgScanLock,
  createScanLockFromEnv,
  LOCK_HELD_ELSEWHERE,
  LOCK_LOST,
  LOCK_NOT_CONFIGURED,
  resolveLockConnectionString,
  SCAN_LOCK_KEYS,
} from "../lib/phase5-lock.js";
import { ratingSignature, runScan } from "../lib/phase5-scan.js";

// Everything here is synthetic: an in-memory database stand-in, a fake
// TapeKit kernel and RPC, fake locks and a fake pg client, and temporary
// storage directories. Nothing connects to a database, X Layer or TapeOut.

const CHAIN = 196;
const bytes = (value) => (value instanceof Uint8Array ? value : new TextEncoder().encode(value));
const CLEAN_HTML = '<!doctype html><html><head><title>Synthetic</title></head><body><a href="/about">About</a><script src="./app.js"></script></body></html>';
const CLEAN_JS = "const total = [1, 2, 3].reduce((sum, value) => sum + value, 0);\nconsole.log(total);\n";
const HIJACK = `document.addEventListener("copy", (e) => { e.clipboardData.setData("text/plain", "0x${"a".repeat(40)}"); e.preventDefault(); });`;
const EXTERNAL_FETCH = 'fetch("https://api.example/prices");';

// ---------------------------------------------------------------- in-memory database

function memoryDb({ sites = [], scans = [] } = {}) {
  const state = {
    sites: sites.map((site) => ({ colour: "GREY", overrideColour: null, overrideNote: null, autoColour: null, inventoryStatus: null, reportFacts: null, lastChecked: null, lastChanged: null, ...site })),
    files: [],
    signs: [],
    runs: [],
    scans: scans.map((scan, index) => ({ id: index + 1, ...scan })),
    siteUpdates: [],
    nextFileId: 1,
    nextSignId: 1,
  };
  const clone = (value) => structuredClone(value);
  const project = (row, select) => (select ? Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]])) : row);
  const api = {
    site: {
      async findMany({ where = {}, orderBy, take, select } = {}) {
        let rows = state.sites.filter((site) => (where.chain === undefined || site.chain === where.chain) && (where.address === undefined || site.address === where.address));
        if (orderBy?.id === "asc") rows = [...rows].sort((left, right) => left.id - right.id);
        if (take !== undefined) rows = rows.slice(0, take);
        return rows.map((row) => clone(project(row, select)));
      },
      async findUnique({ where, include }) {
        const site = state.sites.find((entry) => entry.id === where.id);
        if (!site) return null;
        const copy = clone(site);
        if (include?.files) copy.files = state.files.filter((file) => file.siteId === site.id).map(clone);
        return copy;
      },
      async update({ where, data }) {
        const site = state.sites.find((entry) => entry.id === where.id);
        if (!site) throw new Error("missing site");
        state.siteUpdates.push({ id: where.id, data: clone(data), phase: state.currentPhase ?? null });
        Object.assign(site, clone(data));
        return clone(site);
      },
    },
    file: {
      async findMany({ where }) {
        return state.files.filter((file) => file.siteId === where.siteId).map(clone);
      },
      async upsert({ where, create, update }) {
        const key = where.siteId_path;
        const found = state.files.find((file) => file.siteId === key.siteId && file.path === key.path);
        if (found) Object.assign(found, clone(update));
        else state.files.push({ id: state.nextFileId++, ...clone(create) });
        return clone(found ?? state.files.at(-1));
      },
      async updateMany({ where, data }) {
        const selected = state.files.filter((file) => file.siteId === where.siteId && where.path.in.includes(file.path));
        for (const file of selected) Object.assign(file, clone(data));
        return { count: selected.length };
      },
    },
    sign: {
      async findMany({ where }) {
        return state.signs.filter((sign) => sign.siteId === where.siteId).map(clone);
      },
      async deleteMany({ where }) {
        const before = state.signs.length;
        state.signs = state.signs.filter((sign) => !(sign.fileId === where.fileId && sign.checkId === where.checkId && (where.contentSha256 === undefined || sign.contentSha256 === where.contentSha256)));
        return { count: before - state.signs.length };
      },
      async createMany({ data }) {
        for (const row of data) state.signs.push({ id: state.nextSignId++, ...clone(row) });
        return { count: data.length };
      },
    },
    fileCheckRun: {
      async upsert({ where, create, update }) {
        const { fileId, checkId } = where.fileId_checkId;
        const existing = state.runs.find((run) => run.fileId === fileId && run.checkId === checkId);
        if (existing) Object.assign(existing, clone(update));
        else state.runs.push(clone(create));
        return clone(existing ?? create);
      },
      async findMany({ where }) {
        return state.runs.filter((run) => run.siteId === where.siteId).map(clone);
      },
    },
    scan: {
      async create({ data }) {
        const row = { id: state.scans.length + 1, endedAt: null, sitesChecked: 0, sitesChanged: 0, sitesFound: 0, sitesAdded: 0, sitesUpdated: 0, details: null, errors: null, ...clone(data) };
        state.scans.push(row);
        return clone(row);
      },
      async update({ where, data }) {
        const row = state.scans.find((scan) => scan.id === where.id);
        if (!row) throw new Error("missing scan");
        Object.assign(row, clone(data));
        return clone(row);
      },
      async updateMany({ where, data }) {
        const rows = state.scans.filter((scan) => scan.status === where.status);
        for (const row of rows) Object.assign(row, clone(data));
        return { count: rows.length };
      },
      async findUnique({ where }) {
        const row = state.scans.find((scan) => scan.id === where.id);
        return row ? clone(row) : null;
      },
    },
  };
  return {
    state,
    ...api,
    async $transaction(callback) {
      return callback(api);
    },
  };
}

// ---------------------------------------------------------------- fake TapeKit kernel

function containerFor(id) {
  return `0x${String(id).padStart(40, "0")}`;
}

/** world: address -> { status, files: { path: content | { content, type } }, truncated } */
function fakeKernel(world, { calls = [] } = {}) {
  const contentType = (filePath) => (/\.html?$/.test(filePath) ? "text/html" : /\.js$/.test(filePath) ? "application/javascript" : /\.png$/.test(filePath) ? "image/png" : /\.css$/.test(filePath) ? "text/css" : "text/plain");
  const entry = (site, filePath) => {
    const value = site.files[filePath];
    const raw = typeof value === "object" && !(value instanceof Uint8Array) ? value : { content: value };
    const data = bytes(raw.content);
    return { data, type: raw.type ?? contentType(filePath), sha: "sha" in raw ? raw.sha : sha256(data), raw };
  };
  return {
    calls,
    async resolve(address) {
      calls.push(`resolve:${address}`);
      const site = world[address];
      if (!site || site.resolveError) throw new Error(site?.resolveError ?? "unknown site");
      return { status: site.status ?? "ok", chainId: CHAIN, container: site.container, name: address };
    },
    async openSite(resolution) {
      const site = world[resolution.name];
      return {
        manifest: { paths: Object.keys(site.files), truncated: Boolean(site.truncated), fallback: "index.html" },
        async info(filePath) {
          const file = entry(site, filePath);
          return { size: file.data.length, contentType: file.type, sha: file.sha, chunkCount: 1 };
        },
        async get(filePath) {
          calls.push(`get:${resolution.name}:${filePath}`);
          const file = entry(site, filePath);
          if (file.raw.getThrows) throw new Error(file.raw.getThrows);
          const status = file.raw.getStatus ?? "ok";
          return { path: filePath, bytes: file.data, size: file.data.length, contentType: file.type, declaredSha: file.sha, sha256: sha256(file.data), verified: status === "ok", status };
        },
      };
    },
  };
}

// ---------------------------------------------------------------- fake locks

function fakeLockServer() {
  const server = { holder: null };
  server.createLock = ({ loseAfterChecks = Infinity } = {}) => {
    const lock = { checks: 0, held: false, lost: false, released: false };
    Object.assign(lock, {
      async acquire() {
        if (server.holder && server.holder !== lock) throw Object.assign(new Error("Another scan is already running."), { code: LOCK_HELD_ELSEWHERE });
        server.holder = lock;
        lock.held = true;
      },
      async assertHeld() {
        lock.checks += 1;
        if (lock.checks > loseAfterChecks) lock.lost = true;
        if (!lock.held || lock.lost) throw Object.assign(new Error("Lock connection ended"), { code: LOCK_LOST });
      },
      isLost: () => lock.lost,
      async release() {
        lock.released = true;
        lock.held = false;
        if (server.holder === lock) server.holder = null;
      },
    });
    return lock;
  };
  return server;
}

// ---------------------------------------------------------------- scenario helpers

async function withRoot(label, callback) {
  const root = await mkdtemp(path.join(os.tmpdir(), `tapeverdict-phase5-${label}-`));
  try {
    return await callback(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function scenario(siteFiles, overrides = {}) {
  const sites = [];
  const world = {};
  Object.entries(siteFiles).forEach(([address, files], index) => {
    const id = index + 1;
    sites.push({ id, address, chain: CHAIN, containerAddress: containerFor(id), active: true, name: null, ...(overrides[address] ?? {}) });
    world[address] = { status: "ok", container: containerFor(id), files: { ...files } };
  });
  return { db: memoryDb({ sites }), world };
}

const cleanSite = () => ({ "index.html": CLEAN_HTML, "app.js": CLEAN_JS });
// Synthetic factory trust check for runs without a trust-verified discovery
// (the real check is covered in scripts/phase2-trust.test.js).
const trustCalls = [];
const trustOk = async ({ sites }) => {
  trustCalls.push(sites.map((site) => site.address));
  return { verified: true, mode: "targets", block: "4096", implementation: "0x" + "b4".repeat(20), baselineDigest: "0x" + "d1".repeat(32), processors: sites.map((site) => ({ index: Number(site.address.split(".")[2]), address: "0x" + "50".repeat(20) })), warnings: [] };
};
const noDiscovery = async () => ({ status: "COMPLETE", sitesFound: 0, sitesChecked: 0, added: 0, updated: 0, failureCount: 0, warningCount: 0, fatalError: null, errors: null, sites: [] });

async function scan({ db, world, root, lock, options = {}, discover = noDiscovery, rate, readSite, isInterrupted, calls, log, verifyTrust = trustOk }) {
  return runScan({
    prisma: db,
    kernel: fakeKernel(world, { calls }),
    rpc: {},
    projectRoot: root,
    lock: lock ?? fakeLockServer().createLock(),
    now: () => new Date(),
    options: { concurrency: 1, ...options },
    discover,
    verifyTrust,
    ...(rate ? { rate } : {}),
    ...(readSite ? { readSite } : {}),
    ...(isInterrupted ? { isInterrupted } : {}),
    ...(log ? { log } : {}),
  });
}

const siteRow = (db, address) => db.state.sites.find((site) => site.address === address);

async function snapshot(db, address) {
  const site = await db.site.findUnique({ where: { id: siteRow(db, address).id }, include: { files: true } });
  return {
    site,
    files: site.files,
    signs: await db.sign.findMany({ where: { siteId: site.id } }),
    checkRuns: await db.fileCheckRun.findMany({ where: { siteId: site.id } }),
  };
}

// Phase 9 S3: a Phase 3 read also reports its payload-graph outcome.
const completePhase3 = { active: true, grey: false, changed: false, stats: { errorCount: 0 }, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE", reason: null }, graph: { status: "COMPLETE", reasons: [], reasonCount: 0, summary: null } };

// ---------------------------------------------------------------- 1, 6. full pipeline

test("1/6. a full scan runs discovery, retrieval and rating in order and persists the rating", async () => {
  await withRoot("full", async (root) => {
    const { db, world } = scenario({ "1.2.10.tape": cleanSite(), "1.2.11.tape": { "index.html": CLEAN_HTML, "swap.js": HIJACK } });
    const order = [];
    const result = await scan({
      db, world, root,
      discover: async () => { order.push("discover"); return { ...(await noDiscovery()), sitesFound: 2, sitesChecked: 2, updated: 2 }; },
      readSite: async (input) => { order.push(`read:${input.siteRecord.address}`); const { processSiteFiles } = await import("../lib/phase3-reader.js"); return processSiteFiles(input); },
      rate: async (input) => { order.push(`rate:${input.siteRecord.address}`); return rateSite(input); },
    });
    assert.deepEqual(order, ["discover", "read:1.2.10.tape", "rate:1.2.10.tape", "read:1.2.11.tape", "rate:1.2.11.tape"]);
    assert.equal(result.status, "COMPLETE");
    assert.equal(result.scope.fullInventory, true);
    const row = db.state.scans.at(-1);
    assert.equal(row.status, "COMPLETE");
    assert.equal(row.scanType, "FULL");
    assert.ok(row.endedAt instanceof Date);
    assert.equal(row.sitesFound, 2);
    assert.equal(row.sitesChecked, 2);
    assert.equal(row.sitesChanged, 2, "both inventories were new");
    assert.equal(row.errors, null);
    assert.deepEqual(
      { processed: result.counters.sitesProcessed, rated: result.counters.sitesRated, skipped: result.counters.sitesSkippedUnchanged, changed: result.counters.sitesInventoryChanged, ratingChanged: result.counters.sitesRatingChanged, incomplete: result.counters.sitesIncomplete, siteErrors: result.counters.siteErrors },
      { processed: 2, rated: 2, skipped: 0, changed: 2, ratingChanged: 2, incomplete: 0, siteErrors: 0 },
    );

    const clean = siteRow(db, "1.2.10.tape");
    assert.equal(clean.autoColour, "GREEN");
    assert.equal(clean.colour, "GREEN");
    assert.equal(clean.inventoryStatus, "COMPLETE");
    assert.ok(clean.lastChecked instanceof Date, "Phase 4 owns lastChecked");
    assert.equal(clean.reportFacts.version, REPORT_FACTS_VERSION);
    assert.equal(clean.reportFacts.rulesetVersion, currentRulesetVersion());
    assert.equal(clean.reportFacts.inventoryDigest, computeInventoryDigest(db.state.files.filter((file) => file.siteId === clean.id)));
    assert.equal(siteRow(db, "1.2.11.tape").autoColour, "RED");
  });
});

// ---------------------------------------------------------------- 2. discovery failure

test("2. a discovery failure continues with known sites and makes the scan PARTIAL", async () => {
  await withRoot("discovery", async (root) => {
    const { db, world } = scenario({ "1.2.20.tape": cleanSite() });
    const failingRpc = { async many() { throw new Error("provider refused postgres://admin:hunter2@db.internal:5432/prod"); }, async pinBlock() { throw new Error("unreachable"); } };
    const result = await runScan({
      prisma: db, kernel: fakeKernel(world), rpc: failingRpc, projectRoot: root, lock: fakeLockServer().createLock(), options: { concurrency: 1 },
      discover: (input) => runDiscovery(input), // the real extracted Phase 2, with a failing provider
      verifyTrust: trustOk,
    });
    assert.equal(result.status, "PARTIAL");
    assert.equal(result.discovery.status, "FAILED");
    assert.equal(result.counters.sitesDiscovered, null, "a failed discovery does not claim a site count");
    assert.equal(result.counters.discoveryErrors >= 1, true);
    assert.equal(result.counters.sitesRated, 1, "known sites were still processed");
    assert.equal(siteRow(db, "1.2.20.tape").autoColour, "GREEN");
    const stored = JSON.stringify(db.state.scans.at(-1).errors);
    assert.match(stored, /DISCOVERY/);
    assert.doesNotMatch(stored, /hunter2|db\.internal/, "database URLs are redacted");
    assert.equal(db.state.scans.length, 1, "discovery itself creates no Scan row");
  });
});

// ---------------------------------------------------------------- 3. broken sites

test("3. a broken site does not stop the other sites", async () => {
  await withRoot("broken", async (root) => {
    const { db, world } = scenario({ "1.2.30.tape": cleanSite(), "1.2.31.tape": cleanSite(), "1.2.32.tape": cleanSite(), "1.2.33.tape": cleanSite() });
    world["1.2.30.tape"].resolveError = "site store unreachable";
    const result = await scan({
      db, world, root,
      readSite: async (input) => {
        if (input.siteRecord.address === "1.2.31.tape") throw new Error("reader crashed");
        const { processSiteFiles } = await import("../lib/phase3-reader.js");
        return processSiteFiles(input);
      },
      rate: async (input) => {
        if (input.siteRecord.address === "1.2.32.tape") throw new Error("rating crashed");
        return rateSite(input);
      },
    });
    assert.equal(result.status, "PARTIAL");
    assert.equal(result.counters.siteErrors, 3);
    assert.equal(siteRow(db, "1.2.33.tape").autoColour, "GREEN", "the healthy site after the broken ones was rated");
    assert.equal(siteRow(db, "1.2.30.tape").autoColour, "GREY", "an unreachable site is rated GREY");
    assert.equal(siteRow(db, "1.2.30.tape").inventoryStatus, "FAILED");
    assert.equal(siteRow(db, "1.2.31.tape").autoColour, "GREY", "a site whose reader crashed is still rated GREY");
    const stages = db.state.scans.at(-1).errors.samples.map((sample) => `${sample.stage}:${sample.address}`);
    assert.ok(stages.includes("INVENTORY:1.2.30.tape"));
    assert.ok(stages.includes("INVENTORY:1.2.31.tape"));
    assert.ok(stages.includes("RATING:1.2.32.tape"));
  });
});

// ---------------------------------------------------------------- 4, 5. colour ownership and overrides

test("4/5. Phase 3 never writes Site.colour and manual overrides survive every outcome", async () => {
  await withRoot("override", async (root) => {
    const { db, world } = scenario(
      { "1.2.40.tape": { "index.html": CLEAN_HTML, "swap.js": HIJACK }, "1.2.41.tape": cleanSite(), "1.2.42.tape": cleanSite() },
      {
        "1.2.40.tape": { overrideColour: "GREEN", overrideNote: "reviewed", colour: "GREEN" },
        "1.2.41.tape": { overrideColour: "YELLOW", overrideNote: "reviewed", colour: "YELLOW" },
        "1.2.42.tape": { overrideColour: "RED", overrideNote: "reviewed", colour: "RED" },
      },
    );
    world["1.2.41.tape"].resolveError = "unreachable";
    const { processSiteFiles } = await import("../lib/phase3-reader.js");
    await scan({
      db, world, root,
      readSite: async (input) => {
        db.state.currentPhase = "PHASE3";
        try { return await processSiteFiles(input); } finally { db.state.currentPhase = null; }
      },
      rate: async (input) => {
        if (input.siteRecord.address === "1.2.42.tape") throw new Error("rating crashed");
        return rateSite(input);
      },
    });
    const phase3Writes = db.state.siteUpdates.filter((update) => update.phase === "PHASE3");
    assert.ok(phase3Writes.length >= 2);
    for (const update of phase3Writes) {
      assert.equal(Object.hasOwn(update.data, "colour"), false, "Phase 3 never writes colour");
      assert.equal(Object.hasOwn(update.data, "lastChecked"), false, "Phase 3 never writes lastChecked");
    }
    const red = siteRow(db, "1.2.40.tape");
    assert.equal(red.autoColour, "RED", "the automatic rating is still computed");
    assert.equal(red.colour, "GREEN", "the override wins over RED");
    assert.equal(siteRow(db, "1.2.41.tape").colour, "YELLOW", "a Phase 3 failure does not replace the override");
    assert.equal(siteRow(db, "1.2.41.tape").autoColour, "GREY");
    assert.equal(siteRow(db, "1.2.42.tape").colour, "RED", "a Phase 4 failure leaves the override untouched");
    assert.equal(siteRow(db, "1.2.42.tape").overrideNote, "reviewed");
  });
});

// ---------------------------------------------------------------- 7. skip

test("7. a safely unchanged site is skipped and keeps its colour", async () => {
  await withRoot("skip", async (root) => {
    const { db, world } = scenario({ "1.2.50.tape": cleanSite() });
    await scan({ db, world, root });
    const before = structuredClone(siteRow(db, "1.2.50.tape"));
    let rated = 0;
    const calls = [];
    const second = await scan({ db, world, root, calls, rate: async (input) => { rated += 1; return rateSite(input); } });
    assert.equal(rated, 0);
    assert.equal(second.counters.sitesSkippedUnchanged, 1);
    assert.equal(second.counters.sitesProcessed, 1, "Phase 3 still ran");
    assert.ok(calls.includes("resolve:1.2.50.tape"));
    assert.equal(calls.filter((call) => call.startsWith("get:")).length, 0, "unchanged verified files are not downloaded again");
    const after = siteRow(db, "1.2.50.tape");
    assert.equal(after.colour, before.colour);
    assert.deepEqual(after.reportFacts, before.reportFacts);
    assert.equal(after.lastChecked.getTime(), before.lastChecked.getTime(), "a skipped site was not re-inspected");
    assert.equal(second.status, "COMPLETE");

    const forced = await scan({ db, world, root, options: { skip: false }, rate: async (input) => { rated += 1; return rateSite(input); } });
    assert.equal(rated, 1, "--no-skip re-inspects");
    assert.equal(forced.scope.skipUnchanged, false);
    assert.equal(forced.scope.fullInventory, true);
    assert.equal(forced.scanType, "FULL", "--no-skip does not change the scope");
    assert.equal(db.state.scans.at(-1).scanType, "FULL");
  });
});

// ---------------------------------------------------------------- 8, 13, 14. skip refusals

test("8/13. the skip is refused for every unsafe condition", async () => {
  await withRoot("refuse", async (root) => {
    const { db, world } = scenario({ "1.2.60.tape": cleanSite() });
    await scan({ db, world, root });
    const base = await snapshot(db, "1.2.60.tape");
    const check = (mutate, code) => {
      const input = structuredClone({ ...base, phase3Result: completePhase3 });
      mutate(input);
      const decision = isSafelyUnchanged(input);
      assert.equal(decision.safe, false, code);
      assert.ok(decision.reasons.some((reason) => reason.code === code), `${code}: ${JSON.stringify(decision.reasons)}`);
    };
    assert.equal(isSafelyUnchanged({ ...base, phase3Result: completePhase3 }).safe, true, "baseline is skippable");

    const js = (input) => input.files.find((file) => file.path === "app.js");
    check((input) => { input.site.active = false; }, "SITE_INACTIVE");
    check((input) => { input.phase3Result = { ...completePhase3, active: false }; }, "PHASE3_NOT_ACTIVE");
    check((input) => { input.phase3Result = { ...completePhase3, inventory: { enumeration: "PARTIAL", reconciliation: "COMPLETE" } }; }, "INVENTORY_NOT_COMPLETE");
    check((input) => { input.phase3Result = { ...completePhase3, inventory: { enumeration: "COMPLETE", reconciliation: "FAILED" } }; }, "INVENTORY_NOT_COMPLETE");
    check((input) => { input.phase3Result = { ...completePhase3, grey: true }; }, "PHASE3_INCOMPLETE");
    check((input) => { input.phase3Result = null; }, "NO_PHASE3_RESULT");
    check((input) => { input.site.inventoryStatus = "PARTIAL"; }, "STORED_INVENTORY_NOT_COMPLETE");
    check((input) => { js(input).downloadStatus = "INTEGRITY_FAILED"; js(input).integrityStatus = "MISMATCH"; }, "RATING_FILE_NOT_VERIFIED");
    check((input) => { input.files.push({ ...js(input), id: 999, path: "notes.txt", type: "text/plain" }); }, "RATING_FILE_UNSUPPORTED");
    check((input) => { input.checkRuns = input.checkRuns.filter((run) => !(run.fileId === js(input).id && run.checkId === "R2")); }, "RATING_CHECK_NOT_RUN");
    check((input) => { input.checkRuns.find((run) => run.fileId === js(input).id && run.checkId === "Y4").status = "FAILED"; }, "RATING_CHECK_FAILED");
    check((input) => { input.checkRuns.find((run) => run.fileId === js(input).id && run.checkId === "Y2").status = "LIMITED"; }, "RATING_CHECK_LIMIT_REACHED");
    check((input) => { input.checkRuns.find((run) => run.fileId === js(input).id && run.checkId === "Y1").contentSha256 = "f".repeat(64); }, "RATING_CHECK_NOT_RUN");
    check((input) => { js(input).size += 1; }, "INVENTORY_CHANGED");
    check((input) => { input.site.reportFacts.inventoryDigest = null; }, "NO_INVENTORY_DIGEST");
    check((input) => { delete input.site.reportFacts.rulesetVersion; }, "NO_RULESET_VERSION");
    check((input) => { input.site.reportFacts.rulesetVersion = "0".repeat(64); }, "RULESET_CHANGED");
    check((input) => { input.site.reportFacts = null; }, "NO_REPORT_FACTS");
    check((input) => { input.site.reportFacts.version = 1; }, "OLD_REPORT_FORMAT");
    check((input) => { input.site.reportFacts.inspection.complete = false; }, "STORED_INSPECTION_INCOMPLETE");
    check((input) => { input.site.autoColour = null; }, "NO_AUTO_COLOUR");
    check((input) => { input.site.autoColour = "GREY"; input.site.colour = "GREY"; }, "AUTO_COLOUR_GREY");
    check((input) => { input.signs.push({ siteId: input.site.id, fileId: js(input).id, checkId: "R3", level: "RED", shortEvidence: "app.js:1:1 x", contentSha256: js(input).contentSha256 }); }, "AUTO_COLOUR_CHANGED");
    check((input) => { input.site.colour = "RED"; }, "EFFECTIVE_COLOUR_MISMATCH");
    check((input) => { input.site.overrideColour = "YELLOW"; }, "EFFECTIVE_COLOUR_MISMATCH");
    // Missing version or digest never skips, even with every other condition met.
    check((input) => { input.site.reportFacts.rulesetVersion = ""; input.site.reportFacts.inventoryDigest = ""; }, "NO_RULESET_VERSION");
  });
});

test("14. a later successful current-hash run resolves an earlier failure; the reverse does not", () => {
  const files = [{ id: 1, contentSha256: "a".repeat(64) }];
  const run = (status, ranAt, hash = "a".repeat(64)) => ({ fileId: 1, checkId: "R1", contentSha256: hash, status, ranAt: new Date(ranAt) });
  assert.equal(effectiveCheckRuns([run("FAILED", "2026-11-01"), run("COMPLETE", "2026-11-02")], files)[0].status, "COMPLETE");
  assert.equal(effectiveCheckRuns([run("COMPLETE", "2026-11-02"), run("FAILED", "2026-11-01")], files)[0].status, "COMPLETE", "order of rows does not matter");
  assert.equal(effectiveCheckRuns([run("COMPLETE", "2026-11-01"), run("LIMITED", "2026-11-02")], files)[0].status, "LIMITED", "a newer failure is unresolved");
  assert.equal(effectiveCheckRuns([run("COMPLETE", "2026-11-02"), run("FAILED", "2026-11-02")], files)[0].status, "FAILED", "ties are conservative");
  assert.equal(effectiveCheckRuns([run("FAILED", "2026-11-01"), run("COMPLETE", "2026-11-03", "b".repeat(64))], files)[0].status, "FAILED", "a COMPLETE run for other content does not resolve a current failure");
});

test("14. a superseded failure does not block the skip after successful re-analysis", async () => {
  await withRoot("superseded", async (root) => {
    const { db, world } = scenario({ "1.2.61.tape": cleanSite() });
    await scan({ db, world, root });
    const base = await snapshot(db, "1.2.61.tape");
    const js = base.files.find((file) => file.path === "app.js");
    const failedEarlier = { ...base.checkRuns.find((run) => run.fileId === js.id && run.checkId === "R1"), status: "FAILED", ranAt: new Date("2000-01-01") };
    assert.equal(isSafelyUnchanged({ ...base, checkRuns: [failedEarlier, ...base.checkRuns], phase3Result: completePhase3 }).safe, true);
    const failedLater = { ...failedEarlier, ranAt: new Date("2999-01-01") };
    assert.equal(isSafelyUnchanged({ ...base, checkRuns: [...base.checkRuns, failedLater], phase3Result: completePhase3 }).safe, false);
  });
});

// ---------------------------------------------------------------- 9–12. change detection

test("9. a ruleset version change forces re-analysis", async () => {
  await withRoot("ruleset", async (root) => {
    const { db, world } = scenario({ "1.2.70.tape": cleanSite() });
    await scan({ db, world, root });
    siteRow(db, "1.2.70.tape").reportFacts.rulesetVersion = "previous-ruleset";
    let rated = 0;
    await scan({ db, world, root, rate: async (input) => { rated += 1; return rateSite(input); } });
    assert.equal(rated, 1);
    assert.equal(siteRow(db, "1.2.70.tape").reportFacts.rulesetVersion, currentRulesetVersion());

    // The version follows source changes anywhere in the import closure.
    const fakeRoot = path.join(root, "ruleset-project");
    await mkdir(path.join(fakeRoot, "lib"), { recursive: true });
    await mkdir(path.join(fakeRoot, "config"), { recursive: true });
    await writeFile(path.join(fakeRoot, "lib", "phase4-alpha.js"), 'import { helper } from "./shared.js";\nexport const a = helper;\n');
    await writeFile(path.join(fakeRoot, "lib", "shared.js"), 'import "../config/rules.js";\nexport const helper = 1;\n');
    await writeFile(path.join(fakeRoot, "config", "rules.js"), "export const limit = 5;\n");
    assert.deepEqual(rulesetSourceFiles(fakeRoot), ["config/rules.js", "lib/phase4-alpha.js", "lib/shared.js"]);
    const v1 = computeRulesetVersion(fakeRoot);
    await writeFile(path.join(fakeRoot, "config", "rules.js"), "export const limit = 6;\n");
    assert.notEqual(computeRulesetVersion(fakeRoot), v1, "a transitive dependency change changes the version");
    await writeFile(path.join(fakeRoot, "config", "rules.js"), "export const limit = 5;\r\n");
    assert.equal(computeRulesetVersion(fakeRoot), v1, "line endings alone do not");

    const real = rulesetSourceFiles();
    for (const required of ["lib/phase4-site-rating.js", "lib/phase4-checks.js", "lib/phase4-verified-files.js", "lib/phase4-outside-references.js", "lib/phase3-files.js", "config/settings.js", "lib/phase4-y5.js", "lib/phase4-r3.js"]) {
      assert.ok(real.includes(required), `${required} is covered`);
    }
  });
});

test("10/11/12. inventory changes force re-analysis: content, a returning removed file, a new binary file", async () => {
  await withRoot("digest", async (root) => {
    const { db, world } = scenario({ "1.2.80.tape": { ...cleanSite(), "extra.js": "const y = 2;\n" } });
    await scan({ db, world, root });
    let rated = 0;
    const counting = async (input) => { rated += 1; return rateSite(input); };

    // 10. Changed content.
    world["1.2.80.tape"].files["app.js"] = `${CLEAN_JS}// v2\n`;
    const changed = await scan({ db, world, root, rate: counting });
    assert.equal(rated, 1);
    assert.equal(changed.counters.sitesInventoryChanged, 1);
    await scan({ db, world, root, rate: counting });
    assert.equal(rated, 1, "then skipped again");

    // 11. A file removed, then returning with the same fingerprint.
    const extra = world["1.2.80.tape"].files["extra.js"];
    delete world["1.2.80.tape"].files["extra.js"];
    await scan({ db, world, root, rate: counting });
    assert.equal(rated, 2);
    assert.equal(db.state.files.find((file) => file.path === "extra.js").changeStatus, "REMOVED");
    world["1.2.80.tape"].files["extra.js"] = extra;
    const returned = await scan({ db, world, root, rate: counting });
    assert.equal(rated, 3, "the returning file is a current inventory change");
    assert.equal(returned.counters.sitesInventoryChanged, 0, "even though Phase 3 sees an unchanged fingerprint");
    await scan({ db, world, root, rate: counting });
    assert.equal(rated, 3);

    // 12. A new binary file: never downloaded, still a change.
    world["1.2.80.tape"].files["logo.png"] = new Uint8Array([137, 80, 78, 71]);
    const calls = [];
    await scan({ db, world, root, rate: counting, calls });
    assert.equal(rated, 4);
    assert.equal(calls.some((call) => call.endsWith("logo.png")), false, "binary content is not downloaded");
    assert.equal(siteRow(db, "1.2.80.tape").autoColour, "GREEN", "a binary skip alone is not GREY");

    // Removed rows stay as history and never enter the digest.
    const withRemoved = [{ id: 1, path: "a.js", changeStatus: "REMOVED", fingerprint: "1" }, { id: 2, path: "b.js", changeStatus: "UNCHANGED", fingerprint: "2" }];
    assert.equal(computeInventoryDigest(withRemoved), computeInventoryDigest([withRemoved[1]]));
    assert.notEqual(computeInventoryDigest([{ ...withRemoved[0], changeStatus: "UNCHANGED" }, withRemoved[1]]), computeInventoryDigest([withRemoved[1]]));
    assert.equal(computeInventoryDigest([...withRemoved].reverse()), computeInventoryDigest(withRemoved), "order-independent");
  });
});

// ---------------------------------------------------------------- 15–18. rating rules preserved

test("15/16. inactive, empty and incomplete inventories are re-rated and never GREEN", async () => {
  await withRoot("grey", async (root) => {
    const { db, world } = scenario({ "1.2.90.tape": cleanSite(), "1.2.91.tape": {}, "1.2.92.tape": cleanSite(), "1.2.93.tape": cleanSite() });
    world["1.2.92.tape"].truncated = true;
    world["1.2.93.tape"].files["app.js"] = { content: CLEAN_JS, sha: `0x${"c".repeat(64)}` }; // fingerprint mismatch
    await scan({ db, world, root });
    assert.equal(siteRow(db, "1.2.90.tape").autoColour, "GREEN");
    for (const address of ["1.2.91.tape", "1.2.92.tape", "1.2.93.tape"]) assert.equal(siteRow(db, address).autoColour, "GREY", address);
    assert.equal(siteRow(db, "1.2.91.tape").inventoryStatus, "EMPTY");
    assert.equal(siteRow(db, "1.2.92.tape").inventoryStatus, "PARTIAL");
    assert.equal(db.state.files.find((file) => file.siteId === 4 && file.path === "app.js").storagePath ?? null, null, "mismatched content is never stored");

    world["1.2.90.tape"].status = "unpaid";
    let rated = 0;
    await scan({ db, world, root, rate: async (input) => { rated += 1; return rateSite(input); } });
    assert.ok(rated >= 1);
    assert.equal(siteRow(db, "1.2.90.tape").active, false);
    assert.equal(siteRow(db, "1.2.90.tape").autoColour, "GREY", "an inactive site is re-rated, not skipped");
  });
});

test("17/18. RED, YELLOW and override precedence are unchanged and fullyOnChain is never YES", async () => {
  await withRoot("precedence", async (root) => {
    const { db, world } = scenario(
      { "1.2.100.tape": cleanSite(), "1.2.101.tape": { "index.html": CLEAN_HTML, "app.js": EXTERNAL_FETCH }, "1.2.102.tape": { "index.html": CLEAN_HTML, "swap.js": HIJACK, "app.js": EXTERNAL_FETCH }, "1.2.103.tape": { "index.html": CLEAN_HTML, "swap.js": HIJACK } },
      { "1.2.103.tape": { overrideColour: "GREEN", overrideNote: "false positive", colour: "GREEN" } },
    );
    const reports = [];
    await scan({ db, world, root, rate: async (input) => { const out = await rateSite(input); reports.push(out.report); return out; } });
    assert.deepEqual(["1.2.100.tape", "1.2.101.tape", "1.2.102.tape", "1.2.103.tape"].map((address) => siteRow(db, address).autoColour), ["GREEN", "YELLOW", "RED", "RED"]);
    assert.equal(siteRow(db, "1.2.103.tape").colour, "GREEN");
    assert.deepEqual(GATEWAY_EVIDENCE_SOURCES, []);
    assert.equal(reports.length, 4);
    for (const report of reports) assert.notEqual(report.facts.fullyOnChain.status, "YES");
    for (const site of db.state.sites) assert.notEqual(site.reportFacts.facts.fullyOnChain.status, "YES");
  });
});

// ---------------------------------------------------------------- 19–21. lock and stale scans

test("19. a second process cannot acquire the lock and creates no Scan row", async () => {
  await withRoot("lock", async (root) => {
    const { db, world } = scenario({ "1.2.110.tape": cleanSite() });
    const server = fakeLockServer();
    const first = server.createLock();
    await first.acquire();
    const result = await scan({ db, world, root, lock: server.createLock() });
    assert.equal(result.status, "NOT_STARTED");
    assert.equal(result.code, LOCK_HELD_ELSEWHERE);
    assert.equal(db.state.scans.length, 0);
    assert.equal(db.state.siteUpdates.length, 0, "nothing was read or rated");
    assert.equal(server.holder, first, "the running scan keeps its lock");
    await first.release();
    const later = await scan({ db, world, root, lock: server.createLock() });
    assert.equal(later.status, "COMPLETE");
    assert.equal(server.holder, null, "released in finally");
  });
});

test("20. losing the lock aborts the scan before more sites are processed", async () => {
  await withRoot("lost", async (root) => {
    const sites = Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`1.2.${120 + index}.tape`, cleanSite()]));
    const { db, world } = scenario(sites);
    const lock = fakeLockServer().createLock({ loseAfterChecks: 6 });
    let rated = 0;
    const result = await scan({ db, world, root, lock, rate: async (input) => { rated += 1; return rateSite(input); } });
    assert.equal(result.status, "FAILED");
    assert.equal(result.abort.code, LOCK_LOST);
    assert.equal(result.counters.fatalErrors, 1);
    assert.ok(rated < 5, `stopped early (${rated} rated)`);
    const row = db.state.scans.at(-1);
    assert.equal(row.status, "FAILED");
    assert.ok(row.endedAt instanceof Date);
    assert.ok(lock.released);
    const unrated = db.state.sites.filter((site) => !site.reportFacts);
    assert.ok(unrated.length >= 1, "sites after the loss were not touched");
  });
});

test("21. stale RUNNING scans are marked ABANDONED", async () => {
  await withRoot("stale", async (root) => {
    const { db, world } = scenario({ "1.2.130.tape": cleanSite() });
    db.state.scans.push({ id: 1, status: "RUNNING", scanType: "FILE_READ", startedAt: new Date("2026-11-01") }, { id: 2, status: "COMPLETE", scanType: "DISCOVERY" });
    const result = await scan({ db, world, root });
    assert.equal(db.state.scans[0].status, "ABANDONED");
    assert.ok(db.state.scans[0].endedAt instanceof Date);
    assert.equal(db.state.scans[1].status, "COMPLETE", "finished scans are untouched");
    assert.equal(db.state.scans.at(-1).status, "COMPLETE", "the new scan is not abandoned");
    assert.equal(result.counters.abandonedScans, 1);
  });
});

// ---------------------------------------------------------------- lock implementation (fake pg client)

function fakePgServer() {
  const server = { locks: new Map(), connections: 0, clients: [], pidShift: 0, transactionPooler: false, refuseConnect: false };
  class FakeClient {
    constructor(config) {
      this.config = config;
      this.handlers = {};
      this.pid = ++server.connections;
      this.ended = false;
      this.queries = [];
      server.clients.push(this);
    }
    on(event, handler) { this.handlers[event] = handler; }
    async connect() { if (server.refuseConnect) throw new Error(`connect ECONNREFUSED ${this.config.connectionString}`); }
    async query(text, params) {
      if (this.ended) throw new Error("Client was closed");
      this.queries.push(text);
      const key = params.join(":");
      if (/pg_try_advisory_lock/.test(text)) {
        if (server.locks.has(key) && server.locks.get(key) !== this.pid) return { rows: [{ locked: false }] };
        server.locks.set(key, this.pid);
        return { rows: [{ locked: true }] };
      }
      if (/pg_backend_pid\(\) AS pid/.test(text)) {
        // A transaction pooler serves the next statement from another backend.
        const pid = this.pid + server.pidShift + (server.transactionPooler ? 1000 : 0);
        return { rows: [{ pid, held: server.locks.get(key) === pid }] };
      }
      if (/pg_advisory_unlock/.test(text)) {
        if (server.locks.get(key) === this.pid) server.locks.delete(key);
        return { rows: [{ pg_advisory_unlock: true }] };
      }
      throw new Error("unexpected query");
    }
    async end() {
      this.ended = true;
      for (const [key, pid] of server.locks) if (pid === this.pid) server.locks.delete(key);
      this.handlers.end?.();
    }
    emitError(message) {
      this.handlers.error?.(new Error(message));
    }
  }
  server.Client = FakeClient;
  return server;
}

const LOCK_URL = "postgresql://scanner:s3cret@db.example:5432/tapeverdict";

test("lock: acquisition stores the backend PID, a second acquisition is refused, release unlocks and closes", async () => {
  const server = fakePgServer();
  const a = createPgScanLock({ connectionString: LOCK_URL, Client: server.Client });
  const b = createPgScanLock({ connectionString: LOCK_URL, Client: server.Client });
  await a.acquire();
  assert.equal(a.backendPid(), server.clients[0].pid, "the backend PID is captured at acquisition");
  assert.ok(server.clients[0].queries.some((text) => /pg_backend_pid\(\) AS pid/.test(text)));
  await assert.rejects(b.acquire(), (error) => error.code === LOCK_HELD_ELSEWHERE);
  assert.equal(server.clients[1].ended, true, "the refused attempt closes its connection");
  await a.assertHeld();
  await a.release();
  assert.ok(server.clients[0].queries.some((text) => /pg_advisory_unlock/.test(text)), "unlocked while the connection was usable");
  assert.equal(server.clients[0].ended, true, "and the dedicated client is closed");
  assert.equal(server.locks.size, 0);
  await assert.rejects(a.assertHeld(), (error) => error.code === LOCK_LOST);
  await assert.rejects(a.acquire(), (error) => error.code === LOCK_LOST, "an instance is single-use");
  const c = createPgScanLock({ connectionString: LOCK_URL, Client: server.Client });
  await c.acquire();
  await c.release();
  assert.deepEqual(SCAN_LOCK_KEYS, [1414939732, 5]);
});

test("lock: exact ownership, backend PID, connection error and end are each detected, permanently, with no reconnect", async () => {
  const cases = {
    "lock no longer granted": (server, client) => { server.locks.clear(); },
    "backend PID changed": (server) => { server.pidShift = 7; },
    "connection error": (server, client) => client.emitError("terminating connection due to administrator command"),
    "connection ended": (server, client) => client.handlers.end(),
  };
  for (const [label, breakIt] of Object.entries(cases)) {
    const server = fakePgServer();
    const lock = createPgScanLock({ connectionString: LOCK_URL, Client: server.Client });
    await lock.acquire();
    await lock.assertHeld();
    const client = server.clients[0];
    breakIt(server, client);
    await assert.rejects(lock.assertHeld(), (error) => error.code === LOCK_LOST, label);
    assert.equal(lock.isLost(), true, label);
    assert.ok(lock.lostReason(), label);
    // Restore every server-side condition: the instance stays invalid.
    server.pidShift = 0;
    if (!client.ended) server.locks.set(SCAN_LOCK_KEYS.join(":"), client.pid);
    await assert.rejects(lock.assertHeld(), (error) => error.code === LOCK_LOST, `${label}: permanent`);
    await assert.rejects(lock.acquire(), (error) => error.code === LOCK_LOST, `${label}: no reacquisition`);
    assert.equal(server.clients.length, 1, `${label}: no reconnect`);
    const queriesBefore = client.queries.filter((text) => /pg_advisory_unlock/.test(text)).length;
    await lock.release();
    assert.equal(client.ended, true, `${label}: the client is closed`);
    assert.equal(client.queries.filter((text) => /pg_advisory_unlock/.test(text)).length, queriesBefore, `${label}: no unlock on an invalid connection`);
  }
});

test("lock: pooled endpoints fail closed and nothing leaks the connection string", async () => {
  const server = fakePgServer();
  server.transactionPooler = true;
  const pooled = createPgScanLock({ connectionString: LOCK_URL, Client: server.Client });
  await assert.rejects(pooled.acquire(), (error) => error.code === LOCK_NOT_CONFIGURED);
  assert.ok(server.clients[0].queries.some((text) => /pg_advisory_unlock/.test(text)), "best-effort unlock before closing");
  assert.equal(server.locks.size, 0);
  server.transactionPooler = false;

  server.refuseConnect = true;
  const refused = createPgScanLock({ connectionString: LOCK_URL, Client: server.Client });
  await assert.rejects(refused.acquire(), (error) => error.code === LOCK_LOST && !/s3cret|db\.example/.test(error.message));
  server.refuseConnect = false;

  assert.throws(() => resolveLockConnectionString({}), (error) => error.code === LOCK_NOT_CONFIGURED);
  for (const url of [
    "postgresql://u:p@host:6432/db",
    "postgresql://u:p@host:6543/db",
    "postgresql://u:p@ep-name-pooler.region.aws.neon.tech/db",
    "postgresql://u:p@aws-0-region.pooler.supabase.com:5432/db",
    "postgresql://u:p@mydb.proxy-abc.us-east-1.rds.amazonaws.com/db",
    "postgresql://u:p@pgbouncer.internal/db",
    "postgres://u:p@host/db?pgbouncer=true",
    "postgres://u:p@host/db?pool_mode=transaction",
    "mysql://u:p@host/db",
    "not a url",
  ]) {
    assert.throws(() => resolveLockConnectionString({ SCAN_LOCK_DATABASE_URL: url }), (error) => error.code === LOCK_NOT_CONFIGURED && !error.message.includes("u:p"), url);
  }
  assert.equal(resolveLockConnectionString({ SCAN_LOCK_DATABASE_URL: LOCK_URL }), LOCK_URL);
  assert.throws(() => createScanLockFromEnv({}), (error) => error.code === LOCK_NOT_CONFIGURED);
});

test("lock: a failed acquisition creates no Scan row, and losing the real lock mid-scan aborts the scan", async () => {
  await withRoot("pglock", async (root) => {
    // Held elsewhere, and not configured: nothing is recorded.
    const server = fakePgServer();
    const holder = createPgScanLock({ connectionString: LOCK_URL, Client: server.Client });
    await holder.acquire();
    const first = scenario({ "1.2.190.tape": cleanSite() });
    const refused = await scan({ ...first, root, lock: createPgScanLock({ connectionString: LOCK_URL, Client: server.Client }) });
    assert.equal(refused.status, "NOT_STARTED");
    assert.equal(first.db.state.scans.length, 0);
    const unconfigured = await scan({ ...first, root, lock: createPgScanLock({ connectionString: undefined, Client: server.Client }) });
    assert.equal(unconfigured.status, "NOT_STARTED");
    assert.equal(unconfigured.code, LOCK_NOT_CONFIGURED);
    assert.equal(first.db.state.scans.length, 0);
    assert.equal(first.db.state.siteUpdates.length, 0);
    await holder.release();

    // The backend changes after the first site is rated: the scan stops.
    const sites = Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`1.2.${191 + index}.tape`, cleanSite()]));
    const second = scenario(sites);
    const lock = createPgScanLock({ connectionString: LOCK_URL, Client: server.Client });
    let rated = 0;
    const result = await scan({
      ...second, root, lock,
      rate: async (input) => {
        rated += 1;
        const out = await rateSite(input);
        server.pidShift = 3;
        return out;
      },
    });
    server.pidShift = 0;
    assert.equal(rated, 1, "no site is rated after the lock is lost");
    assert.equal(result.status, "FAILED");
    assert.equal(result.abort.code, LOCK_LOST);
    assert.match(result.abort.message, /different backend/);
    assert.equal(second.db.state.scans.at(-1).status, "FAILED");
    assert.equal(server.clients.at(-1).ended, true, "the lock client is closed");
    assert.equal(second.db.state.sites.filter((site) => site.reportFacts).length, 1);
  });
});

test("standalone Phase 2 and Phase 3 commands share the lock contract; library functions never lock", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");
  for (const file of ["scripts/phase2-discover.js", "scripts/phase3-read-files.js", "scripts/phase5-scan.js"]) {
    const source = await read(file);
    assert.match(source, /import \{[^}]*createScanLockFromEnv[^}]*\} from "\.\.\/lib\/phase5-lock\.js"/, `${file} uses the shared lock`);
    assert.doesNotMatch(source, /\bcolour\s*:/, `${file} never writes a colour`);
  }
  const phase2 = await read("scripts/phase2-discover.js");
  assert.ok(phase2.indexOf("await lock.acquire()") > 0 && phase2.indexOf("await lock.acquire()") < phase2.indexOf("prisma.scan.create"), "Phase 2 locks before creating its Scan row");
  assert.match(phase2, /assertCanWrite: \(\) => lock\.assertHeld\(\)/, "Phase 2 checks the lock before writing sites");
  const phase3 = await read("scripts/phase3-read-files.js");
  assert.ok(phase3.indexOf("await lock.acquire()") > 0 && phase3.indexOf("await lock.acquire()") < phase3.indexOf("prisma.scan.create"), "Phase 3 locks before creating its Scan row");
  assert.match(phase3, /if \(lock\) await lock\.assertHeld\(\);/, "Phase 3 checks the lock before each site");
  assert.match(phase3, /shouldStop: \(\) => interrupted \|\| lockLost\(\)/);
  for (const file of ["lib/phase2-run.js", "lib/phase3-reader.js", "lib/phase4-site-rating.js", "lib/phase5-scan.js"]) {
    const source = await read(file);
    assert.doesNotMatch(source, /createScanLockFromEnv|createPgScanLock|pg_try_advisory_lock/, `${file} takes no nested lock`);
  }
  assert.match(await read("lib/phase5-scan.js"), /assertCanWrite: \(\) => lock\.assertHeld\(\)/, "Phase 5 passes its lock check into discovery");
});

// ---------------------------------------------------------------- 22. error samples

test("22. error samples are bounded, sanitized and redacted", async () => {
  const samples = new ErrorSamples();
  for (let index = 0; index < 150; index += 1) samples.add({ stage: "RATING", message: `failure ${index}` });
  assert.equal(samples.count, 150);
  assert.equal(samples.samples.length, 100);

  const dirty = sanitizeText("line1\nline2\u202e\u0000 postgresql://user:pw@host:5432/db password=hunter2 Bearer abc.def token: xyz " + "x".repeat(500));
  assert.doesNotMatch(dirty, /[\n\u0000\u202e]/);
  assert.doesNotMatch(dirty, /user:pw|hunter2|abc\.def|xyz/);
  assert.match(dirty, /\[redacted-database-url\]/);
  assert.ok(dirty.length <= 300);
  assert.match(sanitizeText(`key ${"ab".repeat(32)}`), /\[redacted-hex\]/);

  await withRoot("samples", async (root) => {
    const sites = Object.fromEntries(Array.from({ length: 3 }, (_, index) => [`1.2.${140 + index}.tape`, cleanSite()]));
    const { db, world } = scenario(sites);
    for (const address of Object.keys(sites)) world[address].resolveError = `fail\u0007 postgres://root:toor@10.0.0.1/db ${"y".repeat(800)}`;
    await scan({ db, world, root });
    const errors = db.state.scans.at(-1).errors;
    assert.ok(errors.samples.length <= 100);
    for (const sample of errors.samples) {
      assert.ok(sample.message.length <= 300);
      assert.doesNotMatch(JSON.stringify(sample), /toor|10\.0\.0\.1|\u0007|stack/);
    }
  });
});

// ---------------------------------------------------------------- 23. interrupt and fatal failure

test("23. an interrupt or a fatal failure still finalizes the Scan record", async () => {
  await withRoot("finalize", async (root) => {
    const sites = Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`1.2.${150 + index}.tape`, cleanSite()]));
    const { db, world } = scenario(sites);
    let handled = 0;
    const result = await scan({
      db, world, root,
      isInterrupted: () => handled >= 1,
      rate: async (input) => { handled += 1; return rateSite(input); },
    });
    assert.equal(result.status, "PARTIAL");
    assert.equal(result.interrupted, true);
    assert.equal(result.counters.sitesRated, 1);
    const row = db.state.scans.at(-1);
    assert.equal(row.status, "PARTIAL");
    assert.ok(row.endedAt instanceof Date);
    assert.equal(row.details.interrupted, true);

    const broken = scenario({ "1.2.160.tape": cleanSite() });
    broken.db.site.findMany = async () => { throw new Error("relation \"Site\" does not exist"); };
    const lock = fakeLockServer().createLock();
    const fatal = await scan({ db: broken.db, world: broken.world, root, lock });
    assert.equal(fatal.status, "FAILED");
    assert.equal(broken.db.state.scans.at(-1).status, "FAILED");
    assert.ok(broken.db.state.scans.at(-1).endedAt instanceof Date);
    assert.ok(lock.released, "the lock is released after a fatal failure");

    // A database that disappears mid-scan aborts instead of failing site after site.
    const vanishing = scenario(Object.fromEntries(Array.from({ length: 4 }, (_, index) => [`1.2.${170 + index}.tape`, cleanSite()])));
    let reads = 0;
    const result2 = await scan({
      db: vanishing.db, world: vanishing.world, root,
      readSite: async () => {
        reads += 1;
        vanishing.db.scan.findUnique = async () => { throw new Error("Connection terminated unexpectedly"); };
        throw new Error("Connection terminated unexpectedly");
      },
    });
    assert.equal(result2.status, "FAILED");
    assert.equal(result2.abort.code, "DATABASE_UNAVAILABLE");
    assert.equal(reads, 1, "no further sites after the database became unavailable");
  });
});

// ---------------------------------------------------------------- scope

test("scoped runs skip discovery and never claim a full inventory scan", async () => {
  await withRoot("scope", async (root) => {
    const { db, world } = scenario({ "1.2.180.tape": cleanSite(), "1.2.181.tape": cleanSite() });
    let discovered = 0;
    const one = await scan({ db, world, root, options: { site: "1.2.181.tape" }, discover: async () => { discovered += 1; return noDiscovery(); } });
    assert.equal(discovered, 0);
    assert.equal(one.scope.type, "SITE");
    assert.equal(one.scope.fullInventory, false);
    assert.equal(one.discovery.status, "SKIPPED_SCOPED");
    assert.equal(one.counters.sitesSelected, 1);
    assert.equal(one.scanType, "SCOPED");
    const siteRow = db.state.scans.at(-1);
    assert.equal(siteRow.scanType, "SCOPED", "a single-site run is never FULL");
    assert.deepEqual(siteRow.details.scope, { type: "SITE", fullInventory: false, site: "1.2.181.tape", limit: null, skipUnchanged: true });
    const limited = await scan({ db, world, root, options: { limit: 1 } });
    assert.equal(limited.scope.type, "LIMIT");
    assert.equal(limited.counters.sitesSelected, 1);
    const limitRow = db.state.scans.at(-1);
    assert.equal(limitRow.scanType, "SCOPED", "a limited run is never FULL");
    assert.deepEqual(limitRow.details.scope, { type: "LIMIT", fullInventory: false, site: null, limit: 1, skipUnchanged: true });
    const scopedNoSkip = await scan({ db, world, root, options: { site: "1.2.180.tape", skip: false } });
    assert.equal(scopedNoSkip.scanType, "SCOPED", "--no-skip does not make a scoped run full");
    assert.equal(db.state.scans.at(-1).scanType, "SCOPED");
    assert.equal(db.state.scans.at(-1).details.scope.skipUnchanged, false);
    await assert.rejects(scan({ db, world, root, options: { concurrency: 9 } }), /concurrency/);
    await assert.rejects(scan({ db, world, root, options: { site: "not-a-site" } }), /canonical/);
    const missing = await scan({ db, world, root, options: { site: "9.2.9.tape" } });
    assert.equal(missing.status, "FAILED");
  });
});

test("Phase 2 keeps DISCOVERY and Phase 3 keeps FILE_READ", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (file) => readFile(new URL(`../${file}`, import.meta.url), "utf8");
  const schema = await read("prisma/schema.prisma");
  assert.match(schema, /scanType\s+String\s+@default\("DISCOVERY"\)/, "DISCOVERY is the schema default");
  const phase2 = await read("scripts/phase2-discover.js");
  const create2 = phase2.slice(phase2.indexOf("prisma.scan.create"), phase2.indexOf("});", phase2.indexOf("prisma.scan.create")));
  assert.match(create2, /status: "RUNNING"/);
  assert.doesNotMatch(create2, /scanType/, "Phase 2 relies on the DISCOVERY default");
  assert.doesNotMatch(phase2, /scanType/, "Phase 2 never sets another type");
  const phase3 = await read("scripts/phase3-read-files.js");
  assert.match(phase3, /scanType: "FILE_READ"/);
  assert.equal((phase3.match(/scanType:/g) ?? []).length, 1, "Phase 3 sets only FILE_READ");
  assert.doesNotMatch(await read("lib/phase2-run.js"), /scanType|prisma\.scan\./, "the discovery library writes no Scan row");
});

test("rating signature ignores timestamps but sees colour, facts and identity changes", () => {
  const base = { colour: "GREEN", autoColour: "GREEN", inventoryStatus: "COMPLETE", reportFacts: { version: 2, facts: { lastChecked: new Date(1), fullyOnChain: { status: "UNKNOWN" } }, inventoryDigest: "d", rulesetVersion: "r" } };
  const later = structuredClone(base);
  later.reportFacts.facts.lastChecked = new Date(2);
  assert.equal(ratingSignature(later), ratingSignature(base));
  assert.notEqual(ratingSignature({ ...base, autoColour: "RED" }), ratingSignature(base));
  assert.notEqual(ratingSignature({ ...base, reportFacts: { ...base.reportFacts, inventoryDigest: "e" } }), ratingSignature(base));
  assert.equal(REQUIRED_CHECK_IDS.length, 9);
});

// ---------------------------------------------------------------- status semantics

test("expected content outcomes make sites GREY but the scan COMPLETE; nothing is reclassified as verified", async () => {
  await withRoot("content", async (root) => {
    const big = "x".repeat(2000);
    const { db, world } = scenario({
      "1.2.200.tape": { "index.html": CLEAN_HTML, "app.js": { content: CLEAN_JS, sha: `0x${"c".repeat(64)}` } }, // fingerprint mismatch
      "1.2.201.tape": { "index.html": CLEAN_HTML, "app.js": { content: CLEAN_JS, getStatus: "incomplete" } }, // the 10.2.4.tape kind of outcome
      "1.2.202.tape": { "index.html": CLEAN_HTML, "notes.txt": "plain text" }, // unsupported
      "1.2.203.tape": { "index.html": CLEAN_HTML, "big.js": big }, // too large
      "1.2.204.tape": { "index.html": CLEAN_HTML, "app.js": { content: CLEAN_JS, sha: `0x${"0".repeat(64)}` } }, // missing fingerprint (zero hash)
      "1.2.205.tape": { "index.html": CLEAN_HTML, "app.js": new Uint8Array([0x63, 0xc3, 0x28]) }, // invalid UTF-8
      "1.2.206.tape": { "index.html": CLEAN_HTML, "logo.png": new Uint8Array([137, 80, 78, 71]) }, // binary only
    });
    const result = await runScan({ prisma: db, kernel: fakeKernel(world), rpc: {}, projectRoot: root, lock: fakeLockServer().createLock(), options: { concurrency: 2 }, discover: noDiscovery, verifyTrust: trustOk, maxTextFileBytes: 1000 });
    assert.equal(result.status, "COMPLETE", JSON.stringify(result.errors));
    assert.equal(result.counters.siteErrors, 0);
    assert.equal(result.counters.sitesWithRetrievalIssues, 0);
    assert.equal(result.counters.sitesWithContentIssues, 6);
    assert.equal(result.counters.filesWithContentIssues, 6);
    assert.equal(result.counters.sitesIncomplete, 6);
    assert.equal(db.state.scans.at(-1).errors, null, "content outcomes are not errors");
    const statusOf = (address, filePath) => db.state.files.find((file) => file.siteId === siteRow(db, address).id && file.path === filePath).downloadStatus;
    assert.deepEqual(
      [statusOf("1.2.200.tape", "app.js"), statusOf("1.2.201.tape", "app.js"), statusOf("1.2.202.tape", "notes.txt"), statusOf("1.2.203.tape", "big.js"), statusOf("1.2.204.tape", "app.js"), statusOf("1.2.205.tape", "app.js"), statusOf("1.2.206.tape", "logo.png")],
      ["INTEGRITY_FAILED", "INCOMPLETE", "SKIPPED_UNSUPPORTED", "SKIPPED_TOO_LARGE", "MISSING_FINGERPRINT", "INVALID_UTF8", "SKIPPED_BINARY"],
    );
    for (const address of ["1.2.200.tape", "1.2.201.tape", "1.2.202.tape", "1.2.203.tape", "1.2.204.tape", "1.2.205.tape"]) {
      assert.equal(siteRow(db, address).autoColour, "GREY", address);
    }
    assert.equal(siteRow(db, "1.2.206.tape").autoColour, "GREEN", "a binary skip alone is not GREY");
    for (const address of ["1.2.200.tape", "1.2.201.tape"]) {
      const file = db.state.files.find((entry) => entry.siteId === siteRow(db, address).id && entry.path === "app.js");
      assert.notEqual(file.integrityStatus, "VERIFIED");
      assert.equal(file.storagePath ?? null, null, `${address}: unverified content is never stored`);
    }
  });
});

test("operational failures make the scan PARTIAL and are counted once per site", async () => {
  await withRoot("operational", async (root) => {
    const { db, world } = scenario({
      "1.2.210.tape": { "index.html": CLEAN_HTML, "app.js": { content: CLEAN_JS, getThrows: "socket hang up" } }, // unexpected retrieval exception
      "1.2.211.tape": cleanSite(), // reconciliation failure
      "1.2.212.tape": { "index.html": CLEAN_HTML, "app.js": { content: CLEAN_JS, getThrows: "timeout" } }, // retrieval failure + rating exception
      "1.2.213.tape": cleanSite(), // healthy
    });
    const brokenSiteId = siteRow(db, "1.2.211.tape").id;
    const upsert = db.file.upsert;
    db.file.upsert = async (args) => {
      if (args.where.siteId_path.siteId === brokenSiteId) throw new Error("deadlock detected");
      return upsert(args);
    };
    const result = await scan({
      db, world, root,
      rate: async (input) => {
        if (input.siteRecord.address === "1.2.212.tape") throw new Error("rating crashed");
        return rateSite(input);
      },
    });
    assert.equal(result.status, "PARTIAL");
    assert.equal(result.counters.sitesWithRetrievalIssues, 2);
    assert.equal(result.counters.filesWithRetrievalFailures, 2);
    assert.equal(result.counters.siteErrors, 3, "three sites had operational failures; one site with two failures counts once");
    assert.equal(result.counters.sitesWithContentIssues, 0);
    const samples = db.state.scans.at(-1).errors.samples.map((sample) => `${sample.stage}:${sample.address}:${sample.code ?? ""}`);
    assert.ok(samples.includes("RETRIEVAL:1.2.210.tape:FAILED_RETRIEVAL"));
    assert.ok(samples.includes("INVENTORY:1.2.211.tape:RECONCILIATION_FAILED"));
    assert.ok(samples.includes("RETRIEVAL:1.2.212.tape:FAILED_RETRIEVAL"));
    assert.ok(samples.includes("RATING:1.2.212.tape:"));
    assert.equal(siteRow(db, "1.2.213.tape").autoColour, "GREEN");
    assert.equal(siteRow(db, "1.2.211.tape").inventoryStatus, "RECONCILIATION_FAILED");
  });
});

test("ruleset version covers multi-line imports and third-party package versions, and ignores import-like text", async () => {
  await withRoot("ruleset-deps", async (root) => {
    await mkdir(path.join(root, "lib"), { recursive: true });
    await mkdir(path.join(root, "node_modules", "fake-parser"), { recursive: true });
    await writeFile(path.join(root, "lib", "phase4-beta.js"), [
      "import {",
      "  helper,",
      '} from "./multi.js";',
      'import parse from "fake-parser";',
      'import { readFileSync } from "node:fs";',
      'const text = token.value === "import" && next === "./not-a-file.js";',
      "export const b = helper;",
      "",
    ].join("\n"));
    await writeFile(path.join(root, "lib", "multi.js"), "export const helper = 1;\n");
    await writeFile(path.join(root, "node_modules", "fake-parser", "package.json"), JSON.stringify({ name: "fake-parser", version: "1.0.0" }));
    assert.deepEqual(rulesetSourceFiles(root), ["lib/multi.js", "lib/phase4-beta.js"]);
    assert.deepEqual(rulesetPackageVersions(root), { "fake-parser": "1.0.0" });
    const v1 = computeRulesetVersion(root);
    await writeFile(path.join(root, "node_modules", "fake-parser", "package.json"), JSON.stringify({ name: "fake-parser", version: "1.0.1" }));
    assert.notEqual(computeRulesetVersion(root), v1, "a dependency upgrade changes the version");
    assert.deepEqual(rulesetPackageVersions(), { dotenv: JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../node_modules/dotenv/package.json", import.meta.url), "utf8")).version });
  });
});

// ---------------------------------------------------------------- factory trust boundary

const trustFailure = { kind: "violation", code: "processor-unapproved", message: "cpuCount() is 455 but only 453 processors are approved", details: { count: 455 } };
const failedTrustDiscovery = async () => ({ ...(await noDiscovery()), status: "FAILED", fatalError: "Factory trust violation", failureCount: 1, trustFailure, trust: null, errors: { samples: [{ kind: "failure", context: "factory trust (violation)", reason: "processor-unapproved" }] } });
const verifiedDiscovery = (indexes) => async () => ({ ...(await noDiscovery()), trustFailure: null, trust: { verified: true, block: "4096", implementation: "0x" + "b4".repeat(20), baselineDigest: "0x" + "d1".repeat(32), approvedProcessors: indexes.length, processors: indexes.map((index) => ({ index, address: "0x" + "50".repeat(20) })) } });
const forbidden = (calls) => ({
  readSite: async (input) => { calls.push(`read:${input.siteRecord.address}`); throw new Error("Phase 3 must not run"); },
  rate: async (input) => { calls.push(`rate:${input.siteRecord.address}`); throw new Error("Phase 4 must not run"); },
});

test("trust: a discovery trust violation fails the scan before Phase 3/4 and leaves Site records untouched", async () => {
  await withRoot("trust-discovery", async (root) => {
    const { db, world } = scenario({ "1.2.30.tape": cleanSite(), "1.2.31.tape": cleanSite() });
    const before = JSON.stringify(db.state.sites);
    const calls = [];
    let verifyCalls = 0;
    const result = await scan({ db, world, root, discover: failedTrustDiscovery, ...forbidden(calls), verifyTrust: async () => { verifyCalls += 1; return { verified: true, processors: [] }; } });
    assert.equal(result.status, "FAILED");
    assert.deepEqual(calls, [], "no retrieval and no rating");
    assert.equal(verifyCalls, 0, "no further trust or site work after the discovery trust failure");
    assert.equal(JSON.stringify(db.state.sites), before, "no Site record changed");
    assert.equal(db.state.files.length, 0);
    assert.equal(result.trustFailure.code, "processor-unapproved");
    assert.equal(result.trustFailure.source, "discovery");
    assert.equal(result.trust.status, "FAILED");
    const row = db.state.scans.at(-1);
    assert.equal(row.status, "FAILED", "the Scan failure record is kept");
    assert.ok(row.endedAt instanceof Date);
    assert.equal(row.details.trust.status, "FAILED");
    assert.equal(row.details.trust.code, "processor-unapproved");
    assert.equal(row.details.discovery.trust.verified, false);
    const stored = JSON.stringify(row.errors);
    assert.match(stored, /"stage":"TRUST"/);
    assert.match(stored, /TRUST_FAILURE/);
    assert.match(stored, /"stage":"DISCOVERY"/, "discovery diagnostics are preserved");
  });
});

test("trust: a TrustError thrown by discovery is handled the same way", async () => {
  await withRoot("trust-throw", async (root) => {
    const { TrustError } = await import("../lib/phase2-trust.js");
    const { db, world } = scenario({ "1.2.32.tape": cleanSite() });
    const before = JSON.stringify(db.state.sites);
    const calls = [];
    const result = await scan({ db, world, root, discover: async () => { throw new TrustError("configuration", "baseline-digest-mismatch", "processor-baseline.json does not match its recorded digest"); }, ...forbidden(calls) });
    assert.equal(result.status, "FAILED");
    assert.deepEqual(calls, []);
    assert.equal(result.trustFailure.kind, "configuration");
    assert.equal(result.trustFailure.code, "baseline-digest-mismatch");
    assert.equal(JSON.stringify(db.state.sites), before);
  });
});

test("trust: scoped scans verify the target processor before Phase 3 and stop on failure", async () => {
  await withRoot("trust-scoped", async (root) => {
    const { db, world } = scenario({ "1.2.40.tape": cleanSite(), "1.2.41.tape": cleanSite() });
    const before = JSON.stringify(db.state.sites);
    const calls = [];
    const seen = [];
    const result = await scan({
      db, world, root, options: { site: "1.2.41.tape" }, ...forbidden(calls),
      discover: async () => { throw new Error("a scoped scan must not run discovery"); },
      verifyTrust: async ({ sites }) => { seen.push(sites.map((site) => site.address)); return { verified: false, mode: "targets", trustFailure: { kind: "violation", code: "processor-beacon", message: "Processor 41 uses unknown beacon", details: {} } }; },
    });
    assert.deepEqual(seen, [["1.2.41.tape"]], "the exact target site is verified");
    assert.equal(result.status, "FAILED");
    assert.deepEqual(calls, []);
    assert.equal(JSON.stringify(db.state.sites), before);
    assert.equal(result.trustFailure.source, "targets");
    assert.equal(result.trustFailure.code, "processor-beacon");
    assert.equal(db.state.scans.at(-1).details.trust.status, "FAILED");
    assert.equal(db.state.scans.at(-1).status, "FAILED");
  });
});

test("trust: a scoped scan proceeds only after its target verifies", async () => {
  await withRoot("trust-scoped-ok", async (root) => {
    const { db, world } = scenario({ "1.2.42.tape": cleanSite() });
    const order = [];
    const result = await scan({
      db, world, root, options: { site: "1.2.42.tape" },
      verifyTrust: async (input) => { order.push("trust"); return trustOk(input); },
      readSite: async (input) => { order.push("read"); const { processSiteFiles } = await import("../lib/phase3-reader.js"); return processSiteFiles(input); },
    });
    assert.equal(result.status, "COMPLETE");
    assert.deepEqual(order, ["trust", "read"]);
    assert.equal(result.trust.status, "VERIFIED");
    assert.equal(result.trust.source, "targets");
    assert.equal(result.trustFailure, null);
  });
});

test("trust: a verified full discovery is reused; a site outside the verified list stops the scan", async () => {
  await withRoot("trust-full", async (root) => {
    const inside = scenario({ "1.2.50.tape": cleanSite(), "2.2.51.tape": cleanSite() });
    let verifyCalls = 0;
    const ok = await scan({ db: inside.db, world: inside.world, root, discover: verifiedDiscovery([50, 51]), verifyTrust: async () => { verifyCalls += 1; return { verified: false }; } });
    assert.equal(ok.status, "COMPLETE");
    assert.equal(verifyCalls, 0, "the discovery's verified processor list is used without another RPC check");
    assert.equal(ok.trust.source, "discovery");
    assert.equal(inside.db.state.scans.at(-1).details.discovery.trust.verified, true);
    assert.equal(inside.db.state.scans.at(-1).details.discovery.trust.processors, undefined, "the verified list is not stored in the Scan row");

    const outside = scenario({ "1.2.50.tape": cleanSite(), "1.2.453.tape": cleanSite() });
    const before = JSON.stringify(outside.db.state.sites);
    const calls = [];
    const stopped = await scan({ db: outside.db, world: outside.world, root, discover: verifiedDiscovery([50]), ...forbidden(calls) });
    assert.equal(stopped.status, "FAILED");
    assert.deepEqual(calls, [], "no site is processed, including the approved one");
    assert.equal(JSON.stringify(outside.db.state.sites), before);
    assert.equal(stopped.trustFailure.code, "target-not-approved");
  });
});

test("trust: an ordinary discovery failure keeps its behaviour and verifies targets before Phase 3", async () => {
  await withRoot("trust-ordinary", async (root) => {
    const { db, world } = scenario({ "1.2.60.tape": cleanSite() });
    const seen = [];
    const result = await scan({
      db, world, root,
      discover: async () => ({ ...(await noDiscovery()), status: "FAILED", fatalError: "Expected X Layer chain ID 196, received 1", failureCount: 1, trustFailure: null, trust: null }),
      verifyTrust: async (input) => { seen.push(input.sites.map((site) => site.address)); return trustOk(input); },
    });
    assert.equal(result.status, "PARTIAL", "unchanged: known sites are still processed");
    assert.equal(result.counters.sitesRated, 1);
    assert.deepEqual(seen, [["1.2.60.tape"]]);
    assert.equal(result.trustFailure, null);
  });
});

// ---------------------------------------------------------------- Phase 9 S3: payload-graph outcomes

test("S3: a full scan carries each site's payload-graph outcome into Phase 4 and its report facts", async () => {
  await withRoot("graph", async (root) => {
    const { db, world } = scenario({ "1.2.70.tape": cleanSite(), "1.2.71.tape": cleanSite(), "1.2.72.tape": cleanSite() });
    const { processSiteFiles } = await import("../lib/phase3-reader.js");
    const result = await scan({
      db, world, root,
      readSite: async (input) => {
        const read = await processSiteFiles(input);
        if (input.siteRecord.address === "1.2.71.tape") {
          return { ...read, grey: true, graph: { status: "PARTIAL", reason: null, reasons: [{ code: "CHILD_MISSING", path: "index.html", detail: "code/x.js.gz" }], reasonCount: 1, summary: null } };
        }
        if (input.siteRecord.address === "1.2.72.tape") {
          return { ...read, grey: true, graph: { status: "PARTIAL", reason: "The payload graph stopped with an error", reasons: [{ code: "GRAPH_ERROR", path: null, detail: "synthetic failure" }], reasonCount: 1, summary: null } };
        }
        return read;
      },
      rate: (input) => rateSite(input),
    });
    const complete = siteRow(db, "1.2.70.tape");
    assert.equal(complete.autoColour, "GREEN");
    assert.equal(complete.reportFacts.facts.graph.status, "COMPLETE");
    assert.equal(complete.reportFacts.facts.graph.source, "phase3");
    const partial = siteRow(db, "1.2.71.tape");
    assert.equal(partial.autoColour, "GREY", "an incomplete graph never rates GREEN");
    assert.equal(partial.reportFacts.facts.graph.status, "PARTIAL");
    assert.ok(partial.reportFacts.inspection.incompleteReasons.some((entry) => entry.code === "PAYLOAD_GRAPH_INCOMPLETE"));
    assert.equal(siteRow(db, "1.2.72.tape").autoColour, "GREY");
    assert.equal(result.counters.sitesWithGraphIncomplete, 2);
    // A PARTIAL graph is a content outcome; only a graph error is an operational failure.
    assert.equal(result.counters.siteErrors, 1);
    const codes = db.state.scans.at(-1).errors.samples.map((sample) => `${sample.code}:${sample.address}`);
    assert.ok(codes.includes("PAYLOAD_GRAPH_ERROR:1.2.72.tape"));
    assert.equal(result.status, "PARTIAL");
  });
});

test("S3: a Phase 3 result without a graph outcome is never treated as complete", async () => {
  await withRoot("graph-missing", async (root) => {
    const { db, world } = scenario({ "1.2.73.tape": cleanSite() });
    const { processSiteFiles } = await import("../lib/phase3-reader.js");
    const result = await scan({
      db, world, root,
      readSite: async (input) => {
        const { graph, ...withoutGraph } = await processSiteFiles(input);
        assert.equal(graph.status, "COMPLETE");
        return withoutGraph;
      },
      rate: (input) => rateSite(input),
    });
    assert.equal(siteRow(db, "1.2.73.tape").autoColour, "GREY");
    assert.equal(siteRow(db, "1.2.73.tape").reportFacts.facts.graph.status, "NOT_RUN");
    assert.equal(result.counters.sitesWithGraphIncomplete, 1);
  });
});
