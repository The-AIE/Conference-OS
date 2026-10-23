# ConferenceOS — Product Requirements Document

**Status:** Draft v1 — 2026-08-07
**Owner:** Mark Hinkle
**Audience:** product memory (internal), shareable with prospects, partners, and investors.

> **Navigation.** The product document family — and the live roadmap map — is
> indexed in [`PRODUCT-MASTER.md`](./PRODUCT-MASTER.md); start there for any
> product question this document doesn't answer directly.
>
> **Precedence.** Attribution and approved marketing language live in
> [`PRODUCT-POSITIONING.md`](./PRODUCT-POSITIONING.md). Execution scope for the current
> release lives in [`MVP-1.0.md`](./MVP-1.0.md) and the live GitHub milestones. Where this
> document and the code disagree, the code is right — see the precedence rules in
> [`docs/README.md`](./README.md). This PRD defines *what the product is and why*; it is
> deliberately not a feature inventory (that regeneration is tracked separately).

---

## 1. Overview

ConferenceOS is an **AI-native, agent-run conference operating system**: one deployable
system in which a single event organization runs multiple events — program, registration,
attendees, sponsors, communications, onsite operations, reporting, and the public event
experience — designed from the ground up for operation by both people and authorized AI
agents.

The core promise, in the buyer's language:

> **Set it up in an afternoon. Run it by asking. Keep your money, your data, and the
> final say.**

The category bet: event software's next divide is not feature count but *operating model*.
Incumbent platforms are consoles a trained human drives. ConferenceOS is a system of
record that an organizer's own AI agents can safely operate — with role scoping,
event-scoped data, structured tools, confirmation points, and audit logs as the
foundation, not an assistant bolted on afterward.

## 2. The problem

