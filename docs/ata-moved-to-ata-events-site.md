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

Held back from this removal, tracked in #2430, are only `docs/runbooks/ata-upgrade.md` (read by
`scripts/ata-preview-rule.mjs`) and `docs/events/ata-2027/organizer-plan.html` (read by the ATA plan import).

The brief PDF `docs/ata/brief/dist/All-Things-AI-Raleigh-Economic-Development-Brief.pdf` and
`docs/events/ata-2027/sponsorship-prospectus.html` were removed afterwards. ata-events-site `main` carries
the identical blobs (48053c87e129a80a81de0298d038bc24c7aacede and
c7a895c6aad2e210d2ad46c25d254c107e254cb8).
