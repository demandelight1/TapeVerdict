# Phase 2. Find every site

## Goal

Build the scanner step that finds all TapeOut sites on X Layer and saves them in the Site table.

## Start when

- Phase 1 is done.

## What to build

1. **Choose a method.** Try Method 1 first. If your connection refuses it, use Method 2.
   - **Method 1:** read the public "file added" records (`FileSet`) from the site store. Every site space that appears has a site. This needs a connection that returns past records.
   - **Method 2:** walk through the processors (`cpuCount`, `cpuAt`), then through each processor's circuits, and ask which have an open site space (`isOpened`, `accountOf`) that holds at least one file (`pathCount`). TapeBrowser's open code shows one way to walk the numbers.
2. **Save each site once** with its address, chain and site space.
3. **Mark each site active or not active** using the site store's activity check.
4. **Make it safe to rerun.** Running it again must update existing sites, not create copies.
5. **Record how many sites were found** each time it runs.

## Done when

- All X Layer sites are saved.
- Your count is close to another public list (TapeWeb or TapeBrowser's "all sites").
- Running it twice gives the same count, with no duplicates.
- Each site is marked active or not active.

## Watch out

- Many public connections refuse past records. Switch to Method 2 instead of fighting it.
- New sites appear over time. The count will not match other lists exactly. Close is enough.
- Start with X Layer only. BNB Chain comes after the whole product works.

## Verification notes

- **Initial partial runs:** Scan #7 was retained as `PARTIAL` (11 sites found, 97 candidate checks, 802 failures); the first implementation had unreliable batched RPC reads. Scan #8 was interrupted and retained as `PARTIAL` (0 found, 1 recorded failure). Scan #9 was retained as `PARTIAL` (81 found/checked, 70 added, 11 updated, 40 failures); its failures were transient RPC quorum failures during processor-boundary checks. The scanner first added bounded retries for a rejected RPC group. Scan #14 later exposed a gap: RPC quorum errors returned per-request inside a successful batch were not retried. Scan #14 is retained as `PARTIAL` with 83 sites found/checked, 0 added, 83 updated, and 260 request failures. Retry handling was then extended to retry those individual outcomes; Scans #15 and #16 completed without failures.
- **Method 2 enumeration:** The X Layer factory proxy is `0x1f09daefa827f02cbb40967cc91b259763760761` on chain 196. At the verification block, its ERC-1967 implementation slot contained `0x336e9f0f4c3fee7c8c803377e4dea00293f4ae2a`; TapeKit's `XLAYER_MAINNET.factorySeal.implementation` reference is `0xb41c1e7602eb5734be2430b72178ccb814a5293d`. The live implementation runtime was 9,376 bytes (SHA-256 `0xa1a0613dac58ccb24454e7ab232d668e2483d3d0f092f43affae8c94885aaf5f`) and contains the `cpuCount()` (`0xa94da8a7`) and `cpuAt(uint256)` (`0x4bc7cbbd`) selectors used by discovery. At the pinned block, `cpuCount()` returned 425; all 425 `cpuAt(i)` calls and all candidate boundary checks completed in Scans #10/#11.
- **Mismatch diagnosis and scope:** The warning is caused by the live proxy implementation address not matching TapeKit's factory-seal reference; the reason for the implementation change is not established by the available source or chain evidence. This is not an observed `cpuCount`/`cpuAt` interface mismatch: the live bytecode contains both required selectors and the live calls succeeded. Enumeration uses `cpuAt(arrayIndex)`, and TapeKit documents that index as the processor number; the canonical name uses `<circuitId>.2.<processorNumber>.tape`. This supports the discovery method but does not prove that the changed factory implementation is sealed or otherwise resolve the implementation warning. The warning remains visible and must not be suppressed.
- **Phase 0 cross-checks:** `cpuAt(344)` returned `0x5fe2caecced2f8c31ef73bbb0f0cee03f9bed279`; circuit ID 1 is open and `accountOf` returned `0xc17315daccfd657a249c2bc8ba6576bafd06940e`, with `pathCount` 15. Its identity is therefore `1.2.344.tape` (array index/processor number 344, circuit ID 1). `cpuAt(387)` returned `0x192e074521a6ef0da110e08a9d78561d1b2c7f55`; circuit ID 1 is open and resolves to `0x1b07ea43d65ff914d33106325c4aa4cb704ca7d4`, with `pathCount` 3. Its identity is `1.2.387.tape` (array index/processor number 387, circuit ID 1). On both processors, `nextId()` returned an existing highest token ID and `ownerOf(nextId + 1)` reverted. These checks confirm that both known Phase 0 sites were included using the actual processor array indices.
- **Method 1 assessment:** Historical `FileSet` reads work; they were not refused. In controlled tests, both `https://rpc.xlayer.tech` and `https://xlayer.drpc.org` returned historical logs around site `1.422.tape` (`76129293`–`76129392`, 100 blocks: 37 logs; through `76129393`, 101 blocks: 38 logs). A direct 200-block request to `rpc.xlayer.tech` returned HTTP 400 with JSON-RPC error `-32602`, `"block range greater than 100 max"`; TapeKit's per-provider probe also recorded HTTP 400 from both tested providers. The provider therefore enforces a 100-block maximum range (101 inclusive block numbers can fit when `toBlock - fromBlock` is 100). The scanner's 100-block window is consistent with that provider restriction. Separately, `MAX_EVENT_WINDOWS = 2000` is a local safety/operational cap. Replaying from the registry deployment block (70,995,218) to the final scan block requires over 51,000 sequential 100-block requests in the current Method 1 implementation. Method 2 was retained because a full replay is operationally impractical under that implementation, not because historical records are unavailable. No tens-of-thousands-request replay was launched.
- **Independent public comparison:** TapeWeb was inspected in a normal browser and through its publicly served `main.js`, `/api/sites`, and `/api/snapshot` endpoints (HTTP 200). At the 2026-11-18 02:03 UTC observation, its public listing reported 244 sites total: 168 BNB Mainnet and 76 XLayer. Its JavaScript identifies the API as all-chain data with a `chain` field and implements the XLayer filter by matching `s.chain === key`; the comparison used only `chain === "xlayer"`. Each XLayer API record includes `tokenId`, processor (`cpu`), container and `pathCount`; all 76 had files, unique canonical identities and unique containers. The API listing timestamp was 01:53 UTC; its snapshot had scanned through block 76,197,994. Compared with Scan #16 (pinned block 76,196,606), TapeWeb's 76 identities all appeared in TapeVerdict; none were missing. TapeVerdict had 8 additional identities, giving an absolute difference of 8 or 10.53% of TapeWeb's XLayer count. Seven additional identities were inactive and one active in TapeVerdict. The complete identity overlap and 10.53% count difference are reasonably close for this phase, while the different inclusion criteria (especially inactive sites) are explicit. TapeBrowser's supplied repository URL returned a not-found page; no TapeBrowser data or code was used.
- **Activity meaning and verification:** Discovery separately establishes an opened circuit (`isOpened`/`accountOf`) and a non-empty site space (`pathCount > 0`). `active` is the TapeOut DomainBinding payment-activation result: `isLive(canonicalName, container) OR isContainerLive(container)`, per TapeKit SPEC §3.4. It does not mean merely that a container exists, that a circuit is open, or that files exist. The scanner only classifies inactive when both calls successfully decode to `false`; an unreadable result is an error and is not silently stored as inactive. In each complete scan, `sitesChecked` equalled `sitesFound` and the failure count was zero.
- **Historical scan results:** Scan #10 found/checked 82 sites (1 added, 81 updated); Scan #11 found/checked 82 (0 added, 82 updated). Both covered 425 processors and 11,881 candidate circuit IDs and completed with zero failures. Scan #11 left 82 unique site names and 82 unique, non-null container addresses: 61 active and 21 inactive. Scan #12 repeated the 82-site census (0 added, 82 updated, zero failures). Scan #13 found 83 sites (1 added, 82 updated, zero failures), including `1.2.423.tape`, which was absent from the older Scan #12 block. Scan #14 found and updated 83 sites but was `PARTIAL` with 260 per-request quorum failures: the earlier retry logic retried rejected RPC batches but not error results returned inside an otherwise successful batch response.
- **Scan #13:** Completed at pinned block 76,174,998 after the TapeWeb comparison exposed the newer `1.2.423.tape` site. It inspected 426 processors and 11,894 candidate circuit IDs, found and checked 83 sites, added 1 and updated 82, with zero failures. PostgreSQL then contained 83 sites (62 active, 21 inactive), with no duplicate names, duplicate containers, or null container addresses.
- **Retry correction and final idempotency:** The scanner now retries individual outcomes that contain RPC errors, in addition to thrown group errors, before splitting/recording persistent failures. Scan #15 completed with 84 sites checked (1 added, 83 updated, zero failures). The inventory increased from 83 to 84 as discovery found a new site at a later chain block. Scan #16 then completed with 84 found/checked (0 added, 84 updated, zero failures), confirming stable count and idempotent upserts. The inventory was 84 before and after Scan #16, with 84 unique canonical names and 84 unique non-null container addresses.
- **Final activity totals:** After Scan #16, the inventory contained 63 active and 21 inactive sites. All 84 were checked; the run had zero RPC/discovery failures. The scanner uses `DomainBinding.isLive(canonicalName, container) OR isContainerLive(container)`; only two successful `false` results classify a site as inactive. An unreadable/invalid result is recorded as a failure and is not accepted as inactive. Activity can change over time.
- **Final verification run:** Scan #16 completed at pinned block 76,196,606 (2026-11-18 02:02 UTC): 84 found, 84 checked, 0 added, 84 updated, zero failures. PostgreSQL had 63 active and 21 inactive sites, no duplicate names, no duplicate containers, and no missing container addresses.

## Discovery reliability (after Scan #32)

Full Scan #32 (2026-11-25) recorded discovery failures while this computer had no network (Wi-Fi dropped at 03:16 UTC and stayed down) and then slept on a critical battery. That count was 346, but it double-counted. Only 98 failure samples were kept, all `isOpened` checks on processor 323, tokens 119–216. The remaining failures were never sampled, so the full set is not known. Live probes afterwards showed all four endpoints answering and agreeing. Phase 2's retries lasted only seconds, so the outage used up whatever checks were in progress. `lib/phase2-recovery.js` and `runRequests` in `lib/phase2-run.js` now handle this.

### Agreement is unchanged

- **Quorum:** every read is still decided by TapeKit's `rpc.many`, which accepts an answer only when **two independent operators** return identical results.
- **Operators:** the four configured endpoints belong to two operators:
  - **OKX:** `rpc.xlayer.tech`, `xlayerrpc.okx.com`, and `196.rpc.thirdweb.com`, which TapeKit treats as an OKX forwarder;
  - **dRPC:** `xlayer.drpc.org`.

  The three OKX endpoints count as **one** operator, so dRPC must always agree with OKX.
- **Two failure kinds stay distinct:**
  - `rpc.short`: not enough agreeing answers. This can be retried.
  - `rpc.conflict`: valid answers disagree. The exact conflicting read (TapeKit names it) is isolated and stays unresolved. It is **never retried into acceptance**, neither within the in-group retries nor in recovery. The other reads in its group continue normally.

### Failed-check ledger

Every check that still fails after the in-group retries is recorded in a complete ledger, with no size limit. Each entry keeps:
- the stage, processor and token;
- the method and exact arguments, including the pinned block;
- the error category and whether it can be retried;
- TapeKit's per-node error messages, sanitized and marked **not attributed**: TapeKit does not say which endpoint produced each message;
- a per-endpoint snapshot from TapeKit's statistics (operator, last error, rate limiting, cooldown);
- first and last failure times, attempts, and whether and when it was resolved.

Recovery and the final unresolved count use this ledger, never the bounded samples.

**Accounting corrections:**
- **Counted once.** A failed check is counted once: earlier the request runner and the result processing each counted it.
- **Innocent reads stay successful.** `rpc.many` rejects a whole group when one read lacks agreement, so failing groups are now halved down to single reads. Only reads that fail on their own are recorded; agreed reads in the same group stay successful.

### Recovery passes

- **When:** after each discovery stage, only that stage's **unresolved, retryable** reads are asked again, after **30 s** and then **120 s**.
- **Same reads:** each retry uses the original method, arguments and **pinned block**, through the same `rpc.many`.
- **Nothing else repeats:** successful reads are not repeated, processors are not re-enumerated, and other operations are not repeated.
- **Same pacing:** recovery groups run one at a time, with the normal group size, pacing, request timeouts and TapeKit's provider cooldown.
- **Budget:** recovery waiting is capped at **900 s per discovery run**.

### Client-offline detection

TapeKit reports network failures only as the text "fetch failed". A separate probe therefore sends one small `eth_chainId` request to each endpoint in parallel, taking **at most 5 s**, and reads the real error codes (`ENOTFOUND`, `EAI_AGAIN`, `ECONNREFUSED`, `ECONNRESET`, `ENETUNREACH`, `EHOSTUNREACH` and similar).

- **Offline means every operator unreachable.** The computer counts as offline only when **every operator** has every one of its endpoints failing with such a transport error.
- **Not proof of offline:** HTTP 429, HTTP 5xx, JSON-RPC errors, timeouts and unclassified errors.
- **One provider down** is not offline. Quorum still applies and recovery handles it.

The probe runs at the first lack of agreement in each group, before retries or subdivision, and before each recovery pass.

**While offline:**
- Discovery waits **15, 30, 60, 120, 120, 120 and 120 s**, re-probing after each wait.
- Total offline waiting is capped at **600 s per discovery run**.
- When connectivity returns, the exact unresolved reads resume.
- When the budget is spent, further reads are recorded as `client-offline` without being requested again.

### Diagnostics

`runDiscovery` returns `unresolvedChecks` and `diagnostics`, which the Phase 2 CLI stores in `Scan.errors` and Phase 5 stores in `Scan.details.discovery`. They include:
- totals: checks, successful, failed, unresolved, and resolved by recovery;
- counts by category and kinds of endpoint error;
- rate-limited requests;
- failures per processor, stage and operator (an operator counts once however many of its endpoints failed);
- first and last failure, and the pinned block and its age;
- recovery passes and offline episodes;
- up to 100 unresolved samples.

Failure and warning samples have **separate** limits of 100 each; the counts are always exact.

Per-operator statistics only cover what TapeKit exposes: HTTP and network failures appear in its endpoint statistics, but JSON-RPC errors inside a successful response do not.

### Outcomes and limitations

- **PARTIAL:** any unresolved required read keeps discovery **PARTIAL**. COMPLETE needs every check agreed and no other failure.
- **Sites are protected.** A failed read never marks a site inactive. Existing Site records are left untouched when discovery is incomplete, and no site is written from an unresolved read.
- **Bootstrap reads have no recovery.** Chain ID, contract code, the registry deployment-block search, implementation slots, the pinned block and the log probe can still stop discovery as **FAILED**. Phase 5 then continues with the Site rows already known.
- **Event-log discovery** (Method 1, not used in production) does not have this recovery.
- **More requests per failing read.** Halving to single reads means a persistently failing read is retried at each halving level, about 3 attempts per level.
- **Not yet tried live.** These changes are covered by synthetic tests (`scripts/phase2-recovery.test.js`, run with `npm run phase2:test`) and have **not yet been exercised in a live discovery run**.

## Factory trust guard (after the factory trust audit)

Discovery now runs only against a reviewed identity of the processor factory. The policy is held in two version-controlled files:

- `config/factory-trust.json` records the following. Approving an implementation records a reviewed identity, **not** proof that its code is safe. Implementation `0x336e…ae2a` has no verified source.
  - the factory proxy and its code hash;
  - the EIP-1967 slots, with admin and beacon expected to be zero;
  - the approved implementations, each with a code hash, install block, install transaction, source status and limitation;
  - `expectedIsSealed`;
  - the owner Safe: code, singleton, version, threshold, signers, modules, guard and fallback handler;
  - the processor beacon and implementation;
  - the allowed processor proxy code, with executable fingerprints;
  - the companion beacons and their proxy code;
  - the approved baseline digest.
- `config/processor-baseline.json` lists exactly the approved processors:
  - indexes 0–452, each with its address and code hash;
  - evidence block 76,967,411 and its hash, with `observedCpuCountAtEvidenceBlock` 455;
  - `pendingIndices` [453, 454];
  - a Keccak-256 digest of the canonical JSON of every field except `integrity`. It is currently `0x25a9001f…53a3`. It replaced the audit proposal's `0x5b3ac55b…417a` after the structure was finalised; the reason is recorded in both files.

**No automatic approval.** Every `approval` (`approvedBy`, `approvedAt`) is empty in the committed files. Until a person fills them in, runtime validation stops with `trust-approval-missing`, so **discovery and full scans cannot run.**

**Where it runs.** After the chain-ID check, block pinning and network verification, and before:
- the registry deployment search;
- any enumeration result being accepted;
- any Site write.

All trust reads use the pinned block and the existing two-operator quorum and recovery passes. Discovery then enumerates only the verified list. Method 1 (event logs) is disabled until it cross-checks every processor against the baseline.

**What stops discovery.** Each of these raises a `TrustError` (`configuration`, `violation` or `unverified`), and nothing is written:
- a changed implementation, proxy code or slots, owner, Safe (signers, threshold, singleton, modules, guard, fallback handler), `isSealed` or beacon;
- a reduced or increased `cpuCount`;
- a changed, reordered or duplicated `cpuAt` entry;
- `isCPU` false;
- an unknown beacon;
- unexpected processor code;
- non-zero processor proxy slots;
- a companion where a processor is expected;
- an unreadable, reverted or unagreed read;
- a missing, invalid or modified configuration file.

The baseline is never repaired or extended automatically. The TapeKit factory-seal warning is unchanged.

**Phase 5.**
- **Trust failure:** the scan ends **FAILED** with a `TRUST` error and a `trustFailure` result. There is no retrieval, no rating and no Site update, and the Scan record and diagnostics are kept. The CLI exits with code 3.
- **Scoped scans, or a discovery that failed before trust:** the factory and each target processor (index, address, beacon, slots, code) are verified before Phase 3.
- **Ordinary discovery failures:** behaviour is unchanged.

**Operator tools.** All are read-only and never change `config/`:
- `npm run processors:review -- --from 453`: identity, code, slots, deployment block and transaction, companion, tokens, opened sites with file counts and activity reads, and database references.
- `npm run factory:review`: implementation and upgrade history, Safe, heuristic selector view, enumeration, newly created contracts, and differences from the configuration. It writes a proposal only.
- `npm run processors:digest`: prints the canonical digest.

Reports are written to `.tapeverdict-data/reviews/`.

Tests: `scripts/phase2-trust.test.js` (synthetic; fixture `scripts/phase2-trust-fixture.js`), plus trust cases in the Phase 2 recovery and Phase 5 suites.

## Next

Do not begin Phase 3 as part of this closure task.
