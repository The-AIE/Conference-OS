# Getting Started with Conference OS

## Setup contract

This guide is the local first-event walkthrough. The environment contract is
`.env.example` plus `scripts/bootstrap.ts`; the self-hosted production,
upgrade, and restore procedures are in the
[self-hosting guide](./docs/user/self-hosting.md). When prose and code disagree,
the code wins.
>
> Known drift patterns (check before trusting a claim here):
> - Environment levels and variable names must match `.env.example` and the
>   registry in `scripts/bootstrap.ts` — not older prose tables in this file.
> - The organizer surface is `/organizer` (`src/app/(admin)/organizer/`); paths
>   under `/admin` 308-redirect (`next.config.ts`) and are not the live tree.
> - `vercel.json` schedules the authenticated `/api/meetup/sync` and
>   `/api/meetup/recordings-sync` routes; other scheduled and background work
>   runs through **Inngest** (`src/app/api/inngest/route.ts`).
> - Optional integration env names and provider readiness change over time —
>   stubbed ESP/webinar providers and renamed tokens have appeared here before.
>
> [`docs/README.md`](./docs/README.md) is the index and tiebreaker. Issue **#776**
> shipped the general staleness-containment system; this banner closes the
> remaining B-6 gap for this file.

---

Conference OS is a full-stack, open source conference management platform, licensed under the GNU AGPL-3.0-or-later. This guide walks you through setting up the project locally and creating your first event.

## Prerequisites

- **Node.js** 22 (what CI runs — `.github/workflows/ci.yml` pins `node-version: 22`)
- **npm** (included with Node.js)
- Accounts for third-party services (see below)

## Accounts and services

Conference OS integrates with several services. Here's every account organized by priority.

### Database option for this walkthrough

