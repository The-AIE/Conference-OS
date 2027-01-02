# Runbook: Production Setup on Vercel (and any future install)

Audience: a human operator **or an AI agent** standing up Conference OS from scratch. Follow top to bottom; every step is verifiable. Validate at any point with `npm run bootstrap` (add `-- --prod` to enforce production requirements, including live-mode Clerk and Stripe key prefixes). Security posture (TLS, Clerk live keys, secrets encryption key, DB isolation, security headers): `npm run harden` (add `-- --prod` for production grading, `-- --json` for agents, `-- --fix` for self-owned process-local auto-fixes only). Site Admin → Site hardening runs the same report on demand. Variable reference: `.env.example`.

The repository install key `conference-os-vercel` records a project that the
1.0 release decision assigns to the served demo at `dev.conferenceos.io`. This
runbook requires live Clerk keys and must never use that served-demo project or
its install-map database entries. Complete the project-resolution step below
before any target-specific work. See [DEPLOYMENT.md](../DEPLOYMENT.md) for the
deployment safety contract.

## 0. Prerequisites

Accounts: Vercel (Pro recommended — cron + faster builds), Neon, Clerk, Stripe, Resend, Twilio (SMS suite), Inngest (jobs), UploadThing (uploads), Anthropic (chatbot), Umami (analytics), Monday.com + HubSpot (optional integrations). GitHub repo: `The-AIE/conference-os`.

## 0.1 Resolve the operator-owned production project

If the operator has no production project, use this creation entry point before
continuing:

### Deploy Button

[Deploy ConferenceOS to Vercel](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FThe-AIE%2Fconference-os&project-name=conference-os&repository-name=conference-os&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%7D%5D&env=SECRETS_ENCRYPTION_KEY&envDescription=Generate%20SECRETS_ENCRYPTION_KEY%20with%20openssl%20rand%20-base64%2032.%20It%20encrypts%20integration%20secrets%20at%20rest.&envLink=https%3A%2F%2Fgithub.com%2FThe-AIE%2Fconference-os%2Fblob%2Fmain%2Fdocs%2Frunbooks%2Fproduction-setup.md%23deploy-button&demo-title=ConferenceOS&demo-description=Multi-event%20conference%20operating%20system%20for%20registration%2C%20ticketing%2C%20CFP%2C%20sponsors%2C%20and%20the%20organizer%20back%20office.)

After creation, resolve the operator-owned project in
Vercel and verify that its team, project, and attached Neon resource are
distinct from `conference-os-vercel` and the served-demo resources. An unknown
or dual-role target is a stop. Do not configure a database, environment,
domain, or Clerk origin, run a migration, or deploy until this verification
succeeds. In the remaining steps,
`<operator-production-project>` and `<operator-production-domain>` mean only
that independently resolved project and the production domain attached to it.

## 1. Database (Neon)

Obtain the Neon project id, project name, branch, and endpoint fingerprint from
the resource attached only to `<operator-production-project>`. Do not take
those inputs from a served-demo install-map entry or an example value.

- Resolve the operator-owned production database branch and Vercel source
  branch from that project's provider settings. Do not copy either branch from
  the served-demo release context or an example map.
- Preview and Development use an independently verified nonproduction database
  for `<operator-production-project>`.
  Confirm the deployed `DATABASE_URL` identity before using it; do not
  infer isolation from a branch name.
- Local development must pull the Development-scoped environment or use
  another independently verified nonproduction database. A stale `.env`
  is not proof of isolation.

To get a branch's pooled connection string, pass the independently resolved
operator-owned Neon project id (never an install-map or example value):

```bash
neonctl connection-string --project-id "$NEON_PROJECT_ID" --branch <name> --database-name neondb --pooled
```

### Backups / PITR (#90)

Neon **instant restore** is the production backup mechanism (no separate app-level dump job). Free plan history is only **6 hours** — too short for event week.

1. **Mark (billing/console):** upgrade the operator-owned Neon organization off Free if needed, then open the production resource attached to `<operator-production-project>` → **Settings → Instant restore** → set the history window to **≥ 7 days**.
2. Verify that retention directly in Neon before freeze; a result for an install-map project is not evidence for this operator-owned resource.
3. **Rehearse restore on an independently verified nonproduction project only:** `npm run neon:restore-drill -- --project-id <operator-nonproduction-neon-project-id>` (creates and deletes a disposable PITR branch; never pass `--allow-prod-branch` for this procedure).

