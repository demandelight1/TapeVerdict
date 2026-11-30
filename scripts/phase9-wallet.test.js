// Owner-approved usesWallet definition (Phase 9 S4 correction): YES needs
// wallet account access or an authorised wallet action; SDK presence, a
// provider reference or read-only provider queries are capability only; NO
// needs a complete inspection; otherwise UNKNOWN. All inputs are synthetic.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { classifyFile } from "../lib/phase3-files.js";
import { buildPayloadGraph } from "../lib/phase3-graph.js";
import { inspectDerivedUnit } from "../lib/phase4-derived.js";
import { buildSiteReport, CHECK_RUN_STATUS, DEFAULT_CHECK_SCANNERS, inspectSite, REQUIRED_CHECK_IDS } from "../lib/phase4-site-rating.js";
import { detectY2 } from "../lib/phase4-y2.js";
import { detectR2 } from "../lib/phase4-r2.js";
import { classifyWalletUse } from "../lib/phase4-wallet-use.js";
import { expectedStoragePath, sha256 } from "../lib/phase3-files.js";
import { mkdir, writeFile } from "node:fs/promises";

const encoder = new TextEncoder();
const SITE = { id: 3, address: "1.2.3.tape", chain: 196, active: true, overrideColour: null, overrideNote: null };
const app = (content) => classifyWalletUse({ filePath: "app.js", content });

// ---------------------------------------------------------------- classifier pairs

test("wallet use: capability and read-only queries are not wallet use; account access and authorised actions are (paired)", () => {
  const capability = [
    ["SDK imported but unused", 'import { ethers } from "ethers";\nexport const version = ethers.version;'],
    ["SDK provider constructed, no account access", 'import { BrowserProvider } from "ethers";\nconst provider = new ethers.BrowserProvider(window.ethereum);'],
    ["window.ethereum merely referenced", "if (window.ethereum) { showConnectButton(); }"],
    ["read-only eth_chainId", 'const chain = await window.ethereum.request({ method: "eth_chainId" });'],
    ["read-only eth_call", 'const out = await window.ethereum.request({ method: "eth_call", params: [{ to, data }, "latest"] });'],
    ["read-only balance and block", 'await window.ethereum.request({ method: "eth_getBalance", params: [addr, "latest"] }); await window.ethereum.request({ method: "eth_blockNumber" });'],
    ["wallet action named in a comment or string", '// signer.sendTransaction(tx)\nconst help = "call token.approve(spender, amount) to continue";'],
    ["one-argument approve is not a token approval", "moderation.approve(postId);"],
  ];
  for (const [label, content] of capability) assert.equal(app(content).application.length, 0, label);
  // Positive cases carry the static context that ties the call to the wallet.
  const SIGNER = "const provider = new ethers.BrowserProvider(window.ethereum);\nconst signer = await provider.getSigner();\n";
  const positive = [
    ["eth_accounts", 'const [account] = await window.ethereum.request({ method: "eth_accounts" });', "wallet account access"],
    ["eth_requestAccounts", 'await window.ethereum.request({ method: "eth_requestAccounts" });', "wallet account access"],
    ["account discovery through the SDK", SIGNER, "wallet account access"],
    ["personal_sign", 'await window.ethereum.request({ method: "personal_sign", params: [message, account] });', "signing request"],
    ["eth_signTypedData_v4", 'await window.ethereum.request({ method: "eth_signTypedData_v4", params: [account, typed] });', "signing request"],
    ["signMessage call", `${SIGNER}const signature = await signer.signMessage(message);`, "signing call"],
    ["transaction submission (RPC)", 'await window.ethereum.request({ method: "eth_sendTransaction", params: [tx] });', "transaction submission"],
    ["transaction submission (SDK)", `${SIGNER}const sent = await signer.sendTransaction({ to, value });`, "transaction submission"],
    ["token approval", `${SIGNER}const usdcToken = new ethers.Contract(USDC, abi, signer);\nawait usdcToken.approve(spender, amount);`, "token approval"],
    ["NFT approval", `${SIGNER}const nftContract = new ethers.Contract(NFT, abi, signer);\nawait nftContract.setApprovalForAll(operator, true);`, "token approval"],
    ["chain switch", 'await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xc4" }] });', "wallet action"],
    ["chain add", 'await window.ethereum.request({ method: "wallet_addEthereumChain", params: [chain] });', "wallet action"],
    ["watch asset", 'await window.ethereum.request({ method: "wallet_watchAsset", params: asset });', "wallet action"],
  ];
  for (const [label, content, kind] of positive) {
    const result = app(content);
    assert.ok(result.application.length >= 1, label);
    assert.ok(result.application.some((use) => use.kind === kind), label);
  }
  // The same calls on receivers with no established connection are never YES:
  // a wallet-sounding NAME alone is not evidence.
  for (const content of ["await signer.sendTransaction({ to, value });", "await usdcToken.approve(spender, amount);", "await signer.signMessage(m);"]) {
    const result = app(content);
    assert.equal(result.application.length, 0, content);
    assert.equal(result.unresolved.length, 1, `${content}: recorded as unresolved`);
  }
  // A direct provider request with an account method is evidence by its call
  // shape (the existing classifier requires request({ method }) / send(method, params)).
  assert.equal(app('provider.request({ method: "eth_requestAccounts" });').application.length, 1);
});

