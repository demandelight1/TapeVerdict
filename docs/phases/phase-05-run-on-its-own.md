# Phase 5. Make it run on its own

## Goal

Join the earlier steps into one scan that repeats on a schedule without anyone touching it.

## Start when

- Phase 4 is done.

## What to build

1. **One scan command** that runs, in order: find sites (Phase 2), read files (Phase 3), run checks and set colours (Phase 4).
2. **A record of every scan** in the Scan table: start, end, sites checked, sites changed, errors.
3. **Safe failure.** One failing site must not stop the scan. Log it and continue.
4. **Skip unchanged sites.** A site whose files did not change keeps its colour and is not rechecked.
5. **A schedule** that runs the scan every 6 hours. Use a server cron job or a scheduled GitHub Action.
6. **A guard against overlap.** A new scan must not start while the previous one is still running.

## Done when

- One command runs the full scan from start to finish.
- Each run appears in the Scan table.
- A deliberately broken site is logged and skipped.
- Two scheduled runs finish without you touching anything.

## Watch out

- The scan can take minutes. It must not run inside a short-lived serverless function.
- Be gentle with public connections. Too many requests at once get refused.
- Keep the logs readable. You will need them when something fails.

## Implementation (v1)

`npm run scan` (`scripts/phase5-scan.js`) calls `runScan()` in `lib/phase5-scan.js`. It reuses the existing phase code:
- Phase 2: `runDiscovery()` in `lib/phase2-run.js`;
- Phase 3: `processSites()` and `processSiteFiles()` in `lib/phase3-reader.js`;
- Phase 4: `inventoryFromPhase3Result()`, `isSafelyUnchanged()` and `rateSite()` in `lib/phase4-site-rating.js`.

No detector, colour rule or schema changed.

### Scan sequence

1. **Lock.** Acquire the global scan lock and confirm it is held. If another scan holds it, the run stops with "Scan not started" and records nothing.
2. **Stale scans.** Mark any leftover `RUNNING` Scan rows as `ABANDONED`. This is safe because every scan writer holds the lock, so such rows belong to dead processes.
3. **Scan row.** Create one Scan row with `status: "RUNNING"` and `scanType` `"FULL"` for a full run or `"SCOPED"` for a `--site` or `--limit` run.
4. **Discovery** (full scope only). A discovery failure is recorded, and the scan continues with the Site rows already known. The scan can then no longer be COMPLETE. Phase 2 retries unresolved reads in bounded recovery passes and pauses (within a time limit) if this computer is offline; see "Discovery reliability" in [phase-02-find-sites.md](./phase-02-find-sites.md).
5. **Load sites.** Load the X Layer Site rows in scope.
6. **Per site,** with at most two sites at a time by default:
   1. Phase 3 reads the site's files. It always runs: it refreshes activity, fingerprints and the inventory.
   2. Reload the Site with all its File rows, including `REMOVED` ones, plus its Signs and FileCheckRuns.
   3. Convert the Phase 3 result with `inventoryFromPhase3Result()`.
   4. If `isSafelyUnchanged()` passes, keep the stored rating and skip Phase 4.
   5. Otherwise run `rateSite()` with that inventory. Sites whose inventory failed are rated too, so they become GREY and any manual override is kept.
   6. A failure is recorded against that site and the next site continues.
7. **Progress** is saved to the Scan row every five sites.
8. **Finish.** Write the end time, status, counts, details and error samples, then release the lock in `finally`.

Before each site, and before each rating write, the run checks that it still holds the lock. If the lock is lost, or the database stops answering, the run stops taking new sites, finalizes the Scan row as FAILED if it can, and releases the lock.

### Run scope

| Command | Scope | Discovery | `Scan.scanType` | `details.scope` |
|---|---|---|---|---|
| `npm run scan` | full | runs | `FULL` | `type: FULL`, `fullInventory: true` |
| `npm run scan -- --site=1.2.344.tape` | one known site | skipped (`SKIPPED_SCOPED`) | `SCOPED` | `type: SITE`, `site`, `fullInventory: false` |
| `npm run scan -- --limit=N` | first N known sites | skipped (`SKIPPED_SCOPED`) | `SCOPED` | `type: LIMIT`, `limit`, `fullInventory: false` |

`--site` takes the canonical address (`<circuitId>.2.<processorNumber>.tape`), not the numeric Site ID.

