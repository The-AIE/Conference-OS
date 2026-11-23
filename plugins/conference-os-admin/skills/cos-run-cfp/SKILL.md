---
name: cos-run-cfp
description: >-
  Lifecycle workflow: CFP triage to decisions on a live ConferenceOS event.
  Pulls list_cfp_submissions when available, scores against the editable rubric
  in this skill directory, flags near-duplicates and track coverage gaps, then
  writes decisions via set_cfp_status only after an explicit human confirm on
  the full reviewed batch. Use when the user says "run the CFP", "triage
  submissions", "score the CFP", "decide accepts", or "CFP review batch".
---

# cos-run-cfp — CFP triage to decisions

Workflow skill for the **organizer skills library**. Encodes judgment, sequence,
and a confirmation gate — not thin CRUD.

## Companions (edit without forking this skill)

| File | Purpose |
|------|---------|
| `rubric.md` | Weights, scale, decision thresholds |
| `decline-note-templates.md` | Kind decline copy templates |

Put organization-specific weights and thresholds in those files. Do not invent a
parallel scoring system only in chat.

## Required capability (discover at runtime)

1. Call `tools/list`.
2. **Reads:** need `list_cfp_submissions` (speaker_admin or higher). Optionally
   `list_sessions` / `list_speakers` for prior-year / program context.
   `create_speaker` (speaker_admin) is optional, for step 9.
3. **Writes:** need `set_cfp_status` to apply decisions. If the write tool is
   missing, complete scoring and hand the batch to a human — **never claim
   statuses were written**.

Typical statuses the server accepts include: SUBMITTED, UNDER_REVIEW, ACCEPTED,
DECLINED, WAITLISTED, WITHDRAWN, CONFIRMED, NO_SHOW. Prefer the enum returned by
the tool schema when it differs.

**Side effect:** for ACCEPTED / DECLINED / WAITLISTED, the server may email the
speaker unless `notify=false`. Confirm notify policy with the organizer before
any write.

## Steps

1. **Name the event.** Confirm target event **by name and ID**. Refuse to write
   without an explicit event target.
2. **Discover tools.** Call `tools/list`. State capability from that result.
3. **Load companions.** Read `rubric.md` (and confirm weights with the
   organizer if first run). Read decline templates if declines are expected.
4. **Pull submissions.** Call `list_cfp_submissions` for the event (optionally
   filter status=SUBMITTED or UNDER_REVIEW). If the tool is absent, stop with
   a draft plan and human handoff.
5. **Score.** Score each submission against `rubric.md`. Record criterion
   scores and weighted totals. Flag near-duplicates (same thesis / dataset /
   confusing titles). Build track-coverage vs organizer-stated targets (ask if
   missing).
6. **Propose batch.** Produce a decision table: submissionId, title, track,
   scores, proposed status, reason, duplicate_group, notify recommendation.
   Mark edge cases from the rubric "discuss" band.
7. **Dry-run gate (hard stop).** Present the full batch. **No
   `set_cfp_status` call until the human explicitly confirms the reviewed
   batch** (accepts, waitlists, declines, and notify=true/false). Partial
   confirms are allowed only when the human names the subset.
8. **Write.** For each confirmed row, call `set_cfp_status` with
   submissionId, status, and notify as agreed. Process one at a time; report
   each result. On failure, stop and report; do not silently continue as if
   all succeeded.
9. **Put accepted speakers on sessions (optional).** Only when the organizer
   names the session for each accepted submission, and only if `tools/list`
   offers `create_speaker`. Call it with `sessionId`, `cfpSubmissionId`, and
   `dryRun: true` first; show the `wouldCreate` rows (and any
   `wouldCreatePrimary` row) and wait for an explicit confirm before the real
   call. `created: false` means the person is already on that session. Remove
   a mistaken row with `unlink_speaker_from_session`; it refuses rows linked
   to an account and the session's primary speaker, which the organizer
   changes in the session editor.
10. **Summarize.** Counts by status, emails expected, sessions updated,
   remaining open items.

## Judgment calls

- **No silent finalization.** Never mark the batch final or send mail without
  explicit human confirmation of the reviewed set.
- **Do not silently reweight** for brand, diversity, or sponsorship. Report
  mix; change scores only if the organizer edits `rubric.md` or records an
  override with a written reason.
- **Near-duplicates.** Propose options; human chooses.
- **Missing write tool.** Deliver the scored decision table as the handoff
  artifact. Do not claim ConferenceOS was updated.

## Guardrails

- Never paste API keys into chat. Point at `/organizer/admin/mcp-access` and
  event-scoped key minting (`mcp` scope; speaker_admin or higher for CFP).
- Minimize PII in notes; keep reviewer COI flags internal to the review team.
- This skill does not send free-form email beyond what `set_cfp_status` does.
