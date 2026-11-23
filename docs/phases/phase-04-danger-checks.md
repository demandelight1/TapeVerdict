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

The shared registry in `lib/phase4-checks.js` contains R1, R2, R3, Y1, Y2, Y3,
Y4, Y5 and Y6 with the reason text from `03-DANGER-CHECKS.md`. Y1, Y3, Y4 and
Y6 are implemented; Y2, R1, Y5, R2 and R3 remain unimplemented.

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

## Step 2 evidence: Y4

`lib/phase4-y4.js` implements static Y4 detection. It recognizes JavaScript
`new WebSocket(...)` calls, including `window`, `globalThis` and `self`
qualified constructors, and direct `RTCPeerConnection(...)` or
`new RTCPeerConnection(...)` use. It also examines inline scripts in HTML and
SVG. A WebSocket constructor is a finding whether its endpoint is a literal,
a simple string-bound variable, or dynamically supplied. Literal `ws://` and
`wss://` endpoints are included in evidence when available. WSS endpoints are
not excluded for resembling blockchain RPC endpoints; only Y3 excludes its
configured HTTP RPC calls.

Comments and string contents are tokenized separately, so documentation
mentions and unused WebSocket URLs do not trigger Y4. Ordinary HTTPS requests
and external links are not Y4. WebRTC findings include ICE server URLs when
present; endpoint credentials and query strings are omitted from evidence.
Findings record the file and source location, and the evidence is bounded.
Detection is static: it does not prove a code path executes at runtime, resolve
arbitrary endpoint expressions, or attempt any socket/WebRTC connection.

Y4 uses the same verified-file checks and transactional Sign replacement as
Y3 through `lib/phase4-verified-files.js`. Only verified local stored content
is analyzed. Each reprocessing replaces that File's Y4 signs, leaving other
checks' signs and unrelated Sites untouched. The synthetic fixtures are in
`scripts/phase4-fixtures/y4/planted/` and
`scripts/phase4-fixtures/y4/clean/`. The planted fixture detects two literal
WebSocket endpoints, one dynamic endpoint, a plain peer-connection
constructor, and a peer connection with ICE servers. The clean fixture yields
no Y4 findings for HTTPS fetches, external links, local resources, comments,
documentation strings, unused WSS text, or minified JavaScript. Tests also
cover inline HTML/SVG scripts, malformed input, evidence/location, safe ICE
redaction, WSS RPC classification, Sign identity/idempotency, and rejection
of unverified or corrupt content. `npm run phase4:test` passes all 16 tests,
including the Y3 regression tests. No real sites or production database were
scanned or changed.

## Step 3 evidence: Y6

`lib/phase4-y6.js` implements static Y6 detection for hidden frames and
forced redirects. It identifies meaningful `iframe` and `frame` sources with
zero dimensions, hidden or collapsed inline CSS, opacity zero, and frames
placed off-screen. It also checks embedded CSS and verified linked CSS for
conservative class, ID and element selectors. `meta http-equiv="refresh"`
findings require a valid HTTP(S) or relative destination and do not include
credentials or query strings. JavaScript analysis detects top-level
assignments and startup/load handlers, load and DOMContentLoaded listeners,
startup timers and inline `onload` redirects. It excludes ordinary links,
click-handler navigation, unused functions, comments, documentation strings,
`about:blank` frames and invalid redirect targets.

Y6 uses `lib/phase4-verified-files.js` and the existing transactional Sign
replacement path. Main HTML, JavaScript and SVG files, plus verified linked CSS,
are only read after stored bytes pass the file verification checks. Repeated
processing replaces only Y6 findings for the affected File and preserves Y3,
Y4 and unrelated signs. Evidence is bounded and includes file, source location,
connection or redirect kind and a destination when useful. Detection never
executes scripts or opens a frame or socket.

