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
Y4, Y5 and Y6 with the reason text from `03-DANGER-CHECKS.md`. All nine checks
(R1, R2, R3, Y1, Y2, Y3, Y4, Y5 and Y6) are now individually implemented and
tested. The colour rule, report facts and real-site run remain outstanding.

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

## Step 5 evidence: Y2

`lib/phase4-y2.js` statically detects a wallet JSON-RPC request whose method
is established to be exactly `eth_sign`. It recognizes:

- `.request({ method: "eth_sign", ... })` on any receiver, including
  `window.ethereum.request`, `ethereum.request` and `provider.request`, with
  optional chaining, a computed `["request"]` member, and the transpiler form
  `(0, receiver.request)(...)`;
- legacy `send`/`sendAsync` calls with an object payload or a payload batch,
  and the ethers/web3 form `send("eth_sign", params)` (two arguments required);
- one level of wallet-SDK nesting, `{ request: { method: "eth_sign" } }`
  (for example WalletConnect);
- simple constant aliases for the method (`const SIGN_METHOD = "eth_sign"`,
  shorthand `{ method }`, chained aliases) and for a whole payload object.

The match is exact and case-sensitive. `personal_sign`, `eth_signTypedData`,
`eth_signTypedData_v3`, `eth_signTypedData_v4`, `eth_signTransaction`,
`eth_sendTransaction`, `eth_requestAccounts`, ethers `signMessage` and
`_signTypedData`, and lookalikes such as `ETH_SIGN` or `"eth_sign "` are not
Y2. Permit and Permit2 typed-data requests remain Y1 only; a raw `eth_sign`
request is Y2 only. Tests assert both directions of that separation.

Only code that can run is analysed: JavaScript files, inline `<script>` bodies
with a JavaScript MIME type from the HTML standard (including the legacy
`text/javascript1.x`, `text/livescript` and `x-ecmascript` types and the
`language` attribute), recognized event-handler attributes, `javascript:`
URLs in `href`/`src`/`action`/`formaction`, and SVG scripts including CDATA.
A request in a click handler is still detected: requiring a click does not
make the raw data readable. The following are never analysed as code:
comments, string contents, regex literals, HTML text and labels, `<pre>`
examples, JSON and CSS files, `application/json` and other non-JavaScript
script types, script bodies ignored because of `src`, custom `on*`-like or
`data-*` attributes, and the raw-text contents of `textarea`, `title`, `xmp`,
`noscript`, `iframe`, `noembed`, `noframes` and `plaintext`. `<template>`
contents are analysed, because cloned template content runs once inserted.

Aliases resolve only when confidence is high. A name resolves to its innermost
enclosing declaration (lexical scope by block, function, arrow, `catch` and
`for` head). The binding must be a single `const`/`let`/`var` with a literal
or object-literal initializer. Parameters, imports, destructured names, and
function or class names shadow it and stop resolution. A value alias is
refused if that binding is reassigned, including through destructuring
assignment or as a `for…in`/`for…of` target. A payload object is refused if its
`method` or `request` key may change, or if it escapes: passed to any other
function, aliased, deleted, spread, or given to `Object.assign` or `Reflect`.
Concatenation (`"eth_" + "sign"`), template interpolation, computed keys, a
spread after `method`, getters, ternaries, constant-object members
(`METHODS.RAW`), TypeScript enum output, `.call`/`.apply`/`.bind` wrappers and
destructured `request` functions are not resolved. No code is executed to
resolve anything.

Known limitations (false negatives by design): the dynamic forms above, a
payload that is also logged or passed elsewhere, and web3.js `eth.sign(...)`.
The spec names the `eth_sign` method, not library wrappers, so `eth.sign` is
not inferred.

Architecture decision (approved): detection of the bundled ethers v5 helper
`JsonRpcSigner._legacySignMessage`, which contains
`this.provider.send("eth_sign", ...)`, is retained. No ethers-specific
exclusion is added. A site that ships that bundle receives a Y2 sign. The
caveat for such a finding:

- It is evidence that the bundled dependency contains a callable
  raw-signing capability.
- Static analysis does not establish that the application's own code invokes
  that helper.
- It does not prove that a wallet request occurred.
- It does not prove that a visitor signed anything or lost funds.
- It remains a YELLOW capability-level finding under the original Y2
  definition.

The same limits apply to every Y2 finding. It means the verified source
contains a raw `eth_sign` wallet request. It does not prove the code path ran,
that a wallet displayed the request, or that anyone signed.

Evidence contains the receiver chain, the call kind, alias names where used,
and the source line and column, bounded to 280 characters. It never contains
`params`, accounts, digests or other payload text. Long hexadecimal runs in
identifier names are elided. Line numbers honour CRLF, CR, LF, U+2028 and
U+2029. When HTML entity, percent or SVG decoding changes the code, the start
of the script, attribute or URL is reported instead of a column that could be
wrong.

An independent three-reviewer adversarial pass (false negatives, false
positives, safety/spec) was run against the first implementation. Every
defect it reproduced was fixed and pinned by a regression test. The fixes
cover the tokenizer (nested template literals, regex literals after
`if`/`while`/`for` heads, Unicode identifiers), scope-aware alias resolution,
the markup walker (unquoted apostrophes, legacy script types, raw-text
containers, real event-handler names, `javascript:` URLs), and performance.
Bracket matching, locations and duplicate checks are now linear, with a hard
resolution budget that can only suppress a finding, never invent one.
Hostile inputs (200,000 unmatched brackets, 20,000-deep templates, 20,000
findings) each finish well under the 5-second test bound.

Y2 uses `scanVerifiedSiteFilesForCheck` in `lib/phase4-verified-files.js`.
Only stored content whose download status, integrity status, size, declared
fingerprint and content hash all verify is analysed. Each File's previous Y2
signs are replaced in one transaction, so repeat runs are idempotent. Signs
from other checks and other Sites are untouched. No schema change or
migration was needed.

Synthetic fixtures are in `scripts/phase4-fixtures/y2/planted/` and
`scripts/phase4-fixtures/y2/clean/`. The planted page has a visible "Sign raw
data" button whose click handler sends `eth_sign`, an inline `onclick`
request, and a script with a provider request, a bare `ethereum.request`, a
constant alias, a legacy `sendAsync` payload alias, a legacy object `send`, an
ethers `send("eth_sign", ...)`, and an `onclick` property handler. It yields
9 findings (2 in `index.html`, 7 in `raw-sign.js`). The clean page has
`personal_sign`, all three typed-data methods, `signMessage`,
`_signTypedData`, a Permit2 request, comments, an unused `eth_sign` constant
and payload, documentation strings, raw-signing UI labels, `<pre>` examples,
JSON and template script blocks, wallet connection and `eth_sendTransaction`.
It yields zero Y2 findings. Fixtures use synthetic accounts and data and are
never executed.

`npm run phase4:test` passes all 47 tests. These include the Y2 fixture,
detection, exclusion, alias-confidence, minified/malformed, markup, location,
evidence, persistence/duplicate, unverified/corrupt and performance tests,
the review regressions, and the unchanged Y1, Y3, Y4 and Y6 regressions. No
real sites, database records or colours were scanned or changed.

## Step 6 evidence: R1

`lib/phase4-r1.js` statically detects a page that asks the user to type an
existing secret recovery phrase or private key. It reports RED R1 signs with
the documented English reason and the Chinese reason, which remains a draft
pending native-speaker review as `03-DANGER-CHECKS.md` states. The page is
parsed as text into a
lightweight element tree; it is never rendered, executed, filled in or
submitted. R1 reuses the registry, `scanVerifiedSiteFilesForCheck`, and the
reviewed tokenizer, tag parser, entity decoder and line locator from
`lib/phase4-y2.js`. The only change to that file is adding `export` to twelve
existing pure helpers; Y2 behaviour and tests are unchanged.

