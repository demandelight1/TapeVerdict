# Phase 3. Read each site's files

## Goal

For every saved site, record its files and download the ones that can be checked.

## Start when

- Phase 2 is done.

## What to build

For every site in the Site table:

1. **List its files.** Save each file's path, type, size and fingerprint in the File table.
2. **Download only text files:** HTML, JavaScript, CSS, JSON and SVG. Skip images, video, audio and fonts, but still record them.
3. **Read the optional site info file** (`deweb.json`) when it exists. Save the site's name, description and category. If it is missing, use the home page title as the name.
4. **Detect changes.** Compare each file's fingerprint with the last run. Mark the site as changed only when a fingerprint is new or different. Do not download unchanged files again.
5. **Handle the GREY cases.** Mark a site as "could not check" when:
   - it is not active,
   - its files are incomplete,
   - its files fail TapeOut's integrity check.
6. **Set a size limit** for a single file. Record any file skipped for size.

## Done when

- Every site has its files recorded.
- Text files are downloaded and others are skipped.
- A second run downloads nothing when nothing changed.
- At least one GREY case is handled without a crash.

## Watch out

- One broken site must not stop the others. Record the problem and move on.
- SVG files can contain code. They count as text files.
- Keep the downloaded text somewhere the checks in Phase 4 can read it.

## Implementation and verification record

The standalone scanner is `npm run phase3:read`. It uses the TapeKit kernel, stores file metadata and retrieval status in `File`, and writes only verified text bytes under the ignored `.tapeverdict-data/site-files/` directory. The configured per-text-file limit is 2 MiB. Scanner reads use bounded retries (up to three retries with exponential backoff); full inventory runs were serialized with `--concurrency=1`.

### Known-site and inactive-site checks

- Scan #18 checked `1.2.344.tape`: 15 unique files, 11 binary skips, four already-verified text files unchanged, no errors.
- Scan #19 checked `1.2.387.tape`: three new text files downloaded and verified, no errors.
- Scan #20 checked inactive `1.2.0.tape`: the site resolved as unpaid/inactive; its one file's metadata was recorded, content was not read, and the site was marked GREY without stopping the scan.
- Two existing `deweb.json` files (`2.2.333.tape` and `1.2.410.tape`) were recorded as verified and unchanged. The scan had no metadata parse failures.
- Phase 3 unit tests cover new, unchanged, changed, and removed fingerprints; the changed-content test verifies a changed fingerprint triggers a new read.

### Full-inventory history

All prior scan records are preserved.

| Scan | Scope and result |
|---|---|
| #21 | Initial 84-site run was partial: 1,177 reported paths, 1,093 new File rows, 19 unchanged, 201 verified text downloads, 836 binary skips, 68 file retrieval failures. The scanner's aggregate error/warning counters at this time were double-added; the stored 218/62 totals represent 109/31 observations. The main failure was transient RPC quorum shortages, and some sites were not classified. |
| #22 | Retry-enabled 84-site run checked all sites and recorded 2,646 reported paths. It recovered the inventory but exposed 10 errors and 196 warnings; the stored aggregate displayed 20/392 due to the same counter bug, which has since been fixed. Nine apparent integrity failures were caused by duplicate slash-prefixed aliases on `10.2.6.tape`; one separate incomplete file on `10.2.4.tape` remained. |
| #23 | Targeted alias correction for `10.2.6.tape`: 32 canonical file identities, 15 legacy alias rows marked `REMOVED` (not deleted), zero integrity failures, and 27 verified text files reused unchanged. The two remaining unsupported files on that site are Markdown license files. |
| #24 | Corrected full run: 84/84 sites checked, 2,631 unique canonical file identities, 0 new/changed/removed files, 1,076 verified text files reused, 940 binary skips, 419 inactive-file skips, 194 unsupported files, one persistent incomplete file, and 38 GREY sites. Status: PARTIAL. |
| #25 | Unchanged full second run: the same 84 sites and 2,631 unique file identities; zero new, changed, or removed files and zero text downloads. The same one integrity failure and GREY/unsupported results remained. Status: PARTIAL. |
| #28 | Targeted recheck of `1.2.245.tape`: two `application/gzip` `.gz` files were correctly reclassified as binary. It found 31 files, reused 23 verified text files, skipped six binary files, and left two `text/plain` `.txt` files unsupported. No file identities changed or downloaded. Status: PARTIAL. |
| #30 | Targeted Phase 3 reread of `2.2.409.tape`: one site and one file processed; the existing verified homepage was reused, no content was downloaded, no fingerprints or file identities changed, and the homepage title was saved as the missing Site name. Status: COMPLETE. |

Database verification after Scan #25 and targeted Scan #28 found 84 Site rows (63 active, 21 inactive), at least one File row for every site, 2,646 File rows including 15 retained/retired path-alias rows, and no duplicate active canonical file identities. The current snapshot has 2,631 non-removed file identities.

### Path alias correction and remaining issue

TapeKit's `normalizePath()` maps paths such as `/index.html` to `index.html`, but `info()` could read the literal slash-prefixed entry while `get()` resolved the canonical entry. On `10.2.6.tape`, the two entries had different sizes and fingerprints; comparing them caused false integrity errors. The scanner now canonicalizes and deduplicates manifest paths before reading, and marks the already-recorded slash-alias rows `REMOVED` without deleting history. Error and warning totals are no longer double-counted.

### Targeted integrity diagnosis

The remaining integrity failure is File row `#1737` for Site row `#15`:

