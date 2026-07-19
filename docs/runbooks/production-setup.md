# Runbook: Production Setup on Vercel (and any future install)

Audience: a human operator **or an AI agent** standing up Conference OS from scratch. Follow top to bottom; every step is verifiable. Validate at any point with `npm run bootstrap` (add `-- --prod` to enforce production requirements, including live-mode Clerk and Stripe key prefixes). Variable reference: `.env.example`.

Current known deployment: Vercel project `conference-os-vercel` (team `the-aie`), Neon Postgres (us-east-1). As of 2026-07-17 the production deployment is in ERROR state because the build is broken — complete BACKLOG S-1/S-2 before expecting a green deploy.

## 0. Prerequisites

Accounts: Vercel (Pro recommended — cron + faster builds), Neon, Clerk, Stripe, Resend, Twilio (SMS suite), Inngest (jobs), UploadThing (uploads), Anthropic (chatbot), Umami (analytics), Monday.com + HubSpot (optional integrations). GitHub repo: `mrhinkle/conference-os`.

## 1. Database (Neon)

Project: `quiet-dust-32833531` (`neon-aquamarine-mountain`, team `the-aie`, region `aws-us-east-1`). Branches (done 2026-07-17, NEXT.md 1.3):

- `main` (`br-hidden-smoke-amb9efx6`, host `ep-noisy-wildflower-amb4t05z-pooler...`) — **production**. This is what `.env`'s `conferenceos_*` Vercel-pulled vars and the live Vercel deployment point at. Never point local dev at this branch; `prisma/seed.ts` refuses to run against it (host-match guard, `SEED_FORCE=1` to override).
- `dev` (`br-lingering-voice-am37y81a`, host `ep-cold-base-amn573h6-pooler...`) — local development. This is what the committed local `.env`/`.env.local` `DATABASE_URL` point at. Baselined + seeded from here; safe to reset/reseed freely.
- `staging` — not yet created (NEXT.md 1.7).

To get a branch's pooled connection string: `neonctl connection-string --project-id quiet-dust-32833531 --branch <name> --database-name neondb --pooled`.

Baseline migration: `prisma/migrations/20260717023105_baseline/` was generated from the `dev` branch (2026-07-17) and is committed. Production has never run a Prisma migration — its schema was applied by hand/`db push` before this baseline existed, so before pointing `prisma migrate deploy` at `main` for the first time, either (a) run `prisma migrate resolve --applied 20260717023105_baseline` against `main` first (since its schema already matches — verify with `prisma migrate diff` before trusting this), or (b) treat this as a one-time manual verification step, not an automatic `migrate deploy` in CI, until that's confirmed. Don't skip this — running `migrate deploy` blind against a schema Prisma doesn't think has any migration history could error or, worse, attempt to reapply CREATE TABLE statements.

Thereafter, production only ever runs `npx prisma migrate deploy` (Vercel build command: `prisma generate && prisma migrate deploy && next build`); local dev keeps using `prisma migrate dev`.

⚠ `npm run seed` **deletes all data** in every table it touches — dev/staging branches only, never production (BACKLOG B-5; enforced by the guard in `prisma/seed.ts`, not just convention).

## 2. Auth (Clerk)

1. Create application → enable OAuth providers: Google, Microsoft, GitHub, LinkedIn (F-8).
2. Copy `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (pk_live_) + `CLERK_SECRET_KEY` (sk_live_).
3. Add production domain to Clerk allowed origins.
4. ⚠ Until BACKLOG S-1 lands, missing/placeholder keys = demo mode = **everyone is admin**. Never deploy publicly without real keys.
5. Grant yourself admin: Clerk dashboard → user → public metadata → `{"role": "admin"}`.

## 3. Payments (Stripe)

1. Live mode → copy `STRIPE_SECRET_KEY` (`sk_live_...`; test and restricted keys fail the production doctor).
2. Developers → Webhooks → add endpoint `https://<domain>/api/webhooks/stripe`; subscribe to `checkout.session.completed` (+ refund events); copy `STRIPE_WEBHOOK_SECRET`.
3. Test with Stripe CLI against a preview deploy before going live.

## 4. Email (Resend)

1. Verify sending domain (SPF + DKIM records).
2. Create API key → `RESEND_API_KEY`.

## 5. Jobs & events (Inngest) — Phase 1+

1. Create Inngest app → `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`.
2. After the `/api/inngest` route ships, register the deployment URL in the Inngest dashboard.
3. Until then, cron endpoints are guarded by `CRON_SECRET` (`openssl rand -hex 32`).

## 6. SMS (Twilio) — Phase 1+

1. Buy a local 10DLC number → `TWILIO_PHONE_NUMBER` (E.164).
2. **Register A2P 10DLC brand + campaign immediately** — approval takes days to weeks and US delivery is unreliable without it: https://www.twilio.com/docs/messaging/compliance/a2p-10dlc
   Campaign sample messages must include opt-in/STOP language matching our flows.
3. Copy `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`. You may use
   `TWILIO_MESSAGING_SERVICE_SID` instead of a single phone-number sender;
   `TWILIO_FROM_NUMBER` remains a backward-compatible alias for
   `TWILIO_PHONE_NUMBER`.
