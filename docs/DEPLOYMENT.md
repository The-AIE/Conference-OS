# Deployment — topology, configuration lookups, and safety requirements

This guide describes deployment roles and historical checks; it is not a live
inventory. Do not copy example domains into operator configuration. The committed
`config/install-database-map.json` defines install topology and branch policy.
Its `installs[project].neon` fields are the database target lookups used below.
Vercel project bindings and the owner's private deployment records establish
current hosting identity; this document does not override either.

Issue #539 is an ordered stack: #589 corrects documentation, examples and tests;
#582 removes two workflow comments; owner-gated draft #590 replaces committed
runtime identifiers with private `CONFERENCEOS_DATABASE_IDENTIFIERS` lookups.
Until #590 lands, runtime IDs remain in the install map and consumers. After it
lands, resolve `@operator/<key>` slots using that JSON object's exact `<key>`;
never use the slot text as a host marker. Missing or incomplete inventory must
refuse database operations, not authorize an unknown target. Owner configuration completed on 2026-12-01 (operator decision record);
workflow injection is delivered separately from the #590 resolver rollout.

Publication cleanup also remains for `.github/workflows/neon-preview-cleanup.yml`,
`.github/workflows/production-migrate.yml`, `prisma/schema-drift-exceptions.json`
and the historical hostname in `prisma/schema.prisma`. These need separate owner
work outside this code PR. Historical removal manifests retain literal paths so
exports can remove the right content. No PR in this stack claims the entire tree
is free of operator identifiers.

Customer installs (e.g. `conference-os-ata`) are separate pinned Vercel projects
and do not follow the canonical promotion flow; see
[the pinned-install runbook](./runbooks/pinned-install-promotion.md).

## Canonical Vercel project: `conference-os-vercel`

- Team and project IDs: use `orgId` and `projectId` in the owner-maintained
  `.vercel/project.json` for the `conference-os-vercel` checkout. Verify its
  `projectId` against that project in Vercel before using it. For the #590 live
  preview-rule check, `VERCEL_TEAM_ID` must contain the verified `orgId`.
- Production origin: `NEXT_PUBLIC_APP_URL` in that project's Production
  environment; confirm the matching domain in Vercel → Settings → Domains. The live
  Vercel project is configured with Production Branch **`release`**.
- Git-linked to `The-AIE/conference-os`; `main` auto-deploys as the Integration
  Preview, while Production advances only from an authorized fast-forward of
  `release`. Other branches/PRs build previews.
- Holds the full production secret set: unprefixed `DATABASE_URL` + Production-scoped Neon Marketplace sidecars (`POSTGRES_*` / `PG*` / `NEON_PROJECT_ID`; historical docs said `conferenceos_*`), Clerk, Stripe, Anthropic, Resend.

Preview and Production both require `NEXTAUTH_SECRET` or `CLERK_SECRET_KEY` in their environment scope; Node boot refuses missing signing material. Public signing fallbacks are available only locally in development/test or with `VERCEL_ENV=development` (unless the app marker is production). Preview encryption keys remain optional unless `NEXT_PUBLIC_APP_ENV=production`; see [key rules](runbooks/field-encryption.md#key-material).

## Production database: canonical install (db `neondb`)

- This is the **canonical** shared production Neon endpoint (`neondb`). It is
  one of the protected hosts that non-production environments must never
  point at. The default protected set is derived from
  `config/install-database-map.json`: the canonical install plus every
  install with a non-empty `pinBranch`, using each
  `neon.production.endpointFingerprint`. Demo (`pinBranch: null`) is
  intentionally not in this isolation-derived set — demo isolation is
  enforced separately by the env guard's all-production set (#1470).
  Demo's production host is nonetheless refused at Vercel-build
  `migrate deploy` time by the migrate-deploy policy, which unions this
  set with every install's production fingerprint (#1420, Option A). The
  comma-separated
  `PROTECTED_DATABASE_HOSTS` env var may only add hosts to that derived
  set; it never replaces it, so omitting a fingerprint cannot unprotect it.
- **Production data is persistent:** the database serving the canonical
  Production environment must remain unstamped, including when it holds demo
  data. Disposable seeds, purges, and rehearsals use a separate stamped staging
  database. The canonical
  production database is migrated solely by dispatching
  `.github/workflows/production-migrate.yml` from the default branch. The
  running workflow and apply script are trusted default-branch code; the
  migration payload is `*/migration.sql` from the install's pin (`release`
  for canonical). An optional `rehearsal_target` names a Neon branch in the
  same project and is refused unless it resolves to a branch id distinct
  from production.