Other options:
- `--concurrency=N`: 1 to 5 sites at a time, default 2.
- `--no-skip`: re-inspect every site. It does not change the scope: a full run with `--no-skip` is still `FULL`, and a scoped run is still `SCOPED`.

`details.scope.skipUnchanged` records whether the skip was allowed. The CLI names a scoped run "not a full inventory scan".

Other scan types are unchanged:
- `DISCOVERY`: the standalone Phase 2 command; it is the schema default, so that command sets no type.
- `FILE_READ`: the standalone Phase 3 command.

### Who writes what

| Field | Owner |
|---|---|
| `Site.active` | Phase 2 (on-chain activity) and Phase 3 (TapeKit resolution) |
| `Site.lastChanged` | Phase 3, only when files are new, changed or removed |
| `Site.colour`, `autoColour`, `lastChecked`, `inventoryStatus`, `reportFacts` | Phase 4 only (`persistSiteReport`) |
| `Site.overrideColour`, `overrideNote` | the hand-review functions only |

Phase 3 never writes `Site.colour`, under any invocation, so it can never bypass a manual override. Neither Phase 2 nor Phase 3 writes `Site.lastChecked` any more: it means the latest persisted security inspection.

### Explicit inventory outcome

`processSiteFiles()` returns `inventory: { enumeration, reconciliation, reason }`.

**`enumeration`:**
- `COMPLETE`: every manifest path was valid and the list was not truncated.
- `PARTIAL`: the list was truncated or contained invalid paths.
- `EMPTY`: the manifest listed no files.
- `FAILED`: the site could not be resolved or opened, or its manifest could not be read.

**`reconciliation`:**
- `COMPLETE`: existing File rows were read, a row was written for every listed path (including failed retrievals), and removed paths were marked `REMOVED`, with no database error.
- `FAILED`: any of those database reads or writes failed.
- `NOT_RUN`: enumeration failed first, or this was a dry run.

`inventoryFromPhase3Result()` maps this to `Site.inventoryStatus`:
- `FAILED`: enumeration failed, or there is no explicit outcome.
- `RECONCILIATION_FAILED`: the manifest was read but the records were not reconciled.
- `EMPTY`, `PARTIAL` or `COMPLETE`: as above.

Error text is no longer matched. A `COMPLETE` inventory can still contain files that failed retrieval or integrity checks (such as the `10.2.4.tape` fingerprint mismatch). Those are recorded per file and keep the rating GREY.

### Unchanged-site skip

Phase 3 runs for every site; the skip only avoids Phase 4. `isSafelyUnchanged()` allows the skip only when **all** of these hold:
- The Site is active, and this scan's Phase 3 result confirms it as active, with no errors and no incomplete read.
- The explicit inventory is COMPLETE, and the stored `inventoryStatus` is COMPLETE.
- The stored `reportFacts` use version 2, come from a complete inspection, and include `rulesetVersion` and `inventoryDigest`.
- `rulesetVersion` equals the current ruleset version.
- `inventoryDigest` equals the digest of the current File rows.
- The stored `autoColour` exists and is not GREY.
- The stored `colour` equals `overrideColour ?? autoColour`.
- A pure recalculation with `calculateSiteRating()` is complete and gives the stored `autoColour`. That recalculation requires:
  - every current text file is verified;
  - no file is unsupported;
  - all nine checks have a COMPLETE run for each verified file's current content hash;
  - no unresolved FAILED or LIMITED run remains.

A missing version or digest never skips. A failed run counts as resolved when a newer COMPLETE run exists for the same file, check and current content hash. A run for other content never resolves anything. When two runs have the same timestamp, the non-COMPLETE one wins.

**Inventory digest** (`computeInventoryDigest`): a SHA-256 over the current, non-`REMOVED` File rows, sorted by path. Each row contributes:
- path;
- fingerprint;
- content SHA-256;
- download status (`DOWNLOADED_VERIFIED` and `UNCHANGED_VERIFIED` count as one "verified content" value);
- integrity status;
- type;
- size;
- inspection classification.

This catches changed content, new files (including binary files, which are never downloaded), status changes, and a removed file that returns with the same fingerprint.

**Ruleset version** (`computeRulesetVersion`): a SHA-256 over these inputs. Any change, even to a comment, forces every site to be inspected again.

1. **Sources.** The content of every file returned by `rulesetSourceFiles()`, with line endings normalized. That set is every `lib/phase4-*.js` module plus every file they reach through static `import`/`export … from` statements, which are matched only at the start of a line. Paths that don't exist are ignored. Today that is 29 files:
   - the 13 `lib/phase4-*.js` modules;
   - `lib/phase3-files.js`;
   - `config/settings.js`;
   - the 14 TapeKit kernel modules under `TapeKit/kernel/src/` (`lib/phase3-files.js` imports the kernel index).
