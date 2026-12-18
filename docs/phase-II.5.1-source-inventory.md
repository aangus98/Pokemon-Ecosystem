# Phase II.5.1 — Legacy campaign source inventory

## Goal
Phase II.5 imports and resumes the existing Sinnoh campaign without erasing, fabricating or contradicting its history. II.5.1 is the evidence foundation: locate the six legacy campaign documents, keep immutable copies, and give each source and each relevant passage a stable identifier. Every fact extracted in II.5.2 must be traceable to one of these passages.

## Implementation
- `engine/legacy-sources.ts` manages a private, file-based **legacy archive**:
  - `inventory.json` is the manifest: campaign ID, the number of expected sources (six for this campaign), and one record per archived source.
  - Each original is copied **byte-for-byte** to `sources/<source-id>/original.<ext>` and marked read-only. The operator's own file is never modified. Its SHA-256 digest, size, media type and original filename are recorded.
  - Text formats (`.txt`, `.md`, `.json`, `.csv`, `.tsv`, `.log`, `.html`) are their own text layer. They must be strict UTF-8 without NUL bytes. Lossy text is refused, not repaired.
  - Non-text formats (`.pdf`, `.docx`, `.doc`, `.odt`, `.rtf`, images) are preserved as-is and need a separately archived **transcription** (`transcription.txt`). The transcription records who transcribed it, so derived text is never mistaken for the original.
  - The text layer is split deterministically into **passages**: blank-line-separated paragraphs by default, or one passage per non-blank line for dense transcripts. Each passage has an ID such as `session-01:p0004`, 1-based line numbers, a UTF-8 byte range and its own digest. The bytes are immutable, so the ID always points to the same text.
- Archiving is **append-only**. Re-archiving identical bytes under the same ID is a no-op. Changed bytes, changed metadata, the same bytes under a second ID, or a seventh source when six are expected are refused. A failed archive call removes only the directory it created.
- `verifyLegacyArchive` re-derives every digest and passage boundary. It reports `missing_file`, `digest_mismatch`, `passage_mismatch`, `writable_copy` and `unrecorded_file` findings. Status is `complete` (all expected sources intact), `incomplete` (intact, sources outstanding) or `corrupt`.
- `readLegacyPassage` resolves a passage ID to its exact, digest-checked text for citation and review.
- `legacyFoundationSources` projects archived sources into the II.4.1 editorial register as `campaign_archive` sources. They are pinned by digest but stay `identified`. Campaign prose can support **original** claims but can never become **official** canon.

## Operator workflow

```sh
npm run legacy:inventory -- init ./legacy-archive patrick-sinnoh --expected 6
npm run legacy:inventory -- add ./legacy-archive "path/to/Session Log.md" --id session-log --title "Campaign session log" --kind session_transcript
npm run legacy:inventory -- add ./legacy-archive path/to/ledger.pdf --id ledger --title "Finance ledger" --kind ledger --transcription path/to/ledger.txt --transcribed-by "Campaign operator"
npm run legacy:inventory -- list ./legacy-archive
npm run legacy:inventory -- verify ./legacy-archive
npm run legacy:inventory -- passage ./legacy-archive session-log:p0012
```

Kinds: `session_transcript`, `campaign_summary`, `character_record`, `companion_record`, `ledger`, `notes`. Use `--segmentation line` for chat-style transcripts where each speaker turn is on its own line.

`legacy-archive/` is in `.gitignore` because the repository is public and the archive holds private campaign records. Keep the archive outside the model-facing gateway. Back it up separately. Decide deliberately before committing it anywhere.

## Acceptance
`tests/legacy-sources.test.ts` uses synthetic documents only. It covers deterministic segmentation with CRLF and multibyte text, strict decoding, byte-exact read-only copies, passage resolution, idempotent re-archiving, refusal of identity reuse, changed bytes and duplicate content, transcription provenance for binary originals, tamper/missing/writable/stray-file detection, manifest forgery rejection, and the editorial-register bridge.

**II.5.1 is code-complete but not yet accepted.** The milestone closes when the six real legacy documents are archived and `verify` reports `complete`. The documents are not in this repository; they must be supplied by the campaign owner.

## Next
II.5.2 — historical extraction: structured records of characters, Pokémon, locations, events, appointments, dialogue, balances, inventory, studies and relationships. Each record cites one or more passage IDs from this inventory.
