# Marketing Site, Profiles, Asset Deadlines & Sponsor Rosters — Spec

Added 2026-07-17 per Mark. Extends the SMS-suite build plan; schema additions are in `schema-delta.md` §J–M.

## 1. Public site: marketing + conference in one

Each event's public site (`/[eventSlug]`) defaults to the All Things AI look and works as a marketing site year-round, not just a conference brochure.

**Default theme ("Launchpad")** — modeled on allthingsai.org: dark space-motif hero over a light body, Nebula Blue `#307fe2` primary, Rocket Orange `#ef8b39` accent. Ships as the built-in default in the theme system (this revives the parked `EventTheme` work in minimal form: a design-token JSON per event with one strong default, not a full visual editor yet).

**Homepage sections (top to bottom), all data-driven and individually toggleable per event:**

1. **Hero** — event name, dates, venue city, headline + subhead (editable), background image, primary CTA (Register / Get Notified depending on `ticketSaleOpen`), secondary CTA (CFP / Newsletter). Countdown timer when a start date is set.
2. **Stats bar** — attendees, speakers, sessions, sponsors from prior/current event (editable overrides).
3. **Featured speakers** — curated grid of 4–8 speaker cards (photo, name, title, company, talk title), "See all speakers" CTA. Curated via `isFeatured` + display order in admin.
4. **Sponsor scroller** — infinite marquee of sponsor logos (CSS animation, pauses on hover, respects `prefers-reduced-motion`), ordered by tier then `displayOrder`. Links to sponsor pages. "Become a sponsor" CTA.
5. **Value props / Why attend** — editable card section (exists conceptually in event settings sections).
6. **Schedule teaser** — day tabs w/ a few highlighted sessions once published.
7. **FAQ** — existing `FaqItem` model.
8. **Newsletter capture** — existing ESP integration; doubles as marketing-mode primary CTA when registration isn't open.
9. **Footer** — social links, policies, past-event archive links.

**Marketing mode vs. conference mode** is just section emphasis driven by event status: DRAFT/COMING_SOON → hero + newsletter + save-the-date; PUBLISHED → full conference layout. No separate site.

## 2. Speaker pages that sell the speaker

- **`SpeakerProfile` becomes a first-class model** (today speaker data is denormalized onto `Session` and `CfpSubmission`). One profile per human, reusable across events/years: photo, headline title + company, bio, links (LinkedIn, X, website), `clerkUserId` for portal access. CFP acceptance auto-creates/links a profile.
- **Speakers index** — hero strip + searchable card grid (photo-forward cards, hover reveals talk title). Featured speakers pinned first. Returning-speaker badge (profile linked to sessions in >1 event).
- **Speaker detail page** — large photo, bio, social links, their sessions this event (time/room, linked), past talks across events, slides/recording links when available. OG image generated per speaker for social sharing.
- Speakers are always publicly listed (existing decision; attendee directory stays opt-in).

## 3. Sponsor pages that sell the sponsor

- `Sponsor` model gains marketing fields: `blurb` (short, card-length), `descriptionLong`, `tagline`, social links. `EventSponsor` gains `isFeatured` + per-event logo override (exists) + booth info (exists).
- **Sponsors index** — grouped by tier (tier name as section header, logo size by tier per existing `SponsorTier.logoSize`), each card: logo, blurb, link. Marquee on homepage pulls from the same data.
- **Sponsor detail page** — logo, tier badge, long description, website CTA, booth number/location linked to venue map, optionally their speaking sessions.

## 4. Asset deadlines — everyone, not just speakers

Generalize the phantom `SpeakerDeadline` into **`AssetDeadline`** (schema-delta §K): an event-scoped deadline attached to a speaker (CfpSubmission) or a sponsor (EventSponsor), with an asset kind, due date, status, and submission slot.

