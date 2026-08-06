# ConferenceOS execution milestones

Canonical **execution** plan. Scope and rationale live in
[`docs/MVP-1.0.md`](./MVP-1.0.md) — this file is the operational layer: which board to
pull from, and the rules for working it.

> **2026-07-30 (Mark):** milestones reorganized again. The **1.0 / 1.1 / Enhancements** milestone
> objects used 2026-07-27–30 are now closed — every issue that was open under them has moved to
> one of the three planet milestones below, which are the live scheme going forward: **Mercury
> (1.0)** = everything active now, **Venus (2.0)** = reserved for the next release (empty, scope
> TBD), **Earth (3.0)** = the `later`-labeled parking lot. This reuses the original Mercury→Uranus
> milestone *objects* from 2026-07-26 — those objects' original closed-issue history (M0–M3 era)
> stays attached and historical; only their titles and open-issue membership changed today.
> **New open work goes on Mercury, Venus, or Earth only — the sections below titled "1.0",
> "1.1", and "Enhancements" describe now-closed milestones and are historical context, not
> current instructions.**
>
> Known gap: `scripts/generate-status.mjs` and `scripts/agent-preflight.mjs` still filter by the
> older `M0`/`M1`/`M2`/`M3` milestone keys and hardcoded milestone IDs — they were already stale
> before this reorg and are not fixed here. Don't trust their milestone-filtered output until
> updated; use `gh issue list --milestone "Mercury (1.0)"` etc. directly in the meantime.

Live boards (always prefer GitHub over this file for counts):

| Milestone | Open | Meaning | Board |
|-----------|-----:|---------|--------|
| **Mercury (1.0)** | 46 | The current active push — everything not explicitly deferred | https://github.com/mrhinkle/conference-os/milestone/1 |
| **Venus (2.0)** | 0 | Reserved for the next release; scope not yet defined | https://github.com/mrhinkle/conference-os/milestone/2 |
| **Earth (3.0)** | 10 | The `later`-labeled parking lot — deliberately deferred EPICs | https://github.com/mrhinkle/conference-os/milestone/3 |

Re-derive full status anytime — **note the milestone-filtering options on this script are stale
(M0–M3 only, see the known-gap callout above); its non-milestone output may still be useful, but
don't trust `--milestone` on it until fixed:**

```bash
node scripts/generate-status.mjs
```

---

## Success criteria (historical — see live scheme above for current)

| Milestone | Exit when… | Target |
|-----------|------------|--------|
| **1.0** (closed) | ConferenceOS runs All Things AI day to day — organizers, staff, speakers, media, sponsors — plus the year-round webinar funnel. Tickets are sold elsewhere behind a link. | ~2 weeks |
| **1.1** (closed) | Paid ticketing works end to end through Ticket Tailor: registrants import, answers map, check-in agrees. | before sales open, ~Oct 2026 |
| **Enhancements** (closed) | Explicit parking lot — **not** a success criterion | unscheduled |

**"Done" for the current push** = close or consciously defer everything in **Mercury (1.0)**
(the theme and workstreams below still describe that scope, just under the old milestone name).

---

## 1.0 — All Things AI (closed; scope lives on in Mercury (1.0) now)

**Theme:** run the event and the webinars. Do not sell tickets.

Workstreams (full detail and estimates in `docs/MVP-1.0.md`):

- **Ticket link** — #784: one `externalTicketUrl` setting, CTAs point out, native checkout dark
- **Webinars** — #786, #787, #788: link out, import the registrant CSV back
- **Activity database** — #789, #790: one write path, one filterable organizer feed
- **Bugs** — #745, #734, #691
- **Launch ops** — #644, #99, #97, #229, #101, #95, #638, #103
- **Help & docs** — #723, #724
- **Media** — #791, #792, #793: application, comped registration, tokenized press kit
- **Releases** — #795: recording/photo release at CFP submit, volunteer signup, event terms

**~22 agent-days**, roughly 20.5 agent plus ~1.5 owner. Three lanes: (1) webinars + ticket link,
(2) activity database, (3) media. Tier C serialization on #95 only.

**Owner ops (Mark):** Clerk live keys, DNS, Neon credential rotation. Agents prepare code and
docs; humans flip switches.

---

## 1.1 — Ticketing (closed; scope now lives in Mercury (1.0), Oct 2026 target unchanged)

**Theme:** paid registration integrity through Ticket Tailor.

| Issue | Role |
|------:|------|
| #781 | API client + box office key configuration |
| #782 | Scheduled issued-ticket importer → `Registration` |
| #783 | Check-in sync |
| #785 | Attendee questions (dietary, accessibility, waiver, SMS) |

Spec: [`docs/integrations/ticket-tailor.md`](./integrations/ticket-tailor.md).
#784 (1.0) ships the external link this eventually enriches.

