# ConferenceOS status

**Auto-generated. Do not hand-edit — edit `scripts/generate-status.mjs` instead.** Regenerated on every push to `main` and on a schedule by `.github/workflows/status-refresh.yml`, so this always reflects live GitHub state, not a point-in-time snapshot.

_Generated: 2026-07-24T12:32:29.652Z_

## Start here (any agent, any session)

1. Read `docs/CODEX-HANDOFF.md` — the operating protocol (worktree isolation, active-work claims, schema/Tier-C gating, DCO).
2. Read `AGENTS.md` — IP posture and repo-wide conventions.
3. Read `docs/concurrent-agents.md` — the full claim/worktree protocol this status doc's "In-flight claims" section reflects.
4. Check `docs/design/` for the current schema batch plan(s) before touching `prisma/schema.prisma` on any epic listed below — a design pass already resolved cross-issue field/model coupling for planned waves; don't redesign from scratch.
5. Schema PRs and Tier-C (auth/money/consent/security) PRs never auto-merge — they need explicit owner authorization. Everything else auto-merges on green required checks via `.github/workflows/pr-auto-merge.yml`.

## Open epics

### #49 — Build attendee segment engine + SavedSegment (EPIC)

0 open child issue(s) reference this epic:

### #51 — Build opt-in directory + privacy-governed peer messaging (EPIC)

0 open child issue(s) reference this epic:

### #52 — Expand reports: revenue, sponsor, ops, CFP, comms (EPIC)

1 open child issue(s) reference this epic:
- #447 — Revenue reports: realization, summary, velocity

### #55 — Add Reviewer role + external CFP reviewer invites (EPIC)

0 open child issue(s) reference this epic:

### #67 — Build personal agenda + multi-channel session reminders (EPIC)

0 open child issue(s) reference this epic:

### #69 — Add role-based views + default-deny server-side ACL (EPIC)

0 open child issue(s) reference this epic:

### #70 — Meet 10k-attendee scale bar: indexes, pagination, job queue (EPIC)

0 open child issue(s) reference this epic:

### #77 — Integrate Beehiiv Webinars with virtual sessions (EPIC)

0 open child issue(s) reference this epic:

### #85 — Build promotions module + ad-skills library (Google/LinkedIn/Meta) (EPIC)

0 open child issue(s) reference this epic:

### #292 — Beta testing mode: site-wide feedback + bug reporter with triage database, screenshots, and export (EPIC)

0 open child issue(s) reference this epic:

### #293 — Release architecture: core as a versioned dependency + safe release/migration pipeline for live event sites (EPIC)

0 open child issue(s) reference this epic:

### #512 — EPIC: Luma checkout integration — native catalog + API push + webhook sync

2 open child issue(s) reference this epic:
- #514 — Luma catalog + coupon push: upsert ticket types & coupons from ConferenceOS (Tier C)
- #513 — Luma webhook ingest + reconciliation: orders / attendees / check-in (Tier C)

### #518 — EPIC: CE Operations — completion evidence, certificates, Credly badges, and professional-credit workflows

6 open child issue(s) reference this epic:
- #524 — Professional-credit adapters and reporting: SHRM, PMI/ISACA evidence, NASBA, and NC CLE
- #523 — Credly by Pearson integration: credential templates, issuance, webhooks, replacement, and revocation
- #522 — Completion certificates, attendee learning transcript, and public credential verification
- #521 — Completion engine: learning metadata, assessments, rule adapters, and immutable award ledger
- #520 — Session attendance evidence: entry/exit scans, virtual participation, and exception review
- #142 — Certificates of attendance (auto-generated PDF)

## Other open issues (not part of a listed epic)

