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

Held back from this removal, tracked in #2430: `docs/runbooks/ata-upgrade.md` (read by
`scripts/ata-preview-rule.mjs`), `docs/events/ata-2027/organizer-plan.html` (read by the ATA plan import),
and the two files over 1 MB (`docs/ata/brief/dist/*.pdf`, `docs/events/ata-2027/sponsorship-prospectus.html`).
