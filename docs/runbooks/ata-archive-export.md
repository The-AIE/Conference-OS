# Archiving a real conference before replacing it with demo data

The All Things AI events in production are real conference history — real
sessions, real speakers, real sponsors, real attendees. Mark's decision on
2026-07-26 is to replace the 2025/2026 records with synthetic demo data so the
install presents as a ConferenceOS demo rather than as All Things AI.

**Archive first.** Once those rows are gone there is no recovery path that does
not re-run `scripts/import-ata-2025.mjs` / `import-ata-2026-sessions.mjs` against
source material that may no longer exist in the same form.

This runbook covers the export. The replacement is a separate, gated step and
must not run until the export is verified.

## Order of operations

1. Export from production (read-only).
2. Verify the archive against the counts you expect.
3. Commit the archive to the **private** ATA repo.
4. Only then run the replacement.

Skipping or reordering step 2 is how the irreplaceable half gets deleted while
the archive looks fine.

## 1. Export

The script never writes. It is safe to point at production; that is its purpose.

```bash
DATABASE_URL="<production url>" node scripts/export-ata-archive.mjs --all-ata --out ata-archive
```

`--all-ata` covers `all-things-open-ai-2025`, `all-things-ai-2026` and
`all-things-ai-2027`. Name slugs explicitly to do a subset.

It prints the host it read from, so you can confirm you hit the intended database
before trusting the output.

**Exit code 1 means at least one requested slug was not found.** The archive on
disk is then incomplete. Do not proceed.

### Getting the production URL without leaking it

Do **not** `source .env` — bash echoes the assignments, which is exactly how the
production credential ended up in a session transcript on 2026-07-26 and had to
be rotated. Read the single variable, or pull it from Vercel:

```bash
DATABASE_URL="$(grep -m1 '^DATABASE_URL=' .env | cut -d= -f2- | tr -d '"')" \
  node scripts/export-ata-archive.mjs --all-ata
```

## 2. Personal data — the default is exclusion

By default the archive contains the **conference record**: events, venues, rooms,
tracks, sessions and their speakers, ticket types, sponsors and tiers, FAQ,
offsite events, pull quotes, vendors, revenue targets, expenses.

It **excludes** registrations, scholarship applications, CFP submissions,
volunteer signups, attendee messages, CRM notes, support chats, event reviews and
early-access emails. Those carry names, email addresses and phone numbers that
people supplied in order to attend a conference — not to be committed to a git
repository. Every archive records which tables were omitted in `peopleOmitted`,
so a later reader cannot mistake a redacted archive for a complete one.

`--include-people` overrides this. Before using it:

- The destination repo must be **private**, and stay private.
- You are taking on a data-protection obligation for as long as the repo exists.
- Consider whether you actually need attendee rows, or only the aggregate
  numbers, which the counts already give you.

For preserving conference history, the default is almost certainly what you want.

## 3. Verify before you delete anything

`manifest.json` lists per-event counts. Check them against what you expect —
particularly `sessions` and `sponsors`, which are the expensive things to
reconstruct.

```bash
cat ata-archive/manifest.json | python3 -m json.tool
```

Sanity checks worth doing by hand:

- Does each year's session count match the published schedule?
- Are speaker names present inside `sessions[].speakers`?
- Is the file size plausible? A few hundred KB per event-year is normal; a 2 KB
  file means the include tree silently returned nothing.

## 4. Commit to the ATA repo

Target a **private** repository. Suggested layout:

```
ata-archive/
  manifest.json
  all-things-open-ai-2025.json
  all-things-ai-2026.json
  all-things-ai-2027.json
  README.md   <- state the export date, the source host, and whether PII was included
```

Write that README by hand. An archive whose provenance is unrecorded is hard to
trust later, and "was this the redacted export or the full one?" is exactly the
question a future reader will have.

## Repopulating later

The archives are plain JSON shaped like the Prisma models, so a replay script or
an agent can walk them. Two things to know before writing that importer:

- **IDs will collide.** The archive keeps original `cuid`s. Replaying into a
  database that still holds those rows needs either a fresh database or an
  ID-remapping pass.
- **Relations are nested, not flat.** `sessions[].speakers` and
  `sponsors[].sponsor` are embedded, so the importer has to create parents before
  children rather than doing a naive table-by-table insert.

The existing `scripts/import-ata-*.mjs` files remain the reference for how this
data was originally shaped, and are worth reading before writing a replay.

## What this runbook does not cover

The replacement itself. That deletes production rows and is deliberately not
automated here — it needs the export verified, Mark's explicit go-ahead on the
specific slugs, and a check that nothing else references those events first.
