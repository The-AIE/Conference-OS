# ConferenceOS execution milestones

Canonical **execution** plan. Scope and rationale live in
[`docs/MVP-1.0.md`](./MVP-1.0.md) — this file is the operational layer: which board to
pull from, and the rules for working it.

> **M0–M3 are closed (2026-07-27).** They were superseded by the 1.0 scope decision.
> Product-era planet milestones (Mercury → Uranus) remain for historical release notes.
> **New open work goes on 1.0, 1.1, or Enhancements only.**

Live boards (always prefer GitHub over this file for counts):

| Milestone | Open | Board |
|-----------|-----:|--------|
| **1.0 — All Things AI** | 23 | https://github.com/mrhinkle/conference-os/milestone/10 |
| **1.1 — Ticketing (Oct 2026)** | 5 | https://github.com/mrhinkle/conference-os/milestone/12 |
| **Enhancements** | 82 | https://github.com/mrhinkle/conference-os/milestone/11 |

Re-derive full status anytime:

```bash
node scripts/generate-status.mjs
```

---

## Success criteria

| Milestone | Exit when… | Target |
|-----------|------------|--------|
| **1.0** | ConferenceOS runs All Things AI day to day — organizers, staff, speakers, media, sponsors — plus the year-round webinar funnel. Tickets are sold elsewhere behind a link. | ~2 weeks |
| **1.1** | Paid ticketing works end to end through Ticket Tailor: registrants import, answers map, check-in agrees. | before sales open, ~Oct 2026 |
| **Enhancements** | Explicit parking lot — **not** a success criterion | unscheduled |

**"Done" for the current push** = close or consciously defer everything in **1.0**.
1.1 is scheduled, not urgent. Enhancements is out of scope until re-prioritized.

---

## 1.0 — All Things AI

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

## 1.1 — Ticketing (Oct 2026)

**Theme:** paid registration integrity through Ticket Tailor.

| Issue | Role |
|------:|------|
| #781 | API client + box office key configuration |
| #782 | Scheduled issued-ticket importer → `Registration` |
| #783 | Check-in sync |
| #785 | Attendee questions (dietary, accessibility, waiver, SMS) |

Spec: [`docs/integrations/ticket-tailor.md`](./integrations/ticket-tailor.md).
#784 (1.0) ships the external link this eventually enriches.

**Rules for agents:**

- **Verify the load-bearing assumption first.** Whether `/v1/issued_tickets` returns custom
  question answers is unconfirmed. Sandbox test before writing the importer; escalate if the
  answers are nowhere in the API.
- Poll, do not build webhooks. The poll is its own reconciler — that is what keeps this out of
  Tier C. Webhooks are a later upgrade reusing the same importer.
- SMS consent is TCPA-constrained. Never weaken the disclosure to save a step.
- Do not starve 1.0 for speculative ticketing polish.

---

## Enhancements

Parked by product decision (2026-07-26/27). Includes the former M2 and M3 contents plus
everything the 1.0 cut removed: the native money path (#92, #20, #296), the superseded Luma epic
(#512–#514), integrations we do not need, attendee product (PWA, directory, segments), program
depth, reports, platform work, agent-harness process, and the full Media Room (#771).

Mini-pool or opportunistic agents may nibble here only when 1.0 is unblocked and Mark has not
reclaimed the lane. **Closing Enhancements is not required for launch.**

Cheap UX wins any idle lane should just take: #727 (Money → Finance), #729 (nav move),
#733 (button contrast).

---

## Meta (no milestone)

| Issue | Why unassigned |
|------:|----------------|
| #673 | Auto-generated status mirror — not product work |

---

## Agent rules

1. **Claim scope** in `docs/active-work.md` before mutating; one worktree per session
   (`docs/concurrent-agents.md`).
2. Prefer issues in **1.0**, then **1.1**. Skip Enhancements unless explicitly asked.
3. **Schema** stays single-claimant and additive-only.
4. **Tier C** (encryption, consent, auth) needs review — not a firehose merge.
5. Re-check the milestone board before fan-out; this doc can lag GitHub by a day.

---

## Fleet efficiency contract

Milestones choose *what* to work on. This contract keeps **velocity up, quality held, and tokens
down**. Full doctrine: `docs/runbooks/agent-efficiency.md`.

### Before any model call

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
| **1.0** | up to 3 | mid default | full on consent/encryption; spot-check rest |
| **1.1** | 1–2 | strong | full on the importer and consent mapping |
| **Enhancements** | 0 | — | — |

### Session shape

- **Worker:** one issue → one worktree → one PR → exit with the PASS/FAIL contract.
- **Coordinator:** dispatch + merge queue only; checkpoint before half context; never accumulate a
  multi-issue merge train in one session.
- **Push** is a review checkpoint, not an autosave (see agent-efficiency runbook).

### Preflight flags (escape hatches)

| Flag | When |
|------|------|
| `--allow-later` | Mark re-prioritized an Enhancements issue |
| `--allow-claimed` | Taking over a dead claim (confirm first) |
| `--allow-existing-pr` | Continuing work on an already-open PR |
| `--force` on dispatch-packet | Inspect packet despite blockers |

---

## Change log

| Date | Change |
|------|--------|
| 2026-07-27 | Ticket Tailor chosen as the ticketing platform after a ten-platform evaluation; #781–#785 rescoped, Luma epic (#512–#514) superseded to Enhancements. Spec at `docs/integrations/ticket-tailor.md`. |
| 2026-07-27 | Replaced M0–M3 with **1.0 / 1.1 / Enhancements**; M0–M3 closed. Ticket sales deferred to ~Oct 2026, which moved the entire money path out of the near term. Scope doc: `docs/MVP-1.0.md`. |
| 2026-07-26 | Created M0–M3; parked CE/Credly, matchmaking, ads, 10k, reminders, hotel, walkthroughs, IP legal, AI recap, demo avatars into M3. |
| 2026-07-26 | Agent efficiency harness: `agent-preflight`, `agent-dispatch-packet`, milestone-filtered `generate-status`, fleet efficiency contract. |