4. Verify [Twilio's default STOP filtering](https://help.twilio.com/hc/en-us/articles/223134027-Twilio-support-for-opt-out-keywords-SMS-STOP-filtering-)
   or enable Advanced Opt-Out on the Messaging Service before the first send.
   ConferenceOS identifies the event and appends `Reply STOP to unsubscribe` to
   every outbound text. Twilio blocks future sends after a standard opt-out
   keyword; syncing that opt-out into the local preference record remains
   tracked in #50.
5. After the #50 webhook route ships, point the number's inbound webhook at
   `https://<domain>/api/webhooks/twilio` (POST) and status callbacks at
   `/api/webhooks/twilio/status`.

## 7. Uploads, AI, analytics

- UploadThing: create app → `UPLOADTHING_TOKEN`.
- Anthropic: `ANTHROPIC_API_KEY` (chatbot "Aiden").
- Umami: self-host (one-click Vercel template + a small Neon DB, or Umami Cloud) → `NEXT_PUBLIC_UMAMI_SCRIPT_URL`, `NEXT_PUBLIC_UMAMI_WEBSITE_ID`.
- PostHog (product analytics: funnels, session replay, error tracking, experiments): create project at us.posthog.com → `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`. Enable input masking for replays before going live; add server-side capture key later if funnels show ad-block gaps.

## 8. Integrations (optional, feature-gated)

- Slack Incoming Webhook: configured per event in **Settings → Slack**; no
  environment variable required. Follow [the Slack integration runbook](./slack-integration.md)
  to create, validate, test, replace, or revoke the saved webhook credential.
- Beehiiv: `BEEHIIV_API_KEY`, `BEEHIIV_PUBLICATION_ID` (Kit/Mailchimp equivalents if used).
- Monday.com: `MONDAY_API_TOKEN`, `MONDAY_BOARD_ID` (chatbot escalation tickets).
- HubSpot lead sync: private app token with `crm.objects.contacts` write → `HUBSPOT_ACCESS_TOKEN`.
- Per-sponsor lead targets & outbound webhooks are configured in `/organizer → Integrations` (secrets encrypted with `SECRETS_ENCRYPTION_KEY` = `openssl rand -base64 32`).

## 9. Vercel project configuration

1. Project → Settings → Environment Variables: enter everything from `.env.example` (Production scope; put test keys in Preview scope). Never commit secrets.
2. Build command: `prisma generate && prisma migrate deploy && next build`.
3. Domains: attach the real domain; set `NEXT_PUBLIC_APP_URL` to match.
4. Enable Vercel Speed Insights (RUM) + set up Lighthouse CI budgets in GitHub Actions (BACKLOG S-6).
5. Deploy. Verify: `/` renders, `/organizer` requires sign-in, Stripe webhook test event returns 200.

## 10. Post-deploy verification checklist

- [ ] `npm run bootstrap -- --prod` exits 0 (run locally with prod env pulled via `vercel env pull`)
- [ ] Sign in via each OAuth provider
- [ ] `/organizer` blocked for a non-admin account
- [ ] Test ticket purchase end-to-end in Stripe test mode on a preview deploy
- [ ] Registration confirmation email delivered (Resend logs)
- [ ] SMS: send to an opted-in test registration, reply STOP, confirm Twilio
  blocks the next send, and review the failed delivery audit row (local opt-out
  synchronization remains #50)
- [ ] `/2026` archive renders speakers/sessions
- [ ] Sitemap + robots + Event JSON-LD validate (Rich Results Test)
- [ ] Umami records a pageview
- [ ] Feature toggles page reflects intended on/off state per event

## Future installs

This runbook + `.env.example` + `npm run bootstrap` are the install contract. When you add a feature that needs configuration: (1) add the variable to `.env.example` with a [LEVEL] tag, (2) add a check to `scripts/bootstrap.ts`, (3) add its setup step here, (4) if it's toggleable, register it in the feature-flags settings (schema-delta §Y). An agent doing a fresh install should be able to go from `git clone` to green `bootstrap -- --prod` using only this document.

## 11. Staging vs production (F-44)

Three environments, one promotion path:

| | development | staging | production |
|---|---|---|---|
| Where | local | dedicated Vercel deployment (or `staging` branch env scope) | Vercel production |
| DB | Neon `dev` branch | Neon `staging` branch | Neon `production` branch |
| `NEXT_PUBLIC_APP_ENV` | development | staging | production |
| Stripe | sk_test_ | sk_test_ | sk_live_ |
| Twilio | test credentials / magic numbers | test credentials | live + A2P campaign |
| Clerk | dev instance | staging instance | production instance |
| Seeding | yes | yes | NEVER |
| Robots | n/a | noindex + banner | indexed |

Rules: promotion is always the same git commit deployed upward — data never copies from staging to production; secrets never share across environments; every release candidate gets its E2E + Lighthouse run against staging before the production deploy. Verify any environment with `npm run bootstrap` (`--staging` / `--prod`).