- #604 — Active-work gate parser only validates the first table block — silently ignores the rest of the file _(bug, risk)_
- #589 — Production error tracking + alerting (implements #96) _(enhancement, risk)_
- #588 — Integration tests: role-based route-guard matrix (anonymous/REVIEWER/EventMember/global admin) _(enhancement, risk)_
- #587 — DCO: repo-managed prepare-commit-msg hook auto-appending Signed-off-by _(enhancement)_
- #586 — CI: make quality and build-e2e independent so one red job cannot hide the other _(enhancement)_
- #585 — Schema PR rehearsal: apply migration to a Neon branch in CI before any prod push _(enhancement, risk)_
- #579 — Registration opt-in for Beehiiv community invite (activate fail-closed #21 gate)
- #322 — Redesign event hero (allthingsai.org style): evocative headline, attendee-org logo scroller, conditional CTAs, site-wide footer with socials _(enhancement, ux, agent-claimed, mini-pool)_
- #296 — Cart/checkout abandonment recovery (SamCart-style) to lift registration conversion _(enhancement, marketing, agent-claimed, mini-pool)_
- #287 — Seed the Raleigh Convention Center sponsor booth inventory (from uploaded floor-plan PDF) _(enhancement)_
- #279 — Meetup.com <-> ConferenceOS: link members + import meetups-attended for karma (lightweight) _(enhancement, compliance, integration)_
- #256 — PROPOSAL: Make the Tier C gate fast (cos-review pre-vet + scheduled approval windows), not blocking _(proposal, velocity)_
- #233 — Implement role-based ACLs and role-specific views (RBAC) _(enhancement, compliance, agent-claimed, mini-pool)_
- #229 — Restrict the legacy Neon Marketplace resource to Production and rotate its credentials _(risk, blocks-launch)_
- #168 — AI recap pipeline (4/4): schedule-lint (double-bookings, collisions, missing data) _(enhancement, ux, agent:hermes)_
- #165 — AI recap pipeline (1/4): transcript & recording intake per session _(enhancement, agent:hermes)_
- #120 — Replace Clerk development keys in canonical Production _(bug, risk)_
- #108 — IP hardening: copyright registration + trademarks + IP-holding entity _(compliance, risk, blocks-launch)_
- #103 — Manual WCAG 2.1 AA / screen-reader pass before launch _(compliance, risk)_
- #101 — Decommission the deprecated puce Vercel project + its orphaned Neon DB _(risk)_
- #99 — Custom domain + DNS/email-subdomain plan (off .vercel.app) _(marketing, risk)_
- #97 — Set up email deliverability (SPF/DKIM/DMARC) + warm-up before big sends _(compliance, risk)_
- #96 — Wire production error tracking + alerting + event-week on-call _(risk)_
- #95 — Encrypt sensitive PII fields at rest (minimal-access) _(compliance, risk, agent-claimed, mini-pool)_
- #94 — Add rate limiting to all public POST endpoints _(compliance, risk, agent-claimed, mini-pool)_
- #92 — Configure live Stripe key + webhook secret before taking payments _(compliance, risk, blocks-launch)_
- #90 — Enable Neon PITR backups + run a tested restore drill _(risk, blocks-launch)_
- #80 — Build configurable Beehiiv<->COS field-mapping engine _(compliance, integration, agent-claimed, mini-pool)_
- #79 — Drive onboarding via Beehiiv signup flows + subscribe forms _(enhancement, integration, agent-claimed, mini-pool)_
- #78 — Add per-event siteMode: builtin vs headless/BYO front-end _(enhancement, integration, agent-claimed, mini-pool)_
- #76 — Auto-generate narrated feature walkthrough videos _(documentation, enhancement, later)_
- #74 — Ship installable PWA + web push notifications _(enhancement, ux, agent-claimed, mini-pool)_
- #73 — Add role-based success checklists (before/during/after) _(enhancement, ux, agent-claimed, mini-pool)_
- #64 — Add in-app Monday.com task popup/widget _(enhancement, integration, agent-claimed, mini-pool)_
- #60 — Build track-page featured-talk widgets _(enhancement, ux, agent:hermes)_
- #46 — Add app-wide error reporting + admin help agent _(enhancement, ux, agent-claimed, mini-pool)_
- #30 — Track chairs: per-track ownership, scoped CFP review, run sheets, public listing _(enhancement, agent-claimed, mini-pool)_
- #28 — First-run setup wizard at /setup (UI face of the install contract) _(enhancement, agent-claimed, mini-pool)_
- #23 — Conversational (Typeform-style) registration & form flows _(enhancement, ux, agent-claimed, mini-pool)_
- #22 — Luma + Meetup.com integrations: publish events, RSVP leads, upcoming-meetups feed _(enhancement, integration)_
- #20 — Checkout compliance: clickwrap Terms of Sale, consent logging, FTC all-in pricing, Stripe Tax — BLOCKS ticket-sales go-live _(enhancement, compliance, agent-claimed, mini-pool)_
- #15 — 404 error reporting + smart not-found pages _(enhancement, mini-pool)_
- #14 — Comprehensive link checking (internal + outbound, scheduled) _(enhancement, agent-claimed, mini-pool)_
- #13 — Admin-configurable automation workflows (trigger → action rules) _(enhancement, swoogo-gap, agent-claimed, mini-pool)_
- #9 — Hotel & travel block page _(enhancement, swoogo-gap, later)_
- #6 — 1:1 attendee meetings + AI matchmaking _(enhancement, swoogo-gap, mini-pool)_
- #7 — Theme library + additional site themes _(enhancement, swoogo-gap, later)_