| Field | Verified value |
|---|---|
| Chain and site | X Layer, chain ID 196; `10.2.4.tape`; active, colour GREY |
| Container | `0xc0b4900262d0bc13f2c67c0fc4cf92c04e0ab814` |
| SiteRegistry | X Layer SiteRegistry proxy `0xd6efb7adcc9c83dc4924ad56f6a8e4e969b9adb6` |
| Manifest path | `releases/r-bb49d8168acb-23e0bf10/vendor/docsify.min.js` |
| On-chain / database type | `text/javascript; charset=utf-8` |
| On-chain / database size | 96,000 bytes |
| Declared fingerprint | `0x9123f808d3f6ad736b4a8f99944a611f87c5d4f9328030080a5c029ed5f450a5` |
| On-chain chunk count | 4 |
| TapeKit `handle.get()` result | `status: incomplete`, `verified: false`, 96,000 raw bytes |
| Raw-byte SHA-256 | `0xac85a2f5f4d78627fe1b4da0b1169d0beaab3af9e2eefae64435da289c9ea125` |
| Storage | No storage path, content hash or download timestamp; unverified bytes were not stored |
| Scan evidence | #22, #24 and #25 record `Content verification failed: incomplete`; the File row remains `INCOMPLETE` |

TapeKit defines its single-`read` limit as `96 * 1024 = 98,304` bytes. The file is 2,304 bytes below that boundary, so normal `get()` uses SiteRegistry `read`, not `readRange`. A direct strict-provider test at pinned block `0x48e883b` compared `fileInfo`, `read`, and four serial `readRange` calls, each requesting at most 24,000 bytes. All four ranges returned exactly 24,000 bytes; the assembled result was 96,000 bytes. `read` and `readRange` had the same raw SHA-256, `0xac85…9ea125`, and both disagreed with the declared fingerprint. TapeKit strict mode queried all four configured RPC providers (two unique operators; quorum two) and would reject a disagreement; these calls completed without a conflict. An additional range test at an earlier pinned block returned the same byte length and hash.

The bytes were hashed as raw `Uint8Array` data before any text decoding or normalization. The direct read and range results agree, ruling out a TapeVerdict truncation, string conversion, or line-ending change. The evidence supports an on-chain content/fingerprint inconsistency: the SiteRegistry's returned bytes do not match its own `fileInfo` fingerprint. It does not establish whether the stored chunks or the declared hash were originally incorrect. No reader workaround or fingerprint change is appropriate. The file remains `INCOMPLETE`, unstored, and its site remains GREY.

### Unsupported file classification

Scan #25 had 194 unsupported entries. The table shows their exact declared MIME/extension groups and status after the targeted gzip correction. All 194 had File metadata recorded (type, size and fingerprint); no content was stored for these entries. Two `.gz` files are now recognized as binary, leaving 192 current unsupported entries.

| Declared MIME | Extension | Current count | Type interpretation | Metadata and action |
|---|---|---:|---|---|
| `text/plain` | `.txt` | 93 | Known text; not one of the five required formats | All 93 have type, size and fingerprint; explicitly `SKIPPED_UNSUPPORTED` |
| `text/markdown` | `.md` | 86 | Known text; Markdown is not a required format | All 86 have type, size and fingerprint; explicitly `SKIPPED_UNSUPPORTED` |
| `text/plain` | `.md` | 6 | Known text; MIME/extension do not identify a required format | All six have type, size and fingerprint; explicitly `SKIPPED_UNSUPPORTED` |
| `text/plain` | no extension | 3 | Known text; no required-format extension | All three have type, size and fingerprint; explicitly `SKIPPED_UNSUPPORTED` |
| `text/plain` | `.lrc` | 3 | Known text; lyric format is not required | All three have type, size and fingerprint; explicitly `SKIPPED_UNSUPPORTED` |
| `application/xml` | `.xml` | 1 | Known structured text; XML is not a required format | The entry has type, size and fingerprint; explicitly `SKIPPED_UNSUPPORTED` |
| **Unsupported total** |  | **192** | **191 known plain/Markdown text entries and one known XML entry** | **Every row has the persisted reason `UNRECOGNIZED_FILE_TYPE`; none lacks an explicit disposition or is stored** |

The separate two-file `.gz` / `application/gzip` group is recognized as binary and is included in the 942 current `SKIPPED_BINARY` rows, not in the 192 unsupported rows. Classifying all unsupported rows by both extension and MIME found zero `.html`/`.htm`, JavaScript, CSS, JSON/`.webmanifest`, or SVG/`image/svg+xml` required-format signals. In particular, SVG is treated as required text by the classifier; none is hidden in the unsupported set. Unknown contents have not been downloaded and are not claimed to be harmless.

The remaining unsupported entries have declared text-like formats, but `.txt`, `.md`, `.lrc`, extensionless `text/plain`, and XML are not among Phase 3's five supported formats (HTML, JavaScript, CSS, JSON and SVG). Their content was not downloaded, so no claim is made that their bytes are harmless or that they cannot contain markup or code. They remain explicitly unsupported and keep affected sites in the "could not check" state. No unsupported entry's metadata identifies it as one of the five required formats. The gzip correction recognizes only the declared `.gz` / `application/gzip` binary combination; a conflicting required-text extension and gzip MIME remains unsupported rather than being silently skipped.

Current File status counts across the 2,631 non-removed rows are 1,076 `UNCHANGED_VERIFIED`, 942 `SKIPPED_BINARY`, 192 `SKIPPED_UNSUPPORTED`, 419 `SKIPPED_INACTIVE`, one `INCOMPLETE`, and one `SKIPPED_TOO_LARGE`. No current row has a missing fingerprint. The 21 inactive sites remain inactive, with content retrieval skipped; their 419 file rows are not counted as successfully content-checked.

### Metadata extraction audit

The Site model has a `description` field. The reader parses the two JSON locations (`deweb.json` and `.well-known/deweb.json`) with `JSON.parse`; it does not execute HTML. Embedded `application/deweb+json` is parsed as JSON. Empty values are ignored, and Site fields are only updated when a non-empty parsed value or title exists, so missing values do not erase existing metadata. The homepage title is used when no usable name exists. The reader now chooses the declared TapeKit manifest fallback first, then `index.html`, then the first HTML file; a unit test covers a non-`index.html` fallback.