- **Speaker kinds:** SLIDES (the headline one), HEADSHOT, BIO, AV_NEEDS, TRAVEL, CONFIRMATION.
- **Sponsor kinds:** LOGO, BLURB, BOOTH_GRAPHIC, ATTENDEE_LIST, CONTRACT, CUSTOM.
- Admin bulk-creates deadlines per event ("all confirmed speakers: slides due Mar 1"), sees a status board (pending / submitted / approved / overdue), and can nudge manually.
- **Submission:** speaker/sponsor portals show open deadlines with an upload (UploadThing; same validation rules as venue maps — no SVG for anything that renders inline; sponsor logos accepted as PNG/JPEG/WebP and re-encoded) or URL field. Submitting flips status to SUBMITTED; admin approves.
- **Reminders:** the existing 7/3/1-day cadence, moved off the broken ticklers cron onto Inngest. Channel = email always, SMS additionally when the recipient has a confirmed opt-in. Overdue escalation pings admin daily digest, not the recipient (no nagging past due without a human deciding).

## 5. Sponsor-attached attendees (roster invites)

Sponsors bring people. In the sponsor portal:

- Sponsor adds attendees to their roster — **firstName, lastName, company, title, email: all required** (server-side Zod validation; no partial rows).
- Each roster entry generates an invite email with a claim link tied to the sponsor's comped allocation (`SponsorTier.ticketsIncluded` caps the roster; extra entries require admin approval or become paid registrations).
- Claim link pre-fills registration; completing it links `registrationId` back to the roster row and flips status to REGISTERED.
- **Reminder loop:** unanswered invites get automatic reminders (default: +3 days, +7 days, then stop; configurable per event) via Inngest. Sponsor sees per-person status (Invited / Reminded / Registered) and can trigger one manual re-send per person per week (rate-limited).
- Admin view: roster status across all sponsors, invite → registration conversion per sponsor.
- Dedupe on (eventSponsor, email); an email that's already registered for the event links immediately instead of re-inviting.

## 6. Community partners + delegated profile editing

Community partners (meetups, user groups, nonprofits — unpaid) get their own public directory section, distinct from sponsors:

- `CommunityPartner` per event: name, logo, blurb, description, links, publish toggle, display order (schema-delta §N). Rendered as a "Community Partners" section on the sponsors page (or its own page when the list is long) with the same card treatment, smaller logos.
- **Delegated editing:** a partner's leadership attaches people to maintain the profile. `CommunityPartnerMember` roles: LEADER (can invite/remove members, edit) and EDITOR (edit only). Invite by email → claim link → Clerk-linked account → partner portal access. All edits flow through the same service layer and land in the audit log like any other write.
- Partner assets (logo, blurb) can carry AssetDeadlines (`ownerType PARTNER`) with the same reminder pipeline.

## 7. Default venue

The seeder's default venue is the **Raleigh Convention Center** (500 S Salisbury St, Raleigh, NC 27601 — 500,000 sq ft; 150,000 sq ft exhibit hall; 32,617 sq ft ballroom; ~20 meeting rooms). Seed rooms: Grand Ballroom A–C (main stage, 2,000), Meeting Rooms 201/202 (breakouts), Meeting Room 301 (workshop), Exhibit Hall A (expo). Sources: [raleighconvention.com/the-facility](https://www.raleighconvention.com/the-facility).

## 8. Where this lands in the build plan

- **Phase 2 (Profiles, consent, directory)** absorbs: SpeakerProfile model + speaker pages, sponsor marketing fields + sponsor pages, default Launchpad theme + homepage sections. It was already the profile phase; it grows by roughly a week of agent work.
- **Phase 4 (Reminder scheduler)** absorbs AssetDeadline reminders and roster invite reminders — same Inngest pipeline, different reminder kinds. Marginal cost is small once the pipeline exists.
- **Phase 7 (Admin panel)** absorbs the deadline status board and roster conversion dashboard.
- Tiering: homepage sections, cards, grids, marquee = Tier A/B (well-specified UI). AssetDeadline reminder logic and roster invite/claim flow = Tier B with Tier C review (money and email deliverability touch them). Theme tokens = Tier A.