## Open pull requests

12 open — 0 schema (owner-gated), 0 Tier-C (owner-gated), 7 major dependency bump (owner-gated), 0 draft, 5 routine (auto-merges on green).

### Major dependency bump — owner review required
_Dependabot major-version bumps are excluded from auto-merge by design; review before landing._

- #602 — chore(deps): Bump uuid from 13.0.2 to 14.0.1 (`dependabot/npm_and_yarn/uuid-14.0.1`)
- #600 — chore(deps): Bump prisma from 6.19.3 to 7.9.0 (`dependabot/npm_and_yarn/prisma-7.9.0`)
- #599 — chore(deps): Bump @prisma/client from 6.19.3 to 7.9.0 (`dependabot/npm_and_yarn/prisma/client-7.9.0`)
- #598 — chore(deps-dev): Bump @types/bcryptjs from 2.4.6 to 3.0.0 (`dependabot/npm_and_yarn/types/bcryptjs-3.0.0`)
- #594 — chore(deps): bump actions/setup-node from 4 to 7 (`dependabot/github_actions/actions/setup-node-7`)
- #593 — chore(deps): bump actions/checkout from 4 to 7 (`dependabot/github_actions/actions/checkout-7`)
- #592 — chore(deps): bump actions/upload-artifact from 4 to 7 (`dependabot/github_actions/actions/upload-artifact-7`)

### Routine — auto-merges on green required checks

- #608 — chore(deps): Bump the minor-and-patch group across 1 directory with 18 updates (`dependabot/npm_and_yarn/minor-and-patch-6bbe66d22a`)
- #607 — chore(deps): bump fast-uri from 3.1.3 to 3.1.4 (`dependabot/npm_and_yarn/fast-uri-3.1.4`)
- #606 — chore(deps): bump esbuild and tsx (`dependabot/npm_and_yarn/multi-cae1200f5f`)
- #605 — chore(deps): bump @anthropic-ai/sdk from 0.82.0 to 0.91.1 (`dependabot/npm_and_yarn/anthropic-ai/sdk-0.91.1`)
- #591 — chore(deps): bump google/osv-scanner-action from 2.2.4 to 2.3.8 (`dependabot/github_actions/google/osv-scanner-action-2.3.8`)

## In-flight claims (docs/active-work.md)

