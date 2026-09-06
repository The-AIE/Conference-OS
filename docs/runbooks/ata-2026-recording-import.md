# ATA 2026 recording import

This import is nonproduction-only and fail-closed. It compares the immutable
57-row manifest at `prisma/import-data/ata-2026-recordings.json` with the
`all-things-ai-2026` event by event ID and stable session slug. It never creates
sessions, changes titles/types/tracks, or overwrites a nonblank recording URL.

## Current source report

- Source: private `allthingsai-org` commit
  `83c7701b501321ef80ba9025de68cc9b56d2eb1a`, file
  `client/src/lib/sessions-data.ts`, blob
  `404ce215481988608d4a0a00d6a025024f98359e`.
- ConferenceOS verification: commit
  `6782137bce20ec39322390f9136d606c4fc6a0bb`, file
  `prisma/seed-data/sessions-2026.json`, blob
  `dd6cf7b20fe527cd22c34e6e4ca814eab5b13b75`.
- Selection: 64 source rows, 58 nonblank recording URLs, and 57 after excluding
  the one workshop row (`building-agents-with-granite`).
- Unsupported URLs: none. All 57 source URLs are canonical HTTPS YouTube embed
  URLs and normalize to a canonical embed/watch pair.
- Blocking conflict: YouTube ID `tweg3xwfMtE` belongs to both
  `owning-inference-layer-deep-thoughts` and
  `owning-inference-layer-session`. The manifest retains both source rows and
  the importer prohibits every write mode until the conflict is resolved. It
  does not choose a row, deduplicate, or import either duplicate implicitly.

## Read-only comparison

Supply the target explicitly. The default mode is dry-run and emits a JSON
receipt containing planned recording URL creates, normalized exact no-ops,
missing targets, drift, source provenance, and the blocking conflict. It does
not include the target URL, host, database name, credentials, or target row IDs.

```sh
ATA_2026_RECORDING_TARGET_URL='<nonproduction URL>' \
  node scripts/import-ata-2026-recordings.mjs
```

The target guard permits only a locally isolated database or a documented
ConferenceOS nonproduction endpoint. Unknown and protected endpoints fail
closed. `VERCEL_ENV=production` always fails, including with a loopback URL.

## Write and rollback gates

`--apply` and `--rehearse-rollback` require the current canonical manifest
SHA-256 through `--manifest-sha256`. They re-read the target in one transaction,
refuse missing/drifted rows, update only rows whose recording URL still equals
the compared blank value, and remain atomic on a stale row or later failure.
Rehearsal deliberately throws inside the transaction and then re-reads the
target to prove the recording URLs rolled back.

The checked-in manifest currently has a duplicate-ID conflict, so both modes
refuse before opening a transaction. Unit coverage exercises the write and
rollback path only with a conflict-free synthetic manifest. Neither that proof
nor a future successful nonproduction rehearsal authorizes a Production read,
write, seed, upload, publication, or activation. Those require Mark to approve
the exact target and manifest head separately.