Research across G2, Capterra, Trustpilot, review-mining, and industry press (2025–2026;
full evidence in the website repo's positioning research) ranks what organizers actually
hate about the current market:

1. **Opaque pricing and fee stacking.** No number without a sales call; the quoted number
   is not the paid number.
2. **Implementation debt.** Setup measured in months and professional-services
   engagements; dense interfaces that require formal training.
3. **Held money.** Ticket revenue held until after the event while deposits and marketing
   bills come due before it.
4. **Data lock-in.** Getting data out means CSV piles and hand-cleaning; APIs that need an
   engineering team.
5. **Re-keying.** The same speaker typed into a CFP tool, a schedule tool, an email tool,
   and a sponsor spreadsheet.
6. **Support silence** exactly when the event is live.
7. **Attendee app fatigue** — forced downloads and notification overload for a two-day
   event.
8. **An AI credibility gap.** Every vendor announced AI; organizers don't trust it to
   touch a live event, because a wrong answer at a live event is immediate and public.

The five unmet wishes, verbatim from the research: *transparent cost, setup without
professional services, one system instead of six, own and export your data, and AI that
does real work and can be trusted not to break the event.*

ConferenceOS exists because no incumbent can credibly grant the fifth wish: trustworthy
AI operation is an architecture, not a feature, and retrofitting it onto a
console-and-services platform is harder than building the system of record around it.

## 3. Who it's for

**Target customer: the small-team organizer.** An organization running one to five events
per year on a lean team — often one or two people carrying program, marketing, sponsors,
and operations simultaneously. They are priced out of the enterprise suites and drowning
in the stitched-together alternative (Eventbrite + Sessionize + Sched + spreadsheets +
inbox). They cannot afford implementation consultants, training programs, or a per-module
fee stack. Their scarcest resource is organizer hours.

**Design customer: Example Conf** (a two-day event at a fictional venue, Example Hall). The 1.0
release is defined as ConferenceOS running this event day to day. Building against one
event with real deadlines is the forcing function that keeps the product honest;
generalizing to other organizers is an explicit later phase (§8).

**The cast the product serves:**

| Role | Relationship to the system |
|---|---|
| **Organizer / admin** | Owns the event; delegates routine work to agents; keeps money, credentials, publishing, and approvals |
| **Staff & volunteers** | Scoped operational access; comped native registration with real QR badges |
| **Speakers** | One record from CFP submission through schedule, promotion, and day-of |
| **Reviewers** | CFP evaluation workflow |
| **Sponsors** | Packages, fulfillment, and a sponsor-facing surface |
| **Promoters** | Referral/promotion tooling |
| **Attendees** | Public web experience — schedule, sessions, registration — with no forced app download |
| **Media** | Tokenized form-and-page access, deliberately not a platform role |
| **Authorized AI agents** | First-class operators: role-limited, event-scoped, structured tools, audited |

## 4. Product principles

1. **AI-native, not AI-added-on.** Agents are part of the operating architecture.
   Event-scoped data, role-limited access, structured tools, confirmation points, and
   audit logs exist so an agent can understand an event and perform approved operations.
2. **Agent-run, human-accountable.** Event teams delegate repetitive work and
   plain-language requests to authorized agents; people retain control of credentials,
   permissions, approvals, money, publishing, and other sensitive actions. *Requirement,
   not decoration: every agent write path must ultimately sit behind a real approval
   gate (see §9, open gap).*
3. **One organization, many events.** Not a marketplace of unrelated tenants. One
   organization runs multiple events inside its own deployment, data environment,
   branding, and integration stack.
4. **Your money, your data.** The organizer's own Stripe account and payout schedule; an
   isolated instance and database; a REST API, portable exports, and config backup. Exit
   must always be cheap.
5. **Honesty as strategy.** Say what we don't do yet. No unqualified superlatives, no
   marketing designed-only work as shipped, no dark patterns. The credibility gap is the
   competitor's weakness; we don't get to inherit it.

## 5. What the product does

Capability areas, labeled honestly. **Shipped** = running in production for the design
customer. **Partial** = core works, edges open. **Designed** = specified, not built.
(Feature-level inventory is regenerated from code separately; this section is
capability-level on purpose.)

| Capability | Maturity | Notes |
|---|---|---|
| **Event & program management** | Shipped | Multi-event lifecycle (Draft → Published → Completed), CFP, sessions, speaker records — one record per person, no re-keying |
| **Registration — comped/native** | Shipped | Staff, volunteers, media, comped speakers register natively and get real QR badges |
| **Registration — paid ticketing** | Deferred (1.1+) | 1.0 standing decision: tickets sell behind a third-party link (`externalTicketUrl`); native Stripe checkout returns when the design event's sales open |
| **Public attendee experience** | Shipped | Responsive web schedule, session and speaker pages, event info/policies — no app download required |
| **Sponsors & promoters** | Partial | Sponsor management and promoter roles exist; sponsor lead capture / badge scanning is an acknowledged gap |
| **Communications** | Shipped | Email and SMS messaging (SMS is shipped even though older copy says otherwise) |
| **Onsite operations** | Partial | QR check-in shipped; onsite badge *printing* not built |
| **Reporting** | Shipped | Report registry generated from code |
| **Agent operations (MCP)** | Partial | Role-scoped MCP tools over event data with audit logging; a hard approval gate on agent writes is a requirement not yet fully shipped (§9) |
| **Accessibility** | Shipped | Built and verified; historically under-claimed in marketing |
| **Volunteer management** | Shipped | Fully built |
| **Continuing-education credits** | Partial | Substantially shipped, listed as planned in older copy |
| **Event marketing** | Partial | Paid-channel plumbing shipped (Meta, LinkedIn); campaign landing pages with click-to-registration attribution and an organizer promotions surface are specified and tracked — the ad-creative engine itself deliberately lives at the agent-skills layer, shared with the portfolio, not rebuilt in-app |
| **Visual identity & theming** | Partial | Per-event brand tokens cascade Event → Organization → product default, with presets and public templates shipped; exposing the resolved identity as an agent-readable design contract per org/event is specified and tracked |
| **Integrations & API** | Partial | REST API with OpenAPI manifest, schedule embeds; catalog deliberately incomplete in 1.0 |
| **Multi-tenant organizations** | Designed | Design-only; must not be marketed as shipped |

## 6. Non-goals

**Standing decisions for 1.0** (decided 2026-07-26, full rationale in
[`MVP-1.0.md`](./MVP-1.0.md)):

1. Tickets are a third-party link — no native paid checkout, import, or reconciliation
   until 1.1.
2. Comped registration stays native (no money involved; real badges required).
3. Webinars are a link plus a CSV import — no in-app player, no webinar API.
4. Media get a form and a page, not a role.
5. Releases (photo/recording) are collected at the point of commitment, not chased later.

**Out of scope for 1.0 generally:** selling tickets, importing guests, CE-credit
completion at scale, ads, attendee matchmaking, 10k-attendee polish, being installable by
other organizers, a complete integration catalog.

**Durable non-goals (any release):** becoming a marketplace of unrelated tenants;
requiring an attendee app download; holding the organizer's ticket revenue; per-module
fee stacking as a revenue strategy; publishing AI features we would not trust at our own
live event.

## 7. Success metrics

| Metric | Definition | Gate |
|---|---|---|
| **Example Conf runs on it** | The design event operated day to day in ConferenceOS — organizers, staff, speakers, media, sponsors, webinar funnel — with zero fallback to spreadsheets or prior tools | 1.0 ship criterion |
| **Setup in an afternoon** | Time from blank instance to a published event with CFP and registration live, in one working session, without professional services | Productization credibility |
| **Agent-operation share** | Percent of routine operations performed by authorized agents (vs. manual UI work) during live operation of the design event | Proves the category claim |
| **External adoption** | Paying external organizers by a target date (number and date set at the productization decision, §8) | Business gate, post-1.0 |

The first three are measurable against the design customer without any external sales
motion; the fourth is deliberately deferred until productization is a decision rather
than an assumption.

## 8. Roadmap

- **1.0 — Example Conf readiness** *(active)*. Everything required for the design
  customer to run day-to-day operations plus the year-round webinar funnel. Scope is
  fixed by the standing decisions above.
- **2.0 — next release** *(scope not yet committed)*. Candidate themes already specified
  or in flight: production/project-management hub for event build-out, support & CRM
  slate, and the return of native paid ticketing when the design event's sales open (~Oct 2026).
- **Parking lot.** Deliberately deferred epics (matchmaking, ads, scale polish,
  automation builder) — reconsidered only against a real customer need.
- **Productization — the decided shape** *(direction set 2026-08-05 at the portfolio
  level, license reversed from Apache-2.0 to AGPL-3.0 on 2026-08-28; execution not yet
  scheduled)*. ConferenceOS open-sources under AGPL-3.0 — chosen over a permissive
  license specifically to close the hosted-competitor loophole (a company standing up
  ConferenceOS-as-a-service without contributing back), same reasoning as
  Firecrawl.dev — and the commercial layer is the **ConferenceOS integration package
  sold as part of Chatterbuilt** — give the artifact away, earn on the layer (the
  Django/Rails shape). What remains gated on 1.0's metrics holding at the design event:
  release preparation (tracked in the issue tracker), installability hardening,
  onboarding, security posture, and references.

Live execution boards (counts, issues, sequencing) are in
[`MILESTONES.md`](./MILESTONES.md) and GitHub — this document does not duplicate them.

## 9. Risks and open questions

1. **The differentiator is being matched.** A named mid-market competitor shipped a
   native MCP server in April 2026. The defensible claim is therefore not "has MCP" but
   *depth of operating model*: agents with role scoping, event-scoped data, approval
   points, and audit as the architecture — versus an MCP endpoint bolted onto a
   traditional console. The PRD's category language is qualified accordingly ("an
   AI-native…", not "the first…" — the approved superlative lives only in
   `PRODUCT-POSITIONING.md`).