**Estimate impact: +1 to 1.5 weeks** on top of the ~4 weeks quoted, most of it Tier A/B delegable. Stabilize pass remains the gate for all of it.

---

# Addendum — 2026-07-17 later session (Mark, rapid-fire scope)

All items below are tracked in `docs/BACKLOG.md` and modeled in `docs/schema-delta.md` §O–V.

## Information architecture (revised)

- **`/` = organization home** in the allthingsai.org format (hero "Your Launchpad for AI in Business"-style, save-the-date for the next event, value props, FAQ, newsletter CTA, meetup feed). Backed by `OrgSettings`.
- **`/[eventSlug]`** = event sites; **year slugs (`/2026`)** render COMPLETED events as the **showcase/archive**: speakers, full schedule with slides + recordings, sponsors, photo albums, highlights, testimonials. This is the multi-event CMS — every year keeps its URL forever (SEO compounding).
- **`/organizer`** = the admin console (renamed from `/admin`, redirect kept).
- **`/go/[campaign]`** = conversion-optimized ad landing pages (CampaignPage, §R).

## Accounts, roles, permissions

- OAuth via Clerk (Google, Microsoft, GitHub, LinkedIn) for every member type.
- Permissions interface in `/organizer`: per-event role grid (`EventRole`) — OWNER / ADMIN / **READ_ONLY** (full back-end visibility, zero mutations — for advisors, promoters, board) / STAFF (read + moderation) / REVIEWER / SPEAKER / SPONSOR / PARTNER / ATTENDEE. Enforced in the service layer.
- Badges: printable per-role badge templates (attendee/speaker/sponsor/organizer color bands) with QR from existing check-in codes; bulk PDF export + on-demand print at check-in.

## Content & community

- **Photo albums** per event year (staff-curated) + **highlights** on archive pages (recap video embeds, stats, best sessions). 2025/2026 photo assets exist in the allthingsai-org repo (`client/public/2025/`, `/2026/`) and can be imported.
- **Attendee photo sharing with staff approval**: submissions land in a moderation queue (PENDING → APPROVED renders in the album); EXIF-stripped, re-encoded, no SVG.
- **Testimonials from profiles**: any member can submit a testimonial from their profile page; same moderation queue as SMS testimonials; approved testimonials can display on their public profile and the testimonials wall.
- **Staff notes** on every profile type (attendee, speaker, sponsor, partner, scholarship) — internal only, append-only, audited.
- **Dietary preferences** collected at registration (multi-select + free-text notes); catering aggregate report in `/organizer`; treated as sensitive PII (excluded from default exports; included in deletion path).

## Speakers

- **Speaker notification process** on acceptance: required fields gate (email, title, bio, all social links) before CONFIRMED; gaps auto-create AssetDeadlines with 7/3/1 reminders.
- **Shareable speaker cards**: auto-generated OG (1200×630) + square (1080×1080) images from profile + talk + event theme, via @vercel/og; speakers download from their portal; doubles as the speaker page OG image. Extends to sponsor and session cards.

## Sponsors

- **Booth-picking map** (§V): admin draws booth inventory on the expo floor plan; sponsors pick their space in the portal (tier-filtered, transactional 30-min holds, auto-release). Feeds attendee-facing booth locations.

## Support, help & documentation

- **Knowledge base** (`KbArticle`) powering a public help center per event + the existing AI support chatbot (grounded on KB + FAQ + event data).
- **Chatbot escalation**: creates an email inquiry (Resend) AND a Monday.com CRM ticket with transcript, contact, topic.
- **In-app help for every setting and field**: docs-as-data — one structured help source (MDX/JSON keyed by field ID) compiles to (1) UI tooltips/help panels, (2) the docs site, (3) agent-readable markdown. Per NNG research: constraints as inline hints (never tooltip-only), progressive disclosure for advanced settings, contextual help panels over onboarding tours.
- **Agent-operable documentation** ("any frontier-model agent could administer this"): markdown runbooks per admin task (publish an event, process a refund, run a broadcast, approve photos...) in `docs/runbooks/`, referenced from `/llms.txt`; `.md` endpoints for docs; MCP write-tools with new-hire-quality descriptions, idempotency keys, dry-run mode (per Anthropic/Stripe/Vercel patterns — see `docs/research/best-practices.md`).

