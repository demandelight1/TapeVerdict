// Phase 8 integration test on an ISOLATED database (never production).
//
// It writes test sites, overrides and mistake reports, so it refuses to run
// unless DATABASE_URL names a database called tapeverdict_shadow (or the one
// in PHASE8_TEST_DATABASE). It also needs a TapeVerdict server started with
// `npm start` against that same database, at TAPEVERDICT_URL, with
// TAPEVERDICT_TRUSTED_PROXY_HOPS=1 so test callers can be told apart.
// Everything it creates is deleted at the end.
//
//   DATABASE_URL=<isolated> TAPEVERDICT_URL=http://127.0.0.1:3108 node scripts/phase8-integration.js
import { createHash } from "node:crypto";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.ts";
import { persistSiteReport } from "../lib/phase4-site-rating.js";
import { runScan } from "../lib/phase5-scan.js";
import { mistakesCommand, OperatorError, overrideCommand } from "../lib/phase8-operator.js";
import { reviewedContentDigest } from "../lib/phase8-overrides.js";

const EXPECTED_DB = process.env.PHASE8_TEST_DATABASE || "tapeverdict_shadow";
const BASE = (process.env.TAPEVERDICT_URL || "http://127.0.0.1:3108").replace(/\/$/, "");
const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL must point at the isolated test database");

