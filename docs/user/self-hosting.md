# Self-hosting guide

ConferenceOS is a Next.js application backed by PostgreSQL through Prisma. This
guide summarizes the user-facing operating boundary. The canonical deployment,
schema, and production record remains [`docs/DEPLOYMENT.md`](../DEPLOYMENT.md)
and the production runbook remains
[`docs/runbooks/production-setup.md`](../runbooks/production-setup.md).

## Core requirements

The bootstrap contract requires:

- `DATABASE_URL` for an isolated PostgreSQL database; and
- `NEXT_PUBLIC_APP_URL` for the installation's canonical HTTPS origin.

Protected pages require valid Clerk configuration. In production,
`SECRETS_ENCRYPTION_KEY` is also a hard boot requirement, as is a shared signing
secret (`NEXTAUTH_SECRET` or `CLERK_SECRET_KEY`). Production includes any runtime
with `VERCEL_ENV=production` or `NEXT_PUBLIC_APP_ENV=production`, and
`NODE_ENV=production` outside Vercel `preview` and `development`, including
self-hosted `next start`. The app refuses to start in production without a valid
`SECRETS_ENCRYPTION_KEY` and either `NEXTAUTH_SECRET` or `CLERK_SECRET_KEY`. Generate
the encryption key with `openssl rand -base64 32`, and generate a separate random
signing secret. Preserve the encryption key with your recoverable backups.
Missing or invalid encryption material stops boot and sensitive writes; missing
signing material stops Node server boot and capability issuance. Public built-in
signing values are never used in production. `CONFIRMATION_TOKEN_SECRET` and
`EVENT_ACCESS_SECRET` optionally override the shared secret for those features.
They fall back to `NEXTAUTH_SECRET`, then `CLERK_SECRET_KEY`.
`COMM_PREFERENCE_TOKEN_SECRET` separately overrides communication-preference link
signing, falls back only to `CLERK_SECRET_KEY`, and disables token issuance if
neither is set.

