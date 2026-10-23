# ConferenceOS 1.0 — MVP scope (Example Conf 2027)

**Decided 2026-07-26 (Mark).** Supersedes the M0–M3 execution plan. M0–M3 are closed.

## The definition

> **1.0 = ConferenceOS runs Example Conf day to day — organizers, staff, speakers, media,
> sponsors — plus the year-round webinar funnel. Tickets are sold somewhere else, behind a link.**

The design event is a two-day conference at Example Hall, but **ticket sales do not open
until ~October 2026**. That single fact is what makes 1.0 small: everything about taking money,
importing guests, and reconciling orders moves to 1.1 and stops blocking the near term.

Not in 1.0: selling tickets, importing guests, CE credits, ads, matchmaking, 10k-scale polish,
being installable by other organizers, or a complete integration catalog.

### Five standing decisions

1. **Tickets are a third-party link.** One `externalTicketUrl` setting, CTAs point at it, native
   checkout goes dark. No API, no import, no reconciliation. Reverses the 2026-07-17 "registration
   stays native with Stripe Checkout" decision.
2. **Comped registration stays native.** Media, staff, volunteers, and comped speakers write
   `Registration` rows directly in ConferenceOS — no money, so no third party, and they get real
   QR badges for the venue door.
3. **Webinars are a link plus an import.** Publish the WebinarJam registration link; import the
   registrant CSV back; log it in the activity database. No in-app player, no webinar API.
4. **Media get a form and a page, not a role.** Tokenized access, no ACL changes.
5. **Releases are collected at the point of commitment**, not afterward — photo and recording
   release rides the terms of service, the CFP submission, and the volunteer signup. A release
   captured when someone commits is far stronger evidence than one chased down later.
6. **Design event first, product second.** Multi-tenant and install polish is post-1.0.

---

## Milestones

| Milestone | Open | Meaning |
|---|---:|---|
| **1.0 — Example Conf** | 22 | Near term. Run the event, run the webinars. |
| **1.1 — Ticketing (Oct 2026)** | 10 | Paid ticketing. Needed before sales open, not before. |
| **Enhancements** | 79 | Real product work, unscheduled. |

M0, M1, M2, M3 closed as superseded. The planet milestones (Mercury–Uranus) remain historical.

---

# 1.0 — the board

## Ticketing (the whole of it)

**#784 — Third-party ticket link on registration CTAs.** `externalTicketUrl` setting, every
public register CTA links out, native cart/checkout unreachable and enforced server-side, no CTA
on a closed or past event. **0.5d**

## B. Webinars — link out, import back

Most of this already exists: `WEBINARJAM` and `BEEHIIV` are providers, `VirtualSession` carries
`registrationUrl`/`joinUrl`/`externalId`, `resolveVirtualSessionJoinUrl()` already prefers the
registration URL, and Beehiiv push/pull plus attendance sync shipped under #469. **Mirroring a
webinar into COS needs zero code** — create it in WebinarJam, paste the URL in.

The registrant list comes back by **CSV import, not API**. Because the link points at WebinarJam,
nobody registers inside COS, so there is nothing to push — we need a pull. CSV is the same agent
effort as copy/paste but yields idempotent upsert by email, an audit trail, activity rows, and the
existing Beehiiv push firing per registrant. No credentials, no API-stability dependency.

| # | Item | Est |
|---|---|---:|
| #786 | Link-only mode on virtual sessions | 1d |
| #787 | Registrant CSV import → `VirtualRegistration` + activity + Beehiiv | 1d |
| #788 | Activity rows for webinar registrations | 0.5d |

**2.5d.** Closes #77 in its useful form.

*Tradeoff accepted knowingly:* the activity DB is only as fresh as the last import, so a Beehiiv
nurture fires a day late. Fine at a weekly cadence. If it stops being fine, a WebinarJam API pull
reuses the same importer and the same activity rows — nothing is thrown away.

## C. Activity database

**Reuse, don't add a third table.** `DomainEvent` and `CrmActivity` both already exist; a third
activity model is the failure mode here.

| # | Item | Est |
|---|---|---:|
| #789 | Unified activity write path (one helper, no scattered writes) | 2d |
| #790 | Organizer feed with hideable category filters | 2d |

**4d.** Slimmed #772.

## D. Bugs

| # | Item | Est |
|---|---|---:|
| #745 | Closed/past event still shows "Registration open" | 0.5d |
| #734 | Sponsorship add-ons don't work | 1d |
| #691 | Deployment docs vs. executable migration path (P0) | 1d |

**2.5d.**

## E. Launch ops

