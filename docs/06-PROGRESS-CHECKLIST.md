# Progress checklist

Tick a box only when you have seen it work yourself. Finish every box in a phase before opening the next phase.

## Phase 0. Proof test

- [x] X Layer site store address found and confirmed on-chain
- [x] One X Layer site's file list printed
- [x] That site's home page downloaded
- [x] Notes written: address, method that worked, address format

## Phase 1. Foundation

- [x] Website runs on your machine
- [x] Scanner script writes and reads one test row
- [x] Five tables exist
- [x] Secrets are kept out of the saved code

## Phase 2. Find every site

- [x] All X Layer sites saved
- [x] Count is close to another public list
- [x] Running twice gives the same count
- [x] Each site marked active or not active

## Phase 3. Read each site's files

- [x] Every site has its files recorded
- [x] Text files downloaded, others skipped
- [x] Site info file read when present
- [x] Second run downloads nothing when nothing changed
- [x] One GREY case handled without a crash

Phase 3 is complete. Targeted Scan #30 processed only `2.2.409.tape`, reused its verified `v1/index.html`, and persisted the title `SafeRouter Receipt Desk` as the Site name. The remaining 24 null-name rows were reconciled: 21 are inactive, one active verified homepage has no usable title, one active site has no HTML homepage path, and one active homepage is explicitly skipped by the 2 MiB size limit.

The 96,000-byte JavaScript fingerprint mismatch on `10.2.4.tape` is separately recorded as a TapeOut data-integrity anomaly: the content remains unverified and unstored, and the site remains GREY. It does not block Phase 3 acceptance. The 192 unsupported entries are explicitly skipped with complete metadata and contain no required HTML, JavaScript, CSS, JSON or SVG types. Two gzip files are correctly classified as binary after targeted Scan #28. See [phase-03-read-files.md](./phase-03-read-files.md) for the evidence, counts, limits, and acceptance matrix. Phase 4 has individually implemented and tested all nine checks (R1, R2, R3, Y1, Y2, Y3, Y4, Y5 and Y6); the colour rule and report facts are built and synthetically tested (RED > GREY > YELLOW > GREEN, manual override first); the real-site run remains outstanding; see
[phase-04-danger-checks.md](./phases/phase-04-danger-checks.md).

## Phase 4. Danger checks

- [x] Y3 catches its test page
- [x] Y4 catches its test page
- [x] Y6 catches its test page
- [x] Y1 catches its test page
- [x] Y2 catches its test page
- [x] R1 catches its test page
- [x] Y5 catches its test page
- [x] R2 catches its test page
- [x] R3 catches its test page
- [x] A clean test page comes out GREEN
- [x] Colour rule built
- [ ] Every real site has a colour and reasons

## Phase 5. Runs on its own

- [ ] One command runs the full scan
- [ ] Each run recorded
- [ ] A broken site is logged and skipped
- [ ] Two scheduled runs finished untouched

## Phase 6. Website: home and report

> Started under a documented, temporary deviation approved for the 2026-11-26 review: Phase 5 is **not** fully accepted (the "two scheduled runs finished untouched" item has not been demonstrated). Phase 6 reads the existing database results. No scheduler was activated and no scan was started.

- [x] Home page with search, list, filters and totals
- [x] Report page for every site
- [x] Report appears in under 5 seconds
- [x] Unknown address shows a clear message
- [x] Reads well on a phone
- [x] The word "safe" appears nowhere

Verified 2026-11-26 against the local database (126 sites: 40 GREEN, 12 YELLOW, 0 RED, 65 GREY, 9 not yet checked):
- `npm run phase6:accept`: 52 of 53 checks pass. The display of a hand-review override could not be tested with real data, because no site has an override; it is covered by unit tests only.
- `scripts/phase6-browser-check.js`: 23 of 23 checks pass, in headless Chrome at desktop (1366 px) and phone (390 px) widths.

Screenshots are in `docs/screenshots/phase-06/`. Sites can choose names that contain the word "safe" (for example "SafeRouter Receipt Desk"), but TapeVerdict's own text never uses it.

## Phase 7. Public links and badge