| Service | Purpose | Sign Up | Free Tier? | Cost |
|---------|---------|---------|------------|------|
| **[Neon](https://neon.tech)** | PostgreSQL database hosting (all environments) | neon.tech | Yes | Free → paid tiers |

Local development requires `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`. Production builds and runtime also require `SECRETS_ENCRYPTION_KEY` (base64 of 32 random bytes) and `NEXTAUTH_SECRET` or `CLERK_SECRET_KEY`.
The encryption requirement applies to `VERCEL_ENV=production`, `NEXT_PUBLIC_APP_ENV=production`, and `NODE_ENV=production` except exact Vercel `preview`/`development` unless the app marker is production. Unknown/empty markers do not exempt production Node; no missing-key bypass exists. Preserve existing encryption keys.
Doctor retains deployment-based provider key checks and database isolation; Node production adds only encryption/signing requirements.

The services below are account-backed `required-prod` items —
the app process can start without them locally, but authenticated work, payments,
and transactional email will not function until configured. Full `required-prod`
also includes the self-generated `CRON_SECRET`. `SECRETS_ENCRYPTION_KEY` is
listed later at bootstrap level `required-secrets`, which is enforced whenever
the production-secrets predicate holds.

| Service | Purpose | Sign Up | Free Tier? | Cost |
|---------|---------|---------|------------|------|
| **[Clerk](https://clerk.com)** | User authentication, roles, sign-up/sign-in UI | clerk.com | Yes — 10,000 MAU | Free → $25/mo Pro |
| **[Stripe](https://stripe.com)** | Ticket payments, checkout, refunds | stripe.com | No monthly fee | 2.9% + $0.30 per transaction |
| **[Resend](https://resend.com)** | Transactional email delivery (confirmations, speaker comms) | resend.com | Yes — 3,000 emails/mo | Free → $20/mo |

### Recommended (Core Features)

| Service | Purpose | Sign Up | Free Tier? | Cost |
|---------|---------|---------|------------|------|
| **[Vercel](https://vercel.com)** | Hosting, deployments, cron jobs, subdomain routing | vercel.com | Yes — hobby tier | Free → $20/mo Pro |
| **[UploadThing](https://uploadthing.com)** | File uploads (speaker photos, sponsor logos, assets) | uploadthing.com | Yes — 2 GB | Free → $10/mo |
| **[Anthropic](https://console.anthropic.com)** | AI support chatbot (Claude) on event pages | console.anthropic.com | No | Pay-per-use (~$3/M input tokens) |
| **[Beehiiv](https://beehiiv.com)** | Newsletter subscriber sync on registration | beehiiv.com | Yes — 2,500 subscribers | Free → $39/mo Scale |

### Optional — Email Service Providers (Pick One)

Beehiiv is the primary/recommended ESP. Live `getEspProvider` implementations
today are **Beehiiv, Kit, and Mailchimp** (`src/lib/esp/index.ts`); ActiveCampaign,
HubSpot, and SendGrid appear in enums/UI but currently return `null` from the
provider factory — do not expect them to sync until implemented.

| Service | Best For | Sign Up | Cost |
|---------|----------|---------|------|
| **[Beehiiv](https://beehiiv.com)** ★ Recommended (live) | Newsletter-first creators, best free tier | beehiiv.com | Free → $39/mo |
| **[Kit (ConvertKit)](https://kit.com)** (live) | Creator economy, simple automations | kit.com | Free → $25/mo |
| **[Mailchimp](https://mailchimp.com)** (live) | Legacy lists, broad integrations | mailchimp.com | Free → $13/mo |
| **[ActiveCampaign](https://activecampaign.com)** (stub) | Advanced automations, CRM features | activecampaign.com | $29/mo+ |
| **[HubSpot](https://hubspot.com)** (stub as ESP; lead-sync token separate) | Full CRM + marketing suite | hubspot.com | Free CRM → $45/mo Marketing |
| **[SendGrid](https://sendgrid.com)** (stub) | High-volume transactional + marketing email | sendgrid.com | Free (100/day) → $19.95/mo |

### Optional — Virtual Events (Pick One If Needed)

For hybrid or fully virtual conferences:

| Service | Best For | Sign Up | Cost |
|---------|----------|---------|------|
| **[Livestorm](https://livestorm.co)** ★ Recommended | Webinars, virtual summits, built-in analytics | livestorm.co | Free (20 min) → $79/mo |
| **[Zoom](https://zoom.us)** | Familiar UI, breakout rooms, large audiences | zoom.us | Free (40 min) → $13.33/mo |
| **[YouTube Live](https://studio.youtube.com)** | Free unlimited streaming, largest reach | youtube.com | Free (requires 50+ subscribers) |

### Optional — SMS Reminders

| Service | Purpose | Sign Up | Cost |
|---------|---------|---------|------|
| **[Twilio](https://twilio.com)** ★ Recommended | SMS/text reminders to attendees | twilio.com | ~$0.0079/SMS + $1/mo per phone number |

Alternatives worth considering (not yet integrated):
- **AWS SNS** — cheapest for high volume (~$0.00645/SMS)
- **MessageBird** — EU-focused, good for international events
- **Vonage (Nexmo)** — strong global coverage

### Optional — Project Management

| Service | Purpose | Sign Up | Cost |
|---------|---------|---------|------|
| **[Monday.com](https://monday.com)** | Project management, CRM, volunteer coordination | monday.com | Free (2 users) → $9/seat/mo |

Monday.com also accepts install-level `MONDAY_API_TOKEN` / `MONDAY_BOARD_ID` in
`.env` (`.env.example`; `scripts/bootstrap.ts`); per-event board config can
override the board id (`src/lib/crm/adapter.ts`).

### Optional — Image Generation

| Service | Purpose | Sign Up | Cost |
|---------|---------|---------|------|
| **[Nano Banana](https://nanobanana.com)** | AI image generation for event graphics | nanobanana.com | Pay-per-use |

### Self-Generated Secrets (No Account Needed)

These are random strings you generate yourself:

```bash
# Generate random secrets (commands match .env.example / scripts/bootstrap.ts)
openssl rand -hex 32      # Use for CRON_SECRET
openssl rand -base64 32   # Use for SECRETS_ENCRYPTION_KEY
```

| Variable | Purpose |
|----------|---------|
| `CRON_SECRET` | Protects scheduled-job endpoints from unauthorized access |
| `SECRETS_ENCRYPTION_KEY` | Unlocks integration secrets encrypted at rest. **Production boots fail without it** (`src/lib/secrets-encryption-key-guard.ts`). |
| `NEXT_PUBLIC_APP_URL` | Your app's URL (`http://localhost:3111` for local dev) |

## 1. Clone and Install

```bash
git clone https://github.com/The-AIE/conference-os.git
cd conference-os
npm ci
```

`postinstall` runs `prisma generate` and installs the repo's git hooks
(`scripts/setup-hooks.sh`). No `--legacy-peer-deps` flag is needed — CI installs
with a plain `npm ci` on Node 22.

## 2. Set Up Your Database

ConferenceOS runs on **Neon Postgres**. Create a project at
[neon.tech](https://neon.tech) and copy the **pooled** connection string — the
host must contain `-pooler` and the URL must carry `sslmode=require`:

```
postgresql://user:password@ep-xxx-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require
```

PostgreSQL 16 is the version exercised by CI and documented for self-hosting.
Other supported PostgreSQL deployments may work, but Preview,
Development, and Production all run on Neon, and the operational runbooks assume
it. Never point a local `.env` at the Production database: `npm run seed`
**deletes data** in every table it touches. The seed runs against `localhost`
or a database you have stamped as disposable with `npm run db:stamp-disposable`;
see [Seeding a database you control](docs/user/self-hosting.md#seeding-a-database-you-control).

## 3. Environment Variables

Copy the example env file and fill in your values:

```bash
cp .env.example .env
```

**`.env.example` is the canonical list, and `scripts/bootstrap.ts` is the
machine-readable registry behind it.** The tables below are a convenience copy;
when they disagree with `.env.example`, `.env.example` wins. Validate whatever
you set with:

```bash
env -i PATH="$PATH" node --env-file=.env --import tsx scripts/bootstrap.ts        # dev/preview rules
env -i PATH="$PATH" node --env-file=.env --import tsx scripts/bootstrap.ts --prod # production rules
```

For an account-free local production-mode rehearsal whose `.env` intentionally
has no boot keys, inject newly generated throwaway keys while still loading all
other required settings from `.env`:

```bash
env -i PATH="$PATH" \
  SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32)" \
  NEXTAUTH_SECRET="$(openssl rand -base64 32)" \
  node --env-file=.env --import tsx scripts/bootstrap.ts
```

Those generated values are local-only validation inputs, not deployment keys.
Do not use this form for `--prod`; validate a deployment with its real preserved
production configuration.

Do not source `.env` as shell code. The Unix-shell commands above start with a
clean environment that preserves only `PATH`, then Node 22's dotenv parser
loads every setting from `.env`. Explicit variables on the local-rehearsal
command take precedence over empty key values in that file; every other setting,
including `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`, still comes from `.env`.
Thus an already-exported database URL, app URL, or integration setting cannot
outrank the file you just edited. At this head, `npm run bootstrap` instead
validates the current process environment and does not load `.env` itself. The
direct Node form runs the same TypeScript entry point; it does not depend on a
concurrent loader change being merged.

### Required to boot (level `required`)

For local development, exactly two. With just these, the development server
starts and public pages render. Production and preview also require the signing
and encryption material listed below.

| Variable | Service | Where to Find |
|----------|---------|---------------|
| `DATABASE_URL` | Neon | Console > your project > Connection string (**pooled**, `sslmode=require`) |
| `NEXT_PUBLIC_APP_URL` | — | `http://localhost:3111` (local) or your deployment URL, no trailing slash |

### Required to sign in and do organizer work

Clerk is `required-prod`, so `npm run bootstrap` won't block a dev run without
it — but protected routes fail closed to `/setup-required`, so you cannot reach
any authenticated surface. In practice you want these locally.

| Variable | Service | Where to Find |
|----------|---------|---------------|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk | Dashboard > API Keys > Publishable key (`pk_test_` outside production) |
| `CLERK_SECRET_KEY` | Clerk | Dashboard > API Keys > Secret keys (`sk_test_` outside production) |

### Production requirements (including level `required-prod`)

Production and preview boot require `NEXTAUTH_SECRET` or `CLERK_SECRET_KEY`. Generate a separate random signing value with `openssl rand -base64 32` when Clerk is absent. Disposable CI jobs must retain generated encryption/signing material across build and start; #567 supplies them to `ci.yml` and `clerk-authz-matrix.yml`.
The registry marks `NEXTAUTH_SECRET`, `CONFIRMATION_TOKEN_SECRET`, and `EVENT_ACCESS_SECRET` optional. The latter two override NEXTAUTH_SECRET, then CLERK_SECRET_KEY. `COMM_PREFERENCE_TOKEN_SECRET` is an unregistered optional override falling back only to CLERK_SECRET_KEY; without either, preference-token issuance is disabled.

Not needed for local development. `npm run bootstrap -- --prod` enforces all of
these, including live-mode key prefixes.

| Variable | Service | Where to Find |
|----------|---------|---------------|
| `STRIPE_SECRET_KEY` | Stripe | Dashboard > Developers > API keys (`sk_live_` in production) |
| `STRIPE_WEBHOOK_SECRET` | Stripe | Dashboard > Developers > Webhooks > Signing secret |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe | Dashboard > Developers > API keys > Publishable key |
| `RESEND_API_KEY` | Resend | Dashboard > API Keys |
| `CRON_SECRET` | — | Generate: `openssl rand -hex 32` (`.env.example`; `scripts/bootstrap.ts` hint) |
| `SECRETS_ENCRYPTION_KEY` | — | Generate: `openssl rand -base64 32`. **The app hard-fails at boot in production without it** (`src/lib/secrets-encryption-key-guard.ts`) — it unlocks integration secrets encrypted at rest. |

### Optional Variables

These enable additional features. The app runs without them — features gracefully degrade when credentials aren't set.

| Variable | Service | Where to Find |
|----------|---------|---------------|
| `ANTHROPIC_API_KEY` | Anthropic | console.anthropic.com > API Keys |
| `UPLOADTHING_TOKEN` | UploadThing | Dashboard token (single var; `.env.example` / `scripts/bootstrap.ts`) |
| `BEEHIIV_API_KEY` | Beehiiv | Settings > Integrations > API |
| `BEEHIIV_PUBLICATION_ID` | Beehiiv | Settings > Publication ID |
| `KIT_API_KEY` | Kit (ConvertKit) | Settings > Advanced > API (`.env.example`; no `KIT_API_SECRET` in repo) |
| `MAILCHIMP_API_KEY` / `MAILCHIMP_SERVER_PREFIX` / `MAILCHIMP_LIST_ID` | Mailchimp | Account > Extras > API Keys (prefix = e.g. `us21`; `src/lib/esp/providers/mailchimp.ts`) |
| `HUBSPOT_ACCESS_TOKEN` | HubSpot | Private app token (`.env.example`; bootstrap feature key) |
| `MONDAY_API_TOKEN` / `MONDAY_BOARD_ID` | Monday.com | monday.com admin → API (also in `.env`; per-event board config may override) |
| `TWILIO_ACCOUNT_SID` | Twilio | Console > Account Info |
| `TWILIO_AUTH_TOKEN` | Twilio | Console > Account Info |
| `TWILIO_PHONE_NUMBER` | Twilio | Console > Phone Numbers (buy one, ~$1/mo) |
| `TWILIO_MESSAGING_SERVICE_SID` | Twilio | Console > Messaging > Services (preferred sender; `.env.example`) |
| `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` | Inngest | app.inngest.com → keys (scheduled work) |
| `INNGEST_APP_ID` | Inngest | Per-Vercel-project app id; blank defaults to `conference-os` (`src/inngest/client.ts`) |
| `NANO_BANANA_API_KEY` | Nano Banana | Dashboard > API Keys |

Names absent from `.env.example` / `scripts/bootstrap.ts` (e.g. former
`UPLOADTHING_SECRET` / `UPLOADTHING_APP_ID`, `HUBSPOT_API_KEY`,
`ACTIVECAMPAIGN_*`, `SENDGRID_API_KEY`, Zoom/YouTube/Livestorm OAuth env pairs)
are not the live contract — do not invent them. ESP providers
`ACTIVECAMPAIGN` / `HUBSPOT` / `SENDGRID` currently return `null` from
`getEspProvider` (`src/lib/esp/index.ts`).

## 4. Initialize the Database

Replay the committed migration history to create all tables:

```bash
npx prisma generate
npx prisma migrate deploy
```

> **Do not use `prisma db push` on this project.** `prisma/migrations/` is the
> source of schema history. `scripts/build.mjs` applies pending committed
> migrations during eligible nonproduction Vercel builds. Install-map production
> databases are not migrated during Vercel builds; use the reviewed production
> migration workflow. A missing migration file alone does not fail that protected
> production build. When you *change* the schema, use
> `npx prisma migrate dev --name <change>` on a local or Neon branch database to
> generate the migration, then commit it. See
> [docs/runbooks/query-indexes.md](docs/runbooks/query-indexes.md) and the
> schema rules in [AGENTS.md](AGENTS.md) for the additive-only rules.

## 5. Configure Clerk Roles

Conference OS uses Clerk for authentication with these roles:

| Role | Access |
|------|--------|
| `admin` | Full admin panel, all settings |
| `speaker` | Speaker portal (session details, comms) |
| `sponsor` | Sponsor portal (assets, leads) |
| `attendee` | Default role for registered users |
| `reviewer` | CFP blind review access |
| `promoter` | Promoter report access |

To set up your first admin user:

1. Start the app and sign up through Clerk
2. Go to your [Clerk Dashboard](https://dashboard.clerk.com) > Users
3. Find your user and edit their **Public Metadata**:
   ```json
   { "role": "admin" }
   ```
4. Refresh the app — you now have admin access

## 6. Start the Dev Server

```bash
npm run dev
```

The app runs at [http://localhost:3111](http://localhost:3111).

To also run Prisma Studio (visual database browser):

```bash
npx prisma studio
```

Prisma Studio runs at [http://localhost:5555](http://localhost:5555).

## 7. Create Your First Event

1. Navigate to [http://localhost:3111/organizer/events](http://localhost:3111/organizer/events)
2. Click **Create Event**
3. Fill in:
   - **Event Name** — e.g., "Example Conf 2026"
   - **URL Slug** — auto-generated from the name (e.g., `example-conf-2026`)
   - **Start/End Dates** — when the conference runs
   - **Status** — keep as "Draft" until you're ready to publish
4. Click **Create Event**

You'll be taken to the **Event Settings** page with 10 configuration tabs:

| Tab | What It Configures |
|-----|-------------------|
| **General** | Name, dates, description, status |
| **Venue** | Venue assignment, room management |
| **Tickets** | Ticket types, pricing, discount codes |
| **Branding** | Banner image, social links, hashtag |
| **CFP** | Call for papers open/close, review settings |
| **Scholarships** | Scholarship applications toggle |
| **Sponsors** | Sponsor tiers and management |
| **Integrations** | ESP sync, Monday.com, webinar provider |
| **AI Agent** | Support chatbot name and context |
| **API** | API key generation and management |

## 8. Set Up Ticket Types

Before publishing, create at least one ticket type:

1. Go to **Event Settings > Tickets**
2. Add a ticket type:
   - **Name**: e.g., "General Admission", "VIP", "Student"
   - **Price**: in dollars (for example, 299 = $299.00). For a provider-free
     rehearsal, use 0.
   - **Quantity**: total available
3. Optionally add discount codes with percentage or fixed-amount discounts

## 9. Publish Your Event

1. Go to **Event Settings > General**
2. Change status to **Published**
3. Toggle on the features you want:
   - **Ticket Sales Open** — enables the public tickets page
   - **CFP Open** — enables the call for papers form
   - **Scholarship Open** — enables scholarship applications
4. Save changes

Your event is now live at `http://localhost:3111/events/[your-slug]`.

With a free ticket and no Stripe or Resend keys, a registration is confirmed
immediately and no email is sent. This is the simplest synthetic registration
for the walkthrough. Stripe configuration below is required only for paid
tickets.

## 10. Set Up Stripe Webhooks (Required for Payments)

For ticket purchases to complete, Stripe needs to notify your app:

### Local Development

```bash
# Install Stripe CLI: https://stripe.com/docs/stripe-cli
stripe login
stripe listen --forward-to localhost:3111/api/webhooks/stripe
```

Copy the webhook signing secret it prints and set it as `STRIPE_WEBHOOK_SECRET` in `.env`.

### Production (Vercel)

1. Go to Stripe Dashboard > Developers > Webhooks
2. Add endpoint: `https://your-domain.com/api/webhooks/stripe`
3. Select event: `checkout.session.completed`
4. Copy the signing secret to your Vercel environment variables

## Project Structure

Illustrative only — counts and leaf paths change. Prefer `docs/README.md`,
`prisma/schema.prisma`, and the live `src/app` tree over this sketch.

```text
conference-os/
├── prisma/
│   └── schema.prisma          # Database schema (100+ models; count the file)
├── src/
│   ├── app/
│   │   ├── (admin)/organizer/ # Organizer console (live surface)
│   │   ├── (public)/          # Public + role portals (e.g. /speaker, /sponsor)
│   │   └── api/               # API routes (incl. /api/v1, /api/inngest, /api/docs)
│   ├── components/            # UI components (shadcn/ui + custom)
│   └── lib/                   # Shared utilities (auth, db, stripe, esp/, …)
├── .env.example               # Environment contract (backed by scripts/bootstrap.ts)
├── next.config.ts             # Images allowlist, /admin → /organizer redirect, …
└── vercel.json                # build command + two authenticated Meetup cron routes
```

## Custom domains

An event can serve on its own hostname when `Event.customDomain` is set.
`src/middleware.ts` rewrites that host through `mapCustomDomainPath`
(`src/lib/custom-domain-core.ts`). `next.config.ts` does not route slug
subdomains.

Locally, open the event at `http://localhost:3111/events/example-conf-2026`.

## REST API

ConferenceOS exposes a machine REST surface under `/api/v1/` with API-key
authentication (`Authorization: Bearer cos_…`). **Canonical developer docs:**
[`docs/api/README.md`](./docs/api/README.md). Live OpenAPI:
`http://localhost:3111/api/docs?manifest=openapi`. Full inventory:
`http://localhost:3111/api/docs?manifest=api`.

1. Generate an API key in the organizer UI (or MCP `create_api_key`)
2. Call with the scope required by the route:
   ```bash
   curl -H "Authorization: Bearer cos_<your_key>" \
     http://localhost:3111/api/v1/events
   ```

Handlers that exist today (do not invent others — see `docs/api/inventory.md`):
- `GET/POST /api/v1/events` — List/create events
- `GET/PATCH /api/v1/events/[slug]` — Get/update event
- `GET/POST /api/v1/events/[slug]/registrations` — Registrations
- `GET/POST /api/v1/events/[slug]/scholarships` — Scholarship applications
- `GET/POST /api/v1/events/[slug]/rooms` — Rooms (requires event venue)
- `GET/POST /api/v1/events/[slug]/faq` — FAQ items
- `GET /api/v1/events/[slug]/stats` — Aggregate stats
- `GET/POST /api/v1/events/[slug]/checkin` — Check-in
- `GET/POST /api/v1/events/[slug]/sessions/[id]/reviews` — Public session reviews

The following paths **do not exist** (historical prose only):  
`/api/v1/events/[slug]/sessions`, `/cfp`, `/sponsors` as REST collections;
`/api/comms/schedule`; `/api/reports/daily`. MCP tools cover additional
workflows — see `docs/MCP-RBAC.md` and `/organizer/docs`.

## Scheduled Work

Vercel cron calls `GET /api/meetup/sync` at `0 13 * * *` and
`GET /api/meetup/recordings-sync` at `15 13 * * *`, as declared in
`vercel.json`. Both routes verify `CRON_SECRET`. Other scheduled and background
work runs through **Inngest** via `src/app/api/inngest/route.ts`.

The `/api/comms/schedule`, `/api/comms/ticklers`, and `/api/reports/daily`
endpoints documented in earlier versions of this guide **do not exist** — do
not build against them. Scheduled work has no route under `/api/comms/`.

`CRON_SECRET` still guards the endpoints that accept externally-triggered work.

## Deploying to Vercel

1. Push your code to GitHub
2. Import the project in [Vercel](https://vercel.com)
3. Add all environment variables from `.env` to Vercel project settings
4. Set up your custom domain
5. Configure Stripe webhook for your production URL
6. Vercel builds via `scripts/build.mjs`. Install-map production databases are
   not migrated during Vercel builds; use the reviewed production migration
   workflow in [docs/RELEASING.md](docs/RELEASING.md). Keep the two authenticated
   Meetup Vercel cron routes configured; Inngest handles other scheduled work.

See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and
[docs/runbooks/production-setup.md](docs/runbooks/production-setup.md) for the
authoritative deploy procedure.

```bash
# Or deploy via CLI
npm i -g vercel
vercel --prod
```

## Common Tasks

### Adding a Speaker

1. Have the speaker sign up through Clerk
2. In Clerk Dashboard, set their metadata: `{ "role": "speaker" }`
3. In organizer, create a session and assign them as speaker
4. They can now access their speaker portal at `/speaker`
   (`src/app/(public)/speaker/page.tsx`)

### Managing Sponsors

1. Go to **Organizer > Sponsorship** for your event (`/organizer/events/[slug]/sponsorship`)
2. Add sponsors with tier (Platinum, Gold, Silver, Bronze, Community)
3. Upload logos and set booth assignments
4. Sponsors with Clerk accounts (role: `sponsor`) can access their portal at `/sponsor`

### Enabling the AI Support Chat

1. Set `ANTHROPIC_API_KEY` in your `.env`
2. In **Event Settings > AI Agent**, enable the agent and customize its name/context
3. A floating chat widget appears on all public event pages

### Sending SMS Reminders

1. Set up Twilio credentials in `.env`
2. In admin, use the **Send SMS Blast** feature to text registered attendees
3. For scheduled reminders, use the `scheduleSmsReminder` function

### Syncing to Newsletter (Beehiiv)

1. Set `BEEHIIV_API_KEY` and `BEEHIIV_PUBLICATION_ID` in `.env`
2. In **Event Settings > Integrations**, enable ESP sync and select Beehiiv
3. New registrations automatically sync to your Beehiiv publication

## Troubleshooting

### `npm install` fails with peer dependency errors
Do **not** reach for `--legacy-peer-deps` by default — CI installs with plain
`npm ci` on Node 22 (`.github/workflows/ci.yml`), and the install section above
states no flag is needed. If install fails, check Node version (22) and that
`package-lock.json` is intact; open an issue rather than papering over a real
peer-dep break.

### Clerk returns "Unauthorized" on organizer pages
Make sure your user has `{ "role": "admin" }` in Clerk's Public Metadata.

### Stripe payments aren't completing
Check that `stripe listen` is running (local) or your webhook endpoint is configured (production). Verify `STRIPE_WEBHOOK_SECRET` matches.

### Prisma can't connect to the database
Verify `DATABASE_URL` in `.env`. Use Neon's **pooled** connection string (host contains `-pooler`) with `sslmode=require`. Run `npm run bootstrap` to validate it.

### Images not loading
`next.config.ts` does **not** allow all hosts. `images.remotePatterns` allows
specific hosts (e.g. `api.dicebear.com`, `utfs.io`, `*.ufs.sh`) plus any hosts
listed in the build-time `IMAGE_REMOTE_HOSTS` env var. If you see 404s or
optimization errors, check the image host against that allowlist.

## Need Help?

- **API Docs**: `http://localhost:3111/api/docs?manifest=openapi` (OpenAPI) and
  `/organizer/docs` (organizer surface) — not `/admin/api-docs`
- **Prisma Studio**: `npx prisma studio` (visual database browser)
- **GitHub Issues**: [github.com/The-AIE/conference-os/issues](https://github.com/The-AIE/conference-os/issues)