// Identity check before anything else touches the database.
const probe = new pg.Client({ connectionString: url, options: "-c default_transaction_read_only=on" });
await probe.connect();
const identity = (await probe.query("SELECT current_database() AS db")).rows[0].db;
await probe.end();
if (identity !== EXPECTED_DB || identity === "tapeverdict") throw new Error(`Refusing to run: connected to "${identity}", expected the isolated "${EXPECTED_DB}"`);
console.log(`Isolated database: ${identity}   site: ${BASE}`);

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, application_name: "tapeverdict-phase8-integration" }) });
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`); };
const quiet = () => {};
const sha = (text) => `0x${createHash("sha256").update(text).digest("hex")}`;

// ---------------------------------------------------------------- fixtures
const ADDRESSES = ["9001.2.999.tape", "9002.2.999.tape", "9003.2.999.tape"];
const startingScanId = (await prisma.scan.aggregate({ _max: { id: true } }))._max.id ?? 0;
await prisma.site.deleteMany({ where: { chain: 196, address: { in: ADDRESSES } } });

const complete = { version: 2, rulesetVersion: "test", inventoryDigest: "test", colourReason: "No danger signs found. Every supported file was checked by all nine danger checks.", automaticColour: "GREEN", signCount: 0, historicalSignCount: 0,
  inspection: { status: "COMPLETE", complete: true, reasonCount: 0, incompleteReasons: [], inventoryStatus: "COMPLETE" },
  facts: { usesWallet: { status: "NO", evidence: [] }, fullyOnChain: { status: "UNKNOWN", evidence: [], runtime: { status: "UNAVAILABLE" } }, files: { total: 2, checked: 2, binarySkipped: 0, notChecked: 0, checkedBytes: 200 } } };
const incomplete = { ...complete, automaticColour: "GREY", colourReason: "Could not check. Inspection was incomplete (1 problem).",
  inspection: { status: "INCOMPLETE", complete: false, reasonCount: 1, incompleteReasons: [{ code: "FILE_TOO_LARGE", path: "big.js", message: "big.js exceeds the size limit and was not inspected" }], inventoryStatus: "COMPLETE" },
  facts: { ...complete.facts, usesWallet: { status: "UNKNOWN", evidence: [], note: "Inspection was incomplete, so wallet use could not be ruled out" } } };
const fileRow = (filePath, content) => ({ path: filePath, type: filePath.endsWith(".js") ? "text/javascript" : "text/html", size: 100, fingerprint: sha(content), contentSha256: sha(content), storagePath: `test/${filePath}`, downloadStatus: "UNCHANGED_VERIFIED", integrityStatus: "VERIFIED", changeStatus: "UNCHANGED" });
async function makeSite(address, fields, files) {
  return prisma.site.create({ data: { address, chain: 196, containerAddress: `0x${address.split(".")[0].padStart(40, "9")}`, name: `Phase 8 test ${address}`, active: true, inventoryStatus: "COMPLETE", lastChecked: new Date(), ...fields, files: { create: files } }, include: { files: true } });
}
const s1 = await makeSite(ADDRESSES[0], { colour: "GREEN", autoColour: "GREEN", reportFacts: complete }, [fileRow("index.html", "page v1"), fileRow("app.js", "app v1")]);
const s2 = await makeSite(ADDRESSES[1], { colour: "GREY", autoColour: "GREY", reportFacts: incomplete }, [fileRow("index.html", "two"), { ...fileRow("big.js", "big"), downloadStatus: "SKIPPED_TOO_LARGE", contentSha256: null, storagePath: null, integrityStatus: "NOT_CHECKED" }]);
await makeSite(ADDRESSES[2], { colour: "GREY", autoColour: "GREY", reportFacts: incomplete, active: false }, [fileRow("index.html", "three")]);

async function get(path, headers = {}) {
  const response = await fetch(`${BASE}${path}`, { headers, redirect: "manual" });
  const text = await response.text();
  return { status: response.status, headers: response.headers, text, json: () => JSON.parse(text) };
}
async function post(path, body, headers = {}) {
  const response = await fetch(`${BASE}${path}`, { method: "POST", body, redirect: "manual", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: BASE, Accept: "application/json", ...headers } });
  const text = await response.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: response.status, headers: response.headers, json, text };
}

try {
  const seen = await get(`/api/v1/sites/${ADDRESSES[0]}`);
  record("the test server reads the isolated database", seen.status === 200 && seen.json().site.address === ADDRESSES[0]);

  // ---------------------------------------------------------------- override command
  await overrideCommand({ prisma, argv: ["set", ADDRESSES[0], "RED"], out: quiet }).then(() => record("set without a note is refused", false), (error) => record("set without a note is refused", error instanceof OperatorError));
  await overrideCommand({ prisma, argv: ["set", ADDRESSES[0], "PURPLE", "--note", "x"], out: quiet }).then(() => record("unsupported colour is refused", false), (error) => record("unsupported colour is refused", error instanceof OperatorError));
  await overrideCommand({ prisma, argv: ["set", "not-a-site", "RED", "--note", "x"], out: quiet }).then(() => record("an unresolvable site is refused", false), (error) => record("an unresolvable site is refused", error instanceof OperatorError));
  const dry = await overrideCommand({ prisma, argv: ["set", ADDRESSES[0], "RED", "--note", "Confirmed by hand."], out: quiet });
  const untouched = await prisma.site.findUnique({ where: { id: s1.id } });
  record("without --yes nothing changes (preview only)", dry.changed === false && untouched.overrideColour === null && untouched.colour === "GREEN");
  const before = Date.now();
  const output = [];
  await overrideCommand({ prisma, argv: ["set", `https://9001-2-999.tapekit.org/`, "RED", "--note", "Confirmed drainer page, checked by hand.", "--reviewer", "Test Reviewer", "--yes"], out: (line) => output.push(line) });
  const set = await prisma.site.findUnique({ where: { id: s1.id }, include: { files: true } });
  record("set: colour, note, reviewer, time and content baseline are stored", set.overrideColour === "RED" && set.colour === "RED" && set.autoColour === "GREEN" && set.overrideNote === "Confirmed drainer page, checked by hand." &&
    set.overrideReviewer === "Test Reviewer" && set.overrideSetAt.getTime() >= before - 1000 && set.overrideContentDigest === reviewedContentDigest(set.files).digest, set.overrideSetAt?.toISOString());
  record("set: the gateway form resolved the right site and the plan was shown", output.some((line) => line.includes("Planned: set the hand review of 9001.2.999.tape to RED")));
  const others = await prisma.site.count({ where: { overrideColour: { not: null }, NOT: { id: s1.id } } });
  record("no other site was changed", others === 0);
  const shown = [];
  await overrideCommand({ prisma, argv: ["show", ADDRESSES[0]], out: (line) => shown.push(line) });
  record("show reads the review back", shown.join("\n").includes("hand review: RED") && shown.join("\n").includes("Test Reviewer"));

  const page = await get(`/site/${ADDRESSES[0]}`);
  record("website report shows the override colour, note and reviewer", page.text.includes("verdict verdict-red") && page.text.includes("Reviewed by hand") && page.text.includes("Confirmed drainer page, checked by hand.") && page.text.includes("Test Reviewer"));
  const api = (await get(`/api/v1/sites/${ADDRESSES[0]}`)).json();
  record("public API returns the effective override colour and note", api.rating.value === "RED" && api.rating.reviewedByHand === true && api.rating.automatic === "GREEN" &&
    api.rating.override?.colour === "RED" && api.rating.override?.note === "Confirmed drainer page, checked by hand.", JSON.stringify(api.rating.override));
  const badge = await get(`/api/v1/badge/${ADDRESSES[0]}.svg`);
  record("badge shows the override colour", badge.text.includes(">Dangerous</text>"));
  const zhPage = await get(`/site/${ADDRESSES[0]}`, { Cookie: "tv_lang=zh" });
  record("Chinese report shows the review and keeps the note as written", zhPage.text.includes("人工复核") && zhPage.text.includes("Confirmed drainer page, checked by hand."));

  // ---------------------------------------------------------------- persistence through scans
  const lock = { acquire: async () => {}, assertHeld: async () => {}, isLost: () => false, release: async () => {} };
  const rate = async ({ siteRecord, prisma: db }) => {
    const report = { automaticColour: "GREEN", inventoryDigest: "test", rulesetVersion: "test", colourReason: complete.colourReason, signs: [], historicalSignCount: 0,
      inspection: { complete: true, status: "COMPLETE", incompleteReasons: [], inventoryStatus: "COMPLETE" }, facts: { ...complete.facts, lastChecked: new Date() } };
    await persistSiteReport({ prisma: db, siteId: siteRecord.id, report });
    return { report };
  };
  async function scan(address, readSite) {
    return runScan({ prisma, kernel: {}, rpc: {}, projectRoot: process.cwd(), lock, options: { site: address, concurrency: 1, skip: false }, discover: async () => ({ status: "SKIPPED" }), readSite, rate,
      // Synthetic test sites have no on-chain processor; the factory trust check is
      // covered by scripts/phase2-trust.test.js, so it is stubbed here.
      verifyTrust: async ({ sites }) => ({ verified: true, mode: "targets", block: "0", implementation: "synthetic", baselineDigest: "synthetic", processors: sites.map(() => ({})), warnings: [] }) });
  }
  const phase3 = (siteRecord, extra = {}) => ({ siteId: siteRecord.id, address: siteRecord.address, active: true, changed: false, grey: false, stats: { errorCount: 0 }, inventory: { enumeration: "COMPLETE", reconciliation: "COMPLETE" }, ...extra });
  const state = () => prisma.site.findUnique({ where: { id: s1.id } });

  let result = await scan(ADDRESSES[0], async ({ siteRecord }) => phase3(siteRecord));
  let now = await state();
  record("unchanged content: a later scan keeps the override", result.counters.overridesInvalidated === 0 && now.overrideColour === "RED" && now.colour === "RED" && now.autoColour === "GREEN", `scan ${result.scanId} ${result.status}`);

  result = await scan(ADDRESSES[0], async ({ siteRecord, prisma: db }) => {
    await db.file.updateMany({ where: { siteId: siteRecord.id }, data: { downloadStatus: "FAILED_RETRIEVAL", contentSha256: null, downloadError: "timeout" } });
    return phase3(siteRecord, { grey: true, stats: { errorCount: 2 } });
  });
  now = await state();
  record("temporary retrieval failure does not clear the override", result.counters.overridesInvalidated === 0 && now.overrideColour === "RED");
  await prisma.file.updateMany({ where: { siteId: s1.id }, data: { downloadStatus: "UNCHANGED_VERIFIED", downloadError: null } });
  for (const f of set.files) await prisma.file.update({ where: { id: f.id }, data: { contentSha256: f.contentSha256 } });

  const changeApp = async (db, siteRecord) => db.file.updateMany({ where: { siteId: siteRecord.id, path: "app.js" }, data: { fingerprint: sha("app v2"), contentSha256: sha("app v2"), changeStatus: "CHANGED" } });
  result = await scan(ADDRESSES[0], async ({ siteRecord, prisma: db }) => { await changeApp(db, siteRecord); return phase3(siteRecord, { inventory: { enumeration: "FAILED", reconciliation: "NOT_RUN" } }); });
  record("failed inventory does not clear the override (even with changed rows)", result.counters.overridesInvalidated === 0 && (await state()).overrideColour === "RED");
  result = await scan(ADDRESSES[0], async ({ siteRecord }) => phase3(siteRecord, { inventory: { enumeration: "PARTIAL", reconciliation: "COMPLETE" } }));
  record("partial inventory does not clear the override", result.counters.overridesInvalidated === 0 && (await state()).overrideColour === "RED");
  result = await scan(ADDRESSES[0], async ({ siteRecord }) => phase3(siteRecord, { active: false }));
  record("an inactive reading does not clear the override", result.counters.overridesInvalidated === 0 && (await state()).overrideColour === "RED");
  const midway = await prisma.site.findUnique({ where: { id: s1.id }, include: { files: true } });
  record("the override never hides that the automatic result changed underneath", midway.overrideContentDigest !== reviewedContentDigest(midway.files).digest, "content differs but was not confirmed");

  result = await scan(ADDRESSES[0], async ({ siteRecord }) => phase3(siteRecord, { changed: true }));
  now = await state();
  record("a confirmed content change clears the review and rates the site again", result.counters.overridesInvalidated === 1 && now.overrideColour === null && now.colour === "GREEN" && now.overrideContentDigest === null, `scan ${result.scanId}`);
  record("the cleared review keeps its note, reviewer and date as history", now.overrideNote === "Confirmed drainer page, checked by hand." && now.overrideReviewer === "Test Reviewer" && now.overrideSetAt !== null);
  const after = await get(`/site/${ADDRESSES[0]}`);
  const afterApi = (await get(`/api/v1/sites/${ADDRESSES[0]}`)).json();
  record("after the change the report shows the automatic result and the old note as history", after.text.includes("verdict verdict-green") && after.text.includes("Earlier hand review note") && afterApi.rating.reviewedByHand === false && afterApi.rating.value === "GREEN");

  // ---------------------------------------------------------------- override on an incomplete inspection, then clear
  await overrideCommand({ prisma, argv: ["set", ADDRESSES[1], "GREEN", "--note", "Reviewed the large file by hand.", "--yes"], out: quiet });
  const s2Api = (await get(`/api/v1/sites/${ADDRESSES[1]}`)).json();
  const s2Page = await get(`/site/${ADDRESSES[1]}`);
  record("an override never makes an incomplete inspection look complete", s2Api.rating.value === "GREEN" && s2Api.inspection.status === "INCOMPLETE" && s2Api.inspection.complete === false &&
    s2Page.text.includes("The automatic check below is still incomplete") && s2Page.text.includes("Incomplete."));
  await overrideCommand({ prisma, argv: ["clear", ADDRESSES[1]], out: quiet });
  record("clear without --yes changes nothing", (await prisma.site.findUnique({ where: { id: s2.id } })).overrideColour === "GREEN");
  await overrideCommand({ prisma, argv: ["clear", ADDRESSES[1], "--yes"], out: quiet });
  let s2Now = await prisma.site.findUnique({ where: { id: s2.id } });
  record("clear restores the automatic colour and keeps the note as history", s2Now.overrideColour === null && s2Now.colour === "GREY" && s2Now.overrideNote === "Reviewed the large file by hand." && s2Now.overrideContentDigest === null);
  await overrideCommand({ prisma, argv: ["clear", ADDRESSES[1], "--clear-note", "--yes"], out: quiet });
  s2Now = await prisma.site.findUnique({ where: { id: s2.id } });
  record("clear --clear-note also removes the note, reviewer and date", s2Now.overrideNote === null && s2Now.overrideReviewer === null && s2Now.overrideSetAt === null);

  // ---------------------------------------------------------------- mistake reports
  const form = (fields) => new URLSearchParams(fields).toString();
  const caller = (n) => ({ "X-Forwarded-For": `198.51.100.${n}` });
  const valid = await post("/report-mistake/submit", form({ site: "9001-2-999.tapekit.org", message: "The R1 finding is a documented test page.\nPlease review.", contact: "owner@example.org" }), caller(1));
  const saved = await prisma.mistakeReport.findMany({ where: { siteId: s1.id } });
  record("a valid report is saved with status PENDING", valid.status === 200 && valid.json?.ok === true && saved.length === 1 && saved[0].status === "PENDING" &&
    saved[0].message === "The R1 finding is a documented test page.\nPlease review." && saved[0].contact === "owner@example.org", JSON.stringify(valid.json));
  record("only the site, message, contact, date and status are stored (no IP address)", JSON.stringify(Object.keys(saved[0]).sort()) === JSON.stringify(["contact", "date", "id", "message", "siteId", "status"]) && !JSON.stringify(saved[0]).includes("198.51.100"));
  record("the confirmation exposes no database details", valid.text === '{"ok":true}');
  const noJs = await post("/report-mistake/submit", form({ site: ADDRESSES[1], message: "Plain form post without JavaScript." }), { ...caller(2), Accept: "text/html" });
  record("a plain form post redirects to the confirmation", noJs.status === 303 && noJs.headers.get("location") === "/report-mistake?sent=1");
  const checks = [
    ["invalid site", { site: "nonsense", message: "Long enough message here." }, 400, "site_invalid"],
    ["unknown site", { site: "9999.2.999.tape", message: "Long enough message here." }, 400, "site_unknown"],
    ["missing site", { message: "Long enough message here." }, 400, "site_required"],
    ["short message", { site: ADDRESSES[0], message: "short" }, 400, "message_short"],
    ["long message", { site: ADDRESSES[0], message: "m".repeat(2001) }, 400, "message_long"],
    ["long contact", { site: ADDRESSES[0], message: "Long enough message here.", contact: "c".repeat(201) }, 400, "contact_long"],
  ];
  let n = 10;
  for (const [label, fields, status, code] of checks) {
    const response = await post("/report-mistake/submit", form(fields), caller(n++));
    record(`rejected: ${label}`, response.status === status && response.json?.error?.code === code, `${response.status} ${response.json?.error?.code}`);
  }
  const big = await post("/report-mistake/submit", form({ site: ADDRESSES[0], message: "x".repeat(9000) }), caller(n++));
  record("rejected: oversized body (413)", big.status === 413 && big.json?.error?.code === "too_large");
  const json = await post("/report-mistake/submit", JSON.stringify({ site: ADDRESSES[0], message: "Long enough message here." }), { ...caller(n++), "Content-Type": "application/json" });
  record("rejected: wrong content type (415)", json.status === 415);
  const cross = await post("/report-mistake/submit", form({ site: ADDRESSES[0], message: "Long enough message here." }), { ...caller(n++), Origin: "https://evil.example" });
  record("rejected: cross-site post (403)", cross.status === 403);
  const dupe = await post("/report-mistake/submit", "site=9001.2.999.tape&site=9002.2.999.tape&message=Long+enough+message+here.", caller(n++));
  record("rejected: repeated fields (400)", dupe.status === 400 && dupe.json?.error?.code === "bad_request");
  const zh = await post("/report-mistake/submit", form({ site: "nonsense", message: "Long enough message here." }), { ...caller(n++), Cookie: "tv_lang=zh" });
  record("errors are shown in the visitor's language", /[一-鿿]/.test(zh.json?.error?.message ?? ""), zh.json?.error?.message);
  const countBefore = await prisma.mistakeReport.count();
  const spam = await post("/report-mistake/submit", form({ site: ADDRESSES[0], message: "Buy cheap things now please.", website: "http://spam.example" }), caller(n++));
  record("honeypot posts get the normal answer but are not stored", spam.status === 200 && spam.json?.ok === true && (await prisma.mistakeReport.count()) === countBefore);
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push(await post("/report-mistake/submit", form({ site: ADDRESSES[0], message: `Spam attempt number ${i} here.` }), caller(99)));
  const sixth = statuses[5];
  record("spam limit: 5 per caller, the 6th is refused with 429 and Retry-After", statuses.slice(0, 5).every((r) => r.status === 200) && sixth.status === 429 && sixth.json?.error?.code === "rate_limited" &&
    Number(sixth.headers.get("retry-after")) > 3500 && Number(sixth.headers.get("retry-after")) <= 3600, statuses.map((r) => r.status).join(","));
  const otherCaller = await post("/report-mistake/submit", form({ site: ADDRESSES[0], message: "A different caller is not blocked." }), caller(100));
  record("another caller is not affected", otherCaller.status === 200);
  record("no public listing of reports", (await get("/report-mistake/submit")).status === 405 && (await get("/api/v1/mistakes")).status === 404);
  const reportPage = await get("/report-mistake?site=9001.2.999.tape");
  record("the form explains that contact is optional and no IP is stored", reportPage.text.includes("Contact (optional)") && reportPage.text.includes("We do not store your IP address"));

  // Private review (command line).
  const listed = [];
  const { reports } = await mistakesCommand({ prisma, argv: ["list"], out: (line) => listed.push(line) });
  const ours = reports.filter((r) => [s1.id, s2.id].includes(r.siteId));
  const sorted = [...ours].sort((a, b) => a.date - b.date || a.id - b.id);
  record("open reports are listed privately, oldest first, with all fields", ours.length >= 8 && JSON.stringify(ours.map((r) => r.id)) === JSON.stringify(sorted.map((r) => r.id)) &&
    listed.join("\n").includes("owner@example.org") && listed.join("\n").includes("| Please review."), `${ours.length} reports`);
  const target = ours[0].id;
  const preview = await mistakesCommand({ prisma, argv: ["status", String(target), "RESOLVED"], out: quiet });
  record("status change previews without --yes", preview.changed === false && (await prisma.mistakeReport.findUnique({ where: { id: target } })).status === "PENDING");
  await mistakesCommand({ prisma, argv: ["status", String(target), "RESOLVED", "--yes"], out: quiet });
  const open = (await mistakesCommand({ prisma, argv: ["list"], out: quiet })).reports.map((r) => r.id);
  record("status update works and resolved reports leave the open list", (await prisma.mistakeReport.findUnique({ where: { id: target } })).status === "RESOLVED" && !open.includes(target));
  await mistakesCommand({ prisma, argv: ["status", String(target), "DONE", "--yes"], out: quiet }).then(() => record("unknown status is refused", false), (error) => record("unknown status is refused", error instanceof OperatorError));
} finally {
  // Remove everything this test created (sites cascade to files, signs and reports).
  await prisma.site.deleteMany({ where: { chain: 196, address: { in: ADDRESSES } } });
  await prisma.scan.deleteMany({ where: { id: { gt: startingScanId } } });
  const leftovers = await prisma.site.count({ where: { address: { in: ADDRESSES } } }) + await prisma.scan.count({ where: { id: { gt: startingScanId } } });
  record("test data removed from the isolated database", leftovers === 0);
  await prisma.$disconnect();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exitCode = failed.length ? 1 : 0;
