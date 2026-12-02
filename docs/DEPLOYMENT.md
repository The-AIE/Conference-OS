# Deployment

This guide describes repository deployment behavior, not live hosted services. Operators supply account, domain, endpoint, and production-state values through their provider. Compatibility code and focused runbooks may retain provider identifiers while issue #539 is completed; this guide does not duplicate them.

For a first deployment, start with [`user/self-hosting.md`](./user/self-hosting.md). For release promotion and rollback, use [`RELEASING.md`](./RELEASING.md). The environment-variable contract is [`.env.example`](../.env.example), backed by `scripts/bootstrap.ts`.

## Runtime requirements

Local development requires `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`. Every deployed environment, including Vercel Preview, refuses to start without signing material. Public fallbacks are limited to local development/test or `VERCEL_ENV=development` unless `NEXT_PUBLIC_APP_ENV=production`. Production requires a valid `SECRETS_ENCRYPTION_KEY`. See the [field-encryption key rules](./runbooks/field-encryption.md#key-material).

Optional integrations are enabled only when their documented variables are present. The application must still start when an optional provider is not configured. Use a PostgreSQL 16 database that you control; for serverless deployments, use its pooled connection URL. Never put a production connection string in a local `.env` or Preview environment.

## Schema application

Committed migrations under `prisma/migrations/` are the source of truth. Run `npx prisma migrate deploy` directly only against nonproduction databases; Production uses the reviewed `production-migrate` workflow.

```bash
npx prisma migrate deploy
```

Do not use `prisma db push`. `scripts/build.mjs` performs additive schema checks and applies committed migrations only where environment policy permits. Production databases registered in `config/install-database-map.json` refuse build-time apply. Missing pending migration alone is logged for a protected Production build; non-additive drift and destructive SQL still fail, and Preview or Development builds pointed at protected hosts refuse.

The exact policy and negative tests live in:

- `scripts/build.mjs`
- `scripts/migrate-deploy-policy.mjs`
- `scripts/database-env-guard.mjs`
- `scripts/build-disposable-stamp-guard.mjs`
- `scripts/stamp-disposable-database.ts`

The dependency-neutral `scripts/lib/maintenance-database-policy.mjs` serves the migration ledger, rehearsal rollback, DSAR index verifier, disposable-stamp guard, and rehearsal initializer. Connection-opening consumers validate the full target. Node clients verify the certificate chain and the URL's DNS name or IP address for remote defaults and explicit TLS modes, including loopback, without plaintext fallback. Malformed targets, conflicting or duplicate parameters, identity bypasses, and every `database` query parameter refuse.

Private CAs use a readable PEM file with
`sslmode=verify-full&sslrootcert=<path>`. Build, production apply,
initialization, and rollback Prisma subprocesses translate validated URLs to
`sslmode=require&sslaccept=strict`, mapping private roots to Prisma's `sslcert`.
They refuse remote non-TLS, chain-only TLS, direct negotiation, and ambiguous inputs before database work; local non-TLS development remains supported. Supply the original URL: no separate Prisma URL is required.

## Deployment variable inventory

`.env.example` is the canonical inventory. Deployment safety additionally uses:

- `EXPECTED_DATABASE_HOST`: required in Production and optional elsewhere; the resolved `DATABASE_URL` hostname must contain its non-URL fingerprint.
- `PROTECTED_DATABASE_HOSTS`: optional additional production fingerprints; it cannot remove fingerprints derived from the install map.
- `DEMO_DATABASE_HOST_MARKER`: read the demo install's `neon.production.endpointFingerprint` in committed `config/install-database-map.json`, then supply it to `scripts/seed-ai-space-jam.ts`; never commit the host or URL.

If binding fails, verify the environment and resolved URL. Never weaken the check or copy Production values into nonproduction.

## Environment isolation

Use separate databases and provider credentials for local development, previews, staging, and Production. Before promotion:

1. Rehearse the exact commit against a nonproduction database.
2. Confirm the deployment resolves that nonproduction database.
3. Run schema drift and application checks.
4. Exercise authentication and the changed user flow.
5. Promote the same reviewed commit through the release process.

Do not put resolved endpoints or deployment IDs in evidence. Record only the environment class, commit, command, and pass/fail result.

## Provider setup

Hosting-provider settings are operator-owned external state. Configure them through the provider, then verify the application with repository health and smoke checks. For pinned installations, use [`runbooks/pinned-install-promotion.md`](./runbooks/pinned-install-promotion.md) and [`runbooks/tenant-upgrade-pipeline.md`](./runbooks/tenant-upgrade-pipeline.md).

## Preview authentication

Preview and Development use Clerk development keys from the same development instance. Never copy Production Clerk keys into either environment.

## Ignored-build consistency markers

These commands are compatibility fixtures consumed by `scripts/ata-preview-rule.mjs`, not a live topology inventory. Vercel's ignored-build convention is exit 1 to build and exit 0 to skip.

<!-- ata-preview-rule:conference-os-ata -->
```sh
if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi
```

<!-- ata-preview-rule:conference-os-demo -->
```sh
if [ "$VERCEL_ENV" == "production" ]; then exit 1; else exit 0; fi
```

Run `node scripts/ata-preview-rule.mjs` after changing either fixture. Its optional live form contacts the hosting provider and is an operator action; automated tests must not run it.

## Verification

```bash
npx prisma generate
npm run build
npm start
```

Then request `/api/health` and exercise the relevant user-facing flow. A successful build alone does not prove authentication, provider callbacks, or database bindings are correct.
