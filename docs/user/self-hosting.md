# Self-hosting guide

ConferenceOS is a Next.js application backed by PostgreSQL through Prisma. This guide describes the repository's current safety boundaries; it does not replace the canonical deployment record in `docs/DEPLOYMENT.md`.

## Minimum configuration

`DATABASE_URL` is the only required integration variable. Other services—including Clerk, Stripe, Resend, Anthropic, Slack, ESP, and webinar providers—are optional and must degrade safely when unset.

Without valid Clerk keys, protected routes fail closed to `/setup-required`. Without live Stripe configuration, do not present the installation as accepting real payments.

## Install and verify

1. Use the Node.js version supported by the repository and run `npm ci`.
2. Configure a PostgreSQL database that is isolated from production.
3. Run `npx prisma generate`.
4. Run the typecheck, tests, lint, dependency audit gate, and production build before deployment.
5. Verify both signed-out public pages and protected organizer pages in the deployed environment.

## Database safety

- Never guess or copy a production database URL into a development or Preview environment.
- Do not run seeds, resets, destructive migrations, or load tests against a shared or production database.
- Local `npm run build` runs the Next.js build and does not apply schema changes.
- The repository's Vercel build wrapper has a guarded schema path — an additive-only diff gate, then `prisma migrate deploy` (issue #89, reconciled 2026-07-22). Read `docs/DEPLOYMENT.md` before relying on it.
- Never bypass that guarded path with a bare, unguarded `prisma migrate deploy` run by hand, and never reintroduce `db push`.

## Deployment-specific setup

Configure the actual deployment platform, database, authentication, payments, email, domain, monitoring, backups, and restore process outside the repository. Treat test keys and placeholder values as a demo environment, not production readiness.

## Upgrade discipline

Read the release diff, back up the database, test against an isolated copy, and run the full validation suite before updating the production branch. Schema or data changes require a separate safety review.
