# ConferenceOS — Product Master

**The one document to open first for any product question.** It does not repeat
the product definition, the scope, or the backlog — it maps them, states which
document owns which truth, and keeps the current-state → roadmap picture in one
place.

**Owner:** Mark Hinkle · **Created:** 2026-08-07
**Update discipline:** this file changes in the same PR as whatever changed the
fact it maps — a new EPIC, a milestone rescope, a standing-decision reversal, a
new PRD section. Dated snapshot lines below are point-in-time and say so; for
live counts, GitHub always beats this file (repo precedence rule: code >
generated > prose). *(Note: `docs/FEATURE-BACKLOG.md` references a phased
"ROADMAP.md" that was never created — this document fills that role.)*

---

## 1. The document family — who owns which truth

| Question | Owning document | Nature |
|---|---|---|
| What is the product, for whom, and why? | [`PRD.md`](./PRD.md) | Canonical, shareable |
| What words do we use publicly? | [`PRODUCT-POSITIONING.md`](./PRODUCT-POSITIONING.md) | Approved language |
| What exactly is 1.0? | [`MVP-1.0.md`](./MVP-1.0.md) | Scope + standing decisions |
| What does it look like? | [`/DESIGN.md`](../DESIGN.md) | Contract-tested tokens (product brand); tenant contracts tracked in [#1152](https://github.com/mrhinkle/conference-os/issues/1152) |
| What are we building right now? | [`MILESTONES.md`](./MILESTONES.md) + [live boards](https://github.com/mrhinkle/conference-os/milestones) | Execution |
| What have we thought about but not committed? | [`BACKLOG.md`](./BACKLOG.md) (F/R/I series + decisions log), [`FEATURE-BACKLOG.md`](./FEATURE-BACKLOG.md) (B series) | Idea layers |
| What did buyers tell us? | `conferenceos-website` repo: `docs/POSITIONING.md`, `docs/BUYER-COMPLAINTS-2026-07-31.md` | Research |
| How do agents work here? | [`/AGENTS.md`](../AGENTS.md) | Contract |
| Which doc wins a conflict? | [`README.md`](./README.md) | Precedence rules |

## 2. Current state — snapshot 2026-08-07

- **Release scheme:** Mercury (1.0) → Venus (2.0) → Earth (3.0 parking lot).
- **Mercury (1.0) is nearly closed: 2 open issues** (the "46 open" figure in
  MILESTONES.md is stale — trust the board). 1.0 = ConferenceOS runs All
  Things AI day to day; tickets behind an external link.
- **Venus (2.0): 15 open**, anchored by five EPICs — Production Hub (#974),
  built-in CRM/support desk (#875), default-deny RBAC (#69/#233), beta
  testing mode (#292), demo shop window (#918). Scope not yet committed as a
  release definition.
- **Earth (3.0): 15 open** — deliberate parking (media room, Luma, checkout
  compliance, track chairs, automation builder).
- **Unslotted: 39 open** — freshest thinking; EventBrite import cluster
  (#1141–#1147), open-source proposal (#1071), tenant design contract (#1152),
  media library, productization plumbing.
- **Design customer:** All Things AI, Mar 23–24 2027, Raleigh Convention
  Center; ticket sales open ~Oct 2026.

## 3. Roadmap map — themes → stage → where tracked

The captured idea universe (~130 items across issues + F/R/B/I series)
clusters into eight themes. Stage vocabulary: **Shipped** · **1.0** (Mercury)
· **2.0 candidate** (Venus, uncommitted) · **Parked** (Earth) · **Idea**
(unslotted/backlog only).

| # | Theme | Stage | Tracked at |
|---|---|---|---|
| 1 | **The money path returns** — native paid ticketing, checkout compliance, group/corporate reg, abandonment recovery | Parked until ~Oct 2026 by standing decision 1 | #92, #20 (blocks go-live), #296; F-31 |
| 2 | **CRM + support** — contact spine, routed support desk, AI inquiry triage | 2.0 candidate | EPIC #875; F-38 |
| 3 | **Day-of operations** — Production Hub, run-of-show, shift management, kiosk + badge printing | 2.0 candidate (hub); ideas beyond | EPIC #974, #973; R-9, F-28 |
| 4 | **Sponsor ROI** — lead capture/scan PWA, booth toolkit, contracts e-sign, virtual booths | Idea (acknowledged gap G3) | F-30, F-39, F-35, F-36, F-29 |
| 5 | **AI-native surfaces** — matchmaking, session summaries, help agent, tenant design contract for agents | Idea; #1152 specified | R-4, R-5, #983, #1152; F-38 AI layer |
| 6 | **Media & content engine** — media room, speaker cards, photo albums, ATA archive migration | Parked (media room) + active EPIC | #771/#792/#793; EPIC #1049; #1110, #1133, #1101 |
| 7 | **Productization** — AGPL-3.0 open-source release (decided, see §4), install/update panel, version pinning, staged promotion, security posture | Decided direction; execution unscheduled | #1071 (release prep), #1096, #1125, #464, #462; PRD §9 risk 3 |
| 8 | **Integrations** — Beehiiv, Monday.com, Luma, EventBrite import, Meetup | Mixed: EventBrite cluster active; rest parked/idea | #1141–#1147; #513/#514, #22; F-18, B36–B43 |
| 9 | **Event marketing engine** — campaign landing pages (cnsvs.net pattern via chatterbuilt landing-template), promotions surface over the shared skills-layer ad pipeline (creator/reviewer gates, HookLedger doctrine); channels shipped | 2.0 candidate; channels Shipped | #979, #1153; #438/#440 shipped; B44; F-13 |

**Cross-theme requirement (PRD §4/§9):** the hard approval gate on agent
writes — 1.0-track, the product story's biggest credibility risk until shipped.

## 4. Open product decisions (Mark's calls, not execution)

| Decision | Where it stands | Surfaces in |
|---|---|---|
| Commit Venus (2.0) scope as a release definition | Open — five EPICs are candidates, nothing committed | MILESTONES.md, PRD §8 |
| Open-source under AGPL-3.0 | **DECIDED at portfolio level** (Mark, 2026-08-05 — chatterbuilt `DECISIONS.md` #34; license reversed from Apache-2.0 to AGPL-3.0 on 2026-08-28 to close the hosted-competitor loophole, same reasoning as Firecrawl.dev): open-source ConferenceOS under AGPL-3.0; revenue = the ConferenceOS integration package sold as part of Chatterbuilt. Release prep/execution is what remains open | [#1071](https://github.com/The-AIE/conference-os/issues/1071) |
| Native ticketing return timing | Standing decision: ~Oct 2026 when ATA sales open | MVP-1.0.md, theme 1 |
| Productization gate — when does "sellable to others" become scheduled work? | Explicitly post-1.0-metrics; not scheduled | PRD §8 |
| Business model / pricing | Deliberately absent from the PRD (2026-08-07) | — |

## 5. Changelog

- **2026-08-07** — Created (PRD walkthrough session), alongside the first
  `docs/PRD.md`, root `DESIGN.md` + contract test, and issue #1152. Snapshot
  counts as of this date.
