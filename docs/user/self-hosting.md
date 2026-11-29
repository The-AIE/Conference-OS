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
`SECRETS_ENCRYPTION_KEY` is also a hard boot requirement. Stripe, Resend,
Anthropic, Slack, ESP, webinar, ads, UploadThing, SMS, and other provider
integrations are optional and must degrade safely when unset.

Without valid Clerk keys, protected routes fail closed to `/setup-required`.
Without live Stripe configuration, do not present the installation as accepting
real payments.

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
refuse any database they cannot prove is disposable. `localhost` counts. Any
other database counts only after you stamp it:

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
  host, so the copied stamp does not authorize seeding. Seed with the same host
  form you stamped with (a Neon pooler host and its direct host are different
  hosts).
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

Vercel Production builds (`VERCEL=1`, `VERCEL_ENV=production`) refuse any
`DisposableDatabaseStamp` row before `next build`, even when its target differs
from the current URL. There is no exemption variable. Preview and Development
skip the stamp check; local `npm run build` does not run it. No row or a missing
stamp table permits the build to continue. A TLS or handshake failure, or a
certificate failure when `sslmode=verify-ca` or `verify-full`, refuses the build
with `STAMP_TLS_READ_FAILED` before the schema-diff check. Ambiguous connection
settings also refuse a Vercel Production build with `STAMP_TLS_READ_FAILED`:
a host override that differs from the URL authority, repeated or unsupported
`sslmode`, or an `ssl`, `sslcert`, `sslkey`, or `sslpassword` parameter. The
refusal never logs the URL or parameter value. Other stamp-read
failures produce a warning and leave the existing schema-diff check to decide
whether to proceed. This includes a stamp-read
timeout: each read attempt has a 15-second deadline, followed by up to one
second for client cleanup. Transient Prisma `P1001` connection failures use the
same bounded retry policy as schema-diff reads.

For a disposable target, repoint Production to an unstamped database and update
`EXPECTED_DATABASE_HOST`. If the owner has confirmed that the stamped database
is the intended production target, remove its stamp against that database and
redeploy:

```bash
DATABASE_URL='<target-database-url>' npm run db:stamp-disposable -- --remove
```

Replace the placeholder privately. The build never removes a stamp for you.
Rollback is the immediate mitigation for a blocked production deployment;
stamp removal requires owner approval and is not an automatic rollback step.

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