**Rules for agents (still apply to this scope now that it's under Mercury (1.0)):**

- **Verify the load-bearing assumption first.** Whether `/v1/issued_tickets` returns custom
  question answers is unconfirmed. Sandbox test before writing the importer; escalate if the
  answers are nowhere in the API.
- Poll, do not build webhooks. The poll is its own reconciler — that is what keeps this out of
  Tier C. Webhooks are a later upgrade reusing the same importer.
- SMS consent is TCPA-constrained. Never weaken the disclosure to save a step.
- Do not starve the rest of Mercury for speculative ticketing polish.

---

## Enhancements (closed; contents split into Mercury or Earth by `later` label)

Was the parking lot 2026-07-26–30. Its issues are now split: anything labeled `later` moved to
**Earth (3.0)**; everything else moved to **Mercury (1.0)** — see the live-scheme reorg note at
the top of this doc. This section's original description (former M2/M3 contents, the native money
path #92/#20/#296, the superseded Luma epic #512–#514, integrations, attendee product, program
depth, reports, platform work, agent-harness process, Media Room #771) is kept for historical
search context only — check each issue's current milestone/labels directly rather than assuming
from this list.

---

## Meta (no milestone)

| Issue | Why unassigned |
|------:|----------------|
| #673 | Auto-generated status mirror — not product work |

---

## Agent rules

1. **Claim scope** in an open PR body before mutating; one worktree per session
   (`docs/concurrent-agents.md`).
2. Work **Mercury (1.0)** issues. **Earth (3.0)** (the `later`-labeled parking lot) is skip-by-default
   unless Mark explicitly re-prioritizes an item. **Venus (2.0)** is empty — nothing to pull yet.
3. **Schema** stays single-claimant and additive-only.
4. **Tier C** (encryption, consent, auth) needs review — not a firehose merge.
5. Re-check the milestone board before fan-out; this doc can lag GitHub by a day.

---

## Fleet efficiency contract

Milestones choose *what* to work on. This contract keeps **velocity up, quality held, and tokens
down**. Full doctrine: `docs/runbooks/agent-efficiency.md`.

### Before any model call

**Caveat (2026-07-30, unresolved):** both scripts below still key off the old `M0`–`M3`
milestone scheme (see the known-gap callout at the top of this doc) and have not been updated
for Mercury/Venus/Earth. Their milestone-derived output/gating may be wrong for any issue
milestoned after today's reorg — verify against `gh issue view <n> --json milestone,labels`
before trusting a PASS or a FAIL from step 2 on milestone grounds specifically.

```bash
# 1) Live board
node scripts/generate-status.mjs

# 2) Deterministic gate — exit 1 means do not dispatch
node scripts/agent-preflight.mjs --issue <n>

# 3) Bounded worker brief (one issue → one PR contract)
node scripts/agent-dispatch-packet.mjs --issue <n>
```

Paste the dispatch packet into the worker. Do **not** paste the full backlog, green CI logs, or a
re-summary of `AGENTS.md`.

### Parallelism and review depth

| Phase | Mutating lanes | Model | Review |
|-------|----------------:|-------|--------|
| **Mercury (1.0)** | up to 3 | mid default | full on consent/encryption; spot-check rest |
| **Venus (2.0)** | up to 2, non-overlapping lanes only (active since 2026-08-06 — see change log) | mid default | full on schema/Tier C; spot-check rest |
| **Earth (3.0)** | 0 (skip-by-default parking lot) | — | — |

### Session shape

- **Worker:** one issue → one worktree → one PR → exit with the PASS/FAIL contract.
- **Coordinator:** dispatch + merge queue only; checkpoint before half context; never accumulate a
  multi-issue merge train in one session.
- **Push** is a review checkpoint, not an autosave (see agent-efficiency runbook).

### Preflight flags (escape hatches)

| Flag | When |
|------|------|
| `--allow-later` | Mark re-prioritized an Earth (3.0)-milestoned/`later`-labeled issue |
| `--allow-claimed` | Taking over a dead claim (confirm first) |
| `--allow-existing-pr` | Continuing work on an already-open PR |
| `--force` on dispatch-packet | Inspect packet despite blockers |

---

## Change log

| Date | Change |
|------|--------|
| 2026-07-30 | Reorganized again per Mark: **1.0 → Mercury (1.0)**, new **Venus (2.0)** reserved empty for the next release, all `later`-labeled open issues (10) → **Earth (3.0)**. Everything else open (46 issues, excluding meta #673) → Mercury. 1.0/1.1/Enhancements/Mars/Uranus milestones closed (all now 0 open). |
| 2026-08-06 | **Venus is no longer empty in practice.** Production Hub (#969–#972 closed; #973 Playbook in flight), Beehiiv onboarding (#79), demo shop-window (#918), CRM epic (#875, schema-gated), and related Venus-milestone issues are active next-release work. Prefer Mercury for launch path, but agents may take **non-overlapping Venus lanes** while Mercury PRs sit in CI/review. Track live claims in `docs/fleet-board.md` + open PR bodies — not this table's open counts (always re-query GitHub). |
| 2026-07-27 | Ticket Tailor chosen as the ticketing platform after a ten-platform evaluation; #781–#785 rescoped, Luma epic (#512–#514) superseded to Enhancements. Spec at `docs/integrations/ticket-tailor.md`. |
| 2026-07-27 | Replaced M0–M3 with **1.0 / 1.1 / Enhancements**; M0–M3 closed. Ticket sales deferred to ~Oct 2026, which moved the entire money path out of the near term. Scope doc: `docs/MVP-1.0.md`. |
| 2026-07-26 | Created M0–M3; parked CE/Credly, matchmaking, ads, 10k, reminders, hotel, walkthroughs, IP legal, AI recap, demo avatars into M3. |
| 2026-07-26 | Agent efficiency harness: `agent-preflight`, `agent-dispatch-packet`, milestone-filtered `generate-status`, fleet efficiency contract. |