2. **Configuration:**
   - the chain ID;
   - the configured X Layer RPC list (`xlayerSettings.rpcUrls`);
   - the text-file size limit (`maxTextFileBytes`, including `TAPEVERDICT_MAX_TEXT_FILE_BYTES`);
   - the nine required checks;
   - the report-facts version.
3. **Runtime:**
   - the Node.js major version;
   - `rulesetPackageVersions()`: the installed `node_modules` version of every third-party package those files import. Today that is only `dotenv`, which `config/settings.js` uses to load configuration.

No other third-party package is imported by the detection or rating code; the remaining imports are Node built-ins. Dynamic imports inside the TapeKit kernel load only Node built-ins.

### Scan status

`COMPLETE` means the orchestration completed as defined. It never means every site is GREEN or every file was verified.

| Status | Meaning |
|---|---|
| `RUNNING` | In progress. |
| `COMPLETE` | Every site in scope was handled with no operational failure. For a full scan, discovery was also COMPLETE. Sites may still be GREY, RED or YELLOW, and files may still have content outcomes. |
| `PARTIAL` | Discovery was not COMPLETE (full scan), or at least one site had an operational failure, or the run was interrupted, or not every selected site was handled. The run still finished cleanly and released its lock. |
| `FAILED` | A process-wide failure stopped the run: the lock was lost or invalid, the database stopped answering, the site list could not be loaded, or `--site` named no known site. |
| `ABANDONED` | A `RUNNING` row left by a process that died, found and closed by a later scan. |

### File and site outcomes

Each current file's Phase 3 status (read from the File rows Phase 3 just reconciled) falls into one of three groups.

**Normal outcomes.** These are not counted as issues:
- `DOWNLOADED_VERIFIED` and `UNCHANGED_VERIFIED` (verified content);
- `SKIPPED_BINARY` (intentional binary/media skip; never makes a site GREY on its own);
- `SKIPPED_INACTIVE` (the site is confirmed inactive).

**Expected content outcomes** (`CONTENT_OUTCOME_STATUSES`). A check ran correctly and gave a deterministic result:
- `INTEGRITY_FAILED` (fingerprint mismatch);
- `INCOMPLETE` (TapeKit could not return verified complete content; the `10.2.4.tape` anomaly is recorded this way);
- `MISSING_FINGERPRINT`;
- `INVALID_UTF8`;
- `SKIPPED_TOO_LARGE`;
- `SKIPPED_UNSUPPORTED`;
- the untyped-content outcomes of Priority 1 (`SKIPPED_UNSUPPORTED_TEXT`, `SKIPPED_AMBIGUOUS`, `SKIPPED_*_USED`);
- the Phase 9 S3 payload-graph outcomes (`SKIPPED_COMPRESSED_APP`, `PAYLOAD_FAMILY_UNRESOLVED`, `PAYLOAD_UNRESOLVED`, `MANIFEST_HASH_MISMATCH`, `DECOMPRESSION_FAILED`, `DECOMPRESSED_TOO_LARGE`, `DECODER_UNSUPPORTED`, `GRAPH_LIMIT_REACHED`).

The payload graph's site outcome travels with the Phase 3 result into Phase 4. A `PARTIAL` or `NOT_RUN` graph is a content outcome, counted in `sitesWithGraphIncomplete`. Only a graph that stopped with an error (`GRAPH_ERROR`) is an operational failure (`PAYLOAD_GRAPH_ERROR`, scan PARTIAL).

Phase 9 S4: Phase 3 inspects verified derived content inside the graph pass, under the same site budget, and stores `DerivedContent`, `DerivedCheckRun` and derived `Sign` rows. `INSPECTED_DECOMPRESSED` is not a content outcome: Phase 4 accepts it only against current stored results, otherwise it reports `DERIVED_INSPECTION_INCOMPLETE`. The skip check loads the site's derived rows, and the counters `derivedUnitsInspected` and `derivedUnitsComplete` record each scan's derived inspections.

These make that site's inspection incomplete, so it is GREY unless a current RED sign applies. They are never reclassified as verified and the content is never stored. **They do not affect the scan status.**

