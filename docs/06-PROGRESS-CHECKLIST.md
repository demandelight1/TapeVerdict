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

- [ ] Home page with search, list, filters and totals
- [ ] Report page for every site
- [ ] Report appears in under 5 seconds
- [ ] Unknown address shows a clear message
- [ ] Reads well on a phone
- [ ] The word "safe" appears nowhere

## Phase 7. Public links and badge

- [ ] Site list link works
- [ ] Single report link works
- [ ] Badge image link works
- [ ] A separate test page shows a rating from the public link
- [ ] Badge changes when the rating changes
- [ ] Request limit in place

## Phase 8. Trust features

- [ ] "How we check" page live
- [ ] Mistake report saved to the database
- [ ] Override changes the colour and shows the note
- [ ] Every page switches between English and Chinese
- [ ] Chinese text reviewed by a native speaker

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