| Claimed at (UTC) | Slug | Scope | Session |
|---|---|---|---|
| 2026-07-24T12:30Z | auto-status | Auto-generated docs/STATUS.md from live GitHub state (open issues by epic, PR gate breakdown, active-work claims, recent merges) via scripts/generate-status.mjs + .github/workflows/status-refresh.yml on push+schedule; docs/workflows only, no schema | session:claude |
| 2026-07-23T18:56Z | issue-178 | #178: messaging audience Sponsors + Volunteers; multi-source resolveRecipients + composer groups; no schema | session:grok |
| 2026-07-23T17:57Z | issue-507 | #507: crypto-random accessToken for TicketInvoice/GroupOrder (randomBytes(32)); rate-limit invoice PDF; no schema | session:grok |
| 2026-07-23T17:47Z | issue-504 | #504: remove unused swagger-ui-react + next-swagger-doc (immutable DoS CVE); no schema | session:grok |
| 2026-07-23T17:46Z | issue-463 | #463: broadcast-performance + opt-in-health report defs under src/lib/reports/definitions/; gen:reports only; ReportCategory Communications; no schema | session:grok |
| 2026-07-23T17:44Z | issue-511 | #511: group checkout already-complete branch (confirm + fix if real); no schema | session:grok |
| 2026-07-23T17:36Z | issue-503 | #503: DATABASE_URL TLS enforcement (sslmode=require) in bootstrap+runtime; localhost exempt; tests; no schema | session:grok |
| 2026-07-23T15:02Z | issue-470 | #470: Beehiiv attendance+recording pull into VirtualSession/VirtualRegistration via Inngest; enhance attendance DTO mappers; organizer last-sync metrics strip; tests; no schema | session:grok |
| 2026-07-23T23:46Z | issue-519 | #519 (Wave B1, schema-batch-plan): CeProgram spine + CeProviderApproval + CeProgramRole + CeParticipantProfile + readiness wizard; schema additive per plan | session:grok |
| 2026-07-23T23:46Z | issue-116 | #116 (Wave C, schema-batch-plan): Event.visibility enum + password hash + unlisted/private gating; schema additive per plan | session:grok |
| 2026-07-23T23:46Z | issue-3-137 | #3+#137 (Wave C, schema-batch-plan): Event.customDomain + EmbedConfig model + embed routes; schema additive per plan | session:grok |
| 2026-07-23T23:46Z | issue-115 | #115 (Wave C, schema-batch-plan): DiscordIntegration + DiscordDelivery models + env-gated bot sends; schema additive per plan | session:grok |
| 2026-07-22T17:49Z | cfp-multi-reviewer | organizer reviewer mgmt + reviewer-access gate + scoring + aggregate; approval stays admin-only; no schema | session:grok |
| 2026-07-22T17:55Z | conference-reviews | EventReview organizer aggregate+moderation + public submit + social proof; no schema | session:grok |
| 2026-07-22T23:20Z | vendor-ui-362 | Vendor CRUD surface + expense vendor link + display fallback; no schema | session:grok |
| 2026-07-22T23:23Z | event-page-config-318 | configurable public page: resolver+renderer+settings; no schema | session:grok |
| 2026-07-22T23:24Z | integrations-declutter-273 | group by category + collapse + density reduction; keep #359 toggles/config; no schema | session:grok |
| 2026-07-22T23:27Z | comp-ticket-claim-139 | sponsor comp allocation + claim links + redemption; no schema | session:grok |
| 2026-07-22T23:30Z | session-signups-138-v2 | capacity+waitlist reserve/roster/export integrated with workshop materials; no schema | session:grok |
| 2026-07-22T23:40Z | gdpr-data-rights-140 | export + erase/anonymize + request ledger + audit; no schema | session:grok |
| 2026-07-22T23:47Z | eula-acceptance-107 | EULA gate in first-run setup + acceptance record; no schema | session:grok |
| 2026-07-22T23:51Z | verify-contact-290 | email link + phone code verify at registration; graceful when providers unconfigured; no schema | session:grok |
| 2026-07-22T23:51Z | input-security-57 | shared input-security + prompt-injection guard applied to AI-facing free-text; no schema | session:grok |
| 2026-07-23T00:12Z | bug-reporter-291-292 | in-app reporter + page context + triage + export + optional GitHub mirror; no schema | session:grok |
| 2026-07-23T00:12Z | karma-badges-244-54-245 | karma catalog+ledger+award hooks + badges auto-award + profile display; no schema | session:grok |
| 2026-07-23T00:14Z | broadcast-audience-a11y-218 | expose audience selection state to AT (aria + live region); no schema | session:grok |
| 2026-07-23T04:30Z | reports-dehot-253 | auto-discover report defs, kill append-only catalog/registry; no schema | session:grok |
| 2026-07-23T00:15Z | stripe-testmode-309 | test-mode detection+banner+doctor assertion+test-card help; env-only, no schema | session:grok |
| 2026-07-23T00:25Z | seed-demo-282 | scripts/seed-demo.ts all-roles+all-tiers dummy data, prod-guard intact, no admin; no schema | session:grok |
| 2026-07-23T00:39Z | sitewide-search-12 | public + organizer search across existing models, scoped; no schema | session:grok |
| 2026-07-23T00:40Z | attendee-onboarding-53 | post-registration home + onboarding checklist from real state; no schema | session:grok |
| 2026-07-23T00:40Z | referral-share-karma-246-247 | share intents + referral links + attribution + karma; no schema | session:grok |
| 2026-07-23T00:56Z | messaging-optin-50 | comm preference matrix + self-service page + canSend enforcement + Twilio STOP; no schema | session:grok |
| 2026-07-23T00:57Z | sponsor-consent-200-201 | consent capture+evidence+withdrawal + consent-gated disclosure+audit; no schema | session:grok |
| 2026-07-23T00:57Z | moderation-gate-66 | profanity/hate-speech gate on UGC entry points; no schema | session:grok |
| 2026-07-23T01:17Z | a11y-batch-403-405 | skip link+aria+form semantics fixes; no schema | session:grok |
| 2026-07-23T01:18Z | auth-routing-batch-383-389 | unknown-route 404 + redirect_url + token flows + favicon + demo-anon; no schema | session:grok |
| 2026-07-23T01:18Z | seo-sec-headers-batch | CSP+headers+robots+OG+caching+preloads; no schema | session:grok |
| 2026-07-23T14:01Z | issue-453 | #453: attendee directory browse+search UI at /events/[slug]/directory; src/lib/directory.ts + client; nav from schedule/me; reuses DirectoryProfile; no schema | session:grok |
| 2026-07-23T01:20Z | p0-registration-380-382 | public ticket visibility filter + free-text discount code + funnel consistency + scholarship confirm gate; no schema | session:grok |
| 2026-07-23T01:22Z | sponsor-content-batch-395-407 | tier naming+prospectus matrix+PDF error+placeholder contacts+volunteer page+empty-state polish; no schema | session:grok |
| 2026-07-23T01:23Z | schedule-session-batch-390-394 | double-booking guard+timezone display+session links+speaker links+track counts; no schema | session:grok |
| 2026-07-23T01:50Z | ticket-rolekind-replyto-48 | roleKind selector + Resend reply-to routing + audience alignment; no schema | session:grok |
| 2026-07-23T01:50Z | scholarship-selfid-checkin-role-27-5 | scholarship self-ID fields+selection page + CHECKIN role+kiosk surface; no schema | session:grok |
| 2026-07-23T01:51Z | invite-lists-2 | InviteList CRUD+CSV import+claim tokens+funnel+suppression; no schema | session:grok |
| 2026-07-23T01:51Z | event-type-behavior-117 | type-driven page sections + nav adaptation for Conference/Virtual/Dinner/Cohort/Destination; no schema | session:grok |
| 2026-07-23T01:52Z | cfp-marketing-batch-24-26-58 | save-the-date signup + speaker share kit + CFP past-talk examples/compare; no schema | session:grok |
| 2026-07-23T01:52Z | community-partner-320 | free sponsor tier + logo section + scholarship quota via AffiliateOrganization; no schema | session:grok |
| 2026-07-23T03:11Z | issue-99 | #99: custom domain + DNS/email-subdomain plan doc + domain-agnostic app URL/from fixes; no schema, no domain purchase | session:grok |
| 2026-07-23T03:11Z | issue-90 | #90 Neon PITR status check + nonprod restore drill script + runbook; no schema; Mark must upgrade plan for multi-day retention | session:grok |
| 2026-07-23T03:30Z | issue-92 | #92 Stripe prod readiness: runtime live-key+webhook gate, doctor mode-match, go-live runbook; no secrets/schema | session:grok |
| 2026-07-23T03:11Z | issue-97 | #97 email deliverability: docs/runbooks/email-deliverability.md (SPF/DKIM/DMARC+warm-up), Resend bounce/complaint webhook + suppression; no schema | session:grok |
| 2026-07-23T03:12Z | issue-96 | #96: env-gated Sentry error tracking (lib + error boundaries + /api/errors) + event-week on-call runbook; no schema; no hard dep (fetch store API); Mark account setup left to operator | session:grok |
| 2026-07-23T03:13Z | issue-120 | #120: production Clerk test-key hard assert (build+startup) + key-rotation docs; no schema/secrets; Mark must rotate live keys in Clerk+Vercel | session:grok |
| 2026-07-23T03:15Z | issue-101 | #101: decommission runbook for deprecated puce Vercel project + orphaned Neon DB; docs only, no deletes, no schema | session:grok |
| 2026-07-23T03:16Z | issue-22 | #22: Luma publish + RSVP webhook leads + Meetup ICS feed (MEETUP_ICS_URL env); EventIntegration/config; no Lead model (DomainEvent); Meetup member/karma left for #279; schema: none | session:grok |
| 2026-07-23T03:15Z | issue-103 | #103: broader WCAG 2.1 AA automated audit pass + human SR checklist; public/organizer key pages; avoid re-touch a11y-batch-403-405 files unless audit surfaces new issues; no schema | session:grok |
| 2026-07-23T03:19Z | issue-81 | #81 HubSpot CRM adapter behind CrmAdapter (#47/#431 dep); HUBSPOT_API_KEY/ACCESS_TOKEN env-gated; catalog entry; no schema | session:grok |
| 2026-07-23T04:00Z | issue-80 | #80: FieldMapping model + admin mapping UI + apply-mapping engine + env-gated Beehiiv sync path (schema: FieldMapping, FieldMappingDirection, FieldMappingTargetKind); not #79 embed | session:grok |
| 2026-07-23T03:21Z | issue-279 | #279: Meetup Pro GraphQL member link + meetups-attended import + karma; MeetupMemberLink schema; env-gated MEETUP_ACCESS_TOKEN; no publish/RSVP (#22) | session:grok |
| 2026-07-23T03:22Z | issue-82 | #82 Salesforce CRM adapter (Campaign members, Bulk API) behind CrmAdapter (#47/#431 dep); SALESFORCE_CLIENT_ID/SECRET/REFRESH_TOKEN/INSTANCE_URL env-gated; catalog entry; no schema | session:grok |
| 2026-07-23T03:22Z | issue-8 | #8 seating charts: SeatingChart+Seat+SeatAssignment (schema); organizer layout/assign UI; attendee my-seat view; reuses booth geometry pattern; no deps | session:grok |
| 2026-07-23T03:23Z | issue-7 | #7 theme library: 3–4 design-token presets (Launchpad/dark/minimal/corporate) + picker in organizer branding settings; no schema; no section reordering (leave event-page-config-318); no custom CSS field | session:grok |
| 2026-07-23T03:23Z | issue-9 | #9 hotel/travel block: schema EventHotelBlock + Event.travelTips; organizer settings tab; public /events/[slug]/travel (hidden if empty); no deps | session:grok |
| 2026-07-23T03:29Z | issue-447 | #447: revenue-realization + revenue-summary + registration-velocity report defs under src/lib/reports/definitions/; gen:reports only; no schema | session:grok |
| 2026-07-23T03:36Z | issue-451 | #451 durable Inngest job queue: broadcast fan-out + heavy export/report jobs + pattern docs; extend src/inngest/*; no new job runner; schema only if additive job status needed | session:grok |
| 2026-07-23T03:45Z | issue-142 | #142 certificates of attendance PDF: Event cert settings (schema additive), generator lib + PDF dep, download route, confirmation/me UI, organizer settings toggle/title/signatory, optional email; no CE tracking | session:grok |
| 2026-07-23T03:47Z | issue-165 | #165 AI recap pipeline intake: schema SessionTranscript + SessionTranscriptSource; lib/session-transcript*; schedule session modal attach/replace/remove; Fireflies import (env-gated); no auto-publish; foundation for #166/#167 | session:grok |
| 2026-07-23T03:48Z | issue-60 | #60: Session.isFeatured+featuredOrder + track featured widgets + public track widgets API + embed-friendly widgets; schema: Session.isFeatured, Session.featuredOrder additive | session:grok |
| 2026-07-23T16:34Z | issue-510 | #510: remove Math.random fallback in generateReferralCode; use node:crypto randomBytes; tests; no schema | session:grok |