test("wallet use: callsite ownership from bounded static context, not variable names (owner's seven cases)", () => {
  // 1. Minified application code: a one-letter variable demonstrably connected
  //    to a signer (BrowserProvider over window.ethereum -> getSigner) submits a transaction.
  const minifiedTx = "const p=new ethers.BrowserProvider(window.ethereum),s=await p.getSigner();await s.sendTransaction({to:t,value:v});";
  assert.ok(app(minifiedTx).application.some((use) => use.kind === "transaction submission" && use.ownership === "application"), "1 minified transaction");
  // 2. The corresponding approval on a contract built with that signer.
  const minifiedApproval = "const p=new ethers.BrowserProvider(window.ethereum),s=await p.getSigner(),c=new ethers.Contract(a,b,s);await c.approve(x,y);";
  assert.ok(app(minifiedApproval).application.some((use) => use.kind === "token approval" && use.ownership === "application"), "2 minified approval");
  // 3. A bundled library's own this.sendTransaction capability, with no application callsite.
  const bundled = "class Signer{async sendTransaction(tx){return this.provider.broadcast(tx)}async transfer(to,v){return this.sendTransaction({to,value:v})}}";
  const libraryOnly = app(bundled);
  assert.equal(libraryOnly.application.length, 0, "3 not YES");
  assert.equal(libraryOnly.unresolved.length, 0, "3 library internals are capability, not unresolved");
  // 4. A potentially wallet-authorised call whose ownership cannot be established.
  const unknownOwner = app("async function pay(x,t){return x.sendTransaction(t)}");
  assert.equal(unknownOwner.application.length, 0, "4 not YES");
  assert.equal(unknownOwner.unresolved.length, 1, "4 unresolved: the site fact becomes UNKNOWN, not NO");
  // 5. A standalone method string plus an unrelated read-only provider reference.
  const standalone = app('const label = "eth_requestAccounts"; const id = await window.ethereum.request({ method: "eth_chainId" });');
  assert.equal(standalone.application.length, 0, "5 not YES");
  assert.equal(standalone.unresolved.length, 0, "5 nothing wallet-authorised to resolve");
  // 6. An invoked helper that routes eth_requestAccounts through the wallet provider.
  const helper = app('const a=()=>globalThis.ethereum||null;const n=(m,p=[])=>a().request({method:m,params:p});const e=await n("eth_requestAccounts");');
  assert.deepEqual(helper.application.map((use) => [use.kind, use.detail, use.ownership]), [["wallet account access", "eth_requestAccounts", "application"]], "6 helper through the provider");
  // 7. Read-only queries through the same helper stay non-YES.
  const readOnlyHelper = app('const a=()=>globalThis.ethereum||null;const n=(m,p=[])=>a().request({method:m,params:p});await n("eth_chainId");await n("eth_call",[tx,"latest"]);');
  assert.equal(readOnlyHelper.application.length, 0, "7 read-only helper queries");
  assert.equal(readOnlyHelper.unresolved.length, 0);
});