## Reporting, analytics & integrations

- **Reporting interface** in `/organizer`: registrations funnel (UTM attribution, abandoned-checkout recovery), ticket revenue, session attendance, SMS engagement, sponsor ROI (roster conversion, lead scans), dietary/catering counts, NPS — extending the existing PromoterReport token-share pattern; plus natural-language querying via the agent (differentiator per review research).
- **Umami** self-hosted analytics: script in root layout, custom goals (register_click, ticket_purchase, newsletter_signup, sms_opt_in, campaign CTA per slug, slides_download).
- **Integrations settings page**: Beehiiv (ESP provider already built — surface it), Monday.com (support tickets, optional volunteer sync), Meetup.com (upcoming meetups feed on org home; API is restricted → ICS/RSS fallback), generic signed outbound webhooks for any CRM; native HubSpot/Salesforce sync tracked in backlog (high value per gap research).

## SEO/AEO & performance (every page)

- JSON-LD everywhere: Event (event pages, all required+recommended fields), Person (speakers), Organization (org home), FAQPage, BreadcrumbList; per-page `SeoSettings` overrides; sitemap index with per-year sitemaps, honest lastmod; past years stay live with "event ended" banners; `/llms.txt` + AI crawlers allowed.
- Performance budget: static/ISR for all public pages, PPR for mixed pages, next/image + next/font, analytics via next/script afterInteractive, Lighthouse CI budgets in GitHub Actions, Vercel Speed Insights RUM. Targets: LCP ≤ 2.5s, INP ≤ 200ms, CLS ≤ 0.1 at p75 mobile.
- Full findings: `docs/research/best-practices.md`.

## Quality gates

- **UX/UI**: every user-facing surface (marketing site, portals, `/organizer`) goes through the `ui-ux-pro-max` skill review before merge; design tokens from the Launchpad theme.
- **Backlog discipline**: `docs/BACKLOG.md` is the living tracker (bugs + feature requests, priority, phase); exportable to GitHub Issues once the repo build is green.

## Booth-traffic toolkit (F-29) — creative levers to drive sponsor booth visits

Everything below rides rails we're already building (QR badges, SMS router, schedule, AI concierge, Umami):

1. **Expo Passport** — personalized stamp card (QR scan at each participating booth); completed cards enter a prize drawing. SMS-native: "Text STAMP <code>" works even with phones out of battery for camera. Leaderboard on venue screens. Sold to sponsors as a package.
2. **Demo drops** — sponsors schedule booth demos as real schedule items (Expo track) so they appear in My Schedule, get T-15 SMS reminders, and show on the venue map. "Live demo at Booth 12 in 10 min — first 20 people get swag" broadcast slots are a sellable, rate-limited inventory (quiet-by-default rules still apply: attendees opt into expo alerts separately).
3. **Session→booth funnels** — when a sponsor's speaker finishes, the T+10 rating SMS appends "Want more? They're at Booth 12 until 4pm." Zero extra cost, high intent.
4. **Concierge routing** — the AI concierge recommends booths by attendee interests/dietary-of-the-mind ("you asked about agent security — Booth 7 is demoing exactly that"), and can book booth office-hours slots (1:1 meeting scheduler at the booth).
5. **Reverse raffle via lead capture** — letting a booth scan your badge = raffle entries; more scans, better odds. Aligns attendee and sponsor incentives; consent-explicit.
6. **Physical anchors as sponsorships** — charging tables, coffee cart, headshot station placed *at* booths, bookable through the sponsor portal as add-ons.
7. **Booth analytics for renewal conversations** — scans, passport completions, demo attendance, funnel conversions per booth in the sponsor dashboard; the renewal pitch writes itself.

Prioritized in BACKLOG as F-29 (passport + demo drops + session funnels first — cheapest, highest traffic).