**Operational failures.** The pipeline could not do its job for that site in this run:
- `FAILED_RETRIEVAL` (the file could not be fetched or its metadata read after retries);
- manifest enumeration `FAILED` (resolution, identity or manifest failure);
- reconciliation `FAILED` (File rows could not be read or written, or the Site row could not be updated);
- an exception from Phase 3 or Phase 4 for that site.

Each makes the scan **PARTIAL**. A failure that shows the run itself cannot continue makes it **FAILED** instead: the database not answering a health check after a site error, a lost lock, or the site list failing to load. Discovery `PARTIAL` or `FAILED` makes a full scan PARTIAL; known sites are still processed.

A persistent `FAILED_RETRIEVAL` keeps scans PARTIAL until it clears, because it is an unexplained fetch failure, not a verified integrity result. A truncated (`PARTIAL`) or `EMPTY` manifest is a site outcome: the site is GREY and the scan status is unaffected.

### Counters

Existing Scan fields keep their established meanings:
- `sitesFound`, `sitesAdded`, `sitesUpdated`: from discovery.
- `sitesChecked`: sites processed by Phase 3.
- `sitesChanged`: sites whose files were new, changed or removed (the Phase 3 meaning).

`details.counters` adds:

| Counter | Meaning |
|---|---|
| `sitesDiscovered` | Phase 2 `sitesFound`; `null` if discovery failed or was skipped |
| `sitesSelected` | Site rows in scope |
| `sitesProcessed` | Phase 3 returned a result |
| `sitesRated` | `rateSite()` completed and persisted |
| `sitesSkippedUnchanged` | `isSafelyUnchanged()` passed, so Phase 4 did not run |
| `sitesInventoryChanged` | Phase 3 reported new, changed or removed files |
| `sitesRatingChanged` | rated sites whose colour, automatic colour, inventory status or report facts changed (timestamps ignored) |
| `sitesIncomplete` | rated sites whose persisted inspection was incomplete, for any reason (content outcomes, an unsupported file, a failed or limited check, an inventory problem, an inactive site) |
| `sitesWithContentIssues` / `filesWithContentIssues` | sites, and files, with at least one current file in an expected content outcome; no effect on scan status |
| `sitesWithRetrievalIssues` / `filesWithRetrievalFailures` | sites, and files, with at least one current file in `FAILED_RETRIEVAL` (operational) |
| `siteErrors` | sites with at least one operational failure of any kind; each site counts once, however many failures it had |
| `discoveryErrors` | Phase 2 failure count (each failed check counted once) |
| `fatalErrors` | 1 if a process-wide failure stopped the run |
| `abandonedScans` | stale `RUNNING` rows marked `ABANDONED` |

`Scan.details.discovery` also keeps Phase 2's `unresolvedChecks` and `diagnostics` (complete failure counts, recovery and offline episodes, bounded samples), described in [phase-02-find-sites.md](./phase-02-find-sites.md).

`Scan.errors` holds `{ count, samples, siteErrors, discoveryErrors, fatalErrors }`, where `count` is the number of failure events. There are at most 100 samples, each `{ stage, code, siteId, address, context, message }`, with stage `DISCOVERY`, `INVENTORY`, `RETRIEVAL`, `RATING` or `SCAN`. Messages are cut to 300 characters, with control and bidirectional characters removed. Database URLs, credentials, bearer tokens and 64-hex values are redacted. Stack traces, file contents, headers and connection strings are never stored. Content outcomes are not error samples.

### Global scan lock

`lib/phase5-lock.js` takes a PostgreSQL session advisory lock, `pg_try_advisory_lock(1414939732, 5)`:
- `1414939732` is `0x54564454`, ASCII "TVDT".
- `5` stands for the scan pipeline.

**Behaviour:**
- **One connection, one backend:** the lock is held on one dedicated `pg.Client` connection for the whole run. Right after acquiring, the lock records `pg_backend_pid()` and confirms in `pg_locks` that this backend holds the exact lock (classid, objid, `objsubid = 2`).
- **Health check:** `assertHeld()` checks three things. If any fails, the lock is lost:
  - the connection has emitted no `error` or `end`;
  - `pg_backend_pid()` still equals the recorded PID;
  - that backend still holds the exact lock.
