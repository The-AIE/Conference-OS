# Deployment — canonical production (resolved 2026-07-18)

Single source of truth for where ConferenceOS deploys. Verified from the live Vercel + Neon config, not inferred. If tooling or another doc disagrees, this file wins.

## Canonical Vercel project: `conference-os-vercel`

- Team: **the-aie** (`team_uY30O2yqZCvo3E2BptyJQmXi`). Project id `prj_w7ADWVbL…`.
- Production domain: **https://conference-os-vercel.vercel.app** (the `…-git-main` alias serves `main`).
- Git-linked to `mrhinkle/conference-os`; **auto-deploys `main` to production** and builds previews for every branch/PR.
- Holds the full production secret set: `DATABASE_URL` + the Neon integration (`conferenceos_*`), Clerk, Stripe, Anthropic, Resend.

## Production database: Neon endpoint `ep-noisy-wildflower-amb4t05z` (db `neondb`)

- This is `conference-os-vercel`'s Production `DATABASE_URL`.
- Production is the only environment allowed to receive this endpoint through
  the canonical `DATABASE_URL`. Do not copy it into Preview, Development, or a
  local `.env`.
- The unprefixed `DATABASE_URL` is the only canonical application database
  variable. Legacy `conferenceos_*` credentials from the Production Neon
  integration are project-scoped to Production only; never substitute
  `conferenceos_DATABASE_URL` or `conferenceos_POSTGRES_URL` in nonproduction.
  The integration's owner-only **Allowed Environments → Production only**
  control **must** be enabled and its credentials rotated under open
  blocks-launch issue #229. Until then, reverify the legacy aliases after any
  resource reconnect or rotation.
- Production's Prisma `_prisma_migrations` table has never been reconciled with `prisma/migrations/` — `prisma migrate deploy` against prod is unsafe until that reconciliation is done. Schema currently ships via `prisma db push` inside the Vercel build.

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

### Issue #88 predecessor handles and observation window

- The former Development and Preview values remain encrypted in
  `ISSUE88_ROLLBACK_DATABASE_URL` or `ISSUE88_PRESERVED_DATABASE_URL` as scoped
  predecessor handles. The former sensitive `staging` value is preserved on the
  inert `ops/issue-88-rollback-staging` branch because Vercel cannot reveal or
  rename a sensitive value in place. Never deploy that branch; it exists only
  to retain the encrypted predecessor.
- These values are not known-safe rollback targets. The Development predecessor
  is the Production endpoint, the default Preview predecessor is distinct but
  otherwise unverified, and the former sensitive staging value cannot be read
  locally. Do not expose, copy, decrypt, or use them for normal development.
- Never restore a predecessor that matches Production or cannot be proven to be
  nonproduction; owner approval alone is insufficient. Emergency restoration
  requires suspended nonproduction writes and seeding, exact-scope review, and
  a candidate endpoint fingerprint that both differs from Production and
  matches an approved nonproduction resource before redeployment. Redeploy the
  same source revision and repeat the identity check before traffic resumes.
  Never alter the Production-scoped variable. Block/correct the deployment and
  reopen #88 if any Preview or Development scope ever points at Production.
- Retain the predecessor handles through an observation window. Remove them only
  in a separately reviewed cleanup after every active Preview branch and the
  Development workflow have been reverified.

## Schema apply during Vercel builds

- The checked-in `vercel.json` overrides the dashboard Build Command with `node scripts/build.mjs`. This is the reviewable source of truth for Preview and Production builds.
- Vercel supplies the `DATABASE_URL` scoped to the current deployment environment. The script never chooses or copies a database URL: Preview uses Preview configuration; Production uses Production configuration. It logs only `VERCEL_ENV` and the database hostname, never credentials.
- Before building the app, the script runs a read-only Prisma schema diff. An empty diff proceeds directly to `next build`. A diff containing only new models/enums/indexes/constraints, optional fields on existing tables, or enum values is approved and applied with `prisma db push --skip-generate`.
- Destructive, required-field, and unknown SQL fail the deployment before any schema write. The apply command deliberately omits `--accept-data-loss` and `--force-reset`; an apply failure also fails the deployment.
- `npm run build` remains plain `next build` for local development and CI, so it never mutates a database. The schema step runs only when Vercel invokes `scripts/build.mjs` with a recognized `VERCEL_ENV`.
- This guarded `db push` path is temporary. Issue #89 must reconcile Production's migration history before the project can safely switch to `prisma migrate deploy`.

## Maturity: live demo, not real-money production

- Clerk = **test** keys (`pk_test_…`), not `pk_live`. Stripe = **placeholder** (`sk_place…`). So auth and payments are not live. Treat `conference-os-vercel` as the working demo until real keys are set.

## Deprecated / do-not-use: `conference-os` (puce)

- `https://conference-os-puce.vercel.app`, project id `prj_wgdgnqSj…`. An older duplicate that was **also** git-linked to this repo, so every push double-built. It has only a database (its own separate, unused Neon integration) and **no** app keys, so it cannot run the app.
- Its git integration was **disconnected on 2026-07-18** — it no longer deploys on push. Do **not** reconnect it. Decommission it in Vercel when convenient.

## For agents

- The `cos-deploy` skill's "disambiguate the production project" step resolves to `conference-os-vercel`.
- Never guess a `DATABASE_URL` into a project; read it from `conference-os-vercel`'s Production env.
- Only `DATABASE_URL` is required to run; every other integration is env-gated and must degrade gracefully.