For local development only, the explicit opt-out is `NODE_ENV=development npm run dev`
with neither deployment environment marked production. It permits missing encryption
keys (plaintext writes through `sealSecret`) and development signing values.
Configured encryption keys must always be valid. Never use that mode for a hosted installation.
`ALLOW_MISSING_SECRETS_ENCRYPTION_KEY=1` cannot bypass production validation.
Local production builds also need keys when `NODE_ENV=production`.
Vercel `preview` and `development` retain optional keys even when
`NODE_ENV=production`, unless `NEXT_PUBLIC_APP_ENV=production`. Use disposable
random keys for disposable data, and keep them consistent between build and start. Existing ciphertext needs its original key. See the
[legacy answer limitations](../runbooks/field-encryption.md#registration-answer-row-binding-534)
for the limits of existing ciphertext.

Stripe, Resend,
Anthropic, Slack, ESP, webinar, ads, UploadThing, SMS, and other provider
integrations are optional and must degrade safely when unset.

Without valid Clerk keys, protected routes fail closed to `/setup-required`.
Without live Stripe configuration, do not present the installation as accepting
real payments.

Answer reports and special-needs rosters display `[unreadable answer — contact
organizer]` for malformed ciphertext. Missing or invalid encryption keys and
ciphertext authentication failures stop the report instead of hiding answers.
Keep the original key when restoring encrypted data.

## Install locally

1. Use the repository-supported Node.js version.
2. Create a PostgreSQL database that is isolated from Preview and production.
3. Copy the documented environment template and set only local values.
4. Run `npm ci`.
5. Run `npx prisma generate`.
6. Apply committed migrations using the repository's approved local procedure.
7. Optionally run `npm run seed:demo` only against the isolated local database.
   If that database is not on `localhost`, stamp it first while it is still
   empty (see [Seeding a database you control](#seeding-a-database-you-control)).
8. Run `npm run dev` and open `http://localhost:3111`.

Demo Mode can be opened with `/?demo=1` when the database contains a demo-mode
event. It provides fictional, read-only role previews and is useful for
verifying the interface without creating privileged accounts.

## Validate before deployment

Run the repository's current gates, including:

```bash
npx prisma generate
npm run typecheck:ci
npm test
npm run lint
npm run auth:boundary:check
git diff --check
npm run build
```

Also test these stories against the intended deployment and database:

- signed-out public event home, schedule, speakers, sponsors, policies, and
  registration states;
- `/setup-required` behavior when authentication is intentionally absent;
- signed-in organizer and role-scoped access when Clerk is configured;
- one approved test registration in the same Stripe mode intended for launch;
- optional-provider unavailable states and, when configured, provider delivery;
- Demo Mode read-only behavior and server-side mutation rejection.

## Database and schema safety

- Never guess or copy a production database URL into local, Preview, or demo.
- Never run seeds, resets, destructive migrations, or load tests against a
  shared or production database.
- Local `npm run build` does not authorize or apply a production schema change.
- The Vercel build wrapper has a guarded additive-only schema path followed by
  `prisma migrate deploy`. Read the deployment record before relying on it.
- Never bypass the guarded path with an ad hoc production migration, and never
  reintroduce `prisma db push`.
- Schema, data migration, branch promotion, and production apply are separate
  owner-controlled decisions even when code review and CI are green.

### Seeding a database you control

`npm run seed`, `npm run seed:demo`, and the purge scripts delete data, so they
refuse any database they cannot prove is disposable. Only local hosts are safe
by default: `localhost`, `*.localhost`, `127.0.0.1`, `0.0.0.0`, and IPv6 loopback
(`::1` / `[::1]`). No remote endpoint is safe because of a constant or an
install-map preview entry. Every other disposable database needs a matching
stamp, unless the caller's explicit per-run force override is used:

```bash
# DATABASE_URL points at a new, empty database you own
npx prisma migrate deploy
npm run db:stamp-disposable              # refuses if any counted table has rows
npm run seed                             # now allowed for this database
npm run db:stamp-disposable -- --status  # check
npm run db:stamp-disposable -- --remove  # take the stamp off
```

- The stamp is a row in the database itself, bound to the host you stamped it
  through. A copy of the database (a restore or a Neon branch) has a different
  host, so the copied stamp does not count. Seed with the same host form you
  stamped with (a Neon pooler host and its direct host are different hosts).
- Stamping refuses a host listed in `PROTECTED_DATABASE_HOSTS`, a known
  production host, an ambiguous connection string, `VERCEL_ENV=production`, or
  a database that already holds events, registrations, ticket orders,
  virtual registrations, or CRM contacts. Only the existing-data override below
  bypasses the row-count refusal. Prefer stamping before seeding.
- `PROTECTED_DATABASE_HOSTS` only ever adds protection. Nothing in the
  environment can mark a database disposable.
- Never stamp a database you will run production on. A stamp lets the seed
  delete everything in it.
- `SEED_FORCE=1` still overrides every check for one run. Use it only when you
  are certain the target is disposable.

The field-encryption, Slack-webhook-encryption, and site-integration-settings
backfills, the virtual-registration deduplicator, live external-image ingestion,
and the rate-limit-key verifier also accept a matching stamp. Missing,
unreadable, or copied stamps do not authorize work. The three backfills use
`BACKFILL_FORCE=1`, the deduplicator uses `DEDUP_FORCE=1`, and live external-image
ingestion uses `--allow-protected-db` as their single-run overrides. The
rate-limit verifier has no host override: it still requires
`RATE_LIMIT_VERIFY_NONPROD=1`, refuses
production runtimes, and separately requires `RATE_LIMIT_VERIFY_SEEDED_DB=1`
when Event rows exist; neither flag bypasses its host/stamp guard.

#### Existing fixture databases (operator only)

An operator may stamp an already-seeded nonproduction fixture database with
`--existing-data` and `--confirm-target <host>` (or `--confirm-target=<host>`). Never stamp a database you will
run production on. This override permits future seed and purge runs to delete data;
it does not bypass production, protected-host, or ambiguous-URL checks.

First verify `DATABASE_URL` identifies the intended fixture database and record
its host, database name, and `--status` output in an operator-controlled run log.
Use the exact normalized host printed by the command when confirmation is
missing. Confirmation is the host only; the operator must check the database
name in the printed target before running. Confirmation-mismatch refusals,
existing-row-count refusals, and successful stamps print the serialized full
target. The full target still comes from the existing `DATABASE_URL` parser,
including its `PGPORT` fallback. The port,
database, and selectors remain part of the persisted stamp target.
For example, for a fixture database whose normalized host is `fixtures.example`:

```bash
npm run db:stamp-disposable -- --existing-data --confirm-target fixtures.example
npm run db:stamp-disposable -- --status
```

The confirmation is compared byte-for-byte: added spaces, case changes, a port,
a URL, or the serialized target tuple are not accepted. Both flags may appear
only once and cannot be combined with `--status` or `--remove`. Unknown arguments
are refused. `--confirm-target` alone is refused. Environment variables such as
`SEED_FORCE=1` or `STAMP_EXISTING_DATA=1` do not enable this stamping override.

On success the command prints nonzero counts for events, registrations, ticket
orders, virtual registrations, and CRM contacts (or reports no rows in those
tables). It records the operator with an `(existing-data)` suffix, or just
`(existing-data)` when no operator name is available. `--status` displays that
persisted value. Stamping again replaces the singleton stamp's target, operator,
and timestamp, including a stale stamp copied from another target.

Reverting the CLI change does not revoke stamps already written. To roll back,
use each exact database recorded in the run log, run
`npm run db:stamp-disposable -- --remove`, and verify that
`npm run db:stamp-disposable -- --status` reports `Not stamped` for each one.

## Authentication and roles

Configure Clerk for the exact deployment domain. Use site admin only for
sitewide administration; use event membership, reviewer invitations, sponsor
associations, the `checkin` role, promoter access, and scoped MCP keys for
narrow jobs. Test denial paths as carefully as successful access.

## Optional integrations

Configure each provider independently and test its unavailable state before
testing the live path. In particular:

- Stripe controls hosted payment checkout and webhooks.
- Resend controls transactional email and invitations.
- Clerk controls accounts and protected routes.
- Inngest runs durable scheduled and background work.
- Webinar, ESP, ads, Slack, SMS, AI, and upload providers add specific features
  without becoming core boot requirements.

Never copy credentials into documentation, screenshots, issue comments, logs,
or agent prompts. Provider and DNS mutations remain owner-controlled.

## Backups, monitoring, and recovery

Before launch, document database backups and restore testing, provider alerting,
deployment rollback, incident contacts, and a break-glass path. Verify the
hosted application, not only the deployment status. A green build does not
prove that domains, migrations, icons, authentication, webhooks, or external
providers work end to end.

## Upgrade discipline

Read the release diff, back up the database, test against an isolated copy, run
the full validation suite, and rehearse applicable migrations before updating a
production branch. After deployment, verify the live SHA, migrations, public
routes, protected access, and required providers before announcing success.
