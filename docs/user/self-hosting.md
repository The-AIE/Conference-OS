# Self-hosting guide

ConferenceOS is a Next.js application backed by PostgreSQL through Prisma. This
guide summarizes the user-facing operating boundary. The repository deployment
and schema contract remains [`docs/DEPLOYMENT.md`](../DEPLOYMENT.md)
and the production runbook remains
[`docs/runbooks/production-setup.md`](../runbooks/production-setup.md).

## Core requirements

The bootstrap contract requires:

- `DATABASE_URL` for an isolated PostgreSQL database; and
- `NEXT_PUBLIC_APP_URL` for the installation's HTTPS origin in production, or
  `http://localhost:3111` for local use.

Protected pages require valid Clerk configuration. In production,
`SECRETS_ENCRYPTION_KEY` and either `NEXTAUTH_SECRET` or `CLERK_SECRET_KEY` are hard boot requirements. This includes self-hosted `NODE_ENV=production`; preview requires the same signing configuration as production. Exact Vercel preview/development retain optional encryption keys unless `NEXT_PUBLIC_APP_ENV=production`. Generate separate random keys with `openssl rand -base64 32`. Preserve the encryption key with recoverable backups. Missing signing material stops Node boot and capability issuance; `CONFIRMATION_TOKEN_SECRET` and `EVENT_ACCESS_SECRET` optionally override NEXTAUTH_SECRET, then CLERK_SECRET_KEY. `COMM_PREFERENCE_TOKEN_SECRET` falls back only to CLERK_SECRET_KEY; without either, preference tokens are disabled.
For local development only, `NODE_ENV=development npm run dev` permits missing keys with no `VERCEL_ENV` or with `VERCEL_ENV=development`, unless `NEXT_PUBLIC_APP_ENV=production`. Configured encryption keys must always be valid; `ALLOW_MISSING_SECRETS_ENCRYPTION_KEY` cannot bypass production checks. See [key requirements and legacy limitations](../runbooks/field-encryption.md#registration-answer-row-binding-534).

Stripe, Resend,
Anthropic, Slack, ESP, webinar, ads, UploadThing, SMS, and other provider
integrations are optional and must degrade safely when unset.

Without valid Clerk keys, protected routes fail closed to `/setup-required`.
Without live Stripe configuration, do not present the installation as accepting
real payments.

Answer reports and special-needs rosters display `[unreadable answer — contact
organizer]` for malformed writer-envelope ciphertext. Missing or invalid encryption keys and
row authentication failures stop the report instead of hiding answers. Legacy prefix text is preserved.
Keep the original key when restoring encrypted data.

## Install locally

1. Install Node.js 22 and create a PostgreSQL 16 database that is isolated from
   Preview and production. If PostgreSQL 16 binaries are already installed but
   you do not have `sudo`, this creates a user-owned cluster on a non-default
   port:

   ```bash
   export POSTGRES_BIN="$(pg_config --bindir)"
   test -x "$POSTGRES_BIN/initdb"
   test -x "$POSTGRES_BIN/pg_ctl"
   test -x "$POSTGRES_BIN/createdb"
   LOCAL_POSTGRES_DIR="$(mktemp --directory --tmpdir conferenceos-postgres.XXXXXX)"
   export LOCAL_POSTGRES_DIR
   case "$LOCAL_POSTGRES_DIR/" in
     "$PWD/"*) rmdir "$LOCAL_POSTGRES_DIR"; echo "Temporary directory is inside the checkout" >&2; exit 1 ;;
   esac
   touch "$LOCAL_POSTGRES_DIR/.conferenceos-local-cluster"
   export PGDATA="$LOCAL_POSTGRES_DIR/data"
   export PGSOCKET="$LOCAL_POSTGRES_DIR/socket"
   mkdir --mode=700 "$PGSOCKET"
   export PGPORT=55432
   export PGUSER="$(id -un)"
   "$POSTGRES_BIN/initdb" --pgdata="$PGDATA" --auth-local=trust --auth-host=trust
   "$POSTGRES_BIN/pg_ctl" --pgdata="$PGDATA" --log="$LOCAL_POSTGRES_DIR/server.log" \
     --options="-p $PGPORT -h 127.0.0.1 -k $PGSOCKET" start
   "$POSTGRES_BIN/createdb" --host=127.0.0.1 --port="$PGPORT" conferenceos
   export DATABASE_URL="postgresql://$PGUSER@127.0.0.1:$PGPORT/conferenceos"
   ```

   `pg_config --bindir` locates the versioned server binary directory used by
   packaged PostgreSQL installations even when server commands are not on
   `PATH`. Confirm `pg_config --version` reports PostgreSQL 16 before continuing.
   The exported localhost URL matches that cluster and needs no remote TLS
   flags. Host trust is confined to the loopback-only listener in this local
   example, and the explicit socket directory is private and user-writable.
   The guarded `mktemp` check keeps mutable database state outside the source
   checkout. When finished, stop the cluster and remove only the marked
   temporary directory created above:

   ```bash
   "$POSTGRES_BIN/pg_ctl" --pgdata="$PGDATA" stop
   test "$PGDATA" = "$LOCAL_POSTGRES_DIR/data"
   test "$PGSOCKET" = "$LOCAL_POSTGRES_DIR/socket"
   test -O "$LOCAL_POSTGRES_DIR"
   test -f "$LOCAL_POSTGRES_DIR/.conferenceos-local-cluster"
   rm -rf -- "$LOCAL_POSTGRES_DIR"
   unset DATABASE_URL PGDATA PGSOCKET PGPORT PGUSER LOCAL_POSTGRES_DIR POSTGRES_BIN
   ```
2. Run `npm ci`.
3. Copy `.env.example` to `.env` and set `DATABASE_URL` and
   `NEXT_PUBLIC_APP_URL=http://localhost:3111`. Organizer sign-in requires
   matching Clerk publishable and secret keys. Use Clerk development keys only
   for local/demo work; a real production installation uses production Clerk
   keys for its deployment domain.
4. Clear inherited datasource overrides, then generate the Prisma client and
   apply committed migrations. Prisma loads the now-authoritative `.env`:

   ```bash
   unset DATABASE_URL DIRECT_URL
   npx prisma generate
   npx prisma migrate deploy
   ```

   Keep those variables unset for the remaining local steps. If the shell URL
   and `.env` URL differed, this prevents migration, seed, and development from
   silently using different databases.
5. Optionally load fictional sample data only into the isolated local database:

   ```bash
   env -i PATH="$PATH" node --env-file=.env --import tsx scripts/seed-demo.ts
   ```

   The clean environment makes `.env` authoritative, so an already-exported
   `DATABASE_URL` or force flag cannot redirect or weaken this run. This
   Unix-shell command intentionally preserves only `PATH` before Node loads
   every setting from `.env`.

   If that database is not on `localhost`, stamp it first while it is still
   empty (see [Seeding a database you control](#seeding-a-database-you-control)).
6. Start the development server with the same `.env` authority and open
   `http://localhost:3111`:

   ```bash
   unset DATABASE_URL DIRECT_URL
   npm run dev
   ```

The sample command prints final row counts for ticket types, registrations,
CFP submissions, sponsors, sessions, and the other fixture groups. Treat a
missing or zero count as a failed sample-data check. Verify the public fixture
at `http://localhost:3111/events/conferenceos-demo`; viewing that public route
does not require an account. The seed does not create an administrator, and
neither the seed nor Demo Mode bypasses authentication. Organizer pages still
require Clerk sign-in and authorization. Demo Mode is a separate read-only
preview capability for fictional role views when an organizer enables it.

## Trusted client addresses and reverse proxies

Rate limits, abuse counters, event password attempts, embed CIDR checks, and
request-derived audit/consent addresses use one resolver. On Vercel (`VERCEL=1`),
it reads only the platform-overwritten `x-vercel-forwarded-for` header. Do not
set `VERCEL=1` on a self-hosted server: callers there can forge that header.

For self-hosting, `TRUSTED_PROXY_HOPS` is the exact number of trusted reverse
proxies between the visitor and Next.js. It defaults to `0`. A positive value
selects that position from the **right** of `X-Forwarded-For`; for two proxies,
`forged-prefix, visitor, proxy-one` selects `visitor`. Each proxy must append
its actual socket peer, and the public edge can instead overwrite the incoming
header. Restrict access to the origin to that chain. Do not configure a hop
count when a caller can bypass a proxy, use a shorter path, or supply the
selected entry. `x-real-ip`, `cf-connecting-ip`, and `Forwarded` are never used.

For one nginx proxy on the same machine, bind Next.js to loopback with
`npm start -- --hostname 127.0.0.1`, set `TRUSTED_PROXY_HOPS=1`, and use the
following location inside your TLS-enabled nginx server block. `$remote_addr`
is nginx's socket peer; do not configure nginx's real-IP module to trust
arbitrary caller headers. Keep port 3000 inaccessible externally.

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Without a proxy, the resolver uses the transport socket when the calling
adapter supplies it. Next.js App Router's Request and `headers()` APIs expose
no socket, so `next start` with `TRUSTED_PROXY_HOPS=0` cannot distinguish client
addresses: clients share the `unknown` limiter bucket within each endpoint quota.
Requests, including anonymous bug reports, remain usable until that shared limit
is reached; an unknown address alone does not cause a 503. IP audit/consent fields
are omitted, and CIDR-only embeds deny access. Use the proxy configuration above
when distinct per-client limits are needed. Invalid hop counts, malformed
addresses, missing platform headers, and incomplete proxy chains also fail
closed to an unknown address; they never fall back to caller-supplied headers.

Ticket-transfer emails use only the origin of `NEXT_PUBLIC_APP_URL`. Set it to
the installation's canonical HTTP(S) URL (HTTPS in production). If it is absent
or invalid, the transfer-link action returns `Could not create a safe transfer
link`, writes no transfer token, and sends no email. Request `Host` and
forwarded-host headers cannot repair missing configuration.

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

For the canonical project, the database bound to the Vercel **Production**
environment is persistent and must never be stamped, including when it serves
demo data. There is no demo exemption. Disposable seeds, purges, and rehearsals
belong on a separate staging database that is never bound to Production.
That database was provisioned and stamped by the owner on 2026-11-30, with its
schema applied. The owner confirmed that it is not the Production binding and
that the served database remains unstamped (PR #497, owner coordination note).
No environment variable was changed. Reverify the target and its separation
from Production before disposable work.

Vercel Production builds (`VERCEL=1`, `VERCEL_ENV=production`) refuse any
`DisposableDatabaseStamp` row before `next build`, even if its target differs
from the current URL. There is no exemption variable. Preview and Development
skip this database read; local `npm run build` does not run it.

The dependency-neutral `scripts/lib/maintenance-database-policy.mjs` serves the migration ledger, rehearsal rollback, DSAR index verifier, disposable-stamp guard, and rehearsal initializer. Connection-opening consumers validate the full target; `sslForDatabaseUrl` selects TLS without target defaults or certificate-file I/O. DSAR validation runs only for prefixes with DSAR indexes. Node clients verify the certificate chain and the URL's DNS name or IP address for remote defaults and explicit `prefer`, `require`, or `verify-full`, including loopback, without plaintext fallback. Omitted modes keep loopback non-TLS. Explicit Node `verify-ca` checks only the chain; `disable` disables TLS. Malformed targets, conflicting/duplicate parameters and identity bypasses refuse. Every `database` query parameter is rejected, including empty or matching values; the pathname is the sole database identity. `sslaccept=strict` and `uselibpqcompat=false` are accepted and stripped before pg; `uselibpqcompat=true` requires `verify-full` (the initializer still refuses it). Credentials, including reserved characters and literal percent escapes, round-trip.

Private CAs use a readable PEM file with `sslmode=verify-full&sslrootcert=<path>`; relative paths resolve before Prisma runs. Node also accepts roots with `verify-ca` and uses its default trust store for absent roots or `sslrootcert=system`. Node supports `postgres` or `direct` TLS negotiation, defaulting from `PGSSLNEGOTIATION`; `PGSSLMODE` cannot override policy. Client certificates are unsupported. Production's stricter single-root, target and environment restrictions below remain.

Build, production apply, initialization and rollback Prisma subprocesses translate URLs to `sslmode=require&sslaccept=strict`, mapping private roots to Prisma's `sslcert`. They refuse remote non-TLS, chain-only TLS, direct negotiation and ambiguous inputs before database work; local non-TLS development remains supported. Supply the original URL: no separate Prisma URL is required. Node and Prisma trust stores may differ; supply the same private CA when needed by both.

The production rule has three outcomes: a successful read with no stamp proceeds;
a successful read with any stamp refuses; every other outcome refuses with a
fixed, secret-free failure code. There is no warning-and-continue path and no
stamp-read retry. A missing stamp table always refuses, including on an empty
database. Apply the committed stamp-table migration through the appropriate
migration workflow before building; catalog emptiness is not a stamp read.

Production requires an explicit database path and authority user, consistent
host/user sources and an authority port (or the default 5432). A query port must
equal that authority/default port. The public schema and explicit
`sslmode=verify-full` are required. Weaker or omitted TLS modes refuse, including
`require` and `verify-ca`. Certificate-chain and
hostname checks also apply to `localhost`. IP-literal Production hosts refuse
with `STAMP_TLS_READ_FAILED` because the application driver does not verify
their identity consistently with the stamp reader and Prisma CLI. Use a DNS
hostname covered by the certificate. A private CA file must contain exactly one
valid, nonempty PEM certificate; certificate bundles refuse with the fixed
`STAMP_TLS_READ_FAILED` code before schema work because the stamp client and
Prisma CLI do not consume bundles consistently. Production refuses
`sslrootcert=system` with
`STAMP_TLS_READ_FAILED`; omit `sslrootcert` to use each client's default trust
store. TLS negotiation must be omitted or `sslnegotiation=postgres`; `direct`
refuses with the same code because Prisma CLI does not support it.
Unsupported or repeated URL parameters refuse. Ambient `PG*` variables and
`NODE_TLS_REJECT_UNAUTHORIZED=0` refuse so the stamp reader cannot silently check
a different target or trust policy from the application and migrations. Accepted
connection targets use the application's `pg` parser. Reserved escapes in the
database path (such as `%2F`) and multi-segment paths refuse because application
and migration parsers can disagree; ordinary encoded spaces remain supported.
For production schema commands only, the build translates `verify-full` into
Prisma CLI's `sslmode=require&sslaccept=strict` and maps a validated
single-certificate private `sslrootcert` file to its `sslcert` parameter. This
prevents plaintext fallback and verifies
both the certificate chain and hostname. The application retains the original
URL. Accepted TLS parameters are `sslmode=verify-full`, an optional private
`sslrootcert` file, and optional `sslnegotiation=postgres`.

Failures report only fixed codes: `STAMP_CONNECTION_FAILED`, `STAMP_TIMEOUT`,
`STAMP_AUTH_FAILED`, `STAMP_PERMISSION_DENIED`, `STAMP_TLS_READ_FAILED`,
`STAMP_PARAMETER_UNSUPPORTED`, `DATABASE_URL_TARGET_AMBIGUOUS`,
`STAMP_TABLE_MISSING`, `STAMP_CLIENT_LOAD_FAILED`, or `STAMP_READ_FAILED`.
A found stamp reports `STAMPED_DATABASE_REFUSAL`. Connection refusal, reset or
clean closure at any stage, authentication, permission, certificate, and unknown
read failures all stop before schema work. The attempt has 10-second driver
limits and a 15-second overall deadline, followed by at most one second of
cleanup. Only a conclusive unstamped result logs
`[disposable-stamp] Production database has no disposable stamp.`

A refusal caused by finding a stamp means that the Production binding or its
stamp violates the policy. The owner verifies the actual target and its matching
`EXPECTED_DATABASE_HOST`. If Production points at a disposable target, the
owner repoints it to the persistent, unstamped served database. If the intended
persistent database was stamped in error, only the owner may remove that stamp
after verifying the target and data-safety decision, then redeploy:

```bash
DATABASE_URL='<target-database-url>' npm run db:stamp-disposable -- --remove
```

Replace the placeholder privately. The build never removes a stamp for you.
Rollback is the immediate mitigation for a blocked production deployment;
stamp removal requires owner approval and is not an automatic rollback step.

Any refusal other than `STAMPED_DATABASE_REFUSAL` leaves stamp status unknown.
Correct the reported failure and rerun the build; only the no-stamp log marker
records a successful read with no stamp row.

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

### Back up plain PostgreSQL

Use placeholders in your shell; never put a database URL in documentation or
source control. Record a UTC recovery point immediately before the upgrade and
keep it with the dump and candidate revision:

```bash
export SOURCE_DATABASE_URL='<source-postgresql-url>'
export BACKUP_FILE='<absolute-path-to-backup.dump>'
date -u +%Y-%m-%dT%H:%M:%SZ
pg_dump --format=custom --file="$BACKUP_FILE" "$SOURCE_DATABASE_URL"
pg_restore --list "$BACKUP_FILE"
```

`pg_dump` captures the selected database, including its schema, data,
extension declarations, and `_prisma_migrations`; it does not create
cluster-level login roles. Record the source extensions and arrange for the
same extensions and referenced owner/grant roles on the restore server:

```bash
psql "$SOURCE_DATABASE_URL" --command='SELECT extname, extversion FROM pg_extension ORDER BY extname;'
```

### Restore into a new empty database

Create a separate, empty database through your PostgreSQL provider or DBA. Do
not point the source app at it and do not run Prisma migrations before the
restore. Set its URL, confirm it is empty, then restore:

```bash
export RESTORE_DATABASE_URL='<new-empty-postgresql-database-url>'
psql "$RESTORE_DATABASE_URL" --command='SELECT current_database();'
psql "$RESTORE_DATABASE_URL" --command='\dt'
pg_restore --exit-on-error --single-transaction \
  --dbname="$RESTORE_DATABASE_URL" "$BACKUP_FILE"
psql "$RESTORE_DATABASE_URL" \
  --command='SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY started_at;'
DATABASE_URL="$RESTORE_DATABASE_URL" npx prisma migrate status
```

The default restore preserves recorded ownership and grants, so the referenced
roles must already exist. For a disposable restore where the restore login
should own everything, add `--no-owner --no-acl` to `pg_restore` and record
that the rehearsal did not reproduce source ownership or grants. A failed
restore is not a recovery copy; fix the roles, extensions, or privileges and
restore again into a newly emptied database.

First validate the dump with a separate checkout at the exact source revision
recorded with the backup. This checks that the recovered database can run the
code that created it; it is not yet an upgrade rehearsal. Install that
checkout's locked dependencies before building and use one validation origin
consistently for build and start. The repository's `postinstall` step generates
the matching Prisma client during `npm ci`.

Production-mode build and `npm start` require `SECRETS_ENCRYPTION_KEY` and
signing material even when no external provider is configured. For this
account-free local rehearsal only, generate throwaway values and keep them in
the current shell. Never deploy these values or substitute them for the source
instance's recoverable encryption and signing keys:

```bash
npm ci
export LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export LOCAL_REHEARSAL_NEXTAUTH_SECRET="$(openssl rand -base64 32)"
DATABASE_URL="$RESTORE_DATABASE_URL" \
NEXT_PUBLIC_APP_URL='http://localhost:3112' \
SECRETS_ENCRYPTION_KEY="$LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY" \
NEXTAUTH_SECRET="$LOCAL_REHEARSAL_NEXTAUTH_SECRET" \
  npm run build
DATABASE_URL="$RESTORE_DATABASE_URL" \
NEXT_PUBLIC_APP_URL='http://localhost:3112' \
SECRETS_ENCRYPTION_KEY="$LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY" \
NEXTAUTH_SECRET="$LOCAL_REHEARSAL_NEXTAUTH_SECRET" \
PORT=3112 npm start
```

While that process runs, use another shell with the same
`RESTORE_DATABASE_URL` export to complete the account-free source revision
proof:

```bash
curl --fail --show-error --silent --output /dev/null \
  http://localhost:3112/events/conferenceos-demo
curl --fail --show-error --silent --output /dev/null \
  http://localhost:3112/events/conferenceos-demo/schedule
psql "$RESTORE_DATABASE_URL" --set=ON_ERROR_STOP=1 <<'SQL'
SELECT
  (SELECT count(*) FROM "Event") AS events,
  (SELECT count(*) FROM "Session") AS sessions,
  (SELECT count(*) FROM "TicketType") AS ticket_types,
  ((SELECT count(*) FROM "Event") > 0
    AND (SELECT count(*) FROM "Session") > 0
    AND (SELECT count(*) FROM "TicketType") > 0) AS counts_ok
\gset proof_
\echo Event=:proof_events Session=:proof_sessions TicketType=:proof_ticket_types
\if :proof_counts_ok
\else
  \echo 'Account-free proof failed: every count must be positive.'
  \quit 1
\endif
SQL
```

Those two public routes plus nonzero counts for all three non-PII fixture tables
are the complete account-free success proof. Organizer sign-in is an additional
check only when Clerk is already configured; it is not part of this
provider-free rehearsal.

After the source-revision validation passes, stop that validation process and
use a separate checkout at the candidate revision. Restore a fresh empty copy
again before this step if the source validation changed any data. Install the
candidate's locked dependencies (including its generated Prisma client), apply
only its pending migrations to the
restored database, then build and start the candidate on the same validation
origin:

```bash
npm ci
DATABASE_URL="$RESTORE_DATABASE_URL" npx prisma migrate deploy
export LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export LOCAL_REHEARSAL_NEXTAUTH_SECRET="$(openssl rand -base64 32)"
DATABASE_URL="$RESTORE_DATABASE_URL" \
NEXT_PUBLIC_APP_URL='http://localhost:3112' \
SECRETS_ENCRYPTION_KEY="$LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY" \
NEXTAUTH_SECRET="$LOCAL_REHEARSAL_NEXTAUTH_SECRET" \
  npm run build
DATABASE_URL="$RESTORE_DATABASE_URL" \
NEXT_PUBLIC_APP_URL='http://localhost:3112' \
SECRETS_ENCRYPTION_KEY="$LOCAL_REHEARSAL_SECRETS_ENCRYPTION_KEY" \
NEXTAUTH_SECRET="$LOCAL_REHEARSAL_NEXTAUTH_SECRET" \
PORT=3112 npm start
```

These newly generated values are local to the candidate rehearsal. Never use
them as deployment keys or replace preserved source-instance keys with them.
Never run the rehearsal migration command against `SOURCE_DATABASE_URL`.
Repeat the same two `curl` commands and non-PII count query against the running
candidate. Exercise a changed public workflow only in the candidate stage.

A production-equivalent recovery test instead carries over the exact
`SECRETS_ENCRYPTION_KEY`; replacing it makes encrypted integration credentials
and registration answers unreadable. Carry over `DATA_SUBJECT_ERASURE_KEY` when
the source uses it. If Clerk is already configured for the restore origin, an
organizer may additionally sign in and inspect a known synthetic registration
without contacting attendees or payment providers. Do not add Clerk solely for
this account-free proof. Keep the real source instance running against the
source database throughout this off-to-the-side validation.

## Upgrade discipline

Read the release diff, back up the database, test against an isolated copy, run
the full validation suite, and rehearse applicable migrations before updating a
production branch. After deployment, verify the live SHA, migrations, public
routes, protected access, and required providers before announcing success.

### Rehearsal starting revision

The published self-hosting rehearsal starts from commit `e2561ac1`, the
`release` branch head when this rehearsal was defined. It is a commit, not a
tag or a general support promise. Check it out exactly:

```bash
git fetch origin release
git checkout --detach e2561ac169c1e03dd7847b3ef01175f3fc5f1843
test "$(git rev-parse HEAD)" = e2561ac169c1e03dd7847b3ef01175f3fc5f1843
```

Choose a reviewed candidate commit reachable from the repository. The
candidate revision's documentation governs the upgrade: read this guide and
`.env.example` from that candidate, not from the starting commit. Review the
[published release notes](https://github.com/The-AIE/conference-os/releases)
and inspect the migration and environment-template delta before proceeding:

```bash
export CURRENT_COMMIT=e2561ac1
export CANDIDATE_COMMIT='<full-candidate-commit>'
git fetch origin main release
git cat-file -e "${CANDIDATE_COMMIT}^{commit}"
git diff "$CURRENT_COMMIT".."$CANDIDATE_COMMIT" -- prisma/migrations/ .env.example
git show "$CANDIDATE_COMMIT":docs/user/self-hosting.md
```

### Upgrade an instance you run yourself

This is the procedure for a plain self-hosted process. The Vercel release,
pin-branch, install-map, and Updates-panel runbooks are maintainer/operator
paths for managed installs; they are not prerequisites here.

1. Record the current commit and prepare the backup destination and restore
   host described above, but do not take the final recovery dump yet.
2. Stop the application with its service manager and stop every background or
   scheduled worker that can write to the database. Confirm no writer remains;
   otherwise an accepted write could fall outside the recovery dump.
3. With all writers stopped, record the UTC recovery point, run `pg_dump`,
   `pg_restore --list`, and the extension query from the backup procedure.
   Keep those results with the current commit.
4. Fetch and check out the chosen candidate commit:

   ```bash
   git fetch origin main release
   git checkout --detach "$CANDIDATE_COMMIT"
   test "$(git rev-parse HEAD)" = "$CANDIDATE_COMMIT"
   ```

5. Install the candidate's locked dependencies and generate its Prisma client
   before invoking the candidate's bootstrap code:

```bash
npm ci
npx prisma generate
```

6. Compare the candidate `.env.example` with the saved runtime configuration.
   Preserve existing encryption and signing keys, add newly required settings,
   and export that configuration into the current shell. A production restart
   must retain those production values. For a provider-free local rehearsal,
   generate throwaway local-only boot values and validate the development
   contract:

```bash
export SECRETS_ENCRYPTION_KEY="$(openssl rand -base64 32)"
export NEXTAUTH_SECRET="$(openssl rand -base64 32)"
env -i PATH="$PATH" \
  SECRETS_ENCRYPTION_KEY="$SECRETS_ENCRYPTION_KEY" \
  NEXTAUTH_SECRET="$NEXTAUTH_SECRET" \
  node --env-file=.env --import tsx scripts/bootstrap.ts
```

   These values satisfy the unchanged production boot guard used by
   `npm run build` and `npm start`; they are not production configuration and
   must never replace recoverable deployed keys.
   A deployed production restart instead uses `npm run bootstrap -- --prod`.
   That flag intentionally requires the full production key set and live-key
   forms; it is not the provider-free local rehearsal mode.
7. Apply the candidate's committed migrations and build it:

```bash
npx prisma migrate deploy
npm run build
```

8. Restart the application with its service manager using the preserved
   production configuration. For the documented local rehearsal URL, use
   `PORT=3111 npm start`.
9. In the same checkout used by that process, confirm
   `git rev-parse HEAD`, run `npx prisma migrate status`, and complete the
   account-free success proof from a second shell with the same `DATABASE_URL`:

```bash
curl --fail --show-error --silent --output /dev/null \
  http://localhost:3111/events/conferenceos-demo
curl --fail --show-error --silent --output /dev/null \
  http://localhost:3111/events/conferenceos-demo/schedule
psql "$DATABASE_URL" --set=ON_ERROR_STOP=1 <<'SQL'
SELECT
  (SELECT count(*) FROM "Event") AS events,
  (SELECT count(*) FROM "Session") AS sessions,
  (SELECT count(*) FROM "TicketType") AS ticket_types,
  ((SELECT count(*) FROM "Event") > 0
    AND (SELECT count(*) FROM "Session") > 0
    AND (SELECT count(*) FROM "TicketType") > 0) AS counts_ok
\gset proof_
\echo Event=:proof_events Session=:proof_sessions TicketType=:proof_ticket_types
\if :proof_counts_ok
\else
  \echo 'Account-free proof failed: every count must be positive.'
  \quit 1
\endif
SQL
```

   Both public routes must succeed and all three non-PII fixture counts must be
   nonzero. That is the complete provider-free success criterion. Organizer
   sign-in, protected workflows, and configured providers are additional checks
   only when Clerk and those providers are already configured. Off Vercel,
   `/api/status` can fall back to the package version;
   the checkout plus a confirmed process restart is therefore weaker evidence
   than a build-embedded SHA. Record that limitation with the rehearsal.

Do not announce success until a separate restored-database instance has passed
the recovery checks above. If migration or application verification fails,
keep the original database and dump intact and follow the candidate's rollback
notes; do not edit an applied migration.

## Private infrastructure inventory

Keep `CONFERENCEOS_DATABASE_IDENTIFIERS` outside git; follow the [fictional example](../../config/database-identifiers.example.json). Valid slots are required for protected operations and nonlocal Preview/Development, not production imports or loopback. Bare Node scripts do not load `.env`. Committed topology, branch policy and production protection cannot be bypassed by examples or stamps; extra protected hosts only restrict.

Set `VERCEL_TEAM_ID` for hosting checks and `NEXT_PUBLIC_APP_URL` for public links. [Email setup](../runbooks/email-deliverability.md) requires a verified sender: `RESEND_FROM_EMAIL` for defaults, or explicit event/support senders with `RESEND_API_KEY`. Invalid/reserved senders refuse delivery; the unconfigured default is `example.invalid`.

Set event-keyed `SCHOLARSHIP_PROGRAMS_JSON` per the [example](../../config/examples/scholarship-programs.example.json). Missing/invalid production entries, including `workshopAccess`, fail closed with "Scholarship program information is unavailable." Local/test may use generic copy.

### Outbound bot contact

The link checker and Meetup GraphQL/iCal clients include a contact URL in their
User-Agent only when `NEXT_PUBLIC_APP_URL` is an explicit valid HTTP(S) origin.
Set it to your install's public origin without credentials, a path, query, or
fragment. If it is absent or invalid, requests retain their product/version
identifier and omit the contact URL. Hosting aliases and the public URL helper's
fallback are not used as bot contacts.