Full emergency steps and freeze checklist: [neon-pitr-restore.md](./neon-pitr-restore.md).

Production migration history was reconciled with `prisma/migrations/` on 2026-07-22 (issue #89, closed). The production Vercel build does **not** run `prisma migrate deploy` (#1290). `scripts/build.mjs` keeps a read-only additive drift check. Use the reviewed `production-migrate` workflow (`scripts/apply-production-migrations.mjs`) only when its resolved target is the operator-owned database attached to `<operator-production-project>`; otherwise stop. Every install production fingerprint refuses the build-time apply (#1420). A missing or unparseable `DATABASE_URL` skips the apply and fails closed. Do not run `migrate deploy` by hand against production outside that workflow.

Before `prisma migrate deploy`, `scripts/build.mjs` (preview and development) and `scripts/apply-production-migrations.mjs` (production, after the host and identity guards and before the drift diff) run a ledger-rename preflight. It rewrites `_prisma_migrations.migration_name` for two volunteer migrations whose directories were renamed in place and whose SQL bytes did not change: `20261114213200_volunteer_interest_program` to `20261105193300_volunteer_interest_program`, and `20261114213300_volunteer_same_event_constraints` to `20261105200345_volunteer_same_event_constraints`. The rewrite runs only when the old name is recorded and the new name is not, leaves the checksum untouched, and fails closed if both names are already recorded. It does nothing when `_prisma_migrations` is missing or the database already has only the new names. Remove the preflight once no database still carries the old names.

The operator-owned Vercel project's build runs `node scripts/build.mjs`. It performs a read-only schema diff as an additive-only gate — rejecting destructive SQL, unknown SQL, and a required field with no default (NOT NULL with a DEFAULT is allowed) before any write. Preview and Development still apply with `prisma migrate deploy` inside that build when additive drift is pending (#678). Do not bypass that guard, and never reintroduce the historical `db push` apply path it replaced.

Every pull request must also prove that a clean database can be reproduced from
the committed migration history. CI runs the following immediately after
`prisma migrate deploy` and before seeding:

```bash
npx prisma migrate diff \
  --from-config-datasource \
  --to-schema prisma/schema.prisma \
  --exit-code
```

Exit code `0` with no diff is required. Exit code `2` means the replayed
database and `prisma/schema.prisma` differ; add or repair a forward migration
instead of forcing a schema write outside migration history — never reintroduce `db push` to make this check pass. This clean-replay gate is independent of the
one-time Production migration-history reconciliation issue #89 completed on
2026-07-22; both are satisfied on `main` today.

⚠ `npm run seed` **deletes all data** in every table it touches. Run it only
against a freshly verified isolated nonproduction database. Issue #88 removed
the Development/Production sharing hazard, but the seed remains destructive to
the shared nonproduction fixtures and `prisma/seed.ts` still refuses the known
Production host unless an operator explicitly bypasses the guard.

### Nonproduction predecessor cleanup and recovery

The issue-#88 cutover does not retain predecessor database credentials in
Preview or Development. Exact-head review found the Development predecessor was
Production and the other Preview/staging predecessors were unverified. All
`ISSUE88_ROLLBACK_DATABASE_URL` and `ISSUE88_PRESERVED_DATABASE_URL` variables,
the sensitive sentinel variable, and `ops/issue-88-rollback-staging` were
deleted. Do not recreate them: a Production-matching or unverified credential in
nonproduction defeats the isolation boundary even if operators are told not to
use it.

Emergency recovery requires provisioning or selecting an approved
nonproduction resource, suspending writes and seeding, and exact-scope review.
Its endpoint fingerprint must differ from Production and match the approved
resource inventory before redeployment. Redeploy the same source revision and
repeat the identity check before traffic resumes. It must not edit the
Production-scoped `DATABASE_URL`; block/correct the deployment and reopen #88 if
any Preview or Development scope points at Production.

On `<operator-production-project>`, the unprefixed `DATABASE_URL` is canonical.
Legacy `conferenceos_*` credentials from its operator-owned Production
resource are project-scoped to Production only and must never be substituted
in Preview or Development. Do not select a Marketplace resource from an
install-map entry. A Vercel team Owner must set that operator-owned resource's
**Allowed Environments** setting to **Production environment only**, rotate
those credentials, and then reverify all three environment scopes. Procedure:
[issue-229-neon-marketplace-restrict-and-rotate.md](./issue-229-neon-marketplace-restrict-and-rotate.md).
That resource-level hardening remains a blocks-launch item under #229 until
Mark executes the runbook and records evidence.

## 2. Auth (Clerk)

1. Create application → enable OAuth providers: Google, Microsoft, GitHub, LinkedIn (F-8).
2. Copy `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` (pk_live_) + `CLERK_SECRET_KEY` (sk_live_) from the **Production** Clerk instance (same instance for both). Development keys (`pk_test_` / `sk_test_`) are rejected by the Production doctor, Vercel Production build, and app startup hard-assert (issue #120).
3. Add `<operator-production-domain>` to Clerk allowed origins.
4. Missing or placeholder keys fail closed to `/setup-required`; protected routes do not become public. Configure a matched live key pair before authenticated production use. Full owner rotation procedure: [issue-120-clerk-production-keys.md](./issue-120-clerk-production-keys.md).
5. Grant yourself admin: Clerk dashboard → user → public metadata → `{"role": "admin"}`.
6. **Custom event domains (#3):** when an organizer activates `Event.customDomain`, also (a) attach that hostname on `<operator-production-project>`, and (b) add the same origin to Clerk **Allowed origins** / satellite domains so sign-in cookies and redirects work on the custom host. Keep `NEXT_PUBLIC_APP_URL` as the org/platform domain — do not point it at a single event custom domain. DNS ownership is proven in-app via TXT at `_conferenceos-challenge.<domain>` before the field is stored.

## 3. Payments (Stripe)

1. Live mode → copy `STRIPE_SECRET_KEY` (`sk_live_...`; test and restricted keys fail the production doctor).
2. Copy `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (`pk_live_...` in production; `pk_test_...` only outside production). The bootstrap doctor enforces it as `required-prod` (see `.env.example` note if checkout remains server-side-only).
3. Developers → Webhooks → add endpoint `https://<operator-production-domain>/api/webhooks/stripe`; subscribe to `checkout.session.completed` (+ refund events); copy `STRIPE_WEBHOOK_SECRET`.
4. Test with Stripe CLI against a preview deploy before going live.

## 4. Email (Resend)

Full deliverability runbook (SPF/DKIM/DMARC records, warm-up ramp, bounce
webhook): **[email-deliverability.md](./email-deliverability.md)** (#97).

1. Add the sending domain in Resend (prefer a dedicated subdomain such as
   `mail.yourdomain.com`). Publish the **exact** SPF, DKIM, and MX rows Resend
   shows at your DNS registrar — agents cannot do this step.
2. Publish DMARC (`_dmarc` TXT, start with `p=none`) — see the runbook.
3. Click **Verify** until Resend status is `verified`. Confirm a test message
   shows `spf=pass`, `dkim=pass`, `dmarc=pass` in headers.
4. Create API key → `RESEND_API_KEY`. Preview and local installs also need `MAIL_CAPTURE_MODE=capture` or `MAIL_CAPTURE_TO`; without one of those, non-production sends fail closed.
5. Create a webhook pointing at `https://<operator-production-domain>/api/webhooks/resend` for
   `email.bounced`, `email.complained`, and `email.suppressed`; copy the
   signing secret → `RESEND_WEBHOOK_SECRET`.
6. Run the warm-up schedule in the deliverability runbook **before** any
   multi-hundred-recipient blast (cold domain + big list = spam folder).

## 5. Jobs & events (Inngest) — Phase 1+

1. Create Inngest app → `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY`. Set `INNGEST_APP_ID` per Vercel project. A blank value defaults to `conference-os` (`src/inngest/client.ts`). Set a distinct id on every other project.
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
   `https://<operator-production-domain>/api/webhooks/twilio` (POST) and status callbacks at
   `/api/webhooks/twilio/status`.

## 7. Uploads, AI, analytics

- UploadThing: create app → `UPLOADTHING_TOKEN`.
- Anthropic: `ANTHROPIC_API_KEY` (chatbot "Aiden").
- Umami: self-host (one-click Vercel template + a small Neon DB, or Umami Cloud) → `NEXT_PUBLIC_UMAMI_SCRIPT_URL`, `NEXT_PUBLIC_UMAMI_WEBSITE_ID`.
- PostHog (product analytics: funnels, session replay, error tracking, experiments): create project at us.posthog.com → `NEXT_PUBLIC_POSTHOG_KEY`, `NEXT_PUBLIC_POSTHOG_HOST`. Enable input masking for replays before going live; add server-side capture key later if funnels show ad-block gaps.

## 8. Integrations (optional, feature-gated)

- Slack Incoming Webhook: configured per event in **Settings → Slack**; no
  per-event environment variable. The URL is sealed at rest with
  `SECRETS_ENCRYPTION_KEY` (AES-256-GCM). Follow [the Slack integration
  runbook](./slack-integration.md) to create, validate, test, replace, revoke,
  or backfill legacy plaintext rows.
- Sensitive fields at rest (#95): marketing OAuth tokens (LinkedIn/Meta/Google
  Ads) are sealed with the same `SECRETS_ENCRYPTION_KEY`. Field catalog,
  dual-read rules, and deferred PII (dietary answers, contracts,
  BoothStaffToken) are documented in [field-encryption.md](./field-encryption.md).
- Beehiiv: `BEEHIIV_API_KEY`, `BEEHIIV_PUBLICATION_ID` (Kit/Mailchimp equivalents if used).
- Monday.com: `MONDAY_API_TOKEN`, `MONDAY_BOARD_ID` (chatbot escalation tickets).
- HubSpot lead sync: private app token with `crm.objects.contacts` write → `HUBSPOT_ACCESS_TOKEN`.
- Per-sponsor lead targets & outbound webhooks are configured in `/organizer → Integrations` (secrets encrypted with `SECRETS_ENCRYPTION_KEY` = `openssl rand -base64 32`).

## 9. Vercel project configuration

1. `<operator-production-project>` → Settings → Environment Variables: enter everything from `.env.example` (Production scope; put test keys in Preview scope). Never commit secrets.
2. Build command: `node scripts/build.mjs` (the guarded schema path — additive-diff gate, then `prisma migrate deploy` only when the host is not an install production fingerprint; issue #89 resolved 2026-07-22, production apply is `production-migrate` per #1290). Do not replace it with a bare `prisma migrate deploy`, and never reintroduce `db push` outside this script.
3. Domains: attach `<operator-production-domain>`; set `NEXT_PUBLIC_APP_URL` to match.
4. Enable Vercel Speed Insights (RUM) + set up Lighthouse CI budgets in GitHub Actions (BACKLOG S-6).
5. Deploy `<operator-production-project>`. Verify: `/` renders, `/organizer` requires sign-in, Stripe webhook test event returns 200.

### Deploy Button integration details

The button clones `https://github.com/The-AIE/conference-os` (it works for visitors only while the repository is public) and opens Vercel's project creation flow. The `stores` parameter provisions Neon. `productSlug` is `neon`, from the Marketplace product at <https://vercel.com/marketplace/neon/neon> (`vc i neon/neon`). Vercel's parameter contract is <https://vercel.com/docs/deploy-button/source>. `integration-ids` is empty: Clerk and Resend `oac_` ids live in the Vercel Integrations Console (<https://vercel.com/docs/deploy-button/integrations>) and are not on the public Marketplace pages. Leave them empty until a signed-in console read supplies them. Do not invent an id.

The button prompts for `SECRETS_ENCRYPTION_KEY` (`openssl rand -base64 32`). That name is not injected by Neon, Clerk, or Resend.

On Vercel, when `NEXT_PUBLIC_APP_URL` is unset, `scripts/build.mjs` assigns `https://$VERCEL_PROJECT_PRODUCTION_URL` for both `VERCEL_ENV=production` and `VERCEL_ENV=preview`. It never reads `VERCEL_URL`. An explicit value is still preferred for a custom domain. `npm run bootstrap` treats the variable as satisfied when `VERCEL=1`, `VERCEL_ENV` is production or preview, and `VERCEL_PROJECT_PRODUCTION_URL` is present. Off Vercel, a missing `NEXT_PUBLIC_APP_URL` still fails the required check.

#### Environment variables each integration injects

Per the vendors' published docs, not yet observed on a throwaway project.

Neon, Vercel-managed native integration (the `stores` product above): <https://neon.com/docs/guides/vercel-managed-integration#environment-variables-set-by-the-integration>

- `DATABASE_URL` — pooled connection string
- `DATABASE_URL_UNPOOLED` — direct connection string
- `PGHOST`, `PGHOST_UNPOOLED`, `PGUSER`, `PGDATABASE`, `PGPASSWORD`
- `POSTGRES_*` — legacy names for old Vercel Postgres templates
- `NEON_AUTH_BASE_URL`, `VITE_NEON_AUTH_URL` — only when Managed Better Auth is enabled
- `NEON_REALTIME_URL`, `NEON_REALTIME_SECRET` — only when Realtime is enabled

The Neon-managed "link an existing account" integration documents the same `DATABASE_URL` and `DATABASE_URL_UNPOOLED` names, plus legacy `POSTGRES_URL` and `PG*` variables: <https://neon.com/docs/guides/neon-managed-vercel-integration>. The Deploy Button store is the native product, so the Vercel-managed list is the one that applies to the button.

Clerk Marketplace integration: <https://clerk.com/docs/guides/development/integrations/platforms/vercel-marketplace>

- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
- `CLERK_SECRET_KEY`

Resend's Vercel integration listing says the connected project receives `RESEND_API_KEY`: <https://vercel.com/integrations/resend>. The Marketplace guide at <https://resend.com/docs/guides/vercel-marketplace-integration> says the install provisions an API key and does not print the variable name.

ConferenceOS requires the canonical names `DATABASE_URL`, `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`, and `RESEND_API_KEY`. A different injected name is a stop, not an alias (#229). `validateCanonicalDatabaseUrlSource` in `src/lib/database-url.ts` fails closed when `DATABASE_URL` is unset and any of these sidecars is set: `conferenceos_DATABASE_URL`, `conferenceos_POSTGRES_URL`, `conferenceos_POSTGRES_PRISMA_URL`, `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `POSTGRES_URL_NON_POOLING`, `DATABASE_URL_UNPOOLED`. The app reads unprefixed `DATABASE_URL` only.

Regenerate the link above and compare it to this section's anchor:

```bash
npm run check:deploy-button
```

The README does not include this button yet. A first deployment is Production and still fails today's production gates until #2444 slice 4.

## 10. Post-deploy verification checklist

- [ ] `npm run bootstrap -- --prod` exits 0 (run locally with the `<operator-production-project>` Production environment pulled via `vercel env pull`)
- [ ] `npm run harden -- --prod` exits 0 (no fail-severity security findings; warnings must be intentional)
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

This runbook + `.env.example` + `npm run bootstrap` + `npm run harden` are the install contract. When you add a feature that needs configuration: (1) add the variable to `.env.example` with a [LEVEL] tag, (2) add a check to `scripts/bootstrap.ts`, (3) add its setup step here, (4) if it's toggleable, register it in the feature-flags settings (schema-delta §Y). When you add a **security** gate: register it in `src/lib/hardening/` (and the build twin `scripts/hardening-pass.mjs` when it must fail the Vercel deploy) rather than scattering a one-off assert. An agent doing a fresh install should be able to go from `git clone` to green `bootstrap -- --prod` and `harden -- --prod` using only this document.

## 11. Staging vs production (F-44)

Three environments, one promotion path:

| | development | staging | production |
|---|---|---|---|
| Where | local | dedicated Vercel deployment (or `staging` branch env scope) | Vercel production |
| DB | Production-isolated nonproduction resource named in the committed install map; verify scope before use | Production-isolated nonproduction resource named in the committed install map; verify branch override | canonical Neon Production branch |
| `NEXT_PUBLIC_APP_ENV` | development | staging | production |
| Stripe | sk_test_ | sk_test_ | sk_live_ |
| Twilio | test credentials / magic numbers | test credentials | live + A2P campaign |
| Clerk | dev instance | staging instance | production instance |
| Seeding | only after isolated DB identity is verified; destructive to shared fixtures | only after isolated DB identity is verified; destructive to shared fixtures | NEVER |
| Robots | n/a | noindex + banner | indexed |

Rules: promotion is always the same git commit deployed upward — data never copies from staging to production; secrets never share across environments; every release candidate gets its E2E + Lighthouse run against staging before the production deploy. Verify any environment with `npm run bootstrap` (`--staging` / `--prod`).
