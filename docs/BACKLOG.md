# Conference OS — Living Backlog

Canonical tracker for bugs, feature requests, and decisions. Agents: append, never silently delete; move items between sections with a date. Export to GitHub Issues once the build is green (`gh issue create` per item, label = section).

Status: 🔴 open · 🟡 in progress · 🟢 done · ⚪ parked

## Bugs (from Phase 0 recon, 2026-07-17)

| ID | Sev | Status | Item |
|----|-----|--------|------|
| B-1 | CRITICAL | 🟢 | Demo-auth bypass: missing/placeholder Clerk keys → everyone is admin (`src/lib/auth.ts`, `src/middleware.ts`). Must fail closed. Fixed 2026-07-17: both files redirect to `/setup-required` when unconfigured; `getCurrentUser` returns null. |
| B-2 | HIGH | 🟢 | Build broken: 118 tsc errors — untracked pages reference phantom Prisma models (`sessionReview`, `auditLog`, `eventTheme`, `speakerDeadline`, `Event.githubRepo`) and uninstalled shadcn/ui components. Fixed 2026-07-17 (see S-2). |
| B-3 | HIGH | 🔴 | No `prisma/migrations/` — schema drift risk against live Neon DB; dev and prod share one database. Create Neon dev branch + migration baseline. |
| B-4 | MED | 🔴 | No `vercel.json` → `api/comms/ticklers` cron endpoint is never invoked. Superseded by Inngest plan. |
| B-5 | MED | 🔴 | `prisma/seed.ts` is destructive (deleteMany on everything) and `.env` points at the production Neon DB — running `npm run seed` today would wipe live data. Guard: refuse to run when `DATABASE_URL` matches prod, or require `--force`. |
| B-6 | LOW | 🔴 | `GETTING_STARTED.md`/`FEATURES.md`/`DOCUMENTATION.md` describe unbuilt features (volunteers, themes, networking, audit trail) — misleading for agents. Regenerate after stabilize. |
| B-7 | LOW | 🟢 | Seed venue was fictional Austin CC → replaced with Raleigh Convention Center (2027) + Durham Convention Center (2026 archive). |

## Phase gate 0 — Stabilize (blocks everything)

