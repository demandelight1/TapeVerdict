# Phase 4. Danger checks and the colour rule

## Goal

Build the checks that look for danger signs in a site's files, then turn the signs into one colour per site.

## Start when

- Phase 3 is done.
- You have read `03-DANGER-CHECKS.md`.

## What to build

1. **A place for all checks.** One list where each check has its ID, level, English reason and Chinese reason. New checks must be easy to add.
2. **A folder of test pages.** One small page per check with that danger planted in it, plus one clean page.
3. **The checks, one at a time, easiest first.** For each one: build it, run it on its test page, confirm it is caught, run it on the clean page, confirm it is not caught. Then move to the next.

   | Order | Check | What it finds |
   | --- | --- | --- |
   | 1 | Y3 | Connects to outside servers |
   | 2 | Y4 | Live socket connections to outside servers |
   | 3 | Y6 | Hidden frames or forced redirects |
   | 4 | Y1 | Unlimited token or NFT permission |
   | 5 | Y2 | Raw, unreadable signing |
   | 6 | R1 | Asks for secret phrase or private key |
   | 7 | Y5 | Scrambled code |
   | 8 | R2 | Scrambled code that also uses the wallet |
   | 9 | R3 | Changes what the user copies or pastes |

4. **Save every sign** in the Sign table with the site, the file, the check ID, the level and a short piece of evidence.
5. **The extra facts** for each site: uses a wallet or not, fully on-chain or not, number of files, total size.
6. **The colour rule** from PRD section 7. Save the colour on the site.
7. **Run everything on the real sites** saved in Phase 3.

## Done when

- Every check catches its own test page.
- The clean test page comes out GREEN.
- Every real site has a colour and its reasons.
- Each sign points to a file and shows evidence.

## Watch out

- Honest sites also ask for spending permission. That is why Y1 is YELLOW. When unsure, choose YELLOW.
- Normal compressed code is not scrambled code. Y5 and R2 must not fire on it.
- Ordinary links a user clicks are not outside connections for Y3.
- Do not build all nine checks at once. One at a time, each proven on its test page.

## Step 1 evidence: Y3

The shared registry and Y3 implementation are in `lib/phase4-checks.js` and
`lib/phase4-y3.js`. The registry contains R1, R2, R3, Y1, Y2, Y3, Y4, Y5 and
Y6 with the reason text from `03-DANGER-CHECKS.md`; Y3 is the only implemented
check.

Y3 reads current stored HTML, JavaScript, CSS, JSON/webmanifest and SVG only
when the File record is marked `DOWNLOADED_VERIFIED` or `UNCHANGED_VERIFIED`,
its integrity status is `VERIFIED`, and the saved bytes still match the
recorded size, declared fingerprint and content hash. It does not retrieve
network content, execute scripts, or render pages. A finding is stored as a
YELLOW Y3 Sign linked to its Site and File, with a bounded URL and source
location as evidence. Reprocessing replaces that File's previous Y3 findings
in a transaction, making repeat runs idempotent. It does not calculate or
write Site colours.

The synthetic planted fixture exercises HTML resource attributes, responsive
sources, CSS `url()`/`@import`, inline CSS and scripts, JavaScript request
calls, JSON data-source URLs and SVG image resources. The clean fixture
confirms that ordinary clicked links, relative/data/blob URLs, configured RPC
URLs, the site's TapeKit gateway host, WebSocket URLs, comments, unused URL
strings and minified code do not create Y3 findings. Persistence tests cover
repeat processing, zero findings, invalid/unverified stored content, and
preservation of unrelated signs. `npm run phase4:test` passes all 10 tests.
No real sites or production database were scanned or changed.

This verifies the first Phase 4 check only. It does not establish a GREEN
rating for the clean fixture because colour aggregation has not been built;
all other checks, the colour rule, report facts and real-site runs remain
unimplemented.

### Decisions to make before colour/report implementation

The PRD says GREY applies to inactive, incomplete or integrity-failing sites,
but its colour rule separately says a RED sign gives RED, otherwise a YELLOW
sign gives YELLOW, otherwise GREEN. It does not state precedence when a site
has both a danger sign and incomplete or integrity-failing files. Proposed
rule for approval: GREY whenever site status or integrity is unknown; otherwise
RED, then YELLOW, then GREEN. No aggregation behaviour is implemented yet.

Proposed report-fact definitions, also awaiting approval:

- **Uses a wallet:** a static indicator that wallet-provider/API integration
  appears in verified current files; this is not proof of runtime use. Show
  unknown when required files could not be checked.
- **Fully on-chain:** no external web resource or data requests are found in
  all applicable verified current files. Show unknown when any required file
  is incomplete, unverified or unsupported rather than treating missing
  evidence as on-chain.
- **Files and total size:** count current, non-removed manifest entries and
  separately show how many were actually checked. Sum recorded sizes only;
  show the known-byte total and disclose missing sizes instead of estimating.

## Next

Open `phase-05-run-on-its-own.md`.