- [x] Site list link works
- [x] Single report link works
- [x] Badge image link works
- [x] A separate test page shows a rating from the public link
- [x] Badge changes when the rating changes
- [x] Request limit in place

Verified 2026-11-26 against the local database.

**The public links:**
- `GET /api/v1/sites`
- `GET /api/v1/sites/{address}`
- `GET /api/v1/badge/{address}.svg`

**Pages:**
- `/badge`: the owner badge page;
- `/developers`: documentation for app builders;
- `/api-demo.html`: a static test page that uses only the public report link.

**Test results:**
- `npm run phase7:accept` passes 39 of 40 checks over real HTTP. The one exception is showing a hand-review override with real data: no site has an override, so the response shape is covered by an isolated fixture test only.
- `scripts/phase7-browser-check.js` passes 16 of 16 checks. It runs in headless Chrome, and the test page is served from a different origin.
- The badge change was shown with an isolated fixture, not with live records. See `scripts/public-api.test.js`.

**Request limit:** 120 requests per minute per caller, and 3,000 per minute for the server as a whole. Callers that go over it get HTTP 429 with `Retry-After`. The counts are kept in memory in the single `npm start` process (`server.js`), so they reset on restart and are not shared between instances.

Screenshots are in `docs/screenshots/phase-07/`.

## Phase 8. Trust features

> **Not accepted yet.** A qualified native speaker must still review the Chinese text in `docs/translations/zh-review.md`.
>
> **Deployed to production on 2026-11-27, English only.** Chinese is held behind a release gate: it is offered only when the server is started with `TAPEVERDICT_ENABLE_ZH=1`, which production does not set. Until then:
> - no language switch is shown;
> - `/lang?to=zh` answers in English;
> - `/lang/status` lists English only.
>
> The migration `20261126190000_phase8_override_review` was applied to production on 2026-11-27, after a verified backup and a test restore. It added three nullable `Site` columns and changed no existing data.

- [x] "How we check" page live
- [x] Mistake report saved to the database (verified on the isolated `tapeverdict_shadow` database only)
- [x] Override changes the colour and shows the note (verified on the isolated `tapeverdict_shadow` database only)
- [x] Every page switches between English and Chinese
- [ ] Chinese text reviewed by a native speaker (outstanding; the Chinese text is a draft)

Verified 2026-11-26. No test record, override or report was written to production.

**Operator commands** (run locally, never from the website):
- `npm run override -- show|set|clear <site> …`: set or clear a hand review. Nothing changes without `--yes`.
- `npm run mistakes:list`: list open mistake reports, oldest first.
- `npm run mistakes -- status <id> <STATUS> --yes`: change a report's status.

**When a hand review is cleared:** only after a complete, reconciled inventory of an active site shows that its files changed. "Changed" means the list of current files, or any file's on-chain fingerprint, differs from what was reviewed. The check runs in `lib/phase8-overrides.js`, called by Phase 5 before rating. None of these clear a review:
- failed retrieval;
- a failed or partial inventory;
- an inactive site;
- missing fingerprints.

**Test results:**
- `scripts/phase8.test.js` passes; it is part of `npm test`.
- `scripts/phase8-integration.js` passes 51 of 51 checks and `scripts/phase8-browser-check.js` passes 29 of 29. Both refuse to run unless connected to the isolated database.
- The Phase 6 and Phase 7 acceptance and browser checks pass on a copy of production in the isolated database.

Screenshots are in `docs/screenshots/phase-08/`.

## Phase 9. Review real results

- [ ] Ten sites reviewed by hand
- [ ] Results agree with the hand reviews
- [ ] Every RED can be explained
- [ ] Findings noted for the demo

## Phase 10. DeWEB edition

- [ ] Page holds its results inside, with no outside connection
- [ ] Published on X Layer
- [ ] Opens through the TapeOut gateway
- [ ] Shows as fully on-chain
- [ ] TapeVerdict rates its own page GREEN
- [ ] Republishing steps written down

## Phase 11. Submission pack

- [ ] Access link ready
- [ ] Description written
- [ ] List of TapeOut features used
- [ ] Demo video, 3 minutes or less
- [ ] Eligibility confirmed
- [ ] Form submitted