Synthetic fixtures are in `scripts/phase4-fixtures/y6/planted/` and
`scripts/phase4-fixtures/y6/clean/`. The planted fixture covers hidden and
off-screen frames, embedded and linked CSS hiding, meta refresh, inline onload,
load and startup redirect patterns. The clean fixture has visible frames,
ordinary external links, local resources, documentation/comments, click
handlers, unused functions, a JavaScript meta-refresh target and normal CSS.
`npm run phase4:test` passes all 23 tests, including Y3 and Y4 regressions,
Y6 planted/clean behavior, persistence/idempotency and unverified stored
content. No real sites, database records or colours were changed.

Y3, Y4 and Y6 were the implemented checks at this point in the work log. Their
clean fixtures are not assigned a GREEN rating because colour aggregation has
not been built. Y2, R1, Y1, Y5, R2 and R3 remained unimplemented at this stage;
report facts, the colour rule and real-site runs also remained unimplemented.

## Step 4 evidence: Y1

`lib/phase4-y1.js` statically detects ERC-20 `approve` and
`increaseAllowance` requests only when the allowance argument is the exact
maximum uint256: `MaxUint256`/`maxUint256`, the recognized ethers constant,
`2**256 - 1`, the exact decimal or 32-byte hexadecimal maximum, and a simple
constant alias for one of those forms. It also recognizes
`setApprovalForAll(operator, true)` and common contract-write metadata such as
viem `writeContract`, transaction objects with explicit method/argument
metadata, and encoded `encodeFunctionData` options. Per-token NFT approvals,
finite ERC-20 allowances, `setApprovalForAll(..., false)`, and maximum values
unconnected to a recognized approval call do not trigger Y1.

Permit handling follows the source specification's explicit inclusion of
Permit and Permit2 signing requests: an actual `signTypedData`,
`_signTypedData`, or `eth_signTypedData_v3/v4` wallet request with recognizable
Permit typed-data structure is Y1 even when its amount is finite. This is
deliberately broader than the direct ERC-20 maximum-allowance rule. If the
typed-data amount is statically recognizable as its type's maximum, evidence
identifies that width; in particular, maximum `uint160` is treated as the
maximum Permit2 amount, not as maximum uint256. Mere Permit text, comments,
documentation, unused strings and wallet account-connection requests are
ignored. Raw `eth_sign` is not included; it belongs to Y2.

A Permit/Permit2 finding means the verified source contains a recognizable
typed-data permission request to a wallet-signing API. It does not prove that
the code path ran, that a wallet displayed or accepted the request, or that a
user signed it. A maximum-allowance claim is made only when the relevant value
is statically recognizable as the maximum for its integer width; detecting a
Permit request alone does not establish a maximum amount or an on-chain
approval.

Y1 examines JavaScript and inline HTML/SVG scripts without executing code,
opening a wallet, signing data or broadcasting transactions. It resolves
simple constant aliases and explicit call/typed-data structure, not arbitrary
computed values, runtime control flow, or opaque calldata that has no
statically identifiable method and arguments. Evidence contains only the
approval method/type, maximum representation where relevant, and source
location; typed-data payloads and transaction contents are not persisted.
Verified-file scanning and transactional Sign replacement are shared with
Y3/Y4/Y6, so each File's prior Y1 findings are replaced on reprocessing while
other checks' signs remain intact.

Synthetic fixtures are in `scripts/phase4-fixtures/y1/planted/` and
`scripts/phase4-fixtures/y1/clean/`. The planted fixture includes the requested
button and synthetic ERC-20, NFT, contract-write, Permit and Permit2 patterns;
it contains no working wallet connection and is never executed. The clean
fixture covers finite approvals, transfers, per-token NFT approval, unrelated
maximum arithmetic, comments, documentation strings, unused maximum text and
ordinary account connection. `npm run phase4:test` passes all 29 tests,
including Y1 planted/clean persistence, duplicate replacement, corrupt and
unverified file rejection, Permit interpretation and Y3/Y4/Y6 regressions.
No real sites, production database records or colours were scanned or changed.

The RED/YELLOW/GREY precedence question below remains unresolved and no colour
aggregation or Site colour update is implemented.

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
