# Getting Started with Conference OS

Conference OS is a full-stack, proprietary conference management platform. This guide walks you through setting up the project locally and creating your first event.

## Prerequisites

- **Node.js** 22 (what CI runs — `.github/workflows/ci.yml` pins `node-version: 22`)
- **npm** (included with Node.js)
- Accounts for third-party services (see below)

## Accounts You'll Need

Conference OS integrates with several services. Here's every account organized by priority.

### Required (App Won't Run Without These)

| Service | Purpose | Sign Up | Free Tier? | Cost |
|---------|---------|---------|------------|------|
| **[Neon](https://neon.tech)** | PostgreSQL database hosting (all environments) | neon.tech | Yes | Free → paid tiers |

Only `DATABASE_URL` and `NEXT_PUBLIC_APP_URL` are `required` to boot. The three
below are `required-prod` — the app runs locally without them, with the
corresponding features degrading gracefully.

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

Conference OS supports 6 ESP providers. Beehiiv is the primary/recommended option. You only need one.

| Service | Best For | Sign Up | Cost |
|---------|----------|---------|------|
| **[Beehiiv](https://beehiiv.com)** ★ Recommended | Newsletter-first creators, best free tier | beehiiv.com | Free → $39/mo |
| **[Kit (ConvertKit)](https://kit.com)** | Creator economy, simple automations | kit.com | Free → $25/mo |
| **[Mailchimp](https://mailchimp.com)** | Legacy lists, broad integrations | mailchimp.com | Free → $13/mo |
| **[ActiveCampaign](https://activecampaign.com)** | Advanced automations, CRM features | activecampaign.com | $29/mo+ |
| **[HubSpot](https://hubspot.com)** | Full CRM + marketing suite | hubspot.com | Free CRM → $45/mo Marketing |
| **[SendGrid](https://sendgrid.com)** | High-volume transactional + marketing email | sendgrid.com | Free (100/day) → $19.95/mo |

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

Monday.com API keys are configured per-event in the admin panel (not in `.env`).

### Optional — Image Generation

| Service | Purpose | Sign Up | Cost |
|---------|---------|---------|------|
| **[Nano Banana](https://nanobanana.com)** | AI image generation for event graphics | nanobanana.com | Pay-per-use |

### Self-Generated Secrets (No Account Needed)

These are random strings you generate yourself:

```bash
# Generate random secrets
openssl rand -base64 32   # Use for CRON_SECRET
openssl rand -base64 32   # Use for SECRETS_ENCRYPTION_KEY
```

| Variable | Purpose |
|----------|---------|
| `CRON_SECRET` | Protects scheduled-job endpoints from unauthorized access |
| `SECRETS_ENCRYPTION_KEY` | Unlocks integration secrets encrypted at rest. **Production boots fail without it** (`src/lib/secrets-encryption-key-guard.ts`). |
| `NEXT_PUBLIC_APP_URL` | Your app's URL (`http://localhost:3111` for local dev) |

## 1. Clone and Install

```bash
git clone https://github.com/mrhinkle/conference-os.git
cd conference-os
npm install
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

Any Postgres 15+ instance will work for local development, but Preview,
Development, and Production all run on Neon, and the operational runbooks assume
it. Never point a local `.env` at the Production database: `npm run seed`
**deletes data** in every table it touches.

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
npm run bootstrap            # dev/preview rules
npm run bootstrap -- --prod  # adds production rules (live key prefixes)
```

### Required to boot (level `required`)

Exactly two. With just these, the app starts and public pages render.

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

### Required in production only (level `required-prod`)

Not needed for local development. `npm run bootstrap -- --prod` enforces all of
these, including live-mode key prefixes.

| Variable | Service | Where to Find |
|----------|---------|---------------|
| `STRIPE_SECRET_KEY` | Stripe | Dashboard > Developers > API keys (`sk_live_` in production) |
| `STRIPE_WEBHOOK_SECRET` | Stripe | Dashboard > Developers > Webhooks > Signing secret |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe | Dashboard > Developers > API keys > Publishable key |
| `RESEND_API_KEY` | Resend | Dashboard > API Keys |
| `CRON_SECRET` | — | Generate: `openssl rand -base64 32` |
| `SECRETS_ENCRYPTION_KEY` | — | Generate: `openssl rand -base64 32`. **The app hard-fails at boot in production without it** (`src/lib/secrets-encryption-key-guard.ts`) — it unlocks integration secrets encrypted at rest. |

### Optional Variables

These enable additional features. The app runs without them — features gracefully degrade when credentials aren't set.

| Variable | Service | Where to Find |
|----------|---------|---------------|
| `ANTHROPIC_API_KEY` | Anthropic | console.anthropic.com > API Keys |
| `UPLOADTHING_SECRET` | UploadThing | Dashboard > API Keys |
| `UPLOADTHING_APP_ID` | UploadThing | Dashboard > App ID |
| `BEEHIIV_API_KEY` | Beehiiv | Settings > Integrations > API |
| `BEEHIIV_PUBLICATION_ID` | Beehiiv | Settings > Publication ID |
| `KIT_API_KEY` / `KIT_API_SECRET` | Kit (ConvertKit) | Settings > Advanced > API |
| `MAILCHIMP_API_KEY` / `MAILCHIMP_SERVER` | Mailchimp | Account > Extras > API Keys (server = e.g. `us21`) |
| `ACTIVECAMPAIGN_URL` / `ACTIVECAMPAIGN_KEY` | ActiveCampaign | Settings > Developer |
| `HUBSPOT_API_KEY` | HubSpot | Settings > Integrations > Private Apps |
| `SENDGRID_API_KEY` | SendGrid | Settings > API Keys |
| `LIVESTORM_API_KEY` | Livestorm | Account Settings > Integrations > API |
| `ZOOM_CLIENT_ID` / `ZOOM_CLIENT_SECRET` | Zoom | Zoom App Marketplace > Build App > OAuth |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` | Google/YouTube | Google Cloud Console > APIs > Credentials > OAuth 2.0 |
| `TWILIO_ACCOUNT_SID` | Twilio | Console > Account Info |
| `TWILIO_AUTH_TOKEN` | Twilio | Console > Account Info |
| `TWILIO_PHONE_NUMBER` | Twilio | Console > Phone Numbers (buy one, ~$1/mo) |
| `TWILIO_MESSAGING_SERVICE_SID` | Twilio | Console > Messaging > Services (needed for scheduled SMS) |
| `NANO_BANANA_API_KEY` | Nano Banana | Dashboard > API Keys |

## 4. Initialize the Database

Replay the committed migration history to create all tables:

```bash
npx prisma generate
npx prisma migrate deploy
```

> **Do not use `prisma db push` on this project.** `prisma/migrations/` is the
> source of schema history, and `scripts/build.mjs` applies it with
> `migrate deploy` in every deployed environment — a schema change without a
> committed migration file fails the build. When you *change* the schema, use
> `npx prisma migrate dev --name <change>` on a local or Neon branch database to
> generate the migration, then commit it. See
> [docs/runbooks/query-indexes.md](docs/runbooks/query-indexes.md) and the
> `cos-schema` workflow for the additive-only rules.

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
   - **Event Name** — e.g., "All Things AI 2026"
   - **URL Slug** — auto-generated from the name (e.g., `all-things-ai-2026`)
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
   - **Price**: in cents (e.g., 29900 = $299.00)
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

Your event is now live at `http://localhost:3111/[your-slug]`.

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

```
conference-os/
├── prisma/
│   └── schema.prisma          # Database schema (25+ models)
├── src/
│   ├── app/
│   │   ├── (admin)/admin/     # Admin panel (17 pages)
│   │   ├── (public)/          # Public event pages (11 pages)
│   │   ├── (portals)/         # Speaker & sponsor portals
│   │   └── api/               # API routes (30 endpoints)
│   ├── components/            # UI components (shadcn/ui + custom)
│   └── lib/                   # Shared utilities
│       ├── auth.ts            # Clerk auth helpers
│       ├── db.ts              # Prisma client singleton
│       ├── stripe.ts          # Stripe checkout
│       ├── resend.ts          # Email delivery
│       ├── agent.ts           # AI support chatbot
│       ├── sms.ts             # Twilio SMS
│       ├── monday.ts          # Monday.com integration
│       ├── esp/               # Email service providers
│       └── webinar/           # Virtual event providers
├── .env.example               # Environment variable template
├── next.config.ts            # Subdomain routing config
└── vercel.json                # Cron job definitions
```

## Subdomain Routing

In production, each event can have its own subdomain:

- `all-things-ai-2026.conference-os.com` routes to the event landing page
- The main domain (`conference-os.com`) shows the event directory

This is configured in `next.config.ts`. For local development, events are accessed at `localhost:3111/[slug]`.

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

Scheduled work runs through **Inngest**, not Vercel cron. `vercel.json` contains
only a `buildCommand` and has no `crons` key; the handler is
`src/app/api/inngest/route.ts`.

The `/api/comms/schedule` and `/api/reports/daily` endpoints documented in
earlier versions of this guide **do not exist** — do not build against them.
`/api/comms/ticklers` is the one route under `/api/comms/`.

`CRON_SECRET` still guards the endpoints that accept externally-triggered work.

## Deploying to Vercel

1. Push your code to GitHub
2. Import the project in [Vercel](https://vercel.com)
3. Add all environment variables from `.env` to Vercel project settings
4. Set up your custom domain
5. Configure Stripe webhook for your production URL
6. Vercel builds via `scripts/build.mjs`, which applies committed Prisma
   migrations with `migrate deploy` before `next build`. Scheduled work runs on
   Inngest, not Vercel cron.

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
3. In admin, create a session and assign them as speaker
4. They can now access their speaker portal at `/speaker/[event-slug]`

### Managing Sponsors

1. Go to **Admin > Sponsors** for your event
2. Add sponsors with tier (Platinum, Gold, Silver, Bronze, Community)
3. Upload logos and set booth assignments
4. Sponsors with Clerk accounts (role: `sponsor`) can access their portal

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
Use `npm install --legacy-peer-deps`.

### Clerk returns "Unauthorized" on admin pages
Make sure your user has `{ "role": "admin" }` in Clerk's Public Metadata.

### Stripe payments aren't completing
Check that `stripe listen` is running (local) or your webhook endpoint is configured (production). Verify `STRIPE_WEBHOOK_SECRET` matches.

### Prisma can't connect to the database
Verify `DATABASE_URL` in `.env`. Use Neon's **pooled** connection string (host contains `-pooler`) with `sslmode=require`. Run `npm run bootstrap` to validate it.

### Images not loading
The app allows all remote image hosts (`hostname: "**"` in `next.config.ts`). If you see 404s, check that the image URLs are correct in your data.

## Need Help?

- **API Docs**: `/admin/api-docs` (Swagger UI)
- **Prisma Studio**: `npx prisma studio` (visual database browser)
- **GitHub Issues**: [github.com/mrhinkle/conference-os/issues](https://github.com/mrhinkle/conference-os/issues)