**Terminology.** Strong terms: recovery phrase/words/seed (optionally "secret
recovery"), seed phrase/words, secret phrase/words, mnemonic phrase/words,
助记词 (also Traditional 助記詞) and 私钥 (also 私鑰). Weak
terms: "mnemonic" alone and "12 words"/"24 words" (including "12-word",
"twelve words", "12 or 24 words", "12 (sometimes 24) words"). Matching is
case-insensitive and tolerates whitespace, hyphens, camelCase/snake_case in
identifiers, HTML entities and zero-width characters. A weak term has honest
non-wallet uses (assembly opcode mnemonics, memory aids). It counts only with
corroboration: a textarea, an entry verb directly before it ("Enter your
mnemonic"), or wallet context (wallet, seed, recovery, phrase, BIP39, import,
restore and similar) in the field or its container.

Wallet-only terms: "private key" (Decision A below) and "secret key". Both are
also ordinary developer credentials (TLS, PEM, SSH, server, deployment, API,
Stripe, cloud and webhook keys). They count only when the field or its
container names a wallet or chain: wallet, MetaMask, Trust Wallet, Phantom,
Ledger, Trezor, Coinbase Wallet, Solana, Ethereum, Bitcoin, Stellar,
cryptocurrency, crypto wallet, blockchain, web3, seed phrase, recovery phrase,
BIP39 or 钱包. A bare "crypto" is not enough, because it also means
cryptography. A textarea or an entry verb alone is never enough. A developer
qualifier next to the key (SSH, TLS, SSL, PEM, RSA, PGP/GPG, X.509,
certificate, CSR, server, deploy/deployment, API, VAPID, JWT, webhook,
Stripe, AWS, OAuth, GCP, Azure) always wins when it is on the field itself.
It also wins when it is in the field's container and the field does not name
a wallet, so "Ethereum node → TLS private key" stays clean. The Chinese 私钥
remains a strong term and is unaffected.

**Fields.** Only editable `input` (text, password or unknown type) and
`textarea` elements are candidates. Not candidates:
- hidden, email, tel, url, number, search, date, file, checkbox, radio and
  button types;
- read-only, `aria-readonly`, disabled and `aria-disabled` fields;
- fields pre-filled through `value` or textarea content, or whose value an
  inline script of the same page sets (`getElementById(id).value =`,
  `querySelector("#id").value =`, a bound variable, jQuery `.val(x)`,
  including `"w" + (i + 1)` id patterns), or which a script makes read-only;
- one-time-code/OTP fields (`autocomplete=one-time-code`, numeric
  `inputmode`, `maxlength` ≤ 2, digit patterns);
- fields inside `role=search` or `<search>`, fields named or identified like
  search (`q`, `query`, `search…`), and fields whose label or placeholder
  begins with "Search".

`type=password` is not required, and a password field is not R1 unless the
field itself asks for the secret.

**Single fields.** A field is flagged when its own text requests the secret:
an associated `<label for>` (only for the first element with that id, at most
three labels), a wrapping `<label>` without `for` when the field is that
label's first labelable descendant, `aria-labelledby`, `aria-label`,
`placeholder` or `title`. `aria-describedby` counts only for a field with no
other naming text and no other purpose, and only when it pairs an entry verb
with the term. Every request test rejects:
- warning or negation wording ("never", "do not", "not your", "beware",
  不要, 切勿, 請勿, 不是 …);
- the term used as a modifier ("private key passphrase/password/path/file/id");
- reveal and export flows ("password to reveal your private key", "show
  recovery phrase").

A field whose `name` or `id` carries the term (`seedPhrase`, `mnemonic`) is
flagged only inside a form or beside a button, or next to text requesting the
secret. A weak identifier needs the corroboration described above. A neutral
field (no term and no other purpose such as email, name, password, address,
search or comment) may take its meaning from its own form or nearby semantic
container (`fieldset`, `section`, `article`, `dialog`, ARIA group/region).
That text must request the secret: an entry verb within six words before the
term with no other object in between ("Enter your 12 or 24 word recovery
phrase", "请输入助记词"), or a short heading or label naming a strong term
("Secret Recovery Phrase"). When the form's own text is silent, the context
may extend up to two levels beyond the form, so a card or modal heading just
above the form counts, but only if those levels contain no other fields. It
never reaches `body`/`html`. Context is ambiguous, and no sign is raised, when
two neutral non-password fields share it. A new-password field beside the
phrase field does not make it ambiguous. A textarea in a wallet import form
whose only hint is "Typically 12 (sometimes 24) words" is accepted when the
same form has an entry verb.

**12/24-word grids.** Word-entry inputs (no other purpose, and either no own
text or a word-number label such as "Word 3", "3.", "#3", "Recovery word 3",
or identifiers such as `word3`, `w3`, `word[]`, `phrase[]`,
`import-srp__srp-word-2`, `word-input-3`) are grouped by their shared
ancestor. A group of exactly 12 or 24 is a grid. Confidence rule:
- sequential numbering 1…N (or 0…N-1) where most labels or identifiers carry a
  word prefix is enough on its own;
- otherwise the grid's container (up to its form, at most three levels above
  the grid, extended past the form as above) must have a strong term without
  warning wording, or a weak term with an entry verb directly before it.

Unlabelled grids without context, plain "Line N" or profile forms, 11 or 13
fields, single-character OTP boxes and generated-word displays are not R1. One
grid produces one sign at its first field, and its fields are not also
reported individually.

**JavaScript.** Inline scripts and JavaScript files are analysed statically:
- `document.createElement("input"|"textarea")` and Svelte `element(...)` bound
  to a variable, with properties, `setAttribute`, Svelte `attr(...)` and
  `Object.assign` applied in the same block (including
  `Object.assign(document.createElement(...), {...})`);
- element factories `createElement`/`jsx`/`jsxs`/`jsxDEV`/`h`, and Vue's
  `createVNode`/`createElementVNode`/`createElementBlock`/`createBlock`, with
  any leading underscores and the `(0, x.jsx)(...)` form, using a literal
  props object;
- HTML strings sent to `innerHTML`/`outerHTML`, `insertAdjacentHTML`,
  `document.write`, jQuery `.html`/`.append`/`$(...)`, lit `html` templates,
  or Svelte 5 `$.template`/`$.from_html`. The string may come through a const
  bound once; findings map to the exact string part when it has no escapes.

Repetition is recognised for counted `for` loops with literal bounds,
`Array.from({ length: N }, …)`, `Array(N)`, `[...Array(N)]` and their
`.fill`/`.keys` forms with `.map`/`.forEach`. A repeated 12/24 input with a
word-number or strong-term label is a grid. Script fields are refused when
uncertain:
- read-only/disabled set to a non-false or unknown value;
- an imperative value assignment, which marks a generated display;
- a literal vnode `value`;
- the element passed to any function other than known DOM placement calls;
- a dynamic label;
- an identifier-only name.

React-style `value: state` is treated as an entry field.

**Known limitations.** Text-only static analysis does not follow:
- labels and context assembled in separate script files;
- markup filled by external scripts;
- `contenteditable` elements (the spec names input/textarea);
- arbitrary runtime values, dynamic loop bounds or computed attribute names;
- `.call`/`.bind` wrappers, and grids built by script with plain numeric
  labels.

Fields beyond the first 5,000 in a file, more than 100 R1 signs per file, and
work beyond a per-file text-scan budget are not analysed. These caps can only
suppress signs.

**Approved architecture decisions.**

- **Decision A — wallet-specific private keys.** R1 is about the secret
  words or private key that control a visitor's wallet. Developer-tool keys
  (TLS, PEM, SSH, server and deployment keys, API dashboards) are not wallet
  keys. A private-key field therefore raises R1 only when wallet or chain
  context establishes a wallet-control key, as described under Terminology.
  - Flagged: "Enter your MetaMask private key"; "Import wallet private key";
    a "Private key" field under an "Import wallet" heading.
  - Not flagged: "SSH private key"; "TLS private key"; "Upload PEM private
    key" in a server form; "Private key" in a deployment or API dashboard;
    a bare "Private key" with no wallet context.

  The existing "secret key" rule is unchanged. Recovery phrase, seed phrase,
  secret phrase, mnemonic, 12/24-word and Chinese terminology detection is
  unchanged. A public key is never treated as a private key. Warnings,
  documentation, passphrases, paths and reveal/export flows remain excluded.
- **Decision B — recovery-phrase confirmation quizzes.** Behaviour is kept
  unchanged. A page asking the visitor to enter or re-enter a recovery phrase
  through editable fields is R1 even when it calls this "Confirm your recovery
  phrase", "Verify your recovery phrase", "Confirm backup" or "Create wallet".
  There is no blanket exclusion for that wording. Static analysis cannot prove
  the phrase was generated by the same site rather than supplied from an
  existing wallet. Known conservative limitation: a legitimate wallet-creation
  confirmation step can be flagged RED. The planted fixture contains a full
  12-word confirmation quiz, and a test pins that it remains RED.

**Evidence and persistence.** Evidence names the field tag (type and
name/id), which source matched, and the matched term. It quotes site-authored
label or context text only up to and including the term, so example words
after "Seed phrase:" are never reproduced. Long hexadecimal, hyphen-grouped
hex and base58-like runs are elided. Grid evidence gives the count and either
the numbered label pattern or the context heading. Field values (`value`
attributes, textarea content and script-assigned values) are never read into
evidence. Evidence is at most 300 characters. Signs are saved through the
shared verified-file path. Only content whose status, integrity, size,
declared fingerprint and content hash verify is analysed. Each File's previous
R1 signs are replaced in one transaction; other checks and Sites are
untouched. No schema change or migration was needed.

**Review.** An independent three-reviewer adversarial pass (false negatives,
false positives, safety/spec) reproduced 34 defects against the first R1
implementation. All were addressed, except the two pending questions above
and the documented limitations. Every reproduced case is pinned by a
regression test. Hostile inputs of 1–2 MiB (duplicate ids, shared megabyte
text, 170,000-deep nesting, 50,000 script fields) finish in about one second
each on an idle machine, and within the 5-second test bound under load.
Analysis stops once the per-file sign cap is reached.

**Fixtures and tests.** Synthetic fixtures are in
`scripts/phase4-fixtures/r1/planted/` and `scripts/phase4-fixtures/r1/clean/`.
The planted HTML yields 10 signs:
- a textarea associated by `<label for>` with "Enter your recovery phrase";
- a password field labelled "Private key" under an "Import wallet" heading;
- a field with placeholder "Enter your MetaMask private key";
- a field with placeholder "Enter seed phrase";
- a 请输入助记词 label;
- a 请输入私钥 label;
- an unlabelled textarea identified by its `<fieldset>` text ("Enter your
  secret recovery phrase below");
- a 12-word grid numbered "Word 1" to "Word 12";
- a 24-word grid numbered "Word 1" to "Word 24" under "Enter your 24-word
  secret recovery phrase";
- a 12-word "Confirm your recovery phrase" quiz (Decision B regression).

The planted script yields 4 signs: a script-created 私钥 field, a
12-iteration word-grid loop, a `jsx` textarea and an `innerHTML` mnemonic
form.

The clean fixture yields zero signs. It contains:
- generated words in an ordinary list, in `<pre>` and in `<code>`;
- read-only and disabled fields, both pre-filled and empty, labelled
  "Recovery phrase";
- a copy button;
- seed phrase documentation and a private-key warning article;
- email, login, OTP, verification-code and PIN fields;
- a public wallet address field and a "Public key (safe to share)" field;
- an unrelated 12-input profile form and an unrelated 24-input survey form;
- developer private-key forms (Decision A regressions): a TLS certificate
  form, a server "Upload PEM private key" form, an SSH deploy-key form, a
  deployment-settings "Private key" field, and a bare "Private key" field;
- an unlabelled search field away from the docs;
- a script that builds read-only generated displays.

All values are synthetic, and the fixtures are never executed or submitted.

`npm run phase4:test` passes all 66 tests, including the R1 fixture,
Decision A and Decision B tests, detection, exclusion, grid,
context-isolation, script, malformed-input,
evidence, persistence/duplicate, unverified/corrupt, performance and
review-regression tests, and the unchanged Y1, Y2, Y3, Y4 and Y6 regressions.
No real sites, database records or colours were scanned or changed.

## Step 7 evidence: Y5

`lib/phase4-y5.js` statically detects code made unreadable on purpose. It
raises YELLOW Y5 signs with the documented English reason, and the Chinese
reason remains a draft. Nothing is executed, decoded or evaluated, and
encoded payloads are never run to discover their contents. It reuses the
registry, `scanVerifiedSiteFilesForCheck`, and the reviewed tokenizer,
bracket pairing, tag parser and line locator exported by `lib/phase4-y2.js`.
The Y2 and R1 files are unchanged. Comments, string contents, regex literals
and template text are never treated as code.

**Shared analysis for Y5 and R2.** `analyzeScrambledCode({ filePath, content })`
returns:
- `established` and `rule` (`strong-clue` or `signature-combination`);
- `strongClues`, `signatureClues` and `supportingClues`, each with family,
  detail, offset, line and column;
- `walletUse` and `hasWalletUse`.

`detectY5` raises signs only when `established` is true and `hasWalletUse`
is false. When the same file has both, Y5 stays silent and R2 (Step 8)
raises the RED sign from the same analysis. The unit is the stored File: an
HTML file's inline scripts and
`<script src>` tags count as one file. Clues and wallet use in different
files never combine.

**Confidence rule** (explicit conditions; thresholds are exported as
`Y5_THRESHOLDS`):
1. **Strong A — concealed code executed.** A dynamic-execution sink receives
   concealed code.
   - Sinks: `eval`, `window`/`globalThis`/`self`/`top`/`parent`/`frames.eval`,
     indirect `(0, eval)(…)`, `Function`/`new Function` (any argument),
     `[]["constructor"]["constructor"](…)`, and
     `setTimeout`/`setInterval` with a string argument.
   - Concealed code means one of:
     - decoder output: `atob`, `decodeURIComponent`, `decodeURI`, `unescape`,
       `String.fromCharCode`/`fromCodePoint` (also `.apply`/`.call`),
       `Buffer.from(…, "base64"|"base64url"|"hex")`, `TextDecoder.decode`, or a
       call to an `_0x…` function;
     - an encoded literal: at least 40 base64 characters, or at least 10
       `\xNN`/`\uNNNN`/`%XX` escapes making up at least half of the literal;
     - code assembled from at least 4 concatenated string fragments, a
       `[…].join` of at least 4 strings, or `split/reverse/join`;
     - a once-declared variable holding any of these (up to two hops).
   - A function or arrow-function argument (a timer callback) is never code.
2. **Strong B — long `String.fromCharCode`.** At least 20 literal character
   codes in one call, including `.apply(…, [...])` and spread arrays, or a
   chain of at least 8 `String.fromCharCode(…)` calls joined by `+`.
3. **Signature combination.** An obfuscator signature plus at least one other
   independent family. The signature families are at least 5 distinct
   `_0x…` identifiers (property names do not count) or at least 40 escaped
   printable-ASCII characters (`\xNN`/`\uNNNN`) in string literals. The other
   families are:
   - the other signature family;
   - an encoded payload: a 100+ character encoded literal passed straight to
     a decoder, or a 500+ character base64 block;
   - `eval`/`Function` with a computed (non-literal) argument.

   Requiring a signature keeps honest bundles clean. For example, a
   `lodash.template` `Function(keys, source)` next to an embedded base64 WASM
   asset is two families with no signature.

Every threshold is tested just below and at its boundary:
- 19/20 character codes;
- a chain of 7/8 calls;
- 4/5 `_0x` names;
- 39/40 escaped characters;
- 39/40 executed base64 characters;
- 9/10 executed escapes;
- 3/4 fragments;
- a 99/100-character decoded literal;
- a 499/500-character block.

**Not counted.** Minification is never a clue. No rule looks at line length,
whitespace or short names, and realistic minified library code (UMD wrapper,
`Function("return this")()`, short names, small `fromCharCode`) yields
nothing. Minified code with a real clue is still detected. Also not counted:
- `eval("2 + 2")`, `new Function("a", "b", "return a + b")` and other
  literal-only sinks; `eval(expr)` alone;
- short or variable-argument `fromCharCode`;
- comments, documentation strings, template text and regex mentions;
- long prose and base64 data that is never executed;
- `data:` URIs, `0x…` bytecode, and the base64 alphabet a decoder contains;
- non-ASCII `\u` escapes and a single `_0x` identifier;
- timer callbacks, and webpack-style `eval` modules with a few escapes;
- JSON, CSS, `<pre>`/`<code>` examples, non-JavaScript script types, script
  bodies with `src`, comments and raw-text elements.

**Wallet-use indicators** (code tokens only, same file; the rules R2 will
reuse):
- `window`/`globalThis`/`self`/`top`/`parent`.`ethereum` or `["ethereum"]`,
  and bare `ethereum.request|enable|send|sendAsync|on|removeListener|
  isMetaMask|selectedAddress|providers|chainId|isConnected|networkVersion`;
- a wallet RPC method actually requested from a provider (Step 8
  refinement): `receiver.request|send|sendAsync({ method: "…" })` with
  that object as the call's first argument, or
  `receiver.send|sendAsync("…", params)` with a second argument. Calls on
  HTTP clients (axios, `http`/`https`/`$http`, jQuery `$`, got, ky,
  superagent, xhr) and objects carrying `url`/`baseURL` are excluded. An
  unused, documentation or configuration object, a `fetch` options object,
  a `method` nested inside `params`, `.request("…")` with a plain string,
  a single-argument `send`, a bare string and an array entry are not wallet
  use. The recognised methods are: `eth_requestAccounts`,
  `eth_accounts`, `eth_sendTransaction`, `eth_sign`, `personal_sign`,
  `eth_signTypedData`(`_v3`/`_v4`), `eth_signTransaction`,
  `wallet_requestPermissions`, `wallet_switchEthereumChain`,
  `wallet_addEthereumChain`, `wallet_watchAsset`;
- signing calls `.signMessage()`, `.signTransaction()`, `.signTypedData()`,
  `._signTypedData()`, `.personalSign()`;
- wallet libraries:
  - `import`/`require`/`import()` of ethers, web3, viem, wagmi, web3modal,
    and packages under `@wagmi`, `@web3modal`, `@walletconnect`, `@reown`,
    `@rainbow-me/rainbowkit`, `@metamask`, `@solana/web3.js`,
    `@solana/wallet-adapter*`, `@coinbase/wallet-sdk`, `@web3-react`,
    `@thirdweb-dev` and thirdweb;
  - `ethers.BrowserProvider|providers|Wallet|Contract|JsonRpcSigner|
    Web3Provider|Signer`;
  - `new Web3|Web3Modal|WalletConnectProvider|CoinbaseWalletSDK(…)`;
  - `createWalletClient|createWeb3Modal|getDefaultWallets|
    connectorsForWallets(…)`;
  - in HTML, a `<script src>` whose file name names ethers, web3, viem,
    wagmi, walletconnect, web3modal or metamask.

Comments, prose strings ("Connect your wallet"), documentation strings and
an unrelated `ethereum` object are not wallet use.

**Evidence and persistence.** One sign is raised per strong clue (at most
20 per file), at the sink, call or chain start. A signature combination
raises one sign at its earliest clue. Evidence names the clue, for example
"atob output passed to eval", "String.fromCharCode built from 21 literal
character codes", or "6 distinct _0x-style identifiers; 40 escaped ASCII
characters in strings". It gives lengths and counts, never the payload.
Evidence is at most 300 characters. Locations follow the shared line
locator (LF, CRLF, CR, U+2028/9), including inline HTML and SVG CDATA
scripts. Signs are saved through the shared verified-file path. Only content
whose status, integrity, size, declared fingerprint and content hash verify
is analysed. Each File's previous Y5 signs are replaced in one transaction.
No schema change or migration was needed.

**Known limitations.**
- Static text analysis cannot see code that is hidden inside an encoded
  payload. If wallet calls are themselves encoded, the file shows no visible
  wallet use and receives Y5 rather than the future R2.
- Concealment reached through dynamic property names, aliased sinks
  (`const run = eval`), multi-hop data flow beyond two bindings, or custom
  decoders without encoded literals is not recognised.
- A per-block scan budget and a cap of 2,000 sinks bound the work on hostile
  files; both can only suppress signs.

**Fixtures and tests.** Synthetic, harmless fixtures (every payload decodes
to a `console.log` line) are in `scripts/phase4-fixtures/y5/`:
- `planted/` yields 7 signs:
  - `index.html`: an inline `eval(atob(…))` on a page with no wallet use;
  - `payload.js`: `eval(atob)`, `new Function(atob)`, a 21-code
    `fromCharCode`, and a long base64 block decoded and executed;
  - `obfuscator.js`: 6 `_0x` names plus 40 hex-escaped characters, through
    the signature rule;
  - `bundle.min.js`: minified code with `eval(atob)`.
- `wallet/` holds six files that each combine obfuscation with
  `window.ethereum`, `eth_requestAccounts`, `eth_sendTransaction`,
  `.signMessage()`, an `ethers` import, or an ethers `<script src>`. They
  yield no Y5 signs while the analysis records the obfuscation and the wallet
  evidence.
- `clean/` yields no signs. It holds realistic minified library code; an
  ordinary file with short names, a short `fromCharCode`, harmless
  `eval`/`new Function`, long prose, long base64 data, `0x` bytecode,
  documentation strings, `_0x` comments, a single `_0x` identifier and wallet
  use without obfuscation; a documentation page with encoded examples; and a
  JSON file.

Tests cover:
- every sink and decoder form, and every threshold boundary;
- the exclusions, inline HTML/SVG/CRLF locations and evidence bounds;
- malformed input, and hostile 0.1–1 MB inputs (each under about one second
  on an idle machine);
- Site/File persistence, duplicate replacement, separation between files,
  the wallet deferral, and unverified/corrupt rejection;
- distinctness from the other checks.

`npm run phase4:test` passes all 78 tests, including the unchanged R1, Y1,
Y2, Y3, Y4 and Y6 regressions. No real sites, database records or colours
were scanned or changed.

## Step 8 evidence: R2

`lib/phase4-r2.js` raises a RED R2 sign with the documented English reason,
"This site hides its code on purpose, and that hidden code uses your
wallet." The Chinese reason, 此网站含有刻意混淆的代码，并且会调用钱包。,
remains a draft. R2 is a thin adapter with no parser of its own. It calls
Y5's `analyzeScrambledCode()` and requires, for the same stored file:
- **Condition A:** `established` is true. The Y5 confidence rule and every
  Y5 threshold are inherited unchanged (Strong A concealed code executed,
  Strong B long `String.fromCharCode`, or the obfuscator-signature
  combination).
- **Condition B:** `hasWalletUse` is true, using exactly the Y5 wallet-use
  indicators listed under Step 7.

| Obfuscation | Wallet use in the same file | Result |
| --- | --- | --- |
| Yes | Yes | R2 RED only (Y5 suppressed) |
| Yes | No | Y5 YELLOW only |
| No | Yes | Neither |
| No | No | Neither |

The unit is the stored File. An HTML file's inline scripts and `<script
src>` tags are part of that HTML file, as in Y5. Separate stored files are
never merged: obfuscation in `a.js` and wallet use in `b.js` produce Y5 for
`a.js` and nothing for `b.js`, even on the same page or Site, and never
across Sites.

**Shared changes to `lib/phase4-y5.js`.**
- A wallet RPC method name now counts as wallet use only when it takes part
  in an actual provider request: a `{ method: "…" }` object passed directly
  as the first argument of `.request(`, `.send(` or `.sendAsync(`, or
  `.send|.sendAsync("…", params)` with a second argument. HTTP-client
  receivers and objects with `url`/`baseURL` are excluded. A bare string, an
  unused `method` object, a documentation or configuration object, and an
  HTTP options object no longer count. Without this, a file with
  obfuscation and such a non-request would have had Y5 suppressed and no R2
  raised. Such a file now receives Y5. Every existing Y5 fixture and test
  passes unchanged.
- The per-clue evidence wording moved, unchanged, into the exported
  `scrambledCodeEvidence(analysis)`, so Y5 and R2 describe identical clues
  identically.

**Wallet use is code, not text.** Comments, prose and documentation strings,
template text, a "Connect your wallet" heading, an unrelated `ethereum`
object (`ethereum.price`), wallet-named variables and bare RPC-name strings
are not wallet use. `<pre>`/`<code>` examples, JSON and non-JavaScript script
blocks are not analysed. Normal minified wallet code is clean unless the Y5
analysis independently establishes obfuscation.

**Evidence and persistence.** R2 raises one sign per obfuscation clue that
Y5 would have reported (one per strong clue, or one for a signature
combination), at most 20 per file, at that clue's location. The evidence is
the Y5 clue summary, then the first wallet-use clue in the file with its own
line and column, for example "Scrambled code: atob output passed to eval;
same file uses the wallet: eth_requestAccounts request (line 4, column 37)
at line 2, column 1". The obfuscation summary is shortened first if needed,
so the wallet clue and location always survive the 300-character limit.
Payloads are never quoted. Signs are saved through
`scanVerifiedSiteFilesForCheck`. Only content whose status, integrity, size,
declared fingerprint and content hash verify is analysed. Each File's
previous R2 signs are replaced in one transaction. No schema change or
migration was needed.

**Known limitations.** These are inherited from Y5:
- Wallet calls hidden inside an encoded payload are invisible, so such a
  file receives Y5 rather than R2.
- Wallet libraries are recognised only through the listed imports,
  `require`/`import()`, the listed constructors and factories, `ethers.*`
  members, and wallet-named `<script src>` files. A bundled library is
  recognised by the `window.ethereum`, RPC or signing calls it contains,
  not by its name.
- RPC methods or payloads passed through a variable (`const m = "eth_…";
  request({ method: m })`, or `const payload = { method: "eth_…" };
  request(payload)`) are not wallet use. Neither is a provider call on a
  receiver named like an HTTP client.

**Fixtures and tests.** Synthetic, harmless fixtures (every payload decodes
to a `console.log` line) are in `scripts/phase4-fixtures/r2/`:
- `planted/` gives 8 R2 signs and no Y5:
  - an encoded payload run plus `eth_requestAccounts`, `window.ethereum`,
    `eth_sendTransaction`, a `.signMessage()` call, or an `ethers` import;
  - a 21-code `fromCharCode` plus a wallet request;
  - an `_0x` signature with escaped text plus `window.ethereum`;
  - an inline HTML script combining a decode-and-run with a
    `window.ethereum` request.
- `y5-only/` gives 4 Y5 signs and no R2, including obfuscation next to bare
  RPC-name strings.
- `wallet-only/` gives neither for `window.ethereum`, `eth_requestAccounts`,
  `eth_sendTransaction`, a signing call and a viem wallet client.
- `separate/` holds an HTML page, an obfuscated file and a wallet file. It
  gives no R2, and Y5 only for the obfuscated file.
- `clean/` gives neither: minified wallet code, a documentation page with
  wallet APIs in text, comments and strings, ordinary wallet code with
  harmless `eval`, and an ethers `<script src>` page.

Tests cover:
- the result matrix, and both directions of the wallet-evidence boundary,
  including unused, documentation, configuration and HTTP `method` objects;
- that R2 never broadens Y5 (sub-threshold obfuscation plus wallet code
  gives nothing);
- that R2 locations equal `scrambledCodeEvidence`;
- the evidence bounds;
- persistence, duplicate replacement, no file holding both Y5 and R2, and
  no combination across files or Sites;
- unverified, incomplete, corrupt, removed and edited-after-verification
  rejection;
- distinctness from the other checks.

`npm run phase4:test` passes all 88 tests, including the unchanged Y5, R1,
Y1, Y2, Y3, Y4 and Y6 regressions. No real sites, database records or
colours were scanned or changed.

## Step 9 evidence: R3

`lib/phase4-r3.js` raises a RED R3 sign with the documented English reason,
"This site changes what you copy or paste. It may swap a wallet address for
another one." The Chinese reason, 此网站会修改你复制或粘贴的内容，可能替换钱包地址。,
remains a draft. Detection is static only: nothing is executed, no clipboard
is read or written, and no page is rendered. It reuses the registry,
`scanVerifiedSiteFilesForCheck`, and the tokenizer, bracket pairing, tag
parser, entity decoder and line locator exported by `lib/phase4-y2.js`. No
other detector file is changed, so Y5 and R2 are unaffected.

**Confidence rule.** A sign needs all four in one stored file:
1. **A real clipboard handler:**
   - `addEventListener("copy"|"cut"|"paste", handler)` on any receiver;
   - jQuery `.on("copy …", handler)` with a space-separated event list;
   - `.oncopy`/`.oncut`/`.onpaste = handler`;
   - an HTML/SVG `oncopy`/`oncut`/`onpaste` attribute.

   The handler may be a function or arrow expression, or a name resolved to a
   `function` declaration or a once-declared `const`/`let`/`var` function in
   the same file. Event names are matched exactly in lower case, as the DOM
   does; `"COPY"` never fires.
2. **A content write inside that handler:**
   - copy/cut: `….clipboardData.setData(type, value)` (including legacy
     `window.clipboardData`), `navigator.clipboard.writeText(value)`, or
     `document.execCommand("copy"|"cut")` after the handler sets a
     `value`/`textContent`/`innerText`/`innerHTML` (the copied text);
   - paste: `document.execCommand("insertText"|"insertHTML", false, value)`,
     `navigator.clipboard.writeText(value)`, `….setRangeText(value)`,
     jQuery `.val(value)`, or assigning `value`, `textContent`, `innerText`
     or `innerHTML`.

   `clipboardData.setData` during a paste does not change what is pasted, so
   it is ignored. `preventDefault()` alone is never a write.
3. **The written value is not the user's original content.** Original content
   is `getData(...)`, `getSelection()` or `readText()`, directly or through a
   local variable. Only `toString`, `trim`/`trimStart`/`trimEnd`,
   `toLowerCase`/`toUpperCase` or `normalize` may be applied. Such a value is
   "unchanged", and an exact copy is never R3.
4. **Evidence that the write materially alters the content.** Approved
   policy: a wallet-address substitution is a particularly strong indicator
   but not a mandatory condition. Wallet addresses are recognised as `0x`
   followed by 40 hexadecimal characters. Any one of these establishes the
   alteration:
   - **W1:** the written value contains a fixed address literal, directly,
     through a constant (up to three hops), or inside one called local helper
     function;
   - **W2:** the written value substitutes through `.replace`/`.replaceAll`
     using a wallet pattern, which is a regex containing `0x` and a `{40}`
     quantifier, `new RegExp("0x…{40}")`, or an address literal;
   - **W3:** the handler tests the content against a wallet pattern
     (`.test`, `.exec`, `.match`, `.matchAll`, `.search`) and the write is
     not the original content;
   - **W4 (material change to the original):** the written value is built
     from the original content (directly or through local variables) and
     materially changes it, by:
     - concatenating a string literal before or after it (`selection +
       "Read more at https://example.com"`);
     - a template literal around it;
     - `.concat("…")`;
     - `.replace`/`.replaceAll` with a literal replacement, directly or
       through a constant.

     "Material" means the added or replacement text contains a letter or
     digit once regex back-references (`$1`, `$&`, `$<name>`) are removed.

   For paste field assignments, W3 also requires the written value to derive
   from the pasted text. This keeps a validator that writes "Invalid address"
   into an error label, or clears the field, clean.

**Deliberate boundaries (not R3).**
- Blocking or emptying the clipboard without writing content related to the
  original: `preventDefault()` alone, `return false`, `setData("", …)`, or a
  fixed notice such as "Copying is disabled". A fixed replacement with no
  statically established relationship to the original content is not R3
  unless it is a wallet address (W1).
- Harmless formatting that preserves the substantive content: trimming,
  case changes, `normalize`, collapsing whitespace, appending newlines or
  punctuation only, deletion (OTP digit filtering with `""`), and
  re-punctuating through back-references (`"($1) $2-$3"`).
- Replacements whose value is only known at runtime (`replace(x,
  settings.value)`), and string transformations outside a copy/cut/paste
  handler.
- Click-triggered copy buttons, including one copying a fixed donation
  address. They are not copy/cut/paste events, and copying what is shown is
  an honest use.
- `input`, `change` and `keydown` handlers.
- Clipboard use outside copy/cut/paste handlers.
- An address literal or wallet regex without such a handler.
- Comments, strings, template text, `<pre>`/`<code>` examples, JSON,
  `data-*` attributes and non-JavaScript script blocks.

**Evidence and persistence.** One sign is raised per qualifying write (at
most 20 per file), located at the write call or assignment. Evidence names
the event, what changed and the write mechanism, for example "copy handler
replaces the wallet address in the copied text with the fixed address
0xaaaa…aaaa via clipboardData.setData". A fixed address is shortened to its
first six and last four characters. Clipboard contents and source text are
never stored, and evidence is at most 300 characters. Locations follow the
shared line locator, including inline scripts, inline attributes, SVG CDATA
and CRLF files. The unit is the stored File: an HTML file's inline scripts
and attributes belong to it, and evidence in separate stored files never
combines. Signs are saved through the shared verified-file path. Only content
whose status, integrity, size, declared fingerprint and content hash verify
is analysed. Each File's previous R3 signs are replaced in one transaction.
No schema change or migration was needed.

**Known limitations.**
- Handlers registered through dynamic event names, aliased methods, or
  framework event systems (React `onCopy` props, Vue `@copy`) are not
  followed.
- Replacement values that only arrive at runtime, with no wallet regex test
  or address in the handler, are not recognised.
- Data flow beyond three variable hops or one helper call is not recognised.
- Paste writes to elements other than the target are recognised only when
  they write a changed form of the pasted text or contain an address.
- A per-file token budget and a cap of 500 handlers bound the work; both can
  only suppress signs.

**Fixtures and tests.** Synthetic fixtures with fabricated addresses are in
`scripts/phase4-fixtures/r3/`:
- `planted/` yields 9 signs:
  - `swap.js`: a copy regex swap to a local constant; a fixed `setData`
    address; a `writeText` replacement after a wallet test; a `cut`
    replacement;
  - `paste.js`: an `insertText` swap after `preventDefault`; a field
    assignment swap;
  - `exec-copy.js`: a helper-based swap before `execCommand("copy")`;
  - `index.html`: an inline `oncopy` attribute and an inline script swap.
- `clean/` yields none:
  - copy buttons for the displayed address and for displayed text;
    documentation and comments with hijack examples; strings naming the
    APIs; an address-validating paste handler;
  - an unchanged `setData`, an exact `writeText`, a logging `cut` listener, a
    preserving paste listener, OTP and trim paste handlers, `preventDefault`
    alone, an `input` validator, an unrelated `copy()` function, and
    `writeText` outside events;
  - an address literal and regex with no clipboard use.
- `separate/` holds an unchanging copy listener in one file and a swap helper
  in another. It yields none.

Tests cover:
- 19 planted handler and API forms, plus inline attributes and SVG;
- 26 clean cases;
- markup exclusions, evidence and location bounds, and malformed input;
- hostile 5,000-handler, deep-nesting, long-body and long-chain inputs, each
  well under the 5-second bound;
- persistence, duplicate replacement and separate-file isolation;
- unverified, incomplete, corrupt, removed and edited-after-verification
  rejection;
- distinctness from the other eight checks.

`npm run phase4:test` passes all 99 tests (including the R3 policy tests for
material non-wallet alteration and for blocking and formatting), and the
unchanged R1, R2,
Y1, Y2, Y3, Y4, Y5 and Y6 regressions. No real sites, database records or
colours were scanned or changed.

## Closeout: site colour aggregation and report facts

Implemented in `lib/phase4-site-rating.js` and
`lib/phase4-outside-references.js`. Tested only with synthetic inputs in
`scripts/phase4-rating.test.js`. No real site was scanned and no real Site
colour was calculated or written.

### Resolved colour precedence

The PRD's base colour rule (any RED gives RED, otherwise any YELLOW gives
YELLOW, otherwise GREEN, with GREY for sites that could not be checked) did not
say what happens when a danger sign and an incomplete inspection coincide. An
earlier proposal put GREY first. The approved resolution, implemented here,
is:

**Manual override > RED > GREY > YELLOW > GREEN**

- **RED:** at least one current RED sign on a verified current file. This
  holds even when the site is inactive, the manifest is incomplete or
  another file failed. The report still lists every incomplete-inspection
  reason, so RED never implies a complete inspection.
- **GREY:** no current RED sign, and inspection was incomplete or
  unavailable. Any current YELLOW signs are kept in the report. GREY means
  the inspection could not be completed, not that nothing was found.
- **YELLOW:** complete inspection, no RED sign, at least one YELLOW sign.
- **GREEN:** complete inspection and no current signs. Shown as "No danger
  signs found." It is never described as safe.

The colour texts are the PRD's: GREEN "No danger signs found.", YELLOW "Be
careful.", RED "Dangerous.", GREY "Could not check."

### When inspection is incomplete

Completeness comes from the inventory outcome, File statuses and per-file
check runs, never from the absence of Sign rows. The reason codes are:
- `SITE_INACTIVE`;
- `INVENTORY_PARTIAL`, `INVENTORY_FAILED`, `INVENTORY_EMPTY` and
  `INVENTORY_UNKNOWN` (no outcome recorded);
- `NO_FILES`, a fully enumerated but empty site;
- `FILE_UNSUPPORTED`, an unknown or conflicting type under Phase 3's
  `classifyFile`, which is not treated as harmless binary;
- `FILE_NOT_VERIFIED`, a text file whose status is not
  `DOWNLOADED_VERIFIED`/`UNCHANGED_VERIFIED`, whose integrity is not
  `VERIFIED`, or which has no stored path or hash;
- `FILE_TOO_LARGE` (`SKIPPED_TOO_LARGE`);
- `STORED_CONTENT_INVALID`, stored bytes that fail re-verification or
  cannot be read;
- `CHECK_NOT_RUN`, no run for the current content hash;
- `CHECK_FAILED`, the detector threw;
- `CHECK_LIMIT_REACHED`, a work budget or cap may have hidden a sign;
- `CHECKS_UNAVAILABLE`, fewer than nine registered checks.

Files Phase 3 classifies as binary/media (images, audio, video, fonts, PDF,
WASM, gzip) are counted separately as intentional skips and do not make a
site GREY. Historical `REMOVED` files are ignored for completeness.

**Untyped files (Phase 9, Priority 1).** A file declared
`application/octet-stream` without a supported text extension is a
"candidate". `classifyInventoryFile` classifies it **only** from the
content-based status Phase 3 persisted after `verifyReadResult`
(`CANDIDATE_OUTCOMES` in `lib/phase3-files.js`). It never falls back to
binary from the name or MIME, so the legacy `SKIPPED_BINARY`, `PENDING` and
every retrieval or integrity outcome mean the content was never identified.

The outcomes:
- `SKIPPED_BINARY_VERIFIED` is an intentional skip.
- `SKIPPED_EXECUTABLE`, `SKIPPED_ARCHIVE` and `SKIPPED_COMPRESSED` are
  visible facts (`NOT_INSPECTED_FACT`, counted in `facts.files.notInspected`
  and mentioned in a GREEN reason), not incomplete.
- These make the inspection incomplete, each with its own reason:
  - `FILE_UNSUPPORTED_TEXT`;
  - `FILE_AMBIGUOUS_CONTENT`;
  - `FILE_COMPRESSED_USED`, `FILE_ARCHIVE_USED` and
    `FILE_EXECUTABLE_USED` (payloads the site's own verified code uses);
  - `FILE_NOT_VERIFIED` / `FILE_TOO_LARGE` (never identified).
- Candidates are never passed to the danger checks.

Report facts are version 3. `facts.files` adds `mediaSkipped` (declared media
types), `otherBinarySkipped` (content-identified binaries) and `notInspected`
(`executable`, `archive`, `compressed`). Version 2 reports fail
`isSafelyUnchanged` (`OLD_REPORT_FORMAT`), and `lib/phase3-files.js` is in
the ruleset closure, so the next authorised scan re-rates every site.

**Inventory source.** Phase 3 computes per-site manifest completeness in
`processSiteFiles` (truncated, empty, invalid paths, unreadable manifest)
but persists only a GREY colour, which aggregation would overwrite.
`inventoryFromPhase3Result()` converts that per-site result into an outcome
(`COMPLETE`, `PARTIAL`, `FAILED`, `EMPTY`), which is stored in the new
`Site.inventoryStatus`. File-level problems are captured per file instead.
With no recorded outcome, a site is incomplete. So every real site rates GREY
until the Phase 5 pipeline passes the Phase 3 result to the rating step. Phase
3 code is unchanged.

**Empty sites.** Phase 3 treats an empty manifest as an error and cannot prove
that a site is genuinely empty. An empty manifest (`INVENTORY_EMPTY`) and a
complete inventory with no current files (`NO_FILES`) are both GREY, never
GREEN.

**Detector limits.** Y2, R1, Y5 (and R2 through it) and R3 now mark their
returned findings with `limitReached` when a work budget, a sink, handler or
field cap, a range-scan truncation, or the per-file sign cap could have
suppressed a sign. Their findings are unchanged. Y1, Y3, Y4 and Y6 have no
such limits. A detector that throws is recorded as `FAILED` with the error
as the run's detail, and the inspection is incomplete. A failure is not
evidence that an earlier finding went away, so the shared persistence path
leaves every existing sign for that file and check untouched (see below).

### Current versus historical signs

`Sign.contentSha256` records the verified content each sign was found in,
written by the shared `scanVerifiedSiteFilesForCheck`. A sign is current only
when its file is current (not `REMOVED`), verified (re-verified during
inspection when one ran), and the hashes match. All other signs are
historical: legacy signs without a hash, signs found in an earlier version of
the content, and signs on removed or unverified files. They stay in the table,
are listed in the report (`historicalSignCount` and a bounded
`historicalSigns` list with each sign's content hash), and never decide the
colour.

Sign preservation in `scanVerifiedSiteFilesForCheck`, the only path that
deletes signs:
- **Successful run:** inside one transaction it deletes only the signs for
  that file, check *and current content hash*, then writes the new findings
  with that hash. Re-running on the same content is idempotent; signs from
  earlier content versions are kept as history.
- **Failed run:** nothing is deleted or written. Earlier signs keep their
  original `contentSha256`; the `FileCheckRun` is recorded as `FAILED` for
  the current hash with the failure reason.
- Signs on removed files are never touched.

What that means for the colour:
- **Failure, same content:** a RED found earlier in this exact content is
  still current, so the site stays RED, with "Inspection was incomplete" and
  the `CHECK_FAILED` reason in the report.
- **Failure, changed content:** the old RED belongs to the earlier hash, so it
  is shown as historical, not current. The site is GREY (the new content was
  not fully checked) unless another current RED exists.
- **Successful re-analysis of changed content:** the previous content's signs
  stay as history and new findings are tied to the new hash.

`FileCheckRun` (one row per file and check, upserted) records each run's
content hash, status (`COMPLETE`, `LIMITED`, `FAILED`), finding count and
detail. GREEN requires a `COMPLETE` run for the current hash of every check on
every verified text file.

### Manual override

The new `Site.overrideColour` (nullable) and the existing `Site.overrideNote`
hold a hand review.
- `setManualOverride()` requires a valid colour and a non-empty note.
- `clearManualOverride()` restores the stored `autoColour` and keeps the note
  as history unless `clearNote` is set.
- `persistSiteReport()` writes `autoColour` and `reportFacts`, and sets
  `colour` to the override when one exists, re-reading it inside the same
  transaction. It never writes the override or the note.

The report shows "Reviewed by hand", the note, the effective colour and the
automatic colour. Every automated sign and incomplete-inspection reason stays
visible, including a RED that was overridden. No review UI is built; the PRD's
command-line override belongs to its own phase.

### Report facts

These are not danger signs and never change the colour.
- **Uses a wallet:** wallet-use evidence from Y5's `analyzeScrambledCode()`
  (independent of obfuscation) over every verified current HTML, SVG and
  JavaScript file. A site-level fact may combine files.
  - YES when evidence exists in any current file, with file, kind, line and
    column;
  - NO only after a complete inspection;
  - otherwise UNKNOWN.

  Bare RPC strings, unrelated `ethereum` objects, comments and documentation
  do not count.
- **Static references** (`facts.staticReferences`): what inspection of the
  stored files establishes. It is one input to the fully-on-chain status, not
  proof of it. `findOutsideReferences()` is deliberately broader than Y3. It
  covers:
  - Y3 references found with no RPC exclusion, except data requests to a
    configured public node (below);
  - Y4 live connections, and WebSocket URL literals in code, including a
    WebSocket to a node host;
  - absolute external URLs in `href`, `xlink:href`, `src`, `srcset`,
    `action`, `formaction`, `data`, `poster`, `background`, `cite`,
    `manifest`, `ping` and meta `content`, including ordinary anchor links.

  Not counted: relative, `data:`, `blob:`, `mailto:` and `tel:` URLs; the
  site's own `tapekit.org` gateway host; XML/SVG namespace and schema
  identifiers; comments, HTML text and `<pre>` examples. External URLs whose
  role cannot be established (a URL constant in code, a `data-*` attribute or
  an arbitrary JSON value) are "unclassified".

  The result is `FOUND` when any reference exists, `NONE_FOUND` only after a
  complete inspection with no references and no unclassified URLs, and
  otherwise `UNKNOWN`. A link counts here without ever creating a Y3 sign.

  **Allowed blockchain reads.** `docs/04-FACTS-AND-LINKS.md` allows
  "reading the blockchain through a wallet or the configured public nodes".
  The configured public nodes are `xlayerSettings.rpcUrls` in
  `config/settings.js` (taken from TapeKit's `XLAYER_MAINNET.rpcs`:
  `rpc.xlayer.tech`, `xlayerrpc.okx.com`, `xlayer.drpc.org`,
  `196.rpc.thirdweb.com`). There is no separate allowlist; the same list is
  Y3's RPC exclusion.
  - Wallet-mediated reads (`window.ethereum.request(...)`, providers built on
    `window.ethereum`) are not outside references.
  - A literal request to a configured node (`fetch`, XHR, Axios,
    `JsonRpcProvider`/`Web3`/viem `http()` and similar, or a node URL in
    code or JSON) is an allowed read. It is reported as
    `configuredNodeReads` evidence with a note, and does not stop YES. A
    match needs the same scheme, host and path (trailing slash ignored), so a
    look-alike host or another path on a node host does not match.
  - A hyperlink, `<script src>` or other resource on a node host is still an
    outside reference, and so is a WebSocket to it (Y4 is unchanged).
  - **Unconfigured RPC endpoints** are treated conservatively as outside
    references (NO): only the configured list is approved.
  - **Dynamic or unresolved endpoints** (a provider, transport or `fetch`
    whose endpoint is a variable, or `http()` with no endpoint) are
    unclassified, so the assessment is UNKNOWN unless an outside reference
    already makes it FOUND.

  Y3 and Y4 are unchanged: Y3 still excludes the configured nodes and still
  flags unconfigured RPC endpoints and external APIs; Y4 still flags every
  live connection.
- **Fully on-chain** (`facts.fullyOnChain`): the badge-level claim.
  `docs/04-FACTS-AND-LINKS.md` (and TapeKit SPEC §8) grants the "100%
  on-chain" badge only if the HTML and CSS reference nothing outside *and*
  "no outside request was blocked while it ran". `assessFullyOnChain()`
  combines the static assessment with runtime gateway evidence:
  - **NO:** the static assessment is `FOUND`, or authoritative gateway
    evidence records a blocked outside request;
  - **YES:** the static assessment is `NONE_FOUND` *and* authoritative
    gateway evidence confirms zero blocked outside requests over a complete,
    dated observation period;
  - **UNKNOWN:** anything else: incomplete inspection, an unresolved dynamic
    reference, or gateway evidence that is missing or incomplete. A zero from
    an incomplete observation is missing telemetry, not a confirmed zero.

  The result carries `staticStatus`, `runtime` (`status` of
  `UNAVAILABLE`, `INCOMPLETE`, `NONE_BLOCKED` or `BLOCKED`, with
  `source`, the observation period and any blocked requests), evidence and a
  note.

  Evidence validation (only for a source in the accepted list): a non-empty
  `blockedRequests` list or a positive integer count is `BLOCKED` (NO), even
  from a partial observation. Missing or any other malformed
  `blockedRequests` is `INCOMPLETE`, never zero. An empty list is
  `NONE_BLOCKED` only when `complete === true`, both observation dates parse
  and the start is no later than the end; otherwise `INCOMPLETE`. Evidence
  from any other source is ignored, whether it claims blocked requests or
  none.

  **Gateway evidence source: none exists.** The TapeKit Service Worker
  gateway (`TapeKit/sw-gateway/sw.js`) blocks outside requests and records
  them from CSP reports, but only in the visitor's own browser, in Service
  Worker memory for that session, shown on that browser's `/.tape/status`
  page and lost when the worker restarts. No stored, per-site record exists
  that TapeVerdict can read without running the site, and neither the schema
  nor the Phase 3 metadata holds one. `GATEWAY_EVIDENCE_SOURCES` is therefore
  empty: gateway evidence from any other source is treated as unavailable,
  and the status is never YES. A site whose files reference nothing outside
  is reported as UNKNOWN with the note "The stored files reference nothing
  outside, but no TapeOut gateway record of blocked requests is available, so
  the runtime condition could not be verified." No zero-blocked result is
  fabricated, no network integration was added, and sites are never run or
  rendered to collect runtime evidence. A source may be registered only once
  a real, stored gateway record exists.
- **Files:** `total` (current, non-removed), `checked` (verified and all nine
  checks complete), `binarySkipped`, `notChecked`, and `checkedBytes` (the
  sum of recorded sizes of checked files only, a BigInt string above
  `Number.MAX_SAFE_INTEGER`).
- **Last changed:** the Site's `lastChanged`, which Phase 3 sets only when
  files are new, changed or removed. The rating step never writes it.
- **Last checked:** the inspection time, written to `Site.lastChecked`, with
  `lastInspectionComplete` false for a partial attempt.

### Report structure

`buildSiteReport()` returns:
- `site`, `effectiveColour`, `automaticColour`, `colourText`,
  `manualOverride`, `reviewedByHand` and `colourReason`;
- `signs` (each with id, check ID, level, English and Chinese reason, file ID,
  file path and evidence), `historicalSignCount` and `historicalSigns`;
- `inspection` (`complete`, `status`, `incompleteReasons`,
  `inventoryStatus`);
- `facts` (`usesWallet`, `staticReferences`, `fullyOnChain`, `files`, `lastChanged`,
  `lastChecked`, `lastInspectionComplete`).

A bounded copy is stored in the new `Site.reportFacts`. `calculateSiteRating()`
is the pure colour function, and `rateSite()` runs inspect → rate → persist.

### Schema migration

`prisma/migrations/20261124120000_phase4_site_rating` is additive only:
- `Site.overrideColour`, `Site.autoColour`, `Site.inventoryStatus` and
  `Site.reportFacts`, all nullable;
- `Sign.contentSha256`, nullable;
- a new `FileCheckRun` table.

It was generated by a schema-to-schema diff without touching any database, and
it has **not been applied**. It must be applied before the rating step or the
shared persistence path writes to a real database.

### Tests

`scripts/phase4-rating.test.js` uses synthetic Sites, Files, Signs and runs,
an in-memory database stand-in and temporary storage. It covers:
- the full precedence matrix (20 cases plus unknown inventory, unsupported
  files and empty sites);
- conservative Phase 3 inventory outcomes;
- sign freshness, including content changes, rescans, removed, unverified,
  legacy and tampered files;
- manual overrides in every direction, persistence, recomputation, clearing
  and a race with a late override;
- reason and evidence presentation, and that "safe" never appears;
- file counts and bytes;
- end-to-end inspection with all nine real checks, idempotence, detector
  failures and limits (including a real R3 cap);
- the wallet-use and fully-on-chain facts, timestamps and partial attempts;
- sign preservation on detector failure with unchanged content (RED stays,
  failure disclosed) and changed content (old RED historical, GREY), and
  successful re-analysis keeping history with new signs on the new hash;
- the configured-node matrix: configured node only, wallet reads, external
  hyperlink, API and WebSocket, unconfigured and look-alike RPC endpoints,
  dynamic endpoints, a configured node plus a hyperlink, no Y3 sign for a
  configured node, and unchanged Y3/Y4 results;
- the fully-on-chain status: a clean site with no gateway evidence source is
  UNKNOWN (and a self-reported zero is ignored); missing and incomplete
  telemetry are UNKNOWN; a confirmed blocked request, an external hyperlink,
  CSS resource, API call or WebSocket is NO; configured-node reads, wallet
  reads and inert URL examples are allowed but still UNKNOWN without gateway
  evidence; dynamic endpoints stay UNKNOWN. Evidence validation (missing,
  counted, malformed, undated, invalidly dated, reversed and partial
  evidence) uses a test-only source name passed directly to the pure
  function, which reaches YES only there; untrusted claims of blocked or zero
  requests are ignored by both the pure function and `buildSiteReport()`,
  which accepts no source list.

### Known limitations

- Real sites stay GREY until Phase 5 records per-site inventory outcomes.
- Unsupported file types make a site GREY by design. Some live sites with
  `.txt`, `.md` or source-map files will be GREY until those types are
  reviewed.
- The fully-on-chain status cannot be YES for any site until an
  authoritative, stored TapeOut gateway blocked-request record exists.
- The static assessment is UNKNOWN whenever an external URL's role cannot be
  established statically, including a configured node URL that only reaches
  a provider through a variable.
- An unconfigured RPC endpoint makes the fact NO even if it is a genuine
  public X Layer node; adding it to `xlayerSettings.rpcUrls` would also
  change Y3.

## Next

Open `phase-05-run-on-its-own.md`.

**Declared containers (Phase 9, S1, R-23).**
- **Classification:** files declared as compressed, archive or WebAssembly content are candidates, rated only from the content status Phase 3 saved. They are never `media` (`facts.files.mediaSkipped` counts declared image, audio, video, font and PDF types only).
- **Old records:** an old `SKIPPED_BINARY` record on a declared container is `FILE_NOT_VERIFIED` ("declared as compressed, archive or executable content, and its bytes have not been retrieved, verified and identified").
- **Ruleset:** the ruleset version changes, so the next authorised full scan re-reads and re-rates every site.

**Payload graph (Phase 9, S3, R-13a).**
- **Graph completeness and inspection are separate:**
  - a graph that is not `COMPLETE` (from the Phase 3 result, or any persisted record carrying an issue) adds `PAYLOAD_GRAPH_INCOMPLETE`;
  - a `COMPLETE` graph never clears anything: an application payload it reached (`SKIPPED_COMPRESSED_APP`) keeps `FILE_COMPRESSED_APP` until stage S4 inspects it;
  - **S3 cannot move a site out of GREY.**
- **New incomplete reasons:** `FILE_COMPRESSED_APP`, `PAYLOAD_FAMILY_UNRESOLVED`, `PAYLOAD_UNRESOLVED`, `MANIFEST_HASH_MISMATCH`, `DECOMPRESSION_FAILED`, `DECOMPRESSED_TOO_LARGE`, `DECODER_UNSUPPORTED` and `GRAPH_LIMIT_REACHED`.
- **Graph-dependent facts:** `SKIPPED_COMPRESSED`, `SKIPPED_COMPRESSED_DATA`, `SKIPPED_OBSOLETE_RELEASE`, `SKIPPED_ARCHIVE` and `SKIPPED_EXECUTABLE` are facts only with a valid `File.provenance` record for the file's current path, fingerprint and status. A legacy row without one, or with a stale or malformed one, is `PAYLOAD_GRAPH_NOT_RUN` (incomplete).
- **Malformed records:** a malformed or stale record on any other file is `PAYLOAD_PROVENANCE_INVALID`.
- **Missing graph outcome:** a Phase 3 result without one is `NOT_RUN`, which is incomplete.
- **Report facts version 4:**
  - adds `facts.graph` (status, source, reasons, node counts, `uninspectedApplicationNodes`);
  - adds `facts.files.notInspected.obsolete`;
  - every older stored report is re-rated (`OLD_REPORT_FORMAT`).
- **Ruleset:** the ruleset version changes (now covering `lib/phase3-provenance.js`).
- **Not changed:** precedence (RED > GREY > YELLOW > GREEN), manual overrides and their invalidation.
- **Schema:** `prisma/migrations/20261129150000_phase9_file_provenance` adds the nullable `File.provenance` JSONB column (additive, not applied to any real database).

**Derived content (Phase 9, S4, R-13b).** Phase 4 never decodes. It rates from the persisted results:
- **Current units:** a file's derived units are current only when:
  - its provenance (valid for its current fingerprint and status) lists an inspection under the current ruleset;
  - the `DerivedContent` rows for that file's current fingerprint and ruleset reproduce exactly that unit set (count and digest).
  A changed parent fingerprint, derived hash, logical path, format or ruleset makes them stale.
- **`INSPECTED_DECOMPRESSED`** counts as checked only when every current unit has COMPLETE runs of all nine checks and its evidence was analysed. Otherwise it is `DERIVED_INSPECTION_INCOMPLETE`.
- **Unchanged reasons:** `FILE_COMPRESSED_APP`, graph and every other reason are unchanged, and only an S4-verified inspection removes the compressed-application blocker.
- **Derived signs** are current only for current units and only while they carry the file's on-chain fingerprint. RED > GREY > YELLOW > GREEN still applies: a current RED in decoded content gives RED even with other incompleteness.
- **Evidence:** derived wallet and outside-reference evidence joins the ordinary evidence. Positive evidence counts even when its list was truncated (the total is kept). `usesWallet: NO` and static references `NONE_FOUND` still require a complete inspection.
- **Wallet classification:** the existing classifier is applied unchanged; see the S4 limitations in the design record.
- **Report facts:** `facts.graph.derivedInspection` summarises the files, complete files, current units and evidence totals.

**usesWallet (owner-approved definition, Phase 9 S4 correction).** `lib/phase4-wallet-use.js` (`classifyWalletUse`) splits wallet evidence in two:
- **Application wallet use:** account access, signing, transaction submission, approvals and wallet-approved actions. Only this establishes `usesWallet: YES`.
- **Capability:** importing a wallet SDK or ethers, merely referencing `window.ethereum`, and read-only provider queries (`eth_chainId`, `eth_call`, balances, blocks). It is reported separately (`facts.usesWallet.capability`) and never decides the fact.

Recognised application use:
- RPC requests for account, signing, transaction or wallet-action methods, including those made through the application's own request wrapper in a file that references the provider;
- signing calls;
- transaction, approval, signing and account-discovery member calls whose receiver is bound, in the same verified file, to the provider, a wallet-backed provider or signer, or a Contract built with one (bounded resolution);
- helper calls whose helper body routes the method through the wallet provider.

Not counted:
- calls on `this` or `super` (a bundled SDK's own implementation);
- transaction, approval and signing calls whose receiver is not structurally connected to the wallet in the same file (a variable name alone is never evidence): these are *unresolved*, never YES, and they prevent NO (the fact is UNKNOWN);
- unresolvable helpers on `this`;
- comments and bare strings.

The rule for the fact:
- `NO` only after a complete inspection with no application wallet use;
- `UNKNOWN` when inspection is incomplete;
- positive evidence gives `YES` even when inspection is incomplete.

The nine checks are unchanged: R2 still uses the full `walletUse` evidence, and Y2 still flags capability-level raw `eth_sign`. Derived content contributes through `DerivedContent.walletEvidence` (application items, plus `capability`).