## Recently merged

- 2026-07-24 — #617 ci: speed Actions (npm reinstall, shallow clone, e2e shards, concurrency)
- 2026-07-24 — #610 revert(esp): remove Beehiiv Community integration (#21)
- 2026-07-23 — #609 docs(design): batch schema plan for next fleet wave
- 2026-07-23 — #603 ci: event-driven PR auto-merge (no polling)
- 2026-07-23 — #601 ci(schema): rehearse migrations on a Neon branch before prod push (#585) (closes #585)
- 2026-07-23 — #596 test(authz): role-based route-guard matrix e2e (#588) (closes #588)
- 2026-07-23 — #595 feat(observability): env-gated Sentry error tracking (#589) (closes #589)
- 2026-07-23 — #590 ci+dco: independent quality/e2e jobs + prepare-commit-msg sign-off (#586, #587) (closes #586, #587)
- 2026-07-23 — #584 fix(e2e): repair build-e2e failures on main
- 2026-07-23 — #577 fix(lint): clear ESLint errors failing the quality gate on main
- 2026-07-23 — #575 ci(security): fix Security gate job permissions and action versions
- 2026-07-23 — #574 docs(release): version pinning model, gating matrix, reference implementation (#464, #465, #466) (closes #464, #465, #466)
- 2026-07-23 — #573 docs(release): core package boundary + versioning/changelog scheme (#456, #458) (closes #456, #458)
- 2026-07-23 — #572 docs(design): durable job queue evaluation and adoption plan (#451) (closes #451)
- 2026-07-23 — #571 docs(release): migration safety checklist + staged promotion pipeline (#460, #462) (closes #460, #462)
- 2026-07-23 — #569 feat: role-aware morning brief (in-app + email/SMS) (#68) (closes #68)
- 2026-07-23 — #567 feat: public status page + readiness probes (#10) (closes #10)
- 2026-07-23 — #566 fix(security): crypto-random Invoice/GroupOrder access tokens (#507) (closes #507)
- 2026-07-23 — #565 feat(db): hot-path indexes + pooler URL for 10k scale (#449) (closes #449)
- 2026-07-23 — #564 feat(messaging): sponsors + volunteers in broadcast audience (#178) (closes #178)