| # | Item | Est | Who |
|---|---|---:|---|
| #1348 | Live Clerk keys, remove test-key override | 0.5d | Mark + agent |
| #99 | Custom domain + email subdomain, off `.vercel.app` | 0.5d | Mark + agent |
| #229 | Restrict legacy Neon resource + rotate credentials | 0.5d | Mark |
| #97 | SPF/DKIM/DMARC + warm-up (PR #693 in flight) | 0.5d | agent |
| #101 | Decommission the disconnected duplicate Vercel project + orphaned Neon DB | 0.5d | agent |
| #95, #638 | PII encryption at rest + legacy backfill | 2d | agent (**Tier C**) |
| #103 | Manual WCAG 2.1 AA / screen-reader pass | 1.5d | agent |

**6d**, of which ~1.5 is you flipping switches, not agent time.

## F. Help & documentation

| # | Item | Est |
|---|---|---:|
| #723 | Field-level `?` popovers + end-user on-screen docs (PR #780 open) | 0.5d |
| #724 | Developer API documentation | 1.5d |

**2d.** In scope because Mark values it explicitly.

## G. Media — registration + resources page

Ships the useful slice of #771, which stays open in Enhancements for the full Media Room.
**No `MEDIA` role, no ACL change, no `Announcement` model** — that was the Tier C weight and it's
cut. Access is a per-registrant token (the `accessToken @unique @default(cuid())` pattern already
used in four places including promoter reports). Journalists won't create an account, and
per-registrant tokens tell you which outlet pulled which asset.

| # | Item | Est |
|---|---|---:|
| #791 | `MediaRegistration` + application form + approval queue (copies `ScholarshipApplication`) | 1.5d |
| #792 | Approval → comped `Registration` + badge + tokenized link | 0.5d |
| #793 | Resources page: auto-assembled brand/speaker assets, uploads, free text | 1.5d |

**3.5d.**

## H. Releases at the point of commitment

**#795 — Recording & photo release in CFP, volunteer signup, and event terms.** **1d**

The rails exist: `AttendeeConsent` already stores `consentText` (the exact disclosure shown, as
evidence) and `consentVersion`. Neither `CfpSubmission` nor `VolunteerSignup` has any consent
field today, so those are the real gaps.

This is in 1.0, not 1.1, because **CFP opens well before the Jan 31 2027 close** — every talk
submitted without a release checkbox is a talk you can't cleanly record. Attendee release is
handled by published terms plus venue signage, which is how conferences actually perfect it.

Explicitly *not* covered here: SMS opt-in. TCPA requires express affirmative consent with clear
disclosure — a ToS clause doesn't qualify. That stays in #785.

---

## Timeline