2. **The approval-gate gap.** "You keep the final say" is a pillar, but a hard approval
   gate on agent write actions is not yet fully shipped. Until it is, this is the single
   most important credibility risk in the product's own story. Treated here as a 1.0-track
   requirement.
3. **Trust infrastructure for external buyers.** No SOC 2 / ISO 27001 (or published
   security posture substituting for one), PII encryption at rest incomplete, and no
   named customer references. None block 1.0 (we are our own customer); all block
   productization.
4. **Single design customer.** Building for Example Conf keeps the product honest but risks
   overfitting to one event's shape. Mitigation: the standing-decision discipline —
   every design-customer shortcut is recorded as a decision with its reversal condition.
5. **Documentation decay.** The repo moves faster than its prose (≈1,000 commits in the
   first eleven days). The feature inventory must be regenerated from code, and this PRD
   confines itself to capability-level claims to stay durable.

## Appendix A — role details

What each role is, what it can do today, and where the honest edges are. A
platform note first: the system ships **six Clerk roles** — Admin, Speaker,
Sponsor, Attendee, Reviewer, Promoter. "Organizer" runs on the `admin` role;
volunteers, event staff, and media are served through native comped
registration and scoped access rather than dedicated platform roles. The
entries below describe the *operating* roles as the event experiences them,
with the platform mapping stated where it differs.

### A.1 Admin

**Who:** the owner-operator of the organization's deployment — the person
accountable for the instance itself, not just one event. *(Platform mapping:
the Clerk `admin` role, shared with Organizer today; "Admin" is the
organization-level hat.)*