test("wallet use: the application's own request wrapper is recognised; a bare method string is not (paired)", () => {
  // Shape observed on a reviewed site (G7): a helper around the provider.
  const wrapper = 'const a=()=>globalThis.ethereum||null;const n=(m,p=[])=>a().request({method:m,params:p});'
    + 'async function C(){const e=await n("eth_requestAccounts");return e[0]}async function S(m){return n("personal_sign",[m,await C()])}'
    + 'async function chain(){return n("eth_chainId")}';
  const kinds = app(wrapper).application.map((use) => `${use.kind}:${use.detail}`);
  assert.deepEqual(kinds, ["wallet account access:eth_requestAccounts", "signing request:personal_sign"], "read-only eth_chainId through the same wrapper is not counted");
  // Without any wallet-provider reference in the file, a wrapper-looking call is not evidence.
  assert.equal(app('const r = await n("eth_requestAccounts");').application.length, 0);
  // A helper that does not demonstrably route through the provider, in a file
  // that references it: unresolved (UNKNOWN), never YES.
  const opaque = app('const p = window.ethereum; const r = await rpc("eth_requestAccounts");');
  assert.equal(opaque.application.length, 0);
  assert.equal(opaque.unresolved.length, 1);
  // A bare method string, or one in a comment, is never evidence.
  assert.equal(app('const p = window.ethereum; const m = "eth_requestAccounts";').application.length, 0);
  assert.equal(app('const p = window.ethereum; // n("eth_requestAccounts")').application.length, 0);
});

test("wallet use: a bundled SDK's own implementation is capability, not application use", () => {
  // Shapes observed in bundled ethers: calls on `this` inside the library, and
  // minified one-letter receivers inside the contract runner.
  const bundled = [
    'class JsonRpcSigner{async getAddress(){return (await this.provider.send("eth_accounts",[]))[0]}async signMessage(m){return this.provider.send("personal_sign",[m,this.address])}}',
    'n=async function(o){const a=r.runner;A(xo(a),"contract runner does not support sending transactions","UNSUPPORTED_OPERATION",{operation:"sendTransaction"});const c=await a.sendTransaction(await t(o));return c}',
    "class Wallet{async signTransaction(tx){return this.signingKey.sign(tx)}async send(){return this.signTransaction(x)}}",
  ];
  for (const content of bundled) {
    const result = app(content);
    assert.equal(result.application.length, 0, content.slice(0, 60));
  }
});

test("wallet use: bundled raw eth_sign still produces Y2 (capability-level) independently of usesWallet", () => {
  const bundled = 'class JsonRpcSigner{constructor(p,a){this.provider=p;this.address=a}async _legacySignMessage(m){return await this.provider.send("eth_sign",[this.address.toLowerCase(),m])}}';
  const y2 = detectY2({ filePath: "vendor/ethers.js", content: bundled });
  assert.deepEqual(y2.map((finding) => [finding.checkId, finding.level]), [["Y2", "YELLOW"]]);
  const classified = app(bundled);
  assert.equal(classified.application.length, 0, "not application wallet use");
  assert.ok(classified.capability.some((use) => use.detail === "eth_sign"), "kept as capability evidence");
});