| Workstream | Agent-days |
|---|---:|
| Ticket link (#784) | 0.5 |
| B. Webinars | 2.5 |
| C. Activity database | 4 |
| D. Bugs | 2.5 |
| E. Launch ops | 6 |
| F. Help & docs | 2 |
| G. Media | 3.5 |
| H. Releases (#795) | 1 |
| **Total** | **22** |

Roughly 20.5 agent-days plus ~1.5 days of owner switch-flipping.

At 3 parallel work lanes, with only #95 needing Tier C serialization:

- **Week 1 — build.** Three lanes: (1) B + #784, (2) C, (3) G. Bugs and #723 fill gaps. You flip
  Clerk/DNS/Neon in parallel. ~7 working days of lane time, so a week is achievable running hot.
- **Week 2 — bulletproof.** #95/#638 Tier C review, #103 WCAG pass, #724 docs, then a full dress
  rehearsal: create Example Conf 2027 in a nonproduction database, click the ticket link out and back, approve a media
  application end to end, run one live webinar, import the registrants, confirm every action shows
  up in the activity feed.

**Two weeks to a 1.0 you'd trust**, and the October ticketing work (1.1) has a clean five-month
runway behind it.

### Estimate confidence

Ranges, not promises. #95 is Tier C and could run 50% long. E is gated on you, not on agents.
The week-1 figure assumes three lanes actually stay fed — one blocked lane costs about a day.

---

# 1.1 — Ticketing (Oct 2026)

Everything about taking money, deferred until it's real.

**Platform decided 2026-07-27: Ticket Tailor.** Full integration spec in
[`docs/integrations/ticket-tailor.md`](integrations/ticket-tailor.md).

| # | Item | Est |
|---|---|---:|
| #781 | Ticket Tailor API client + box office key configuration | 1d |
| #782 | Scheduled issued-ticket importer → `Registration` (poll, not webhooks) | 2d |
| #783 | Check-in sync | 0.5d |
| #785 | Attendee questions in Ticket Tailor — dietary, accessibility, waiver, SMS | 0.5d |
| *new* | Mapping config + runbook; reconciliation report | 1d |
| | **Total** | **5d** |

### Why Ticket Tailor

Evaluated Luma, RunSignup, Ti.to, pretix, RegFox, TicketSpice, Ticketbud, Eventzilla,
TicketSource, and Checkout Page. **At conference ticket prices, percentage fees are the
disqualifier** — 2–3% of a $400 ticket is $8–12 against $0.30–0.75 flat. At ~800 tickets that is
$7,000–9,600 versus roughly $500.

Ticket Tailor is the only one that combines per-attendee data (`/v1/issued_tickets`, distinct
from orders), attendee-level custom questions, an API that is not behind a premium tier, and
2,000 free tickets a year covering media and staff comps. It also has a **native per-attendee
waiver**, which serves the attendee half of #795.

Rejected: **Luma** and **RegFox** (API behind a paid tier), **RunSignup** (purchaser-level API
only — a company buying five seats yields one name), **Ti.to / Ticketbud / pretix hosted**
(percentage pricing), **Checkout Page** (payment-page builder, not conference ticketing).

Superseded and moved to Enhancements: **#512, #513, #514** (Luma epic). Also here: **#92** live
Stripe key, **#20** checkout compliance, **#296** cart abandonment — all moot while Ticket Tailor
owns checkout, but retained because the native Stripe path still exists behind #784's flag.

### Three things to carry forward

**#782 is deliberately a scheduled poll, not a webhook.** Upsert by issued-ticket ID is
idempotent by construction — every run converges, a missed run self-heals, no signature
verification and no replay defense to get wrong. The poll is its own reconciler. That is what
keeps this out of Tier C.

**One assumption is unverified and load-bearing.** Whether `/v1/issued_tickets` returns attendee
custom-question answers in its payload could not be confirmed from the public docs. Verify it in
a sandbox before writing the importer; if the answers are nowhere in the API, it reopens the
platform decision. Flagged in the spec §2/§12 and at the top of #782.

**SMS opt-in is the only piece with a legal constraint.** TCPA requires express affirmative
consent with clear disclosure, stored with the exact text as evidence. If Ticket Tailor cannot
render compliant language, fall back to a ConferenceOS opt-in surface — not a weaker disclosure.
`Registration.smsConsent`/`smsConsentAt`/`smsConsentSource` already exist for the trail.

**Open question:** does Example Conf check in at the door with ConferenceOS QR or Ticket Tailor's app?
Recommendation is COS — media, staff, and volunteers are all comped and registered natively, so
they have no Ticket Tailor record to scan.

---

# Enhancements (79)

| Bucket | Issues |
|---|---|
| **Integrations we don't need** | #64 Monday widget, #279 Meetup karma, #22 Meetup half, #658 site-admin integrations, #78 siteMode, #80 Beehiiv field-mapping, #79 Beehiiv signup flows, #728/#730 admin moves |
| **Attendee product** | #74 PWA/push, #73 checklists, #51 directory/messaging, #49 segments, #23 conversational forms, #67 reminders |
| **Program depth** | #55 reviewer role, #30 track chairs, #60 featured-talk widgets, #739 CFP notes/emails, #743 overlap enforcement, #726 session sign-ups |
| **Ops / reporting** | #52 reports EPIC, #13 automation workflows, #292 beta bug reporter, #46 error reporting |
| **Platform** | #293 release architecture, #625 Prisma 7 (PR #660 open), #28 setup wizard, #657 root home, #661 visual templates |
| **Agent harness / process** | #256, #694, #696, #697, #699, #754, #770, #774, #775, #776, #777 |
| **Media Room, full version** | #771 — MEDIA role, Announcement model, ACL wiring |
| **Demo & polish** | #718, #720, #725, #733, #735, #736, #738, #740, #741, #742, #746, #747, #759, #322 |
| **Formerly M3** | CE/Credly (#518, #521–524, #142), matchmaking (#6), ads (#85), 10k scale (#70), hotel (#9), IP (#108), AI recap (#165, #168), demo avatars (#626), walkthroughs (#76) |

### Worth revisiting

- **#233 / #69 RBAC.** Cut as EPICs. The design event still gives accounts to staff, volunteers, and sponsors —
  role boundaries in production with real PII behind them. G's tokenized media page dodges this for
  press but not for the rest. A ~2-day slice (default-deny on organizer routes plus a `STAFF` role)
  is defensible in 1.0. **Not counted in the 21 — add 2 days if you take it.**
- **#625 Prisma 7.** Cut, but PR #660 is open and will rot. Merge it week 1 or close it.
- **Cheap UX wins ride along.** #727 (Money → Finance), #729 (nav move), #733 (button contrast) are
  `good first issue`-sized. Formally Enhancements; any idle lane should just take them.

---

## Follow-up

`docs/MILESTONES.md` still describes M0–M3 and is now wrong. It needs rewriting against this
document in the same PR that lands this file.
