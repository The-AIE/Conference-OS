# ATA documents moved to The-AIE/ata-events-site

The All Things AI (ATA) brief, legal drafts, TODOs and ATA-only runbooks that lived under `docs/ata/**`,
`docs/ata-config-todo.md`, `docs/events/ata-2027/nonprofit-letter.html` and
`docs/runbooks/ata-{2026-recording-import,archive-export}.md` were removed from this repository
(issue #2271, tracking issue #2430). They were not discarded: ATA is served from
[The-AIE/ata-events-site](https://github.com/The-AIE/ata-events-site), which already carries every one of
those files at the same path.

Verified on 2026-10-26 against `The-AIE/ata-events-site` `main` at
`e45a065cdc5420864d511293a24323a96bdb91ed`: all 93 removed files exist there at the same path with the
same git blob id as the copy removed here (93 of 93 identical, 0 missing, 0 different).

Held back from this removal, tracked in #2430, was `docs/runbooks/ata-upgrade.md` (read by
`scripts/ata-preview-rule.mjs`). It is still here.

`docs/events/ata-2027/organizer-plan.html` and its derived catalog `src/lib/ata-2027-playbook.json` were
removed afterwards (#2238): they held ATA's private budget, contractor and prospecting notes and were compiled
into the default Playbook catalog. The shipped plan-of-record Playbook is now the fictional
`docs/examples/sample-organizer-plan.html` (`src/lib/sample-playbook.json`). Both removed files remain in this
private repository's history; copy them to ata-events-site if ATA still imports its plan from HTML.
Databases that already seeded the `playbook-ata-2027` template keep that row: the seed only upserts, so
nothing removes it, and it still appears in the Playbook picker with the old plan's content. Delete it only
where no project uses it (`SELECT count(*) FROM "Project" WHERE "templateId" = 'playbook-ata-2027'` returns
0). `Project.template` is `onDelete: SetNull`, so deleting a row that projects still reference clears their
`templateId`, and re-anchoring those projects then refuses ("not generated from a Playbook template").
Importing from a leftover row still works and keeps the ATA idempotency key, but no longer writes the
superseded history rows, which lived only in the removed catalog.

The brief PDF `docs/ata/brief/dist/All-Things-AI-Raleigh-Economic-Development-Brief.pdf` and
`docs/events/ata-2027/sponsorship-prospectus.html` were removed afterwards. ata-events-site `main` carries
the identical blobs (48053c87e129a80a81de0298d038bc24c7aacede and
c7a895c6aad2e210d2ad46c25d254c107e254cb8).
