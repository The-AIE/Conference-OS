# ConferenceOS execution milestones (M0–M3)

Canonical **execution** plan for the current fleet push. Product-era planet
milestones (Mercury → Uranus) remain for historical release notes; **new open
work goes on M0–M3 only.**

Live boards (always prefer GitHub over this file for counts):

| Milestone | Board |
|-----------|--------|
| **M0 — Launch foundation** | https://github.com/mrhinkle/conference-os/milestone/6 |
| **M1 — Luma path** | https://github.com/mrhinkle/conference-os/milestone/7 |
| **M2 — Core OS** | https://github.com/mrhinkle/conference-os/milestone/8 |
| **M3 — Later / nice-to-have** | https://github.com/mrhinkle/conference-os/milestone/9 |

Re-derive full status anytime:

```bash
node scripts/generate-status.mjs
```

---

## Success criteria

| Milestone | Exit when… | Target window |
|-----------|------------|---------------|
| **M0** | CI trustworthy enough to merge hard; risk/hardening paths in place; live keys/DNS/PITR can be applied without panic | ~days 1–4 |
| **M1** | Luma catalog/coupon push + webhook reconcile trusted for a real ticket path | ~days 4–10 |
| **M2** | Organizer/attendee OS is enough to run an All Things AI–class event **without** CE, ads, matchmaking, or 10k polish | ~days 8–16 |
| **M3** | Explicit parking lot — **not** fleet success criteria | unscheduled |

**“Finish the backlog” for this push** = close or consciously defer everything in **M0 + M1 + M2**. M3 is out of scope until re-prioritized.

---

## M0 — Launch foundation

**Theme:** ship without looking broken; ready for live credentials.

Includes:

- CI reds and cost (e2e crawl timeout, Lighthouse budget, Actions minutes, Prisma advisory lock)
- Encryption assert + PII backfill + install hardening
- Launch blockers: live Clerk, live Stripe, domain/DNS, Neon PITR, legacy Neon restrict, email deliverability, decommission puce
- Checkout compliance (clickwrap / consent / FTC pricing / tax) — money path readiness, not Luma-specific
- Launch-facing polish (header overlap, remaining ATA de-brand strings)
- Tier C process proposal (velocity only)

**Owner ops (Mark):** Clerk keys, Stripe keys, DNS, PITR drill, Neon credential rotation — agents prepare code/docs; humans flip switches.

---

## M1 — Luma path

**Theme:** registration money integrity via Luma.

| Issue | Role |
|------:|------|
| #512 | EPIC — Luma checkout integration |
| #513 | Webhook ingest + reconciliation (Tier C) |
| #514 | Catalog + coupon push (Tier C) |
| #22 | Luma + Meetup publish/RSVP (Luma half is in-scope here) |

**Rules for agents:**

- Treat as **Tier C** (money / webhooks / reconciliation) — cross-vendor review, no unattended auto-merge.
- Prefer serializing schema and shared integration catalog edits.
- Do not starve M0 for speculative Luma polish.

---

## M2 — Core OS

**Theme:** run the event day-to-day.

Representative buckets (see the GitHub milestone for the full open list):

