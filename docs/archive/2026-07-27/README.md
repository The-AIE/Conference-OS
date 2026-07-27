# Archived 2026-07-27

These documents are **historical**. They were accurate when written and are kept
for provenance. **Do not cite them for a current fact, and do not link to them
from a live doc.** See [`../../README.md`](../../README.md) for what is current.

Archived as part of issue #776 (documentation reconciliation).

| File | Last accurate | Why archived |
|---|---|---|
| `architecture-notes.md` | 2026-07-17 | Phase-0 recon snapshot. Says "No `prisma/migrations/` dir" (there are 67) and flags a CRITICAL demo auth bypass that was since fixed — `src/lib/auth.ts` now fails closed to `/setup-required` rather than granting a synthetic admin. |
| `NEXT.md` | 2026-07-17 | Superseded by `docs/BACKLOG.md` and GitHub issues. |
| `2026-07-bigger-stuff.md` | 2026-07-17 | Session-scoped planning notes from before most of the code existed. |
| `agent-wave-1.md` | 2026-07-18 | First agent-fanout wave; the harness it describes has been replaced twice. |
| `handoff-2026-07-23-grok-fanout.md` | 2026-07-23 | Superseded by `docs/handoff-claude-merge-2026-07-26.md`. Retains the record of 22 PRs merged with `--admin` over four red checks — kept deliberately as evidence for the merge-queue hardening in #774. |
