# Phase 6. Website: home and report pages

## Goal

Build the pages people see: a home page to search and browse, and a report page for each site.

## Start when

- Phase 5 is done, so the database already holds real results.

## What to build

1. **Home page.**
   - A search box for a site address.
   - The list of all sites with their colour, name and chain.
   - Filters by chain and by colour.
   - Totals for each colour.
2. **Report page**, one per site.
   - The colour and its meaning.
   - The reasons, one sentence each, with the file where each was found.
   - The extra facts: uses a wallet or not, fully on-chain or not, files checked, total size.
   - When the site last changed and when it was last checked.
   - A link to open the site.
   - "Reviewed by hand" and the note, when an override exists.
3. **Search that understands every address form** noted in Phase 0, including the gateway form.
4. **A clear message** when an address is unknown or not yet checked.
5. **A phone layout.** Most visitors will be on phones.

## Done when

- Pasting an address shows its report in under 5 seconds.
- The filters and totals work.
- An unknown address shows a clear message, not an error.
- Both pages read well on a phone.
- The word "safe" appears nowhere.

## Watch out

- GREEN must read "no danger signs found". Never "safe".
- The pages only read from the database. They never start a scan.
- Keep the design plain and clear. The colour and the reason are what matter.

## Addendum: derived content (Phase 9, S5)

The report page also shows what the payload graph (S3) and the derived-content inspection (S4) stored. It never re-rates; it presents persisted results only.

- **Findings** merge ordinary findings with findings in decompressed or embedded content. A derived finding names the original verified file and, under "In decompressed content", the logical path, line and column.
- **Compressed and embedded payloads** shows the graph status and its reasons. It says plainly that a complete graph does not mean the code passed the checks, and that decompressing is not inspecting.
- **Decompressed and embedded content** groups units by original file:
  - The on-chain fingerprint (verified against TapeOut) and the derived SHA-256 ("not an on-chain fingerprint") are separate, labelled rows.
  - A TapePack entry says its integrity comes from the verified outer container.
  - Each unit lists its derivation, its nine check statuses, its findings and a bounded provenance summary.
- A derived detail is shown only when it reproduces exactly what Phase 4 counted (`lib/web/derived.js`):
  - Phase 4 stores an integrity snapshot per original file in `reportFacts.facts.derivedIntegrity` (`lib/derived-integrity.js`, report facts version 5). It holds counts and SHA-256 digests of the counted units, derived check runs, derived findings and, separately, RED findings, plus the file's fingerprint and provenance state (every record is checked, not only the explained ones).
  - The website recomputes the same digests over the complete sets it reads, before any display limit. A file that does not match shows no details; the page warns and gives omitted counts.
  - A RED finding is still shown when its own RED digest matches. Otherwise the page states how many RED findings the rating counted that cannot be shown. The rating never changes.
  - Reports without a snapshot show no derived details and say that a refreshed inspection is needed.
- Every stored file status has its own wording. "Other (STATUS)" is only a fallback for a status added later.
- Display limits: 50 units, 20 findings per unit, 8 parents, 8 root paths, 400-character evidence. Truncation is always stated.
- Everything is rendered as React text: no `dangerouslySetInnerHTML`, and no links built from site content.

## Next

Open `phase-07-public-links-and-badge.md`.
