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

## Upgrade discipline

Read the release diff, back up the database, test against an isolated copy, run
the full validation suite, and rehearse applicable migrations before updating a
production branch. After deployment, verify the live SHA, migrations, public
routes, protected access, and required providers before announcing success.

## Private infrastructure inventory

Before building or starting the app, set `CONFERENCEOS_DATABASE_IDENTIFIERS`
to a JSON object matching
[`config/database-identifiers.example.json`](../../config/database-identifiers.example.json).
Replace every fictional value with the verified private inventory. Store the JSON
outside git (or in a gitignored `.env`), and supply it to trusted build, server,
CI, migration and maintenance processes. Bare Node scripts read process.env;
they do not automatically load `.env`.

The committed install map retains the reviewed install keys and branch policy.
`scripts/lib/operator-identifiers.mjs` resolves its `@operator/` slots; a missing,
malformed or incomplete value refuses database operations, including import of
the host guards. There is no example fallback and no replacement-map switch.
The production denylist still includes every install; `PROTECTED_DATABASE_HOSTS`
only adds hosts. The former protected-host JSON snapshot is removed; its
`.example.json` counterpart is documentation only. Remote disposability still
requires a matching database stamp, and a stamp never overrides a known
production host. Vercel Production continues to refuse any disposable stamp.

Supply this value to production-migrate and rehearsal jobs from trusted owner
configuration. The committed workflows inject the GitHub Actions repository
secret `CONFERENCEOS_DATABASE_IDENTIFIERS` into trusted jobs; test jobs use the
fictional inventory. Self-hosted build, runtime and maintenance processes must
receive their own private inventory through their environment.

For the live hosting-rule check, set `VERCEL_TEAM_ID` (fictional example:
`team_example`); an absent team refuses before fetch. Configure the existing
`NEXT_PUBLIC_APP_URL` and `RESEND_FROM_EMAIL` for public links and delivery.
Unconfigured public origins and email fallbacks use reserved `example.invalid`
values, never another operator's production host. Support queues can also supply
their own sender through queue settings or `SUPPORT_FROM_EMAIL`.

Optional `SCHOLARSHIP_PROGRAMS_JSON` supplies event-keyed program copy; see the
[fictional example](../../config/examples/scholarship-programs.example.json).
Invalid data is logged without its contents and uses generic scholarship copy.

### Outbound bot contact

The link checker and Meetup GraphQL/iCal clients include a contact URL in their
User-Agent only when `NEXT_PUBLIC_APP_URL` is an explicit valid HTTP(S) origin.
Set it to your install's public origin without credentials, a path, query, or
fragment. If it is absent or invalid, requests retain their product/version
identifier and omit the contact URL. Hosting aliases and the public URL helper's
fallback are not used as bot contacts.
