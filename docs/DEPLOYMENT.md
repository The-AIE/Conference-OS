# Deployment
This guide describes deployment roles and historical checks; it is not a live
inventory. Do not copy example domains into operator configuration. The committed
`config/install-database-map.json` defines install topology and branch policy.
Its `installs[project].neon` fields are the database target lookups used below.
Verify current hosting identity through the provider; this document does not
override provider bindings.

For a first deployment, start with [`user/self-hosting.md`](./user/self-hosting.md). For release promotion and rollback, use [`RELEASING.md`](./RELEASING.md). The environment-variable contract is [`.env.example`](../.env.example), backed by `scripts/bootstrap.ts`.
## Runtime requirements
Local development requires `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`. Every deployed environment, including Vercel Preview, refuses to start without signing material. Public fallbacks are limited to local development/test or `VERCEL_ENV=development` unless `NEXT_PUBLIC_APP_ENV=production`. Production requires a valid `SECRETS_ENCRYPTION_KEY`. See the [field-encryption key rules](./runbooks/field-encryption.md#key-material).
Optional integrations are enabled only when their documented variables are present. The application must still start when an optional provider is not configured. Use a PostgreSQL 16 database that you control; for serverless deployments, use its pooled connection URL. Never put a production connection string in a local `.env` or Preview environment.
## Schema application
Committed migrations under `prisma/migrations/` are the source of truth. Run `npx prisma migrate deploy` directly only against nonproduction databases; Production uses the reviewed `production-migrate` workflow.
Do not use `prisma db push`. `scripts/build.mjs` performs additive schema checks and applies committed migrations only where environment policy permits. Production databases registered in `config/install-database-map.json` refuse build-time apply. Missing pending migration alone is logged for a protected Production build; non-additive drift and destructive SQL still fail, and Preview or Development builds pointed at protected hosts refuse.
## Deployment variable inventory
`.env.example` is the canonical inventory. Deployment safety additionally uses `EXPECTED_DATABASE_HOST` (required in Production and optional elsewhere), `PROTECTED_DATABASE_HOSTS` (optional additional production fingerprints that cannot remove install-map fingerprints), and `DEMO_DATABASE_HOST_MARKER` (read the demo install’s `neon.production.endpointFingerprint` from committed `config/install-database-map.json`, then supply it to `scripts/seed-ai-space-jam.ts`; never commit the host or URL).
If binding fails, verify the environment and resolved URL. Never weaken the check or copy Production values into nonproduction.
### Production refuses disposable databases (#295)

The database bound to a Vercel project's **Production** environment
is the served database. That database remains
persistent and must never carry a disposable stamp, including when it serves
demo data; there is no demo exemption. Seeds, purges, and rehearsals instead
belong on a separate staging database that is never bound to Production.

In a recognized Vercel build, `scripts/build.mjs` checks for a
`DisposableDatabaseStamp` row when `VERCEL_ENV=production`, after validating
`DATABASE_URL` and before schema-diff inspection and `next build`. Any row
refuses the build, including a stamp copied from a different connection target.
There is no exemption variable. Preview and Development skip this database
read, and local `npm run build` does not run this script. The env-only hardening
report does not perform the read either.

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
stamp violates the policy; it is not a reason to exempt demo traffic. The owner
must verify the actual target and its matching `EXPECTED_DATABASE_HOST`. If
Production points at a disposable target, the owner repoints it to the
persistent, unstamped served database. If the intended persistent database was
stamped in error, only the owner may remove that stamp after verifying the
target and data-safety decision:

```bash
DATABASE_URL='<target-database-url>' npm run db:stamp-disposable -- --remove
```

Replace the placeholder privately, then redeploy. The build never removes a
stamp automatically. If this gate blocks the canonical Production build,
rollback is the immediate mitigation; stamp removal is an owner-approved
data-safety operation, not an automatic rollback step. Before disposable work,
the owner must reverify the staging target and its separation from Production.

Any refusal other than `STAMPED_DATABASE_REFUSAL` leaves stamp status unknown.
Correct the reported failure and rerun the build; only the no-stamp log marker
records a successful read with no stamp row.

After release promotion, watch
the Production build for the exact release SHA and the no-stamp log marker
above. A missing table alone or an unreadable table is not evidence of an
unstamped database.

### DSAR index readiness

The controlled apply path in `scripts/apply-production-migrations.mjs` runs
`scripts/dsar-index-validity.mjs` after `prisma migrate deploy` and before the
final schema-drift check. It checks every index created in the staged `_dsar_`
migration directories for presence, `pg_index.indisvalid`, and a normalized
`pg_get_indexdef` match to the committed definition. A mismatch fails the apply;
Prisma's schema diff alone does not establish expression-index readiness.

For rehearsal or preview databases that applied earlier versions of
`20261127191001_dsar_receipt_tokens_1` or
`20261127191002_dsar_receipt_tokens_2`, check definitions as well as validity.
Those files were edited in place with `IF NOT EXISTS`, so an existing older
unconditional receipt index can survive. A failed concurrent build can also
leave an invalid index that `IF NOT EXISTS` skips.

Repair is an operator action: confirm the target database, schema, index name,
and intended migration payload; correct the failed-build cause, if any; drop an
invalid or mismatched index with `DROP INDEX CONCURRENTLY`; then execute its
exact committed `CREATE INDEX CONCURRENTLY` statement, including the predicate.
Run each statement outside a transaction on a direct connection. If the index
is missing, resume at creation. Do not edit committed migrations or mark a
successfully applied migration rolled back to force replay. Reconcile a failed
Prisma migration separately and rerun the catalog checker and controlled apply.

The [operations index-repair runbook](./user/operations-admin-how-to.md#recover-a-missing-invalid-or-mismatched-dsar-index)
provides the SQL example and Prisma-state recovery table. For the handoff,
record the checkout SHA, migration payload reference, affected index names, and
checker outcome without connection strings or row data.

### Disposable database safety

Only the local hosts recognized by the guard are safe by default: `localhost`,
`*.localhost`, `127.0.0.1`, `0.0.0.0`, and IPv6 loopback (`::1` / `[::1]`). No Neon
endpoint fingerprint or install-map preview entry grants safety. Every other
disposable database needs a matching database stamp for stamp-aware destructive
callers; see [stamping](./user/self-hosting.md#seeding-a-database-you-control).
The stamp cannot override a protected host or an ambiguous connection target.
The existing per-run force flags remain explicit operator overrides.
Build isolation still uses the relaxed guard and does not require a stamp.

### Declared database binding (`EXPECTED_DATABASE_HOST`)

The build-time hardening check `production-database-binding` (issue #1374)
does not encode a topology. It asserts that the resolved `DATABASE_URL` host
matches the host this environment *declared* it would use.

- Set `EXPECTED_DATABASE_HOST` in the Vercel project environment variables,
  per environment (Production / Preview / Development). The value is a host
  marker (substring fingerprint), for example `ep-example-nonprod`.
- On Production (`VERCEL_ENV=production`) the variable is required. Leaving
  it unset fails the build. That is fail-closed: production cannot be
  vacuously satisfied by omitting the declaration.
- On non-production environments the variable is optional. If it is set, the
  same match is enforced; if it is unset, the check is skipped. Non-production
  isolation remains the job of `database-env-isolation` /
  `PROTECTED_DATABASE_HOSTS`.
- Changing `DATABASE_URL` without updating `EXPECTED_DATABASE_HOST` (or the
  reverse) is what fails. The protected-host list and this declaration are
  independent: the protected set is derived from pinBranch installs'
  `endpointFingerprint` values in `config/install-database-map.json`, then
  UNIONed with any extra hosts in `PROTECTED_DATABASE_HOSTS` (the env var
  can widen, never override); `EXPECTED_DATABASE_HOST` is the declared
  target for this environment.

- **Pooled (PgBouncer) URL is required for serverless app traffic.** The host
  must be the Neon pooler (`…-pooler…` / `ep-…-pooler…`). Direct (non-pooler)
  endpoints exhaust connections under concurrent Vercel functions. Runtime
  `src/lib/db.ts` appends `pgbouncer=true` and `connection_limit=1` when those
  params are missing on Neon/pooler/Vercel. See
  [runbooks/query-indexes.md](./runbooks/query-indexes.md).

Do not put resolved endpoints or deployment IDs in evidence. Record only the environment class, commit, command, and pass/fail result.

## Preview authentication

Use this repeatable Clerk verification for protected Preview
journeys. This is a nonproduction test procedure, not authorization to inspect
or change Production authentication, customer identities, or data.

- Configure a matched Clerk **development** publishable/secret key pair in
  Vercel Preview only. Both keys must come from the same development instance;
  never mix instances, copy Production keys, or print key values in terminal
  output, deployment logs, screenshots, issue comments, or review evidence.
  Production Clerk variables remain untouched.
  Confirm that no Production-only legacy integration credential is
  reachable from the Preview deployment.
- Use a dedicated, clearly named non-customer test identity. Grant its admin
  role only in the nonproduction Clerk instance and nonproduction application
  data. Use a separate non-admin test identity when verifying denial behavior;
  never reuse a customer or Production identity.
- Exercise the intended Preview deployment for one
  recorded, exact source SHA. Before any authenticated write, perform a
  read-only database identity check that proves the deployment uses the
  intended nonproduction target and differs from Production. An
  unknown, ambiguous, or Production-matching target is an immediate stop.
- Record the sanitized pre-fix result that demonstrates missing Preview Clerk
  configuration and `/setup-required` as the baseline evidence. Never retain a
  credential-bearing immutable deployment solely to keep that baseline live:
  delete the deployment after recording the source SHA and route outcome, then
  verify its removal. If a repeatable live baseline is required, recreate it
  from a sanitized nonproduction branch with placeholder Clerk values and zero
  Production-only legacy aliases. Do not relabel the pre-fix result as a pass;
  produce a new exact-SHA deployment after adding or changing environment
  variables.
- Verify `/sign-in` and `/sign-up`, a signed-out redirect from a protected
  route, non-admin denial when the changed authorization path makes that
  feasible, and the intended admin-only protected journey. Record routes,
  outcomes, deployment identity, and source SHA without recording tokens,
  cookies, credentials, private data, or internal identity values.
- If headless verification needs a temporary Vercel protection bypass, create
  a task-specific bypass only for the run. Cleanup belongs in a `finally`-style
  path that revokes it on success, assertion failure, timeout, or interruption;
  a post-run read must assert that the temporary bypass is absent. Never store
  its value in the repository, logs, comments, screenshots, or test artifacts.
- For a save journey, read the exact nonproduction fixture and its original
  value first, write only a harmless unique test marker, reload to prove the
  save, and restore the original value in a guaranteed cleanup path. The
  restore must be guarded so it proceeds only while the current value still
  equals that marker, then read back the fixture to prove restoration. A failed
  restore stops the merge lane until the nonproduction fixture is repaired.
- Any code push, Clerk/Vercel environment change, database-target change, or
  deployment-alias change invalidates the affected evidence. Redeploy the new
  exact SHA and repeat the identity, route, authorization, cleanup, and fixture
  assertions before using the result as a merge gate.

## Demo release context and operator stop

The recorded release decision for 1.0 says `dev.conferenceos.io` is the served
demo, from Vercel project `conference-os-vercel` and the `release` branch. It
also says `events.allthingsai.org` is the independent production install served
by `conference-os-ata`. This is release context, not a live provider inventory:
the committed install map does not record domains and repository prose does not
override or prove a Vercel domain, Git branch, environment, or database binding.

Before any hosted action, resolve the team, project, domain, source branch,
environment scope, and database target from the provider's authoritative
project settings and verify that all of them match the intended role. Stop on
an unknown value or mismatch; never remove keys, add an escape hatch, attach a
database, deploy, migrate, or seed an unverified target. Do not reconnect the
deprecated `conference-os` (puce) project.

The 1.0 authentication decision is role-specific:

- The verified `dev.conferenceos.io` served-demo target keeps one matched Clerk
  development-key pair (`pk_test_` + `sk_test_`) and, because its stable alias
  is a Vercel Production target, `ALLOW_CLERK_TEST_KEYS=1`. This exception is
  allowed only after the provider checks above prove the exact served-demo
  target. Do not copy it to another Production target.
- A real/canonical production install requires matched Clerk live keys
  (`pk_live_` + `sk_live_`) and must not use `ALLOW_CLERK_TEST_KEYS=1`. Never
  strip live keys from, or enable the exception on, an unverified project.

Configure payment providers separately for the intended non-contacting demo
mode.

`conference-os-demo` remains an **active operator/automation compatibility
install key**. The install map, production migration workflow, protected-host
and migrate-deploy policies, promotion and rehearsal scripts, monitoring
guidance, ignored-build fixture, and seeder marker consume it. That active key
is not the Vercel project recorded as serving the current demo. A shared label
in repository automation is not evidence of a provider binding.

## Ignored-build consistency markers
These commands are active compatibility fixtures consumed by
`scripts/ata-preview-rule.mjs`; they are not a live topology inventory and do
not prove that either rule is installed at the provider. Vercel's ignored-build
convention is exit 1 to build and exit 0 to skip.
<!-- ata-preview-rule:conference-os-ata -->
```sh
if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi
```
<!-- ata-preview-rule:conference-os-demo -->
```sh
if [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi
```
Run `node scripts/ata-preview-rule.mjs` after changing either fixture. Its
optional live form contacts the hosting provider and is an operator action;
automated tests must not run it. Interpret statuses below only after an
operator resolves the provider project and verifies that its live
`commandForIgnoringBuildStep` equals the corresponding fixture.

**Reading a `Canceled by Ignored Build Step` status after that verification:**

- **Ordinary PR-branch / non-`ata/*` non-production preview** for the verified
  project corresponding to compatibility key `conference-os-demo`, or for
  `conference-os-ata`: expected skip. `conference-os-vercel` has no fixture in
  this section, so the script makes no claim about its preview behavior.
- **`ata/*` branch** on `conference-os-ata`: must build. That prefix is
  the upgrade-rehearsal path
  ([`docs/runbooks/ata-upgrade.md`](./runbooks/ata-upgrade.md),
  `scripts/rehearse-install-upgrade.mjs`). A cancellation there means the
  live `commandForIgnoringBuildStep` no longer matches this file. Do not
  treat it as a deliberate pass. Do **not** promote an ATA release, skip
  a rehearsal deployment, or assume a preview-clone migration check ran.
  Re-read the setting (`GET /v9/projects/{id}`, field
  `commandForIgnoringBuildStep`) and
  obtain a READY rehearsal preview before any ATA release promotion.
- **`ata/*` branch** for the verified project corresponding to compatibility
  key `conference-os-demo`: expected skip; that fixture has no `ata/*`
  exception.
- **Production** deployment on either verified fixture target with the same green
  canceled status: red flag. Production is supposed to build.

There is no repository-supported destructive refresh path for the served demo
at `dev.conferenceos.io`. The
[`demo-refresh` runbook](./runbooks/demo-refresh.md) preserves guarded
procedures for the active `conference-os-demo` compatibility install only; it
must not be used as evidence of, or a procedure for, the served-demo target.

Where the provider has the verified fixtures configured, ordinary PR-branch
previews stay off on their corresponding projects. `ata/*` rehearsals **do**
build on ATA (#1477). Whether compatibility-install/ATA Production deploy
health should become a monitored signal (for example in sensor-health) is an
owner decision recorded in those issues, not settled by this rule.

### Demo database lookups

The `conference-os-demo` JSON paths below form an active operator/automation
compatibility contract in `config/install-database-map.json`; they do not prove
which resources serve the current demo. Read resolved values, not path strings,
and verify current provider bindings independently.

| Fixture scope | Marketplace resource | Neon project | Pooled endpoint fingerprint |
|---|---|---|---|
| Production | `conference-os-demo` | `installs["conference-os-demo"].neon.production.projectId` | `installs["conference-os-demo"].neon.production.endpointFingerprint` |
| Preview | `conference-os-demo-staging` | `installs["conference-os-demo"].neon.preview.projectId` | Operator-managed; verify the current staging binding |

Do not treat these rows as instructions to attach or change hosted resources.
Any database used for a demo or staging purpose must remain separate from the
canonical Production database, the canonical Preview/Development database, and
the other demo/staging scope. Resolve the pooled `DATABASE_URL` hostname and
compare its fingerprint with every resolved install Production fingerprint;
repository guards use that set where supported, but an unresolved `@operator/`
slot or a successful text-only fixture check proves no provider identity.
Never run a destructive refresh against an unverified target or any target that
matches a protected install fingerprint.

`DEMO_DATABASE_HOST_MARKER` remains an active equality guard for the
Production-scoped seeder. It must equal the resolved value of
`installs["conference-os-demo"].neon.production.endpointFingerprint` in
`config/install-database-map.json` (fingerprint only—never the JSON path, an
`@operator/` slot, or a connection string). That equality proves only that the
seeder's resolved database hostname matches the compatibility key's configured
Production fingerprint. It does not prove a Vercel project/domain binding, and
it does not refresh `dev.conferenceos.io`.