- The isolation guard (`database-env-isolation`) still refuses this protected
  host when `VERCEL_ENV` is not `production`. Do not copy the canonical
  production endpoint into Preview, Development, or a local `.env`.
- **Pooled (PgBouncer) URL is required for serverless app traffic.** The host
  must be the Neon pooler (`…-pooler…` / `ep-…-pooler…`). Direct (non-pooler)
  endpoints exhaust connections under concurrent Vercel functions. Runtime
  `src/lib/db.ts` appends `pgbouncer=true` and `connection_limit=1` when those
  params are missing on Neon/pooler/Vercel. See
  [runbooks/query-indexes.md](./runbooks/query-indexes.md).
- The unprefixed `DATABASE_URL` is the only canonical application database
  variable. Legacy `conferenceos_*` credentials from the Production Neon
  integration are project-scoped to Production only; never substitute
  `conferenceos_DATABASE_URL` or `conferenceos_POSTGRES_URL` in nonproduction.
  (As of 2026-07-23 the live project no longer lists `conferenceos_*` keys;
  Production carries the unprefixed Neon Marketplace sidecar set —
  `DATABASE_URL`, `POSTGRES_*`, `PG*`, `NEON_PROJECT_ID` — Production scope
  only. Older docs’ `conferenceos_*` wording means those Production Neon
  sidecars.)
  The Neon Marketplace resource connected to `conference-os-vercel` →
  Storage → Production (identify it by that binding, not a sample name) has an owner-only
  **Allowed Environments → Production only** control that **must** be enabled and
  its credentials rotated under open blocks-launch issue #229. Follow
  [`docs/runbooks/issue-229-neon-marketplace-restrict-and-rotate.md`](./runbooks/issue-229-neon-marketplace-restrict-and-rotate.md).
  App-side guards refuse a Production Neon host (the value at
  `installs["conference-os-vercel"].neon.production.endpointFingerprint` in
  `config/install-database-map.json`)
  when `VERCEL_ENV` is not `production`, and never fall back from missing
  `DATABASE_URL` to Marketplace sidecar aliases (`src/lib/database-url.ts`).
  Until the Owner completes #229, reverify Production Neon aliases after any
  resource reconnect or rotation.
- Production's Prisma `_prisma_migrations` table was reconciled with `prisma/migrations/` on 2026-07-22 (issue #89, closed — verified via a rehearsed `migrate resolve --applied` walk on a Neon COW clone of prod first). Schema ships via `prisma migrate deploy` with full migration history. Production apply is the post-release workflow `.github/workflows/production-migrate.yml` (`scripts/apply-production-migrations.mjs`, #1290); the production Vercel build keeps the read-only drift CHECK in `scripts/build.mjs` but does not apply. Preview/Development still apply inside the Vercel build when drift is pending (#678). The historical `db push` apply path was retired and must never be reintroduced.

### Production refuses disposable databases (#295)