The final stored-file audit found two valid `/deweb.json` files: `1.2.410.tape` supplied name, description and category; `2.2.333.tape` supplied category but no name or description. Every supplied field is present in its Site row; missing values were not fabricated or used to erase existing values. There were zero valid `.well-known/deweb.json` files, embedded metadata blocks, or malformed supported JSON metadata files. Eighty-two sites have no `/deweb.json` or `.well-known/deweb.json` file; there were no `deweb.yml` paths in the inventory.

The original missing-name case was `2.2.409.tape` (Site #8). Scans #24/#25 predated the homepage-title fallback for a manifest with no usable declared fallback and did not persist a name; no targeted scanner run had followed that implementation correction. The current scanner selects the first HTML manifest path when the normalized declared fallback is absent and `index.html` is not present, and captures that selected homepage for metadata extraction. The targeted correction also passes the existing Site name into the reader so a fallback title cannot overwrite a non-empty name; valid metadata names continue to take precedence. Its missing-name outcome is recorded as a scan warning if neither a valid metadata name nor a verified homepage title is available.

For `2.2.409.tape`, a fresh TapeKit resolution matched the saved chain-196 Site row and container. TapeKit returned an empty fallback value; after normalization `index.html` was not in the manifest, so the scanner's existing per-site resolution selected `v1/index.html`, the only HTML file. Its existing `UNCHANGED_VERIFIED` local content matched its stored size and declared fingerprint and contained the title `SafeRouter Receipt Desk`. Scan #30 reused the verified bytes without a content download and saved that title as `Site.name`. No metadata name was present, and the site's description, category, active state and GREY colour were not overwritten.

After Scan #30, 60 Site rows have names and 24 remain null. A read-only audit resolved each remaining site's current TapeKit manifest and checked only available content that was already verified and stored. No remaining null-name site had a valid metadata name or usable title in its verified homepage:

- 21 are inactive (`resolve` returned `unpaid`); their content was not assumed checked: `1.2.0.tape`, `5.2.101.tape`, `1.2.177.tape`, `4.2.204.tape`, `1.2.210.tape`, `1.2.231.tape`, `12.2.231.tape`, `1.2.247.tape`, `1.2.248.tape`, `2.2.260.tape`, `4.2.260.tape`, `42.2.287.tape`, `1.2.289.tape`, `1.2.304.tape`, `1.2.314.tape`, `1.2.319.tape`, `2400.2.323.tape`, `4889.2.323.tape`, `1.2.333.tape`, `1.2.338.tape`, and `1.2.345.tape`.
- Active `1.2.217.tape` has a verified `index.html` but no usable title.
- Active `1.2.260.tape` has no HTML homepage path in its current manifest.
- Active `1.2.357.tape` has a 2,675,632-byte `index.html`, explicitly skipped by the 2 MiB limit; its content was not used to invent a name.

Therefore remaining null names have documented inactivity, no-title, missing-homepage, or size-limit reasons; no other eligible verified homepage title was left unpersisted.

### Database and stored-content audit

The post-Scan #30 audit verified:

- 84 X Layer Site rows remain; 63 active and 21 inactive. No site lacks File rows.
- 2,646 total File rows consist of 2,631 current identities and the 15 retained `REMOVED` alias rows.
- Every current File row has its Site relationship and non-empty path/type, a recorded size, and a fingerprint. There are no placeholder fingerprints and no missing-fingerprint statuses.
- There are zero duplicate active exact paths and zero duplicate active canonical paths. Removed aliases are not current manifest entries.
- 1,076 current verified files have storage paths. Including four verified, retained historical alias copies, 1,080 rows have storage paths.
- The final audit reread all 1,080 stored files: each path exists, its byte length and local `contentSha256` match the record, and its SHA-256 matches the declared fingerprint. No stored row has a non-verified status; no non-verified row has a storage path.
- The affected incomplete JavaScript file has no storage path. It was never marked verified.
- Scan #30 updated existing Site #8 without creating a Site or File row. The site/file counts remained 84/2,646; the target retained File #72 and its original path, type, size, fingerprint, storage path, and verified content. Its name changed from `null` to `SafeRouter Receipt Desk`; active status, colour, description, category, and last-changed timestamp were preserved.
- A canonicalized snapshot of every non-target Site and File row (including metadata, status, timestamps, and stored paths) had the same SHA-256 before and after the targeted run. No unrelated Site or File record changed.
- Scan #30 records `scanType: FILE_READ`, one site found and checked, one file discovered and unchanged, zero files downloaded or changed, zero errors/warnings, and `COMPLETE`. Scan count increased from 29 to 30. Scans #24, #25, #28 and #29 retained their prior IDs, fields and detail/error hashes.
- The current status reconciliation is exact: 1,497 files classify as required text (203 HTML, 868 JavaScript, 72 CSS, 325 JSON, 29 SVG); these comprise 1,076 verified, 419 inactive skips, one integrity-incomplete file, and one oversized file. Adding 942 binary and 192 unsupported entries gives all 2,631 current identities. There are zero current missing-fingerprint rows.
- The only oversized file is `1.2.357.tape:index.html`, 2,675,632 bytes. The limit is 2,097,152 bytes (2 MiB), set by `maxTextFileBytes` in `config/settings.js` and recorded in Scans #24/#25. The File row remains present with its metadata, status `SKIPPED_TOO_LARGE`, explicit reason, no stored content, and a GREY site.

Scans #24 and #25 were both PARTIAL, each with 84 sites processed, 2,631 file identities discovered, zero new/changed/removed files, zero text downloads, 1,076 verified files reused unchanged, 940 binary skips, 194 unsupported entries, one incomplete file, and 38 GREY sites. Both had zero failed retrieval calls, zero missing fingerprints, and one integrity failure. The second scan updated `lastSeen` on all 2,631 current File rows after Scan #25 began. Its 1,076 verified files remained present and passed the later filesystem hash audit. Metadata/info reads were performed; no content bytes were unnecessarily downloaded. Neither scan falsely marked a site changed.

Scans #24 and #25 are preserved historical full-inventory observations from November 18–19, 2026. No new 84-site network scan was launched for the acceptance audit; Scan #30 updated only `2.2.409.tape`. The 84-site count describes the verified database snapshot, not an assertion that no chain changes have occurred since Scan #25.

### Test coverage mapping

Unit tests use mocked TapeKit/Prisma interfaces; there are no dedicated automated Phase 3 integration tests, and unit tests are not real blockchain tests. Live scanner runs combine database and X Layer behavior and are separately identified below.

| Requirement | Automated unit coverage | Dedicated automated integration test | Live X Layer / database evidence |
|---|---|---|---|
| 1. `1.2.344.tape`, 15 files | No live-network unit test | None | Live Scan #18: 15 paths, 11 binary, four verified unchanged |
| 2. `1.2.387.tape`, 3 files | No live-network unit test | None | Live Scan #19: three files downloaded and verified |
| 3. HTML, JavaScript, CSS, JSON, SVG | Classification test includes all five, including SVG | None | Scanner stored verified text files; no claim that unit mocks are network tests |
| 4. Binary/image/font/audio/video skipping | Classification test covers image, font, audio, video, TPK | None | Live inventory records binary skips; current count 942 |
| 5. Unknown and conflicting types | Classification test covers both | None | Live inventory: unsupported types listed above; no duplicate canonical paths |
| 6. Correct fingerprint | Valid raw-byte SHA test | None | 1,076 current stored files and four retained alias copies pass local/on-chain hash audit |
| 7. Missing fingerprint | Unit helper tests zero/missing hash handling | None | No missing-fingerprint rows in the audited inventory |
| 8. Incomplete retrieval | Unit result checks and retry-then-success test | None | Live `10.2.4.tape` file remains `INCOMPLETE` |
| 9. Wrong fingerprint | Unit test rejects altered bytes | None | Live read and range hashes both fail the declared fingerprint |
| 10. Retrieval error | Unit test isolates a thrown read error | None | Initial Scan #21 recorded 68 failed file retrievals; later retries removed transient retrieval failures |
| 11. Valid/missing/malformed DeWEB metadata | Parser tests cover valid, malformed and empty values; fallback-only tests exercise absent DeWEB; HTML parsing does not execute scripts | None | Two valid JSON metadata files; zero embedded metadata, YAML paths, or real malformed metadata failures |
| 12. Homepage title fallback | Unit tests cover `index.html`, declared manifest fallback, and missing-fallback `v1/index.html` | None | Scan #30 persisted `SafeRouter Receipt Desk` from the target's verified selected homepage; remaining 24 null names were reconciled by current status and verified content |
| 13. New/unchanged/changed/removed files | Unit tests cover each state and retained removal history | None | Scans #24/#25 unchanged; Scan #23 retained 15 alias records as `REMOVED` |
| 14. Missing local content recovery | Unit test deletes a local copy and checks retrieval | None | Filesystem audit verifies all existing stored verified copies |
| 15. Size limit | Unit test verifies skip and GREY status | None | Full scans recorded one oversized text file |
| 16. Inactive GREY handling | Unit test verifies no content read | None | Live Scan #20: `1.2.0.tape` inactive, metadata recorded, content skipped |
| 17. Failure isolation | Unit test covers file and site failure isolation | None | Scan #21 continued across all 84 sites despite RPC failures |
| 18. Second-run idempotency | Unit test checks no repeat download | None | Full scans #24/#25: identical counts, zero content downloads on second scan |
| 19. Full 84-site inventory | No automated mock substitutes for network coverage | None | Live scans #24 and #25 each processed all 84 database sites |

### Regression and build results

- `npm run phase3:test`: 22/22 passed, including the no-declared-fallback `v1/index.html` title case, metadata-name precedence, preservation of existing names, empty-title rejection, and rejection of unverified homepage content.
- `npm run phase1:test`: passed; it verified all five database tables and created/read a database test record.
- `npm run phase2:test`: 6/6 passed.
- `npx prisma validate`: passed. No schema change was required, so Prisma Client regeneration was not needed.
- `node --check` passed for the modified Phase 3 scripts and libraries.
- `npm run build`: passed.
- The production build was not rerun for the targeted fallback correction because it changed only the standalone scanner, scanner tests, and documentation; no Next.js application or Prisma schema code changed. The previous Phase 3 audit's production build passed.

### Final Phase 3 acceptance audit

The original Phase 3 checklist has five items. All five are demonstrated by the current database, prior live scans, the targeted Scan #30, and tests.

| Original checklist item | Result | Evidence |
|---|---|---|
| Every site has its files recorded | PASS | 84/84 sites have current file rows; 2,631 current identities, complete type/size/fingerprint metadata, no empty inventories or duplicate canonical paths; 15 removed aliases are preserved as `REMOVED` |
| Text files downloaded, others skipped | PASS | 1,076 verified required-text files; binary and unsupported rows are explicitly skipped; inactive, oversized, and integrity-failing required-text cases are separately recorded, not represented as successful downloads. No required text type is hidden among unsupported entries |
| Site info file read when present | PASS | Both valid `/deweb.json` files had their supplied fields persisted. Scan #30 used the target's verified per-site homepage path and saved its title; all remaining null-name rows were individually reconciled |
| Second run downloads nothing when nothing changed | PASS | Scans #24/#25 each found 84 sites and 2,631 identities; both had zero new, changed, removed, or text-downloaded files and reused 1,076 verified text files. Metadata reads are not content downloads |
| One GREY case handled without a crash | PASS | Scan #20 handled inactive `1.2.0.tape`; Scans #24/#25 continued with the incomplete integrity case; targeted GREY and inactive-site tests pass |

The 96,000-byte `docsify.min.js` hash mismatch remains a TapeOut data-integrity anomaly, not a reason by itself to fail Phase 3: TapeVerdict records it as `INCOMPLETE`, stores no bytes, and keeps `10.2.4.tape` GREY. The 192 unsupported entries are explicitly classified, have complete metadata, and contain no required-format signals. Neither is the outstanding acceptance blocker.

**Final recommendation: PHASE 3 COMPLETE.** The targeted homepage-title fallback is persisted and verified, and the remaining null names have documented reasons. The `docsify.min.js` fingerprint mismatch remains a TapeOut data-integrity anomaly; TapeVerdict correctly keeps the file `INCOMPLETE`, unstored and its site GREY. Phase 4 has not been started.

## Next

Phase 3 acceptance is complete. Phase 4 has not been started; proceed only under its separate task instructions. The TapeOut fingerprint anomaly remains documented and correctly handled as GREY/unverified.

## Later change (Phase 5)

The scans above were recorded when Phase 3 still wrote `Site.colour = GREY` and `Site.lastChecked`. Since Phase 5, Phase 3 writes neither: Phase 4 alone sets the colour (respecting manual overrides) and the last-checked time. Phase 3 still records every file outcome and now returns an explicit inventory outcome (`enumeration` and `reconciliation`); see [phase-05-run-on-its-own.md](./phase-05-run-on-its-own.md). File retrieval, verification and storage are unchanged.

## Later change (Phase 9, Priority 1): untyped `application/octet-stream` files

Phase 9 found 359 files declared `application/octet-stream` that were skipped as binary without ever being read. They included shell scripts, PHP, SQL, licences, and compressed application code that a verified loader decompresses and runs. The skip rule assumed such files were harmless, which allowed false GREEN ratings.

`application/octet-stream` is now treated as **no type information**, not as proof of binary content:

- `classifyFile` returns `candidate` for an octet-stream file without a supported text extension (`.html .htm .js .mjs .cjs .css .json .webmanifest .svg`). A binary-looking extension alone is not proof. Specific declared types (`image/*`, `audio/*`, `video/*`, `font/*`, `application/pdf`, `application/wasm`, `application/gzip`) keep the intentional skip, and octet-stream files with a supported text extension are still read and checked as before.
- `processSiteFiles` processes candidates **after** every other file. Each one goes through the unchanged fingerprint check, `maxTextFileBytes` limit (2 MiB, unchanged), inactive-site rule, download and `verifyReadResult`. Only verified bytes are classified, by `classifyVerifiedContent`:
  - Readable text is decided first: valid UTF-8, no NUL, at most 1% control characters. It is never treated as binary, even if it starts with an ASCII "magic" string.
  - Otherwise, known signatures decide: passive binary (PNG, JPEG, GIF, WebP, BMP, ICO, ISO media, WebM, WOFF/WOFF2, TrueType/OpenType, Ogg, FLAC, MP3, AAC, WAV, AVI, PDF, `.DS_Store`), executable (WebAssembly), compressed (gzip, zstd, xz, bzip2) or archive (zip, 7z, rar, tar, gzipped tarballs).
  - UTF-16 or UTF-32 byte-order marks, and anything unrecognised, are ambiguous.
- `assessPayloadConsumption` decides whether the site's own verified code uses a compressed, archive or WebAssembly payload. It requires **both** a reference to the payload (path or file name, in verified HTML, JS, SVG, JSON or CSS) **and** matching decoding machinery in verified HTML, JS or SVG: `DecompressionStream`, inflate/gunzip libraries, zip/tar extractors, or `WebAssembly.instantiate`/`compile`/`Module`. It is never inferred from the extension.
- The persisted statuses are strings in the existing `File.downloadStatus` column, which has no CHECK constraint or enum, so no migration was needed. Each candidate's verified bytes are stored like text files (`storagePath`, `contentSha256`, `integrityStatus = VERIFIED`) for re-use, and `downloadError` holds the content note and any consumption evidence:

| Status | Meaning | Completeness |
| --- | --- | --- |
| `SKIPPED_BINARY_VERIFIED` | Content is a recognised passive binary format | Intentional skip |
| `SKIPPED_EXECUTABLE` / `SKIPPED_ARCHIVE` / `SKIPPED_COMPRESSED` | Not inspected; no inspected code uses it | Visible fact, not incomplete |
| `SKIPPED_EXECUTABLE_USED` / `SKIPPED_ARCHIVE_USED` / `SKIPPED_COMPRESSED_USED` | Not inspected; the site's code loads, extracts or decompresses it | **Incomplete** |
| `SKIPPED_UNSUPPORTED_TEXT` | Readable text in a format no danger check can inspect (no exemption for licences or documents) | **Incomplete** |
| `SKIPPED_AMBIGUOUS` | Neither readable text nor a recognised format | **Incomplete** |
| Size, fingerprint, integrity or retrieval outcomes | As before | **Incomplete** |

Text that no detector supports is **never** passed to the detectors as if it were a supported type, so a zero-finding result can never stand in for inspection. Support for `.txt`/`.md` and decompress-and-scan of payloads are separate, future tasks.

### Later change (Phase 9, stage S1, R-23): declared compressed, archive and executable types

Declared compression, archive or WebAssembly types used to take the binary skip before any fingerprint check or retrieval, and Phase 4 counted them as media. They are now **candidates**, handled exactly like untyped files: retrieved, verified with `verifyReadResult` within the unchanged 2 MiB limit, and classified from their bytes.

- **Declared MIME → format** (`DECLARED_CONTAINER_MIME_TYPES`):
  - `application/gzip`, `application/x-gzip` → gzip;
  - `application/zlib`, `application/deflate`, `application/x-deflate` → deflate;
  - `application/x-brotli`, `application/brotli` → brotli;
  - `application/zstd`, `application/x-zstd` → zstd;
  - `application/x-xz` → xz;
  - `application/x-bzip2`, `application/x-bzip` → bzip2;
  - `application/zip`, `application/x-zip-compressed` → zip;
  - `application/x-tar`, `application/x-gtar` → tar;
  - `application/x-7z-compressed` → 7z;
  - `application/vnd.rar`, `application/x-rar-compressed` → rar;
  - `application/wasm` → wasm.
- **Declared extension → format** (`DECLARED_CONTAINER_EXTENSIONS`):
  - `.gz`, `.svgz` → gzip; `.tgz` → tar+gzip;
  - `.deflate`, `.zz` → deflate; `.br` → brotli;
  - `.zst`, `.xz`, `.bz2`, `.zip`, `.tar`, `.7z`, `.rar`;
  - `.wasm` → wasm.
  - `.gz` and `.svgz` left `BINARY_EXTENSIONS`.
  - An extension counts when the MIME is empty, `text/plain`, unrecognised, or a contradicting passive type.
- **Unchanged:**
  - a supported text extension with a container MIME (for example `app.js` + `application/gzip`) is still `CONFLICTING_FILE_TYPE` (incomplete);
  - declared images, audio, video, fonts and PDF keep the intentional skip, **not byte-verified and not retrieved**.
- **Classification follows the bytes.** A declaration the bytes contradict is recorded in the content note ("declared gzip but the verified bytes are …").
  - A two-byte zlib header is trusted only for declared deflate.
  - Raw deflate and Brotli have no signature, so without decoding (stage S2) they are ambiguous or unsupported, which is **incomplete**.
  - Usage evidence (reference plus decoding, extraction or WebAssembly code in verified files) makes compressed, archive or WebAssembly content incomplete; without it, it is a visible fact.
- **No decoding, extraction or recursion** happens in S1. Recognising a compression signature never counts as inspecting the content.

### Later change (Phase 9, stage S2): bounded decoders and the TapePack parser (infrastructure only)

`lib/phase3-decode.js` and `lib/phase3-tapepack.js` provide decoding and parsing for the later payload-graph stage (S3). **No scan, rating or detector uses them yet**, so S2 changes no file outcome and no rating. *(Superseded by stage S3 below: the payload graph now uses them; no detector or rating code does.)*

**Decoders:**
- **Encodings:** gzip, zlib-wrapped deflate, raw deflate and Brotli, all through streaming `node:zlib` (no synchronous decompression; a static test enforces this).
- **Selection is evidence-only, with no probing or fallback:**
  - gzip by its signature;
  - zlib by a deflate declaration plus a valid zlib header;
  - raw deflate by a deflate declaration without a zlib header, or a trusted verified-manifest hint;
  - Brotli only by its MIME type, the `.br` extension or a trusted hint.
- **Input:** only bytes wrapped by `verifiedPayload` (re-hashed against their recorded SHA-256) are decoded.
- **Limits** (`DECODE_LIMITS`): depth 3, 1,024 payloads per site, 16 MiB per payload, 128 MiB per site, 50× expansion ratio, 10 s per payload, 120 s per site, 4 concurrent decodes.
  - Ratio = decoded bytes so far ÷ total verified input bytes, checked on every output chunk, with outputs under 65,536 bytes exempt.
  - Every chunk passes the payload, site and ratio checks before it is kept.
  - A failed check, timeout or cancellation destroys the stream, so the zlib engine stops consuming input.
- **Trailing input** after the end of a compressed stream is rejected (zlib, raw deflate and Brotli would otherwise silently ignore it).
- **Failures:** every failure is structured (`DECOMPRESSION_FAILED:*`, `LIMIT:*`, `CANCELLED`, `INPUT_NOT_VERIFIED`, `DECODER_UNSUPPORTED`). A successful decode is **not** an inspection.

**TapePack:** a static, independent parser of the `TPK1` container (format as implemented by `@tapepack/core 0.2.4`, MIT, © 2026 thewho).
- **Header:** version 1 only, 1–5,000 entries, paths of 1–1,024 bytes of valid UTF-8.
- **Paths:** safe relative paths only (no traversal, absolute, drive or URL paths, no control characters, no empty segments).
- **Ranges:** entries must lie inside the data area, and non-empty ranges must not overlap.
- **Duplicates** resolve to the later entry, as in the loader.
- **Special entries** (`.tpk-boot.js`, `.tpk-del.txt`, `.tpk-index.json`) are labelled.
- **Output:** byte ranges only; nothing is extracted or written.

### Later change (Phase 9, stage S3, R-13a): the payload graph and `File.provenance`

**What it adds:** a third pass in `processSiteFiles` that builds a static payload graph over the evidence passes 1–2 just verified, and records each payload's provenance. Modules:
- `lib/phase3-graph.js`: `buildPayloadGraph` (traversal, families, obsolete releases, outcomes);
- `lib/phase3-references.js`: literal reference extraction and safe resolution;
- `lib/phase3-provenance.js`: the bounded, versioned `File.provenance` record (`buildProvenanceRecord`, `parseProvenance`, `provenanceMatchesFile`).

**What it never does:**
- retrieve anything (children are inventory files that passes 1–2 already retrieved and verified; the graph re-reads stored bytes through `loadStoredContent`, which re-checks size and on-chain fingerprint, and `verifiedPayload` re-hashes them again);
- execute, render, fetch or extract to disk;
- run a detector on decoded content (that is stage S4);
- replace a status that Priority 1 made incomplete. Only a fact status can change, and only positively identified data or obsolete-release content stays a fact.

**Roots and references:**
- **Roots:** the verified HTML, JavaScript, SVG, JSON and CSS of pass 1.
- **Reference sources:** JSON strings (manifest files, inline `<script type="application/json">`, decoded JSON) with their key path, role key and hints (`sha256`, `rawSha256`, `gzip`, `encoding`); quoted literals and template heads in JavaScript, HTML and SVG; CSS `url()` and `@import`; TapePack entry tables; references inside decoded payloads and entries.
- **Evidence:** every edge records its parent path, the parent's fingerprint and verification basis, the source kind, key and offset, the occurrence count and the depth.
- **Admission:** a plain literal in a root counts only if verified site code has decoding machinery for that payload kind (the Priority 1 standard). Manifest entries and strings inside decoded payloads count on their own.
- **Resolution:** against the parent's directory and against the site root (CSS uses only its own file). The result is canonicalised with TapeKit's `normalizePath` and must match an inventory file of the same site. Foreign origins and other schemes are never followed (check Y3 covers them).
- **Incomplete references:** traversal, malformed paths, an unpaired-surrogate string, a reference matching two files, and two inventory rows aliasing one path are each incomplete.

**Nodes and outcomes:**
- **Nodes:** every candidate except byte-verified passive binaries, plus every distinct effective TapePack entry. Each counts once against the 1,024-node site budget, with repeats and aliases deduplicated.
- **Traversal:** breadth-first, one node at a time in (depth, path) order, so it is deterministic. Each node is expanded once, at its shortest depth; a cycle adds a parent and nothing else.
- **Budget:** the shared S2 site budget (depth 3, 16 MiB per payload, 128 MiB per site, 50× with the under-64-KiB exemption, 10 s, 120 s, 4 decodes) is never reset per manifest or container.
- **Unreached payloads** are decoded too, under the same budget, so that passive data, application code and release manifests can be told apart.

| Situation | New status (only when the Priority 1 status was a fact) |
|---|---|
| Reached and application content (code or markup, a manifest of payloads, a container with application entries) | `SKIPPED_COMPRESSED_APP` (incomplete until S4) |
| Reached, or unreached, and positively identified passive data | `SKIPPED_COMPRESSED_DATA` (fact) |
| Unreached and listed only by a positively obsolete release manifest | `SKIPPED_OBSOLETE_RELEASE` (fact) |
| Unreached member of a demonstrated application family | `PAYLOAD_FAMILY_UNRESOLVED` |
| Unreached application or ambiguous content, under a dynamic loader prefix, or stored content unavailable | `PAYLOAD_UNRESOLVED` |
| A manifest `sha256` or `rawSha256` disagrees | `MANIFEST_HASH_MISMATCH` |
| Malformed stream, missing signature, or invalid TapePack table | `DECOMPRESSION_FAILED` |
| Decoded output over 16 MiB | `DECOMPRESSED_TOO_LARGE` |
| Relevant payload in zstd, xz or bzip2 | `DECODER_UNSUPPORTED` (an unrelated one stays a fact) |
| Depth, count, ratio, byte or time ceiling | `GRAPH_LIMIT_REACHED` |
| Archive or WebAssembly reached by the graph | `SKIPPED_ARCHIVE_USED` / `SKIPPED_EXECUTABLE_USED` |

**Families and obsolete releases:**
- **Families:** a family is the naming pattern (directory, hash segment, inner extension, compression suffixes) of a reached or Priority-1-used application payload. Membership of unreached siblings is recorded as inferred (`observed: false`). Decompression machinery alone never creates a family.
- **Obsolete releases:** an unreached, decoded release manifest is obsolete only if it has the same format and top-level keys as a current (reached) release manifest and either has an older ordering field (`release`, `version`, `build`, `sequence`, `createdAt`, ...) or is listed under a supersession key (`previous`, `supersedes`, ...) by the current manifest. A dynamic loader prefix covering the file blocks obsolescence.

**Declared media:**
- Ordinary references (`<img>`, CSS backgrounds, `gzip: false` manifest entries) keep the intentional skip, with no retrieval.
- A verified manifest entry that declares a declared-media file an encoded payload (`gzip: true` or an `encoding`) makes the graph PARTIAL (`DECLARED_MEDIA_ENCODED`). The file is still not retrieved: the override that would retrieve and inspect it remains unresolved.

**Site outcome and persistence:**
- **`graph.status`:** `COMPLETE`, `PARTIAL` (with bounded reasons and an exact count) or `NOT_RUN` (dry run, inactive site, failed inventory). It is returned in the Phase 3 result next to `inventory`.
- **A graph exception** is `PARTIAL` with `GRAPH_ERROR`, never `COMPLETE`.
- **Provenance records:** every graph node, and every root with edges or issues, gets a `File.provenance` record. Passes 1–2 clear provenance on every file they write, so a record always belongs to the current read.
- **Migration:** `File.provenance` is a nullable `JSONB` column added by `prisma/migrations/20261129150000_phase9_file_provenance` (additive; reverse: `ALTER TABLE "File" DROP COLUMN "provenance"`). It **must be applied, and the Prisma client regenerated, before any scan runs this code**; until then a scan cannot write the new field.

**Provenance record (version 1):**
- **Contents:**
  - `node`: path, role, content class, format, encoding and decode result, depth, reached, outcome, status, `inspection: "not-inspected"`, family, obsolete;
  - `verification`: basis `on-chain-fingerprint`, fingerprint;
  - `parents` (≤ 32), `rootPaths` (≤ 8 shortest paths);
  - `children` (counts and up to 32 unresolved references);
  - `embedded` (≤ 256 TapePack entries, each with basis `parent-container`, offset, length, class, status and up to 4 parents);
  - `issues`.
- **Totals:** always exact (`parentCount`, `rootPathCount`, `embeddedCount`, ...), and every cut sets a `truncated` flag.
- **64 KiB ceiling:** a record over 64 KiB keeps only node, verification and totals, with `limits: "provenance-truncated"`.
- **Truncation is not completeness:** completeness comes from the traversal, never from what fits in the record.

#### S3 acceptance corrections (these supersede the matching points above)

**Malformed payloads are judged by relevance.** A malformed or undecodable payload (a bad stream, an invalid TapePack table or an unsupported encoding) is incomplete when it is relevant to the application. It is relevant when any of these holds:
- it is reached by a verified reference, or was shown to be used by Priority 1;
- it belongs to a demonstrated application family;
- it lies under a dynamic loader prefix;
- its name marks it as code;
- verified code on the site can consume its kind (a decoder, a TapePack loader, or code built from fetched bytes), so relevance cannot be ruled out.

Only a payload with none of these signals is demonstrably unrelated. It keeps its visible Priority 1 status (never "passive" and never "obsolete"), with outcome `decode-failed-unrelated` in provenance and no graph reason.

**A string literal counts only in a loading or consumption context:**
- **Loads (always an application reference):**
  - static and dynamic `import`, `export … from`;
  - `<script src>`, `<link rel=modulepreload>`, and script/worker preloads;
  - `new Worker` / `new SharedWorker`, `importScripts`, `serviceWorker.register`.
- **Fetch-like calls** (`fetch`, XHR `open`, `new URL`): an application reference only when the same verified file can consume that payload kind (decompression, WebAssembly, an archive or TapePack reader, or code built from the fetched bytes with `URL.createObjectURL`, `new Function` or `eval`).
- **Format-specific loader:** a verified TapePack loader, recognised by the TPK1 magic check and a `[["<name>.tpk", flags], …]` volume table (also in minified copies). Each volume resolves at the loading document's base plus the page's declared `TPK` prefix; flag bit 1 is a gzip hint.
- **Asset references** (images, media, stylesheets, CSS `url()`/`@import`, links, frames) and **bare strings** are only possible references. They are recorded in provenance as `possible-reference` and are never edges.
- **Unchanged:** manifest entries keep their own semantics, and plain strings inside an already-followed application payload remain references.

**Each format resolves against its own base:**

| Source | Base |
|---|---|
| HTML attributes, inline scripts and inline JSON | The document (`<base href>` honoured) |
| CSS | The stylesheet |
| Import specifiers, `import()`, `importScripts`, `new URL(x, import.meta.url)` | The module or script itself |
| Classic `new Worker`, `fetch` and similar calls | The verified document(s) that load the script |
| JSON manifests | A declared top-level base (`base`, `baseUrl`, `basePath`, `publicPath`, …); a relative base is relative to the manifest |
| TapePack entries | The TapePack namespace (other entries of the same container first) |
| Root-relative `/paths` | The site root |

Two bases are tried only when the base genuinely cannot be established: manifest data with no declared base, decoded content inserted into an unknown document, or a script whose loading document is unknown. Only then, and only if two real inventory files match, is the reference `CHILD_AMBIGUOUS`.

### Later change (Phase 9, stage S4, R-13b): inspection of verified derived content

**Where it runs:** Phase 3's payload graph now inspects each verified derived unit (a decompressed payload, or an application entry of a TapePack container) **inside the S2 `withDecodedPayload` callback**, under the same site budget. Nothing is decoded twice for several parents, and decoded bytes are released when the callback returns.
- The adapter is `lib/phase4-derived.js` (`inspectDerivedUnit`). It calls the nine existing detectors exactly as the ordinary path does, under the unit's logical path, plus the existing wallet-use and outside-reference functions.
- The graph receives the inspector as a callback and never imports detector code.

**Which units are inspected:**
- application text in a scannable format (HTML, SVG, JavaScript, CSS, by extension or, failing that, by content sniff with a synthesized extension);
- JSON that names payloads (a manifest).

Pure data JSON is parsed for the graph only. Application content with no supported format (for example `.ts`, WebAssembly entries) is an incomplete unit.

**Unit identity:**
- the original inventory file and its on-chain fingerprint;
- the logical path (`code/app.1a2b.js`, `g0.tpk#a.js`) and format;
- the derived SHA-256 (of the decoded or embedded bytes, never presented as on-chain);
- the derivation chain (`gzip`, `gzip>tpk-entry`, …) and verification basis (`on-chain-fingerprint+decode` or `parent-container`).

**Persistence** (migration `20261130120000_phase9_derived_content`, not applied to any real database):
- `DerivedContent`: one row per unit, unique on file, file fingerprint, logical path, format and derived hash. It holds bounded wallet and outside-reference evidence (true totals, truncation flag, `analysed`).
- `DerivedCheckRun`: one row per unit, check and ruleset version.
- Derived `Sign` rows: `fileId` is the original file, `contentSha256` its on-chain fingerprint, and `derivedContentId` the unit. Replacement is per unit and check; a FAILED or NOT_RUN check leaves earlier signs untouched.
- `File.provenance.inspection` lists the units (bounded) with their exact count and a digest of the set, so Phase 4 can verify the stored rows.

**Status:**
- **The claim:** a reached (or Priority-1-used) application payload whose every required unit completed all nine checks, with no graph issue, limit, decode failure or mismatch, gets `INSPECTED_DECOMPRESSED`. This is a claim that Phase 4 verifies.
- **If the results cannot be stored,** the file keeps its uninspected status.
- **Never cleared by S4:** unreached, unresolved or malformed payloads stay incomplete, though their findings (for example a RED) are still recorded.