test("wallet use: R2 still sees the unchanged capability-level wallet evidence", () => {
  // R2 (scrambled code WITH wallet use) is one of the nine checks and keeps
  // using analyzeScrambledCode().walletUse unchanged.
  const scrambled = `eval(atob('${Buffer.from("window.ethereum.request({method:'eth_requestAccounts'})".repeat(5)).toString("base64")}')); window.ethereum.request({method:'eth_requestAccounts'});`;
  assert.deepEqual(detectR2({ filePath: "app.js", content: scrambled }).map((finding) => finding.checkId), ["R2"]);
});

// ---------------------------------------------------------------- site-level fact

async function siteWallet(entries, { complete = true } = {}) {
  const projectRoot = await mkdtemp(path.join(os.tmpdir(), "tapeverdict-wallet-"));
  try {
    const files = [];
    for (const [index, [filePath, content]] of entries.entries()) {
      const storagePath = expectedStoragePath(SITE.id, filePath);
      await mkdir(path.dirname(path.resolve(projectRoot, storagePath)), { recursive: true });
      await writeFile(path.resolve(projectRoot, storagePath), encoder.encode(content));
      const digest = sha256(encoder.encode(content));
      files.push({ id: 100 + index, siteId: SITE.id, path: filePath, type: "", size: encoder.encode(content).length, fingerprint: digest, contentSha256: digest, storagePath, integrityStatus: "VERIFIED", downloadStatus: "DOWNLOADED_VERIFIED", changeStatus: "UNCHANGED", provenance: null });
    }
    const inventory = { status: complete ? "COMPLETE" : "PARTIAL", reason: complete ? null : "truncated", graph: { status: "COMPLETE", reasons: [], reasonCount: 0 } };
    const inspection = await inspectSite({ siteRecord: { ...SITE, files }, prisma: { fileCheckRun: { upsert: async () => {} }, $transaction: async (fn) => fn({ sign: { deleteMany: async () => {}, createMany: async () => {} } }) }, projectRoot, inventory });
    const checkRuns = files.flatMap((file) => REQUIRED_CHECK_IDS.map((checkId) => ({ siteId: SITE.id, fileId: file.id, checkId, contentSha256: file.contentSha256, status: CHECK_RUN_STATUS.COMPLETE, findingCount: 0 })));
    return buildSiteReport({ site: SITE, files, signs: [], checkRuns, inventory, inspection }).facts.usesWallet;
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
}

test("wallet use: site fact YES only from application use, NO only when complete, UNKNOWN otherwise (paired)", async () => {
  const sdkOnly = await siteWallet([["app.js", 'import { BrowserProvider } from "ethers";\nconst p = new BrowserProvider(window.ethereum);\nconst chain = await window.ethereum.request({ method: "eth_chainId" });']]);
  assert.equal(sdkOnly.status, "NO", "capability and read-only queries alone");
  assert.ok(sdkOnly.capability.length >= 1, "the capability is reported");
  assert.match(sdkOnly.note, /no wallet account access or authorised wallet action/);
  const connect = await siteWallet([["app.js", 'await window.ethereum.request({ method: "eth_requestAccounts" });']]);
  assert.equal(connect.status, "YES");
  assert.equal(connect.evidence[0].kind, "wallet account access");
  // Incomplete inspection: no positive evidence gives UNKNOWN, never NO ...
  const incomplete = await siteWallet([["app.js", "if (window.ethereum) show();"]], { complete: false });
  assert.equal(incomplete.status, "UNKNOWN");
  // ... while positive evidence stands even when inspection is incomplete.
  const incompleteYes = await siteWallet([["app.js", "const s = await new ethers.BrowserProvider(window.ethereum).getSigner(); await s.signMessage(m);"]], { complete: false });
  assert.equal(incompleteYes.status, "YES");
  // Complete inspection but an unattributable wallet-authorised call: UNKNOWN, never NO.
  const unresolvedComplete = await siteWallet([["app.js", "async function pay(x, t) { return x.sendTransaction(t); }"]]);
  assert.equal(unresolvedComplete.status, "UNKNOWN");
  assert.match(unresolvedComplete.note, /ownership/);
});

test("wallet use: approved site decisions — Site 72 and Site 29 shapes are NO when complete and read-only", async () => {
  // Site 72 (Review 10): a click-gated, read-only provider query through an
  // alias (t = window; t.ethereum), no account access, signing or transaction.
  const site72 = await siteWallet([
    ["index.html", '<!doctype html><button id="w">Network</button><script>var t=window;document.getElementById("w").onclick=async function(){var c=await t.ethereum.request({method:"eth_chainId"});show(c)};</script>'],
  ]);
  assert.equal(site72.status, "NO");
  // Site 29 (Review 02): a bundled ethers library (its own account, signing
  // and contract-runner implementation) and only read-only provider use by
  // the application.
  const bundledEthers = 'class JsonRpcSigner{async getAddress(){return (await this.provider.send("eth_accounts",[]))[0]}async signTransaction(t){return this.provider.send("eth_signTransaction",[t])}async signMessage(m){return this.provider.send("personal_sign",[m,this.address])}}'
    + 'n=async function(o){const a=r.runner;A(xo(a),"contract runner does not support sending transactions","UNSUPPORTED_OPERATION",{operation:"sendTransaction"});return await a.sendTransaction(await t(o))};';
  const site29 = await siteWallet([
    ["assets/vendor.js", bundledEthers],
    ["assets/app.js", 'const provider = new ethers.BrowserProvider(window.ethereum); const block = await provider.getBlockNumber(); const chain = await window.ethereum.request({ method: "eth_chainId" });'],
  ]);
  assert.equal(site29.status, "NO");
  // The same shapes with incomplete inspection stay UNKNOWN.
  assert.equal((await siteWallet([["assets/app.js", "const c = await window.ethereum.request({ method: \"eth_chainId\" });"]], { complete: false })).status, "UNKNOWN");
});

// ---------------------------------------------------------------- derived content

test("wallet use: positive evidence in decompressed content reaches the derived record; capability does not", async () => {
  const gz = (text) => new Uint8Array(gzipSync(Buffer.from(text)));
  const sha = (bytes) => `0x${createHash("sha256").update(bytes).digest("hex")}`;
  const modules = {
    "code/connect.js.gz": gz('export async function connect(){ return window.ethereum.request({ method: "eth_requestAccounts" }); }'),
    "code/read.js.gz": gz('export async function chain(){ return window.ethereum.request({ method: "eth_chainId" }); }'),
  };
  const html = `<script type="application/json">${JSON.stringify({ modules: Object.keys(modules) })}</script>`;
  const files = [{ path: "index.html", type: "", fingerprint: sha(encoder.encode(html)), size: html.length, status: "DOWNLOADED_VERIFIED", classification: classifyFile("index.html", "") }];
  for (const [filePath, bytes] of Object.entries(modules)) files.push({ path: filePath, type: "application/octet-stream", fingerprint: sha(bytes), size: bytes.length, status: "SKIPPED_COMPRESSED", classification: classifyFile(filePath, "application/octet-stream") });
  const result = await buildPayloadGraph({
    files, texts: new Map([["index.html", html]]), graphRun: "w", rulesetVersion: "r",
    loadVerifiedBytes: async (file) => modules[file.path] ?? null,
    inspectUnit: (unit) => inspectDerivedUnit({ ...unit, siteRecord: SITE, scanners: DEFAULT_CHECK_SCANNERS }),
  });
  const byPath = Object.fromEntries(result.updates.map((update) => [update.path, update]));
  const connect = byPath["code/connect.js.gz"].units[0].result.walletEvidence;
  const read = byPath["code/read.js.gz"].units[0].result.walletEvidence;
  assert.equal(connect.total, 1);
  assert.equal(connect.items[0].kind, "wallet account access");
  assert.equal(connect.items[0].path, "code/connect.js");
  assert.equal(read.total, 0, "a read-only query is not wallet use");
  assert.ok(read.capability.total >= 1, "it is recorded as capability");
});