**What they do today:** stand up and configure the instance (self-hosting
guide ships in `docs/user/`); assign platform roles; configure integrations —
email (Resend), SMS, the external ticket link, webinar CSV import; own the
environment contract, config backup, and data exports; authorize agents and
set their scope (least-access by design, per the shipped agents guide).

**Boundaries:** credentials, money, role grants, and destructive operations
never delegate to agents. The hard approval gate on agent writes is a
1.0-track requirement (§9), not yet fully shipped — until it lands, Admin
scope-setting is the primary control.

### A.2 Organizer

**Who:** the person running one event day to day — program, registration,
comms, sponsors, reports. The product's center of gravity. *(Platform
mapping: `admin` role, event-scoped workspace.)*

**What they do today:** create the event (name, slug, dates, timezone,
format) and complete settings before anything goes public; configure the CFP,
review proposals, and invite external reviewers by signed magic link
(reviewers score only — accept/decline stays organizer-only); build and
publish the program; run registration and event day; send email/SMS
messaging; manage link-only virtual sessions; manage sponsorship; share
reports; watch the activity feed; and delegate routine work through the
organizer skills library to authorized agents.

**Boundaries:** publishing gates (test the public URL signed out before
announcing); payment collection is outside the product in 1.0 (external
ticket link).

### A.3 Volunteer

**Who:** event-day help — room monitors, registration desk, wayfinding.
*(Platform mapping: not a Clerk role; a native comped registration category
plus volunteer-management records.)*

**What they do today:** sign up through the volunteer form — the
photo/recording release rides the signup itself (standing decision: releases
are collected at the point of commitment); receive a comped native
registration with a real QR badge for the venue door; appear in volunteer
management (fully shipped, historically under-claimed).

**Boundaries / edges:** no console access; assignments and day-of
coordination tooling deepen with the production-hub work slated as a 2.0
candidate.

### A.4 Attendee

**Who:** the participant — paid, comped, or scholarship.

**What they do today:** browse event information, policies, schedule, session
and speaker pages on the public web, signed out, with no app download; buy a
ticket via the external ticket link (1.0) or hold a comped native
registration; apply for scholarships; use the schedule; check in by QR at the
door; manage profile and account; get help through contextual, route-aware
help panels; receive the event recap.

**Boundaries / edges:** data-subject rights are implemented and tested;
notification fatigue is a durable non-goal — the product will not nag.

### A.5 Sponsor

**Who:** the sponsoring organization's contact. *(Platform mapping: the Clerk
`sponsor` role.)*

**What they do today:** appear in public sponsor information; use sponsor
access for their materials; manage assets and benefits fulfillment; privacy
handling is documented in their guide.

**Boundaries / edges:** lead capture / badge scanning is an acknowledged gap
(§9) — incumbents charge per-scanner rental for it, which makes it a
candidate differentiator, but it is not shipped and is not promised for 1.0.

### A.6 Event Staff

**Who:** the organization's paid or core team working the event — check-in
desk, ops, media wrangling. *(Platform mapping: comped native registration
plus admin-granted scoped access; not a dedicated Clerk role.)*

**What they do today:** register natively with a real QR badge; operate QR
check-in; work day-of operations under organizer direction; media
specifically get a tokenized form and page rather than accounts (standing
decision 4).

**Boundaries / edges:** staff-specific permission tiers below full `admin`
are thin today; if 2.0 brings the production hub, staff task assignment and
checklists belong there.

*Speakers, Reviewers, and Promoters have shipped role guides in
[`docs/user/`](./user/) and are summarized in the §3 cast table; they are
platform roles in full.*

## Appendix B — internal execution links

*For internal readers; safe to strip when sharing externally.*

- Execution milestones and board rules: [`MILESTONES.md`](./MILESTONES.md)
- 1.0 scope and standing decisions: [`MVP-1.0.md`](./MVP-1.0.md)
- Approved positioning and attribution language: [`PRODUCT-POSITIONING.md`](./PRODUCT-POSITIONING.md)
- Look-and-feel contract: [`/DESIGN.md`](../DESIGN.md) — agent-readable design
  tokens, contract-tested against the live stylesheet
- Buyer research & gap list: `conferenceos-website` repo — `docs/POSITIONING.md`,
  `docs/BUYER-COMPLAINTS-2026-07-31.md`
- Doc precedence rules: [`docs/README.md`](./README.md)