The database bound to the canonical Vercel project's **Production** environment
is the served database. Under the #325 decision, that database remains
persistent and must never carry a disposable stamp, including when it serves
demo data; there is no demo exemption. Seeds, purges, and rehearsals instead
belong on a separate staging database that is never bound to Production.
That database was provisioned and stamped by the owner on 2026-11-30, with its
schema applied. The owner confirmed that it is not the Production binding and
that the served database remains unstamped (PR #497, owner coordination note).
No environment variable was changed. Reverify the target and its separation
from Production before disposable work.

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

The owner's 2026-11-30 note records the Production binding, its matching
`EXPECTED_DATABASE_HOST`, and absence of a stamp. The owner released the hold
on 2026-11-30; current-head checks and independent review remain required.
After release promotion, watch
the Production build for the exact release SHA and the no-stamp log marker
above. A missing table alone or an unreadable table is not evidence of an
unstamped database.

### DSAR index readiness before the #325 retarget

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
provides the SQL example and Prisma-state recovery table. For the #325 handoff,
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

## Preview and Development database: `conference-os-nonprod`

- Issue #88 moved Vercel Preview and Development to a dedicated Neon resource
  named `conference-os-nonprod`. Its project and endpoint are distinct from the
  Production project and endpoint.
- The resource connection is scoped to Preview and Development. The canonical
  `DATABASE_URL` in both scopes points at this nonproduction target. The default
  Preview value and the live `staging`, `stabilize/queue-1-2026-07-17`,
  `design/homepage-events-2026-07-17`, and active issue-#88 branch overrides were
  cut over. Each named override was redeployed after legacy Production aliases
  were removed from nonproduction; a separate unoverridden canary verifies the
  default Preview value.
- Before cutover, the isolated database replayed all 21 committed migrations,
  produced an empty Prisma schema diff, passed bootstrap, test, typecheck, lint,
  and build verification, and was seeded with nonproduction fixtures. This does
  not make arbitrary resets or seeds safe: verify the target is
  `conference-os-nonprod` immediately before any destructive nonproduction
  operation, and never set `SEED_FORCE` casually.
- Local development is isolated only when it consumes the Vercel Development
  configuration (or an independently verified nonproduction URL). A stale local
  `.env` can still be dangerous; never infer safety from the filename.

### Issue #88 predecessor cleanup and recovery

- No predecessor database credential is retained in Preview or Development.
  Exact-head review found the Development predecessor matched Production, while
  the former Preview and sensitive `staging` predecessors were not approved
  nonproduction targets. All `ISSUE88_ROLLBACK_DATABASE_URL` and
  `ISSUE88_PRESERVED_DATABASE_URL` variables were removed from nonproduction.
  The sensitive sentinel variable and its inert
  `ops/issue-88-rollback-staging` branch were also deleted.
- A database credential that matches Production or cannot be proven to be an
  approved nonproduction resource is not a rollback asset; retaining it in a
  nonproduction scope defeats the isolation boundary. Do not recreate these
  handles, copy Production credentials, or restore an unverified endpoint.
- Incident recovery means provisioning or selecting an approved nonproduction
  target, suspending nonproduction writes and seeding, and obtaining exact-scope
  review. Its endpoint fingerprint must differ from Production and match the
  approved resource inventory before redeployment. Redeploy the same source
  revision and repeat the identity check before traffic resumes. Never alter the
  Production-scoped variable. Block/correct the deployment and reopen #88 if
  any Preview or Development scope ever points at Production.

### Preview authentication and protected-journey verification

Issue #216 tracks the repeatable Clerk verification for protected Preview
journeys. This is a nonproduction test procedure, not authorization to inspect
or change Production authentication, customer identities, or data.

- Configure a matched Clerk **development** publishable/secret key pair in
  Vercel Preview only. Both keys must come from the same development instance;
  never mix instances, copy Production keys, or print key values in terminal
  output, deployment logs, screenshots, issue comments, or review evidence.
  Production Clerk variables remain untouched. Because #229 remains open,
  also confirm that no Production-only legacy integration credential is
  reachable from the Preview deployment.
- Use a dedicated, clearly named non-customer test identity. Grant its admin
  role only in the nonproduction Clerk instance and nonproduction application
  data. Use a separate non-admin test identity when verifying denial behavior;
  never reuse a customer or Production identity.
- Exercise the canonical `conference-os-vercel` Preview deployment for one
  recorded, exact source SHA. Before any authenticated write, perform a
  read-only database identity check that proves the deployment uses the
  issue-#88 `conference-os-nonprod` target and differs from Production. An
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

## Demo environment: `conference-os-demo`

The durable shop-window demo is a separate Vercel project. It is not the
canonical Production project and it must not share the Preview/Development
database.

- Project key: **`conference-os-demo`**. Resolve its team and project IDs
  from `orgId` and `projectId` in the owner-maintained `.vercel/project.json`
  for that project, verified against Vercel. Do not reconnect the deprecated
  `conference-os` (puce) project.
- Public origin: the demo project's Production `NEXT_PUBLIC_APP_URL`. Look up
  its current aliases in Vercel → `conference-os-demo` → Settings → Domains.
- Auth: Clerk development keys (`pk_test_` + matched `sk_test_`) only. Because
  a separate Vercel project's stable alias is a Vercel Production target,
  `ALLOW_CLERK_TEST_KEYS=1` is expected there. No live Clerk key is permitted
  on this project. Stripe/payment setup is tracked separately in #1072 and is
  not an issue-#1061 completion gate.

### PR-branch builds are skipped — Ignored Build Step (#1391 / #1477)

`conference-os-demo` and `conference-os-ata` both carry a Vercel **Ignored
Build Step** (Settings → Build and Deployment). The live command is the
project field `commandForIgnoringBuildStep` on `GET /v9/projects/{id}`
(writable with the same projects API). It is not dashboard-only and it
is not "only verifiable behaviourally." Re-read it from the API
(needs a Vercel token) and compare it with this file,
[`docs/runbooks/ata-upgrade.md`](./runbooks/ata-upgrade.md) §1, and
`scripts/rehearse-install-upgrade.mjs`. The script that automated that
comparison is being retired with the ATA split.

Vercel semantics: **exit 1 = BUILD, exit 0 = SKIP.** The two projects
do **not** share a rule.

`autoExposeSystemEnvs` is `true` on both projects (read from the same
projects API, 2026-08-22). `VERCEL_ENV` is therefore set for the ignore
command. The concern that a `VERCEL_ENV`-form rule would silently skip
Production when system env vars are hidden is closed here; it is not
worth re-checking as an open question.

#### `conference-os-ata` — Production and `ata/*` previews build

Patched 2026-08-22 (#1477). Net effect: Production builds, `ata/*`
previews build, every other branch skips.

<!-- ata-preview-rule:conference-os-ata -->
```sh
if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi
```

Proof (behavioural, 2026-08-22): branch `ata/probe-rule-20260822`
carrying empty-delta commit `725b7ee9` (tree identical to the
`ata/release` tip `52b39643`) went BUILDING → READY, target=None. The
same shape of commit was CANCELED under the previous production-only
rule (the #1477 probe, `3687e315`). Both probe refs have since been
deleted.

#### `conference-os-demo` — Production only

Unchanged. Remains production-only; do not document an `ata/*`
exception on this project.

<!-- ata-preview-rule:conference-os-demo -->
```sh
if [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi
```

Ordinary PR-branch pushes on either project post a green `Canceled by
Ignored Build Step` commit status. That is the intended #1391 outcome
for demo, and the intended outcome for ordinary (non-`ata/*`) ATA
PR-branch noise.

**Reading a `Canceled by Ignored Build Step` status:**

- **Ordinary PR-branch / non-`ata/*` non-production preview** on
  `conference-os-demo` or `conference-os-ata`: expected. The ignore-step
  suppressed a branch that should not deploy on those projects. This is
  not a failed build. (`conference-os-vercel` is not covered by this rule
  and should still build.)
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
- **`ata/*` branch** on `conference-os-demo`: expected skip. Demo has no
  `ata/*` exception.
- **Production** deployment of either project with the same green
  canceled status: red flag. Production is supposed to build.

Why: before this (set 2026-08-21 for demo; earlier for ata under #1357,
then patched 2026-08-22 under #1477 so `ata/*` previews build again),
the demo project built every PR branch against state the branch never
owned, so every PR carried a guaranteed-red `Vercel – conference-os-demo`
check and each failed build consumed build time for nothing — #1391 has
the per-PR evidence table.
The demo's documented refresh path is a deliberate deploy per
[`docs/runbooks/demo-refresh.md`](./runbooks/demo-refresh.md), never a per-PR
build.

Caveat (#1391/#1357): ordinary PR-branch previews stay off on both
projects, so a genuinely broken demo Production deploy no longer
surfaces on PRs. `ata/*` rehearsals **do** build on ATA (#1477). Whether
demo/ata Production deploy health should become a monitored signal
(e.g. in sensor-health) is an owner decision recorded in those issues,
not settled by this rule.

### Database lookups (historical topology from #1061)

JSON paths below refer to `config/install-database-map.json`; read the resolved
values, not these path strings. In #590, demo production resolves from private
`CONFERENCEOS_DATABASE_IDENTIFIERS.demoProductionProject` and
`CONFERENCEOS_DATABASE_IDENTIFIERS.demoProductionEndpoint`; preview uses
`CONFERENCEOS_DATABASE_IDENTIFIERS.demoPreviewProject`. Canonical production uses
`CONFERENCEOS_DATABASE_IDENTIFIERS.canonicalProductionEndpoint`. The variable
holds JSON; dotted names here identify its fields, not separate environment keys.
The fictional contract is `config/database-identifiers.example.json`. Cleanup reads
`canonicalPreviewProject` (canonical preview) and `pinnedProject` (pinned install),
not the demo project fields. With `NEON_API_KEY` set, missing/invalid inventory
entries fail cleanup after sweeping any valid configured entries. Without that
API key cleanup no-ops. Non-main close events are admitted, but the trusted-base
job guard skips their workflow revisions; the scheduled main sweep covers them.

| Vercel scope | Marketplace resource | Neon project | Pooled endpoint fingerprint |
|---|---|---|---|
| Production | `conference-os-demo` | `installs["conference-os-demo"].neon.production.projectId` | `installs["conference-os-demo"].neon.production.endpointFingerprint` |
| Preview | `conference-os-demo-staging` | `installs["conference-os-demo"].neon.preview.projectId` | Operator-managed; verify the current staging binding |

Both resources attach only to `conference-os-demo`. Canonical `DATABASE_URL` is
the **pooled** hostname (`…-pooler.…`). Verify that both targets remain separate
from canonical Production (the value at
  `installs["conference-os-vercel"].neon.production.endpointFingerprint` in
  `config/install-database-map.json`) before operating on
them. Do not change or disconnect anything on
`conference-os-vercel` as part of demo refreshes.

`DEMO_DATABASE_HOST_MARKER` for the Production-scoped seeder must equal the
resolved value at `installs["conference-os-demo"].neon.production.endpointFingerprint`
in `config/install-database-map.json` (fingerprint only — never the JSON path,
an `@operator/` slot, or a connection string).

### Release pin and schema parity

Demo remains outside the customer pin-promotion flow (`pinBranch: null`), but
its controlled production migration source is explicitly `release` via
`controlledApplyBranch` in `config/install-database-map.json`. This matches the
live Vercel Production Branch while keeping `promote-install.mjs` from treating
demo as a customer-pinned install. The `production-migrate` workflow may apply
an exact `payload_sha` from that reviewed release branch after rehearsal.

- **Provisioning-time pin (historical cutover, 2026-08-05):** Git SHA
  `3afd40a93bc3ec2fecd3d7d1be05ce2e06ccc44b`, deployment identified in the owner's private #1061 cutover record by project
  `conference-os-demo`, date 2026-08-05 and that exact Git SHA. No deployment ID
  is supplied here; stop if the owner cannot provide the matching record. That revision carried **74** migrations.
  Do **not** redeploy it against a database that already has the full current
  migration set — the additive-only drift gate in `scripts/build.mjs` correctly
  refuses the destructive rollback shape.
- **Historical completion pin (#1061, 2026-08-06):** deployed from
  ConferenceOS `main` at **`06664c1614c2050830ca062eccfa8e502996d393`** (or a
  later reviewed `main` SHA with the same 83-migration set). For the deployment after credential rotation and reseed, look up the owner's
  private #1061 completion record keyed by project `conference-os-demo`, date
  2026-08-06 and that Git SHA; stop if no matching deployment is recorded. At that completion, both dedicated demo databases had the
  full **83** migration history and **146** public tables after deliberate
  `prisma migrate deploy` — the retired `db push` path is never reintroduced.

### Isolation and seed state (#1061)

Cutover completed 2026-08-05: `conference-os-nonprod` was disconnected from
`conference-os-demo` only and remains on `conference-os-vercel`. Immediately
after provisioning both demo databases were application-empty (only
`_prisma_migrations` non-empty; provisional counts were 74 vs 83 migrations /
142 vs 146 tables). Those provisional counts are historical. After the
issue #1061 finish pass, both targets match the current migration set, and the
Production-scoped database has the event-scoped AI Space Jam seed
(`demoMode=true`, slug `ai-space-jam`).

The complete owner/operator cutover, refresh, seed, credential rotation, and
smoke procedure is
[`docs/runbooks/demo-refresh.md`](./runbooks/demo-refresh.md). The seeder
requires `DEMO_DATABASE_HOST_MARKER` and refuses protected Production hosts
with no override.

## Schema apply during Vercel builds

- The checked-in `vercel.json` overrides the dashboard Build Command with `node scripts/build.mjs`. This is the reviewable source of truth for Preview and Production builds.
- Vercel supplies the `DATABASE_URL` scoped to the current deployment environment. The script never chooses or copies a database URL: Preview uses Preview configuration; Production uses Production configuration. It logs only `VERCEL_ENV` and the database hostname, never credentials.
- Before applying anything, the script runs a read-only Prisma schema diff as an additive-only gate: destructive SQL, unknown SQL, and a required field with **no default** all fail the deployment before any schema write (`NOT NULL DEFAULT ...` is allowed — Postgres backfills existing rows). This gate runs regardless of environment and never itself writes to the database.
- The **canonical shared production** database (`conference-os-vercel` → the resolved `installs["conference-os-vercel"].neon.production.endpointFingerprint` value in `config/install-database-map.json`) does **not** run `prisma migrate deploy` during the Vercel build (#1290). `scripts/build.mjs` keeps the read-only additive drift check, while the controlled apply runs through `.github/workflows/production-migrate.yml` and `scripts/apply-production-migrations.mjs`. Identity is the `DATABASE_URL` hostname, not `VERCEL_ENV` alone. **Every install production database — canonical, `conference-os-ata`, AND `conference-os-demo` — refuses the build-time apply (#1420, Option A);** each install instead names an explicit `controlledApplyBranch` and uses `production-migrate` for rehearsed, exact-SHA application. Only a Production-tagged deployment whose host is not any install's production database still applies at build time when additive drift is pending. Missing or unparseable `DATABASE_URL` fail-closes to skip. Preview/Development still use `prisma migrate deploy` in the build when drift is present and skip it when the additive gate finds zero pending drift, avoiding Prisma advisory-lock contention across overlapping non-schema builds (issue #678). Every environment (Preview, Development, AND Production) **refuses** to apply (fail closed, name the host, exit non-zero) when `DATABASE_URL` matches any install production fingerprint from `config/install-database-map.json` — canonical, `conference-os-ata`, or `conference-os-demo` — or an extra host in the `PROTECTED_DATABASE_HOSTS` override. Those are install production databases, not only the canonical shared host (#1097 / #1420). `conference-os-ata` skips ordinary PR-branch previews via its Ignored Build Step and **builds** `ata/*` previews plus Production (live `commandForIgnoringBuildStep` in "PR-branch builds are skipped" above, issue #1477). An ordinary PR-branch cancel on that project is expected; an `ata/*` cancel means the live project setting drifted, not a pass, and must be investigated before any ATA release promotion. The policy is the recurrence guard if that project setting is removed. Apply failures never roll back automatically; transient lock timeouts (P1002) retry with backoff.
- `npm run build` remains plain `next build` for local development and CI, so it never mutates a database. The schema step runs only when Vercel invokes `scripts/build.mjs` with a recognized `VERCEL_ENV`.
- The historical `db push --skip-generate` apply path (pre-#89) was retired. Never reintroduce it.

## Maturity: live demo until Production auth keys are rotated

- **Clerk (code guard in place — issue #120):** Production builds and startup
  **hard-refuse** Clerk development key prefixes (`pk_test_` / `sk_test_`) when
  `VERCEL_ENV=production` or `NEXT_PUBLIC_APP_ENV=production`. Local, Preview,
  and Development may keep test keys. Operator rotation procedure (owner-only;
  agents must not set live secrets):
  [`docs/runbooks/issue-120-clerk-production-keys.md`](./runbooks/issue-120-clerk-production-keys.md).
  Until Production env carries matched `pk_live_` + `sk_live_` from one Clerk
  Production instance, treat auth as demo-grade even if public routes return 200.
- **Stripe:** still may be placeholder / test until #92 go-live. Do not take
  real money until live keys + webhook secret are configured and verified.
- Treat `conference-os-vercel` as the working demo for payments until Stripe is
  live; Clerk Production cutover is a separate owner step under #120.

## Deprecated / do-not-use: `conference-os` (puce)

- Look up the deprecated project by its `conference-os` name in the owner's
  private decommission record dated 2026-07-18; verify its project ID and domain
  against Vercel before any owner action. No live ID or domain is supplied here. This older duplicate was **also** git-linked to this repo, so every push double-built. It has only a database (its own separate, unused Neon integration) and **no** app keys, so it cannot run the app.
- Its git integration was **disconnected on 2026-07-18** — it no longer deploys on push. Do **not** reconnect it. Decommission it in Vercel when convenient.

## For agents

- The `cos-deploy` skill's "disambiguate the production project" step resolves to `conference-os-vercel`.
- Never guess a `DATABASE_URL` into a project; read it from `conference-os-vercel`'s Production env.
- Local development requires `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`; production also requires the encryption and signing configuration described above. Optional integrations are env-gated and must degrade gracefully.

## Private database inventory

Database identifier slots require private `CONFERENCEOS_DATABASE_IDENTIFIERS`
in every trusted build/runtime/operator process. See
[self-hosting: private inventory](./user/self-hosting.md#private-infrastructure-inventory).
The committed map supplies topology only; IDs resolve at runtime. The old
`config/protected-database-hosts.json` snapshot is removed; its example is not a
runtime input. Production-migrate/rehearsal environment injection is an owner
prerequisite before merge. No hosted configuration is changed by this code.