- **AuthZ:** role-based views + default-deny ACL (#69, #233)
- **Program / CFP:** track chairs, reviewer invites, featured-talk widgets
- **Attendee product:** segments, directory/messaging, setup wizard, PWA, success checklists
- **Comms / growth:** Beehiiv webinars, field mapping, signup flows, community opt-in, cart abandonment
- **Ops:** reports EPIC, automation workflows, Monday widget, beta bug reporter
- **Platform:** Prisma 7, release architecture, siteMode headless, integrations → site admin
- **UX polish:** root events home, sidebar sections, FAQ, visual templates, hero, footer link

Personal **agenda UI** is largely shipped (#421 closed). Multi-channel **reminder polish** is M3 (#67).

---

## M3 — Later / nice-to-have

Parked by product decision (2026-07-26). Labeled `later` where applicable.

**`later` is out of the agent dispatch pool** — not “someday if idle.” Preflight
blocks it unless Mark passes `--allow-later`. Prefer closing as `wontfix` when
the answer is no. Full decision taxonomy (build / park / decline /
needs-decision), `blocks-launch` membership rules, Dependabot policy, and the
monthly triage pass: **`docs/runbooks/backlog-triage.md`** (#777).

| Area | Issues (open) |
|------|----------------|
| CE + Credly + pro credits | #518, #521–524, #142 |
| Matchmaking | #6 |
| Ads / promotions | #85 |
| 10k scale polish | #70 |
| Multi-channel session reminders polish | #67 |
| Hotel / travel | #9 |
| Feature walkthrough videos | #76 |
| IP / trademarks / entity (long pole) | #108 |
| AI recap stretch | #165, #168 |
| Demo avatars | #626 |

Mini-pool or opportunistic agents may nibble here only when M0–M2 are unblocked and Mark has not reclaimed the lane. **Closing M3 is not required for launch.**

---

## Meta (no milestone)

| Issue | Why unassigned |
|------:|----------------|
| #673 | Auto-generated status mirror — not product work |

---

## Relationship to planet milestones

| Planet | Status |
|--------|--------|
| **Mercury** | Closed era (0 open) |
| **Venus / Earth / Mars / Uranus** | Historical labels; descriptions point here. **Do not assign new open issues to planets.** |

Versioning notes in `docs/RELEASING.md` may still mention planets for past tags; execution planning uses **M0–M3**.

---

## Agent rules

1. **Claim scope** in `docs/active-work.md` before mutating; one worktree per session (`docs/concurrent-agents.md`).
2. Prefer issues in **M0**, then **M1**, then **M2** (live boards may read **1.0 / 1.1** — same intent: active Build only). Skip M3 / `later` unless explicitly asked.
3. **Schema** stays single-claimant and additive-only.
4. **Tier C** (Stripe, Clerk live cutover, Luma webhooks, encryption, consent) needs review — not a firehose merge.
5. Re-check the milestone board before fan-out; this doc can lag GitHub by a day.
6. **Decision triage** (`docs/runbooks/backlog-triage.md`): do not treat the open-issue list as a todo of equal weight. Park (`later`) and decline (`wontfix`) are valid exits. Review `blocks-launch` when the launch milestone moves — money path only, not process.

---

## Fleet efficiency contract

Milestones choose *what* to work on. This contract keeps **velocity up, quality
held, and tokens down**. Full doctrine:
`docs/runbooks/agent-efficiency.md`.

### Before any model call

```bash
# 1) Live board (default hides M3)
node scripts/generate-status.mjs
node scripts/generate-status.mjs --milestone M0

# 2) Deterministic gate — exit 1 means do not dispatch
node scripts/agent-preflight.mjs --issue <n>

# 3) Bounded worker brief (one issue → one PR contract)
node scripts/agent-dispatch-packet.mjs --issue <n>
```

Paste the dispatch packet into the worker. Do **not** paste the full backlog,
green CI logs, or a re-summary of `AGENTS.md`.

### Parallelism and review depth

| Phase | Mutating lanes | Model | Review |
|-------|----------------:|-------|--------|
| **M0** | up to 3 | mid; cheap for pure CI/docs | light on CI; full on auth/encryption |
| **M1** | 1–2 | strong (Tier C) | mandatory cross-vendor / owner |
| **M2** | 2–3 | mid default | full on ACL/money; spot-check rest |
| **M3** | 0 | — | — |

### Session shape

- **Worker:** one issue → one worktree → one PR → exit with the PASS/FAIL contract.
- **Coordinator:** dispatch + merge queue only; checkpoint before half context; never accumulate a multi-issue merge train in one session.
- **Push** is a review checkpoint, not an autosave (see agent-efficiency runbook).

### Preflight flags (escape hatches)

| Flag | When |
|------|------|
| `--allow-later` | Mark re-prioritized an M3 issue |
| `--allow-claimed` | Taking over a dead claim (confirm first) |
| `--allow-existing-pr` | Continuing work on an already-open PR |
| `--force` on dispatch-packet | Inspect packet despite blockers |

---

## Change log

| Date | Change |
|------|--------|
| 2026-07-26 | Created M0–M3; reassigned all open product issues; parked CE/Credly, matchmaking, ads, 10k, multi-channel reminders, hotel, walkthroughs, IP legal, AI recap stretch, demo avatars into M3. |
| 2026-07-26 | Agent efficiency harness: `agent-preflight`, `agent-dispatch-packet`, milestone-filtered `generate-status`, fleet efficiency contract. |
| 2026-07-27 | #777: decision triage runbook; `later` defined as out of dispatch pool; link live 1.0/1.1 boards. |