| ID | Status | Item |
|----|--------|------|
| S-1 | 🟢 | Fix B-1 (fail-closed auth) |
| S-2 | 🟢 | Add SessionReview, AuditLog models; install shadcn/ui; park theme/backups/auth-settings pages; rewrite ticklers against AssetDeadline → tsc clean, `next build` green. Done 2026-07-17: `npx tsc --noEmit` 0 errors, `npm run lint` 0 errors/57 pre-existing warnings, `npm run build` succeeds, `npx vitest run` 8 passed/47 todo. |
| S-3 | 🟢 | Neon dev branch + `prisma migrate dev --name baseline`; split dev/prod DATABASE_URL. Done 2026-07-17: `dev` branch created (`br-lingering-voice-am37y81a`), baseline migration committed at `prisma/migrations/20260717023105_baseline/`, local `.env`/`.env.local` repointed at dev, seed guard added to `prisma/seed.ts` (refuses on production host unless `SEED_FORCE=1`). Production (`main`) has never run a Prisma migration — see runbook §1 for the one-time `migrate resolve` step needed before `migrate deploy` is safe to point at it. |
| S-4 | 🟡 | Seeder: RCC/DCC venues + real 2026 archive (83 speakers, 64 sessions) done, reseeded + verified against the new `dev` branch 2026-07-17 (8 DCC rooms, spot-checked 3 sessions for room+time correctness — 1 of 64 sessions has no room assigned, a workshop, likely intentional but flagging in case it's a seed-data gap); still need SMS fixtures, ratings, testimonials, albums, mixed opt-in states (schema-delta §I) |
| S-5 | 🔴 | Wire Inngest + hello-world function; delete cron assumptions |
| S-6 | 🔴 | CI: GitHub Actions — typecheck, build, `npm audit`, Lighthouse CI budgets |

## Feature requests (Mark, 2026-07-17 session) — all specced in docs/marketing-site-and-profiles-spec.md + schema-delta.md

| ID | Pri | Status | Item | Schema |
|----|-----|--------|------|--------|
| F-1 | P0 | 🔴 | SMS engagement suite (handoff doc: router, broadcasts, opt-in, reminders, ratings, testimonials) | §B,C,E |
| F-2 | P0 | 🔴 | Org home at `/` (allthingsai.org format) + `/organizer` rename + event marketing pages w/ hero, featured speakers, sponsor marquee | §J,O |
| F-3 | P0 | 🔴 | Multi-event showcase: `/2026` archive pages (recap: speakers, slides, recordings) | §O |
| F-4 | P0 | 🔴 | Agent-native layer: one service layer, Zod boundaries, optimistic locking, idempotency keys, audit log, domain-event outbox + Inngest | §G |
| F-5 | P1 | 🔴 | Speaker + sponsor profile pages; SpeakerProfile model; featured curation | §K |
| F-6 | P1 | 🔴 | Asset deadlines (slides/logos/blurbs/…) w/ 7/3/1 reminders | §L |
| F-7 | P1 | 🔴 | Sponsor attendee rosters (required: first, last, company, title, email) + invite/reminder loop | §M |
| F-8 | P1 | 🔴 | OAuth for all members (Clerk) + permissions interface; roles incl. READ_ONLY admin; Clerk MFA required (enforced, not just available) for ADMIN/OWNER roles (Mark, 2026-07-17) | §P |
| F-9 | P1 | 🔴 | Badges: attendee/speaker/sponsor/organizer, QR, bulk + on-demand print | §P |
| F-10 | P1 | 🔴 | SEO/AEO on every page + SeoSettings; JSON-LD Event/Person/Organization/FAQPage; llms.txt | §Q |
| F-11 | P1 | 🔴 | Page-load optimization program (ISR/PPR, image/font, LHCI budgets) | — |
| F-12 | P1 | 🔴 | Umami analytics + custom goals | §S |
| F-13 | P1 | 🔴 | Campaign landing pages `/go/[slug]` as settings | §R |
| F-14 | P1 | 🔴 | Community partners directory + delegated profile editing (LEADER/EDITOR) | §N |
| F-15 | P1 | 🔴 | Knowledge base + local chatbot; escalation → email inquiry + Monday.com ticket | §T |
| F-16 | P1 | 🔴 | Speaker notification process (required: email, title, bio, socials) + shareable speaker social cards (@vercel/og) | §U |
| F-17 | P1 | 🔴 | Reporting interface (funnel/UTM, revenue, attendance, sponsor ROI, catering, NPS) + NL querying | — |
| F-18 | P1 | 🔴 | Integrations page — priority order: (1) Beehiiv ESP [primary, provider code exists], (2) Monday.com [PM + CRM: support tickets, lead targets, volunteer sync], (3) Mailchimp [secondary ESP, code exists], Meetup.com feed, signed outbound webhooks. LATER (behind webhook fallback until asked): Asana, HubSpot, Salesforce | §T |
| F-19 | P2 | 🔴 | Photo albums per year + highlights on archive pages; attendee photo submissions w/ staff approval | §T |
| F-20 | P2 | 🔴 | Testimonials from profiles + display-on-profile toggle | §T |
| F-21 | P2 | 🔴 | Staff notes on all profiles (internal, append-only) | §T |
| F-22 | P2 | 🔴 | Dietary preferences at registration + catering report (sensitive PII handling) | §T |
| F-23 | P2 | 🔴 | Booth-picking map for sponsors (draw inventory on expo plan, tier-filtered, transactional holds) | §V |
| F-24 | P1 | 🔴 | In-app help for all settings/fields (docs-as-data → tooltips + docs + agent context) | — |
| F-25 | P1 | 🔴 | Agent-operable docs: runbooks per admin task, llms.txt, .md endpoints, MCP write-tools w/ dry-run | — |
| F-26 | P2 | 🔴 | Policies management in /organizer; footer renders from EventPolicy + built-ins | exists |
| F-27 | P2 | 🔴 | Venue maps (attendee-facing, pinch-zoom) + room→map links | §F |
| F-28 | P1 | 🔴 | Check-in kiosk mode for tablets + Brother QL badge printing (Eventbrite-class hardware: QL-820NWB/810W, 62mm/60×86mm) | §W |
| F-29 | P2 | 🔴 | Booth-traffic toolkit: expo passport, demo drops, session→booth SMS funnels, concierge routing, lead-scan raffle, booth analytics (see spec) | — |
| F-30 | P1 | 🔴 | Lead systems sync: Lead capture (badge scans, campaigns, chatbot) → Monday/Beehiiv/webhook/CSV targets first; HubSpot/Salesforce/Asana as later providers, per-sponsor + organizer level, Inngest delivery w/ retries. Capture UI = installable PWA `/scan` (offline queue, magic-link booth-staff access, consent step) — no app store | §X |
| F-31 | P1 | 🔴 | Group/corporate registration: buy N seats in one Stripe Checkout, assign names later via claim links (same rails as sponsor rosters); self-serve ticket transfer | — |
| F-32 | P1 | 🔴 | Feature flags: per-event + org-level toggles for all extra features, /organizer Features page, server-side enforcement | §Y |
| F-33 | P1 | 🔴 | Code of Conduct page + incident reporting (web + SMS keyword) with GROUP TEXT alert to on-duty staff, CLAIM-to-assign, 5-min escalation | §Z |
| F-34 | P0 | 🔴 | Install bootstrap: .env.example + `npm run bootstrap` doctor + docs/runbooks/production-setup.md (shipped 2026-07-17 — wire into CI) | — |
| F-35 | P1 | 🔴 | Sponsor contracts: template/PDF + click-wrap e-sign in portal (immutable stamped copy), reminders, payment gating; benefits auto-instantiated from tier with fulfillment tracking + "what you get" outline on the sponsor's logged-in page | §AA |
| F-36 | P2 | 🔴 | Virtual booths on sponsor pages: intro video, gallery, links, resources, embedded lead-capture form (Lead source VIRTUAL_BOOTH → lead sync); persists in archive mode | §AB |
| F-37 | P1 | 🔴 | PostHog integration: funnels (registration/checkout drop-off), session replay w/ PII masking, error tracking, A/B experiments for campaign pages; server-side capture for purchase events | §S |
| F-38 | P1 | 🔴 | AI inquiry analysis (existing ANTHROPIC_API_KEY): auto-triage all inbound inquiries — category, sentiment, urgency, summary, suggested reply draft (human-approved, never auto-sent); unified /organizer inbox; weekly themes digest → KB gap flags | §AC |
| F-39 | P1 | 🔴 | Lead-capture authentication: signed short-lived BoothStaffTokens (revocable, sponsor-bound, device-bound), idempotent offline replay, rate limits + anomaly alerts | §X.1 |
| F-40 | P1 | 🔴 | Complete test generation: spec suite per schema-delta section (todos), matrix expansion (roles×surfaces, keywords×contexts, flags×pages), adversarial test generation on every Tier C merge | — |
| F-41 | P1 | 🔴 | About page: agent-authored, search-optimized (Organization JSON-LD, direct-answer first paragraph, question-format H2s), included in Lighthouse CI budget URLs (perf ≥0.85, a11y ≥0.95, SEO ≥0.95) | — |
| F-42 | P1 | 🔴 | System health page: /api/health + /api/health/deep + /organizer/health dashboard (service probes, queue depths, webhook failure rates, alerting via staff group text) | §AD |
| F-43 | P2 | 🔴 | Conference socials + hashtags (event socials set, share buttons w/ hashtags, optional social wall flag) + on-site info card in attendee PWA (Wi-Fi tap-to-copy, venue, emergency, help desk) for checked-in attendees | §AE |
| F-44 | P0 | 🔴 | Staging vs production environments: dedicated staging Vercel deployment + Neon `staging` branch + test Stripe/Twilio creds; NEXT_PUBLIC_APP_ENV drives noindex + staging banner + seed permission + relaxed limits; promote-to-prod = merge main, never data copy | runbook §1.5 |
| F-45 | P2 | 🔴 | Travel planner: conference hotels, parking, local restaurants — autogenerated, same Launchpad theme as marketing site (Mark, 2026-07-17) | new |

## Model-tier delegation map (who builds what)

Tier A = cheap/Haiku-class (well-specified mechanical work, tests define done) · Tier B = mid/Sonnet-class (standard features) · Tier C = top-tier only (money, consent, security, architecture — never delegated).

- **Tier A:** migrations from schema-delta (§ all), CRUD forms + settings pages (F-22, F-26, F-32 UI, F-13 sections editor), spec-suite generation (F-40 step 1), ICS export, seed extensions (S-4 remainder), docs/runbooks + in-app help content (F-24/F-25 authoring), SEO metadata plumbing (F-10 defaults), badge PDF templates (F-9), About page draft (F-41), photo album CRUD (F-19), staff notes (F-21), KB CRUD (F-15 KB part).
- **Tier B:** marketing site sections + directories (F-2/F-3/F-5), dashboards + reports UI (F-17), campaign pages (F-13), virtual booths (F-36), booth picker UI (F-23), kiosk UI (F-28), PWA scan app UI (F-30 capture), profile testimonials (F-20), community partners (F-14), speaker cards generator (F-16 cards), Umami/PostHog wiring (F-12/F-37), chatbot KB grounding (F-15), health dashboard UI (F-42 UI).
- **Tier C (never delegated):** SMS router + all consent/STOP logic (F-1), reminder/broadcast scheduling + Inngest idempotency (F-4/F-6/F-7 sends), auth fail-closed + permissions enforcement (S-1, F-8), lead-capture token design (F-39), contract e-sign integrity (F-35), Stripe/group-reg money paths (F-31), upload security, webhook signature validation, incident alerting (F-33 alert path), health deep-probe design (F-42 probes), all of Phase 9 security, review of every Tier A/B branch.

## From research (docs/research/feature-gaps.md + platform-reviews.md) — not yet committed to scope

| ID | Pri | Item | Why |
|----|-----|------|-----|
| R-1 | HIGH | ~~Sponsor lead capture~~ → folded into F-30 lead sync | #1 sponsor-ROI feature; we already have QR badges |
| R-2 | HIGH | Session capacity/RSVP/waitlists + door attendance scans | Fire-code + the per-session data sponsors want |
| R-3 | HIGH | Live in-session Q&A + polling (Slido-class) | Cheap; feeds recaps; SMS doesn't cover in-room |
| R-4 | HIGH | AI matchmaking + bookable 1:1 meetings | #1 attendee reason to attend; AI-native differentiator |
| R-5 | HIGH | AI session summaries/transcripts/highlight clips | Recap pages become year-round content engine |
| R-6 | HIGH | ~~Check-in kiosk + on-demand badge printing~~ → promoted to F-28 | 5-min vs 45-min entry line at 1–2k scale |
| R-7 | HIGH | ~~Group/corporate registration~~ → promoted to F-31 | Business audience buys in teams |
| R-8 | MED | Gamification passport / leaderboard (sellable to sponsors) | Booth traffic driver |
| R-9 | MED | Run-of-show + volunteer/staff shift management | Makes us the day-of OS |
| R-10 | MED | Referral/ambassador tracked links (speakers as channel) | Near-free revenue lift |
| R-11 | MED | ~~CoC incident reporting~~ → promoted to F-33 (w/ staff group-text alerts) | Community credibility; rides existing rails |
| R-12 | MED | Organizer-side schedule conflict engine (speaker clashes, double-booking) | Classic failure prevented |
| R-13 | MED | Live captioning integration | Accessibility + EAA/ADA expectations |
| R-14 | LOW | Certificates of attendance; hotel block page; wearables — parked | Low value at this scale |

## Implicit requirements (things not explicitly asked for that the platform must handle)

| ID | Item | Why it bites if skipped |
|----|------|------------------------|
| I-1 | Sales tax on tickets (NC + Stripe Tax) | Tickets in NC are taxable; retroactive tax bills hurt |
| I-2 | Privacy policy + cookie consent + data retention schedule (GDPR/CCPA-lite) | PostHog replay + analytics + PII require disclosure; retention policy needed for deletion path |
| I-3 | Photo/recording consent at registration (already have photoPolicy field) + speaker recording release | Publishing recordings/photos without releases is a rights problem |
| I-4 | Email deliverability: SPF/DKIM/DMARC + warm-up before big sends | First 2k-recipient blast from a cold domain lands in spam |
| I-5 | Backups + tested restore (Neon PITR) + pre-event backup drill | The week-of failure mode with no rehearsed restore |
| I-6 | Error tracking + alerting (PostHog error tracking or Sentry) with event-week on-call plan | "Bulletproof" requires knowing it broke before attendees tweet it |
| I-7 | Rate limiting on ALL public POST endpoints (forms, chat, ratings) | Spam + Twilio/Anthropic spend abuse |
| I-8 | WCAG 2.1 AA as policy (axe + Lighthouse gates exist; manual screen-reader pass pre-launch) | Legal exposure + it's the right thing |
| I-9 | ~~Staging environment~~ → promoted to F-44 | Testing SMS against real numbers is how accidents happen |
| I-10 | Data export for attendees (their own data) + admin full export | No-lock-in principle applies to us too |
| I-11 | Minors policy (conference is 18+? state it) | COPPA/child-safety ambiguity in registration |
| I-12 | Domain/DNS plan (allthingsai.org vs conference-os domain, redirects, email subdomain) | SEO + deliverability depend on getting this right once |
| I-13 | Legal pages versioning (policy edits are audited; registrants agreed to WHICH version) | Consent disputes need the version shown at signup |
| I-14 | Encryption at rest for sensitive fields (dietary/PII, contracts, lead-capture tokens, BoothStaffTokens) — minimal-access unlock, not just disk-level DB encryption (Mark, 2026-07-17) | PII + consent data warrants defense in depth beyond Neon's at-rest disk encryption |

## Category positioning (from platform-reviews research) — product principles

1. Trust-first commercial model: public pricing, no auto-renew traps, one-click full data export (the category's worst reviews are billing/lock-in).
2. Agent-run event ops: scaffold an event from a prompt; propagate schedule changes everywhere in one action.
3. Attendee-respecting engagement: quiet-by-default notifications (Whova's spam is the top attendee complaint), zero platform self-promotion.
4. Luma-grade polish + conference depth: the 1–2k tech-conference gap nobody serves.
5. Day-of reliability: load-test the 9am-keynote spike; offline-capable agenda; status page.

## Decisions log

- 2026-07-17 (final): Integration priority: Beehiiv = primary ESP, Mailchimp = secondary; Monday.com = PM + CRM now; Asana, HubSpot, Salesforce = later options (generic signed webhooks cover them until built). Staging environment promoted to F-44/P0 (Queue 1.7).
- 2026-07-17 (prod-setup session): Registration stays NATIVE with Stripe Checkout for the payment leg only (current architecture). "Straight to Stripe" (Payment Links) rejected: loses group registration/seat claims, rosters, SMS opt-in + dietary capture at registration, discount/scholarship logic, badges, and data ownership — the exact lock-in the review research warns about. Group reg (F-31) = quantity purchase in one Checkout session → buyer assigns seats via claim links (same rails as sponsor rosters). Lead capture = PWA, no app store. Extra features ship behind per-event feature flags (§Y).
- 2026-07-17: Default venue RCC (2027 upcoming); DCC hosts 2026 archive w/ real ATA speakers/sessions. Event bus = transactional outbox + Inngest (NOT GitHub Actions; GHA = CI only). Admin lives at `/organizer`. Docs-as-data for in-app help. UX gate = ui-ux-pro-max skill review. Backlog lives here until GitHub Issues export.
- 2026-07-17 (execution session): Queue 1 started. 1.0 done — architect session's uncommitted work committed on branch `stabilize/queue-1-2026-07-17` (commit b8d1f5a), `.clerk/`/`.claude/`/stray tarball gitignored. 1.1–1.7 blocked on this session's environment: executed via the desktop device-bridge (no direct network egress — `npm install`/`prisma migrate`/`vercel`/`neon` CLI/`git push` all fail), and `node_modules` here is already stale against `package.json` (missing `typescript`, `vitest`, `@playwright/test` etc., so `tsc`/`vitest`/`build` can't even run to baseline) — so no Queue 1 DoD can be verified from here without real network. Recommended fix: run this task in Cowork's "on your computer" mode (Settings → Cowork or the "Run this task" picker) so npm/git/tsc/vitest/vercel/neon all have real network and Mark's existing local auth. Local git also throws `Operation not permitted` unlinking `.git/index.lock` and object temp files on every command (mounted-folder restriction, worked around here via move-not-delete) — matches the known trigger for switching to on-computer execution.
- 2026-07-17 (Mark, mid-Queue-1): Reconfirmed as a hard bar, not just nice-to-have — every page fast + 100% accessible (a11y). Already the plan via F-11 (page-load optimization, ISR/PPR, image/font, LHCI budgets), I-8 (WCAG 2.1 AA policy, axe + Lighthouse CI gates), and lighthouserc.json (perf ≥0.85, a11y ≥0.95). Raising the a11y Lighthouse budget target to 1.0 (from ≥0.95) once CI is live (1.5) to hold the line, not just gate it.
- 2026-07-17 (Mark, mid-Queue-1): New security bar — encrypt sensitive data at rest where feasible (minimal-access unlock), and require 2FA/MFA for ADMIN/OWNER roles. Logged as I-14 (encryption at rest) and folded into F-8 (2FA enforced via Clerk MFA for ADMIN/OWNER at minimum) below; not implemented in Queue 1 — Queue 1 is auth fail-closed only, this is real architecture work for Phase 9 / F-8.
- 2026-07-17 (Mark, mid-Queue-1): Requested "All code copyrighted Mark R. Hinkle 2026, All Rights Reserved" in every file. Flagging before bulk-applying: this contradicts the product's current "open source" positioning (root layout.tsx metadata, README/DOCUMENTATION describe it as an open-source platform; BACKLOG category positioning also assumes it). All-rights-reserved headers on every file read as proprietary, not open source — need to know which one is actually true before stamping hundreds of files. Deferred as F-46 (bulk copyright header pass) pending that call; not done in Queue 1 to keep focus on stabilize.
- 2026-07-17 (Mark, mid-Queue-1): Wants a logo for ConferenceOS in the admin/backend UI. Logged as F-47 (design asset, not code — needs a design pass, not Queue 1 scope).
- 2026-07-17 (execution session, 1.2c): Parked features deleted per NEXT.md 1.2c: admin/backups (+backups-client.tsx), admin/auth-settings, admin/events/[slug]/theme (+theme-editor-client.tsx), api/admin/backup/route.ts, and src/lib/github.ts (dead code once backup route was gone — nothing else imported it). None had a real Prisma model backing them (EventTheme/Event.githubRepo were never built per schema-delta §A.4/§A.5). Also fixed new-event-form.tsx's import of createEvent — it pointed at a nonexistent `@/app/(admin)/admin/actions`; the real implementation already existed locally at `events/new/actions.ts`, just wired to the wrong path.
- 2026-07-17 (execution session, 1.2b): Added SessionReview + AuditLog to prisma/schema.prisma per schema-delta §A, plus `Session.reviews` back-relation. One deviation from §A.1 as literally written: added `SessionReview.clerkUserId String?` (not in the doc) because the existing public review-submission endpoint (`api/v1/.../sessions/[id]/reviews`) uses it to block a signed-in user from submitting two reviews for the same session — dropping it would silently remove that duplicate-prevention check. Everything else matches §A.1/§A.2 exactly (status enum not isApproved boolean, isHighlighted not isHighlight, attendeeName not reviewerName). Also adapted mcp-server.ts's AuditLog write, and the two reviews routes + reviews-client.tsx, to the real field names — they were written against a different, never-built shape (performedBy/targetType/targetId; isApproved/isHighlight/reviewerName).
- 2026-07-17 (Mark, mid-Queue-1): Elaborated F-13 (campaign landing pages): wants 5 of them as ad-campaign options, conversion-best-practices layout (social proof, event value prop), and a written messaging brief sourced from AllThingsAi.org's actual copy/positioning to use as the source of truth across the site (not just the landing pages). Not started — F-13 is Queue 3 (marketing site), and Queue 1 stabilize runs to completion first per NEXT.md ordering. Flagging as the first thing to pick up when Queue 3 opens.
- 2026-07-17 (Mark, mid-Queue-1): Confirmed/elaborated speaker-selection notifications + ticklers (F-6/§L: AssetDeadline reminders continue up to the hard due date) — start email-only, add SMS later (already the plan: "email always; SMS when opted in"). Also wants a CRM escalation path "should there be a problem" for both speakers and sponsors — this is F-18's Monday.com integration (support tickets) already in scope; noting explicitly that escalation applies to speaker AND sponsor asset-deadline problems, not just general support. No schema change needed — folds into existing F-6/F-16/F-18.
- 2026-07-17 (Mark, mid-Queue-1): New requirement — attendee-facing mobile/PWA experience, distinct from F-30's booth-staff scan PWA. Gated: no saves/state persistence until the attendee signs in via Clerk OAuth. Once logged in, shows their ticket as proof-of-purchase, plus the ability to generate a receipt (for employer expense reports or continuing-education credit). Logged as F-48; not started — needs its own spec pass (where receipts come from — Stripe already has invoices/receipts; may just need a branded wrapper page pulling from Stripe rather than a new PDF generator).
- 2026-07-17 (Mark, mid-Queue-1): Confirmed the north-star: point an agent at this repo and have it build/deploy end-to-end, walking the human through whatever credentials/accounts are still needed. That's exactly the agent-native pillar already scoped (F-4 service layer, F-25 agent-operable docs/MCP write-tools, F-34 bootstrap doctor + production-setup runbook) — this session is itself a live test of that loop via the MCP server + npm run bootstrap. No new backlog item; noting the confirmation and that F-25 (MCP write-tools with dry-run, not just the current read-only tools) is the piece most worth prioritizing once Queue 1 stabilizes, since it's what would let a future agent actually configure things (not just read them).
- 2026-07-17 (execution session, 1.2e): Two more schema additions beyond schema-delta, both filling gaps for code that was already built and wired in: `EventStatus.COMING_SOON` (the create-event form's status dropdown already offers it) and `Event.earlyAccessEmails String[]` (backs the coming-soon waitlist at api/events/[eventSlug]/notify, which already existed untracked). Also dropped `Event.iconUrl`/`Event.logoUrl`/`Event.networkingEnabled` references in icon.tsx and sitemap.ts instead of adding fields — no schema or code anywhere else backs a per-event icon or the networking directory (architecture-notes.md already flagged networking as parked), so those were dead/aspirational references, not real gaps.
- 2026-07-17 (execution session, 1.2 finish): Closed out S-2/B-2. Drove `npm run lint` from 27 errors/57 warnings to 0 errors (warnings left as pre-existing debt — none block the build); replaced remaining `any` casts with real Prisma/enum types across schedule-builder, virtual-manager, scholarships, tickets, cfp actions, esp/sync, stripe, reports pages; refactored cfp-management-client's useEffect+setState into derived useMemo state (React's `set-state-in-effect` lint rule). Two real bugs surfaced and fixed along the way, not just type theater: (1) `ClerkProviderWrapper` gated `isClerkConfigured` on `typeof window !== 'undefined'`, which made the server-rendered/prerendered output skip `<ClerkProvider>` unconditionally (even with real keys) — this is why `npm run build` crashed prerendering `/setup` with "useUser can only be used within ClerkProvider"; fixed by dropping the window check (NEXT_PUBLIC_* vars are inlined server+client at build time) and splitting `/setup/page.tsx` into a server-side fail-closed gate (redirects to `/setup-required` when Clerk isn't configured, matching src/lib/auth.ts's pattern) plus a new `setup-client.tsx` that only mounts when Clerk is actually available. (2) `src/lib/esp/sync.ts`'s `EspSync.create` calls wrote `eventId: registration.event.slug` (a slug, not the FK) into a field that should hold `Event.id` — fixed by selecting `event.id` and using it; also replaced a nonsensical `(error as any)?.registration?.event?.slug` fallback (registration was never on the thrown error) with a real `eventContext` captured before the try/catch's scope boundary. Also fixed three API route handlers still on the pre-Next-16 sync `{ params: { id } }` shape (`api/admin/reviews/[id]`, `api/events/[eventSlug]/notify`, `api/events/[eventSlug]/tickets/validate-discount`, `api/v1/events/[slug]/sessions/[id]/reviews`) — `next build`'s route type-check (not plain `tsc --noEmit`) is what catches these, so this class of bug won't be visible from `tsc` alone in future PRs. Verified: `npx tsc --noEmit` 0 errors, `npm run lint` 0 errors, `npm run build` succeeds (all routes compile, `/setup` + `/setup-required` prerender as static), `npx vitest run` 8 passed / 47 todo / 1 skipped. Ready to commit as 1.2.
