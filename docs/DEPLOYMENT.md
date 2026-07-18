# Deployment — canonical production (resolved 2026-07-18)

Single source of truth for where ConferenceOS deploys. Verified from the live Vercel + Neon config, not inferred. If tooling or another doc disagrees, this file wins.

## Canonical Vercel project: `conference-os-vercel`

- Team: **the-aie** (`team_uY30O2yqZCvo3E2BptyJQmXi`). Project id `prj_w7ADWVbL…`.
- Production domain: **https://conference-os-vercel.vercel.app** (the `…-git-main` alias serves `main`).
- Git-linked to `mrhinkle/conference-os`; **auto-deploys `main` to production** and builds previews for every branch/PR.
- Holds the full production secret set: `DATABASE_URL` + the Neon integration (`conferenceos_*`), Clerk, Stripe, Anthropic, Resend.

## Production database: Neon endpoint `ep-noisy-wildflower-amb4t05z` (db `neondb`)

- This is `conference-os-vercel`'s Production `DATABASE_URL`.
- ⚠️ **Dev and prod currently share this same Neon branch.** The local dev `.env` points at the same endpoint, so there is no isolation yet — a bad migration or a `seed` run can hit "production." Isolating dev onto its own Neon branch is open work (backlog B-3). Until then, treat every schema change as touching prod (see `docs/concurrent-agents.md` + the `cos-schema` skill).
- Production's Prisma `_prisma_migrations` table has never been reconciled with `prisma/migrations/` — `prisma migrate deploy` against prod is unsafe until that reconciliation is done. Schema currently ships via `prisma db push` inside the Vercel build.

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
