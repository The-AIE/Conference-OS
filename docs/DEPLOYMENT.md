# Deployment

This guide describes repository deployment behavior, not live hosted services.
Operators supply account, domain, endpoint, and production-state values through
their provider. Compatibility code and focused runbooks may retain provider
identifiers while issue #539 is completed; this guide does not duplicate them.

For a first deployment, start with
[`user/self-hosting.md`](./user/self-hosting.md). For release promotion and
rollback, use [`RELEASING.md`](./RELEASING.md). The environment-variable
contract is [`.env.example`](../.env.example), backed by
`scripts/bootstrap.ts`.

## Runtime requirements

Local development requires `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`. Every
deployed environment, including Vercel Preview, refuses to start without signing material.
Public fallbacks are limited to local development/test or `VERCEL_ENV=development` unless `NEXT_PUBLIC_APP_ENV=production`.
Production requires a valid `SECRETS_ENCRYPTION_KEY`. See the [field-encryption key rules](./runbooks/field-encryption.md#key-material).
Optional integrations are enabled only when their documented variables are
present. The application must still start when an optional provider is not
configured.

Use a PostgreSQL 16 database that you control. For serverless deployments, use
the database provider's pooled connection URL. Never put a production
connection string in a local `.env` or a preview environment.

## Schema application

Committed migrations under `prisma/migrations/` are the source of truth. Run
`npx prisma migrate deploy` directly only against nonproduction databases;
Production uses the reviewed `production-migrate` workflow.

```bash
npx prisma migrate deploy
```

Do not use `prisma db push`. `scripts/build.mjs` performs the repository's
additive schema checks and uses `prisma migrate deploy` where its environment
policy permits an apply. Production databases registered in
`config/install-database-map.json` are refused by the build-time apply path;
their migrations run through the reviewed production migration workflow.

The build policy also fails closed on missing or malformed database identity,
destructive schema drift, and production databases carrying a disposable-data
stamp. See the source and tests for the exact policy:

- `scripts/build.mjs`
- `scripts/migrate-deploy-policy.mjs`
- `scripts/database-env-guard.mjs`
- `scripts/build-disposable-stamp-guard.mjs`
- `scripts/stamp-disposable-database.ts`

## Deployment variable inventory

`.env.example` is the canonical full inventory. Deployment safety adds:

- `EXPECTED_DATABASE_HOST`: required in Production and optional elsewhere; the
  resolved `DATABASE_URL` hostname must contain this non-URL fingerprint.
- `PROTECTED_DATABASE_HOSTS`: optional additions to the derived production
  fingerprints; it cannot remove a derived fingerprint.
- `DEMO_DATABASE_HOST_MARKER`: read it from the demo install's
  `neon.production.endpointFingerprint` in committed
  `config/install-database-map.json`, then supply it to
  `scripts/seed-ai-space-jam.ts`; never commit a host or URL.

If the binding blocks deployment, verify the environment and resolved URL, then
correct the mismatch; never weaken the check or copy Production to nonproduction.

## Environment isolation

Use separate databases and provider credentials for local development,
previews, staging, and production. The repository derives protected production
database fingerprints from `config/install-database-map.json`; the optional
`PROTECTED_DATABASE_HOSTS` variable may add fingerprints but cannot replace the
derived set.

Before promoting a release:

1. Rehearse the exact commit against a nonproduction database.
2. Confirm the deployment resolves to that nonproduction database.
3. Run the schema drift and application checks.
4. Exercise authentication and the changed user flow.
5. Promote the same reviewed commit through the release process.

Do not paste resolved endpoints or deployment IDs into evidence. Record only
the environment class, commit, command, and pass/fail result.

## Provider setup

Hosting-provider settings are operator-owned external state. Configure them
from the provider dashboard or API, then verify the application with the
repository's health and smoke checks. Do not treat this document as an
inventory of a maintainer's hosted services.

For pinned installations, use
[`runbooks/pinned-install-promotion.md`](./runbooks/pinned-install-promotion.md)
and [`runbooks/tenant-upgrade-pipeline.md`](./runbooks/tenant-upgrade-pipeline.md).

## Preview authentication

Preview and Development use Clerk development keys from the same development
instance. Never copy Production Clerk keys into either environment.

## Ignored-build consistency markers

The following commands are compatibility fixtures consumed by
`scripts/ata-preview-rule.mjs`. The install keys and branch prefix come from
the checked-in install map and rehearsal implementation; they are not a live
topology inventory. Vercel's ignored-build convention is exit 1 to build and
exit 0 to skip.

<!-- ata-preview-rule:conference-os-ata -->
```sh
if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi
```

<!-- ata-preview-rule:conference-os-demo -->
```sh
if [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi
```

Run the offline consistency check after changing either fixture:

```bash
node scripts/ata-preview-rule.mjs
```

The optional live form contacts the hosting provider and is an operator action;
it must never be run by an automated test.

## Verification

For a local production-mode artifact:

```bash
npx prisma generate
npm run build
npm start
```

Then request `/api/health` and exercise the relevant user-facing flow. A
successful build alone does not prove that authentication, provider callbacks,
or database bindings are correct.