- **Single use:** once invalid, a lock instance never becomes valid again. It does not reconnect or reacquire, and later calls keep failing. The scan aborts as FAILED.
- **Release:** `release()` unlocks if the connection is still usable, and always closes the client. PostgreSQL also releases the lock when the connection ends or the process dies.
- **Checkpoints:** the orchestrator checks the lock before discovery, immediately before discovery writes Site rows (`assertCanWrite`), before loading sites, before each site, before each rating, and after the last site.
- **Shared:** `npm run scan`, `npm run phase2:discover` and `npm run phase3:read` (except dry runs) all create the lock through `createScanLockFromEnv()` and acquire it **before** creating a Scan row. A refused or failed acquisition records nothing. The Phase 2 command checks the lock before writing sites, and the Phase 3 command checks it before each site. The library functions (`runDiscovery`, `processSiteFiles`, `processSites`, `rateSite`, `runScan`'s callees) never take a lock, so Phase 5 never nests one.

**Direct-connection requirement (operator responsibility).** A session advisory lock only works on a direct connection. A transaction-mode pooler can run consecutive statements on different backends.
- **What the operator must do:** set `SCAN_LOCK_DATABASE_URL` to the provider-issued **direct** endpoint for the same database (for example, a provider's "direct connection" string, not its "pooled" or "transaction" string).
- **What the code rejects:** known pooler endpoints where it can identify them: ports 6432 and 6543, hosts naming `pooler`, `pgbouncer`, `pgpool`, `odyssey`, `pgcat`, `supavisor` or a `proxy`, and `pgbouncer=true` or `pool_mode=transaction|statement` parameters.
- **Limits of that check:** it cannot prove that any other endpoint is direct, so passing it does not establish session affinity. The backend-PID and `pg_locks` checks are an additional defence, not a substitute. Behind an undetected pooler the first checks could happen to land on the same backend.
- **Leftover lock risk:** if the lock is found to be invisible, the code attempts an unlock before closing. Behind a pooler, though, a lock taken on another backend can remain held until the pooler closes that backend's connection.

### Deployment requirements

- **Database:**
  - Apply `prisma/migrations/20261124120000_phase4_site_rating` (`npx prisma migrate deploy`).
  - Regenerate the client (`npx prisma generate`; `generated/prisma` is git-ignored).
  - Rating writes need `Site.overrideColour`, `autoColour`, `inventoryStatus`, `reportFacts`, `Sign.contentSha256` and the `FileCheckRun` table.
  - **This migration has not been applied.**
- **Lock:** `SCAN_LOCK_DATABASE_URL` set to the provider-issued direct endpoint (see `.env.example` and the lock section above).
- **Storage:** persistent disk for `.tapeverdict-data/site-files`. Verified content lives there between runs, and Phase 4 reads it. An ephemeral runner would download everything again on every run.
- **Runtime:** Node 24 (tested on v24.14.0) and a long-running process, never a short-lived serverless function. The run must start from the project root, because `projectRoot` is the current directory.
- **Load:** Phase 3 reads two sites at a time by default, with two file-metadata reads per site, and retries with backoff.

### Example six-hour schedule (example only: not installed or enabled)

Cron:

```cron
# m h dom mon dow  command
15 */6 * * *  cd /srv/tapeverdict && /usr/bin/npm run scan >> /var/log/tapeverdict/scan.log 2>&1
```

systemd timer:

```ini
# /etc/systemd/system/tapeverdict-scan.service
[Unit]
Description=TapeVerdict scan
After=network-online.target

[Service]
Type=oneshot
WorkingDirectory=/srv/tapeverdict
ExecStart=/usr/bin/npm run scan
User=tapeverdict

# /etc/systemd/system/tapeverdict-scan.timer
[Unit]
Description=Run the TapeVerdict scan every six hours

[Timer]
OnCalendar=*-*-* 00/6:15:00
Persistent=true

[Install]
WantedBy=timers.target
```

Manual runs use the same command, so they share the lock with scheduled runs. A run that starts while another holds the lock exits without recording anything. No GitHub Action or production host is configured.

### Tests

`npm run phase5:test` (`scripts/phase5-scan.test.js`) uses only:
- an in-memory database stand-in;
- a fake TapeKit kernel and RPC;
- fake locks, and a fake `pg` client for the real lock code;
- synthetic sites;
- temporary directories.

It covers the pipeline order, discovery failure, broken sites, colour ownership and overrides, every skip condition, ruleset and digest changes, a returning removed file, a new binary file, superseded and unresolved check failures, inactive, empty and incomplete inventories, rating precedence, `fullyOnChain` never YES, the lock (refusal, loss, pooler detection, fail-closed configuration), stale scans, error redaction, interrupts and fatal failures, and scoped runs.

## Next

Open `phase-06-website.md`.
