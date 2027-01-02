# AGENTS.md — contributing to ConferenceOS

This file is the working guide for anyone changing this repository: people and
AI coding agents alike, whatever tool you use. It follows the
[agents.md](https://agents.md) convention. Everything here is checked against
the code and CI in this tree; when prose and code disagree, the code wins, and
[`docs/README.md`](docs/README.md) is the documentation index and tiebreaker.

## What ConferenceOS is

A multi-event conference operating system: event sites, registration and
ticketing, CFP and program, sponsors and booths, attendee messaging, a CRM, an
organizer back office, and an MCP server so AI agents can operate an event
under role-based access control. One service layer serves three doors: the web
UI, the HTTP API (`/api/v1`), and MCP (`/api/mcp`).

Stack: Next.js 16 (App Router) + React 19, TypeScript, Prisma 7 on PostgreSQL,
Tailwind 4 + shadcn/ui, Clerk (auth), Stripe (payments), Resend (email),
Inngest (background jobs), Vitest and Playwright.

## Repository layout

| Path | What lives there |
|---|---|
| `src/app/` | Next.js routes. `(admin)/organizer` is the back office, `(public)` the event sites, `api/` the HTTP API (`api/v1` machine API, `api/mcp` MCP endpoint, `api/webhooks` provider webhooks). |
| `src/lib/` | The service layer and shared logic. Canonical helpers: `db.ts`, `authz.ts`, `errors.ts`, `api-validation.ts`, `schemas.ts`, `input-security.ts`, `logger.ts`, `mcp-server.ts`. |
| `src/components/` | React components (shadcn/ui primitives under `ui/`). |
| `src/inngest/` | Background jobs and scheduled work. |
| `prisma/` | `schema.prisma`, the committed `migrations/`, and `seed.ts`. |
| `scripts/` | Build guards, generators, CI sensors, and maintenance scripts. Each `*.mjs` sensor has a `*.test.mjs` next to it. |
| `tests/` | `unit/` and `spec/` (Vitest), `e2e/` (Playwright + axe), `load/` (k6). |
| `docs/` | Product, architecture, runbooks, and user guides. Start at `docs/README.md`. |
| `plugins/conference-os-admin/` | Organizer skills for operating a live event over MCP. |
| `.agents/skills/` | Reusable review and verification skills for coding agents. |

## Setup

Prerequisites: Node.js 22 (what CI runs) and a PostgreSQL 16 database.

```bash
npm ci                      # postinstall runs `prisma generate` and installs git hooks
cp .env.example .env        # then fill in DATABASE_URL and NEXT_PUBLIC_APP_URL
npx prisma generate
npx prisma migrate deploy   # replay the committed migrations into your database
npm run bootstrap           # validates your environment against the variable registry
npm run seed                # optional: sample data (destructive, see below)
```

- **Database.** Local development requires `DATABASE_URL` and `NEXT_PUBLIC_APP_URL`.
  Production builds and runtime additionally require `SECRETS_ENCRYPTION_KEY`
  and a shared signing secret (`NEXTAUTH_SECRET` or `CLERK_SECRET_KEY`). This
  includes self-hosted `NODE_ENV=production`. Preview requires the same signing configuration;
  preview/development encryption keys stay optional unless `NEXT_PUBLIC_APP_ENV=production`.
  Any Postgres works: a local Postgres 16 (CI uses
  `postgresql://postgres:postgres@localhost:5432/cos_ci`) or a Neon branch.
  Point it at a database you can throw away.
- **Environment.** `.env.example` is the canonical list of variables and
  `scripts/bootstrap.ts` is its machine-readable registry. If you add a
  variable, add it to both. `.env*` files are gitignored.
- **Signing in.** With the required environment configured, the app boots without
  Clerk keys and public pages render, but
  protected routes fail closed to `/setup-required`. Use Clerk test keys for
  organizer work.
- More detail, including every optional integration: [`GETTING_STARTED.md`](GETTING_STARTED.md).

## Run it

```bash
npm run dev                 # http://localhost:3111
```

`predev` and `prebuild` regenerate the organizer nav and report registries
first. Production-mode runs (`npm run build && npm start`) listen on port 3000.

## This is not the Next.js you know

The pinned Next.js version has breaking changes from what most models and
tutorials assume. Before writing route, layout, middleware, caching, or config
code, read the relevant guide in `node_modules/next/dist/docs/` and heed its
deprecation notices. In particular, `params` and `searchParams` are
asynchronous: type them as `Promise<...>` and `await` them
(`{ params }: { params: Promise<{ slug: string }> }`).

## The gates

Run these before you open a pull request; they must pass with zero new failures.
CI runs the listed steps except the explicit local/PR `npm run docs:check` gate.

```bash
npx prisma generate
npm run docs:check
npm run typecheck:ci                                  # tsc --noEmit with a larger heap
NODE_OPTIONS=--max-old-space-size=6144 npm run lint   # eslint .
npm test                                              # vitest run (tests/unit + tests/spec)
node --test scripts/*.test.mjs                        # repository script tests
npm run build                                         # next build, including the schema guard
```

`.agents/gate.json` is the machine-readable copy of this list. Plain
`npm run typecheck` and `npm run lint` also work on machines with enough
memory. CI additionally runs drift checks you can run locally:
`npm run gen:nav:check`, `npm run gen:reports:check`,
`npm run gen:workflow-scripts:check`,
`node scripts/check-doc-facts.mjs`, and `node scripts/check-bootstrap-docs.mjs`,
then a seeded Playwright + axe suite and Lighthouse budgets
(`npm run test:e2e`, `npm run test:lh`).

## Coding conventions

[`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) is binding. The short version:

- Validate request input with zod at the boundary (`parseBody` / `parseQuery`
  from `src/lib/api-validation.ts`; shared field validators in `src/lib/schemas.ts`).
- Return errors from `errorResponse(code)` in `src/lib/errors.ts`; never return
  raw `err.message`.
- Check permissions with the helpers in `src/lib/authz.ts`; deny by default.
- Do not invent a new helper, error shape, guard, or formatter when one
  already exists. If the canonical one cannot do the job, say so in the PR.
- **Generated files** — organizer nav tabs (`*.nav.ts`) and reports
  (`definitions/*.report.ts`, `*.runner.ts`) are auto-discovered. Run
  `npm run gen:nav` / `npm run gen:reports`; never hand-edit the generated barrels.
- **Dependencies** — prefer a small REST `fetch` over adding a package (see
  `src/lib/twilio.ts`). If you must add one, put the `package.json` and
  lockfile change in its own commit.

## Testing

See [`docs/testing-strategy.md`](docs/testing-strategy.md).

- Unit and spec tests are Vitest: `tests/unit/**/*.test.ts` and
  `tests/spec/**/*.spec.ts`. Run one file with `npx vitest run <path>`.
- The suite pins `TZ=UTC`, disables the in-memory rate limiter unless a test
  re-enables it, and aliases `@prisma/client` to `src/shims/prisma-client.ts`,
  so unit tests fake Prisma rather than hit a database.
- Every behavior change or bug fix comes with a test that fails without it.
  Assert the real effect (the write, the response), not just that a mock was
  called.
- Spec suites start as `test.todo` per requirement; a feature PR should lower
  the todo count, never raise it unexplained.
- Do not delete or weaken an existing assertion to get green. If a test is
  wrong, fix it and explain why in the PR.
- Scripts under `scripts/` are tested with `node --test`.
- E2E tests live in `tests/e2e/` and run against a seeded build in CI.

## Database schema and migrations

- **Additive only.** Add models, fields, enum values, and indexes. New fields
  must be optional or have a default so existing rows and running code keep
  working. Never rename or drop a column or model in a normal PR.
- **Do not reformat existing schema lines.** Keep the diff to the lines you
  add; do not run `prisma format` across the whole file.
- **Create a migration with Prisma**:
  `npx prisma migrate dev --name <change>` against your local or branch
  database, then commit both `prisma/schema.prisma` and the new
  `prisma/migrations/<timestamp>_<change>/` directory.
- **Never edit or delete an applied migration.** Corrections are new,
  follow-up migrations (`scripts/migration-immutability-guard.mjs` flags edits).
- **Do not reintroduce `prisma db push`.** Install-map and canonical production databases are never migrated during Vercel builds. Eligible nonproduction builds apply pending committed migrations only when the target host is not protected. Missing pending migration alone is logged and does not fail a protected production build. Non-additive drift and destructive SQL still fail. A Preview or Development build pointed at a protected host refuses. Production apply runs through the reviewed `production-migrate` workflow. CI also checks that replaying the migrations matches `schema.prisma`.
- One schema change per PR. Schema PRs fill in the
  [migration safety checklist](docs/release-architecture/migration-safety-checklist.md).

## Security

- **Never commit secrets** — no keys, tokens, connection strings, or real
  attendee data in code, tests, fixtures, docs, or commit messages. Use
  `.env` locally. `npm run security:gate` runs the dependency audit and the
  gitleaks secret scan (needs `jq` and `gitleaks` installed).
- **Integrations are env-gated and degrade gracefully.** Boot requirements are
  listed in Setup above. Code that talks to Stripe, Resend, Twilio, Beehiiv, UploadThing,
  an LLM provider, or any other service must check its configuration and
  no-op or return a clear "not configured" result when the variable is unset.
  It must never crash the request.
- **The seed refuses production.** `npm run seed` deletes data in every table
  it touches, so `prisma/seed.ts` refuses to run against a production database
  host. Do not bypass that guard (`SEED_FORCE=1`) unless you are certain the
  target is disposable.
- Never point a local `.env` at a production database.
- Treat free text that reaches an LLM as untrusted: route it through
  `src/lib/input-security.ts`.
- Changes to auth, permissions, payments, consent, PII handling, or encryption
  get extra review. Say so in the PR and describe what you tested.
- Report vulnerabilities privately to the maintainer contact in
  `CONTRIBUTING.md`, not in a public issue.

## License and contribution rules

ConferenceOS is licensed under the **GNU Affero General Public License v3.0 or
later** (`AGPL-3.0-or-later`), Copyright (c) 2026 Mark R. Hinkle. `LICENSE`,
`CONTRIBUTING.md`, `AUTHORSHIP.md`, and `docs/EULA.md` are the authoritative
terms. `NOTICE` lists third-party material and `TRADEMARKS.md` is the
name and logo policy.

1. **No other or additional license terms.** Never add a different license, and
   never add terms that restrict AGPL rights (no "no hosting", "no
   modification", or "no reverse engineering" clauses in code, docs, or setup
   terms).
2. **Copyright header on every new first-party file.** New `.ts`, `.tsx`,
   `.mjs`, `.js`, `.css`, and `.sh` files carry the standard copyright +
   `SPDX-License-Identifier: AGPL-3.0-or-later` header. Prisma migrations are
   excluded. Stage your new files, run
   `node scripts/add-copyright-headers.mjs`, review, and restage. It is safe to
   rerun and preserves shebangs and `"use client"` / `"use server"` directives.
3. **Third-party material goes in `NOTICE`.** Any file you add that you did not
   write (copied code, fonts, logos, skills) keeps its upstream license notice
   and gets an entry in `NOTICE`. Do not stamp the AGPL header on it.
4. **Trademarks are not licensed by the AGPL.** The ConferenceOS name and logos
   are covered by `TRADEMARKS.md`; forks use their own names and branding.
5. **Sign off every commit** with `git commit -s`. Contributions are accepted
   under the Developer Certificate of Origin in `CONTRIBUTING.md` (no CLA, no
   copyright assignment). The `Signed-off-by` name and email must match the
   commit author (owner-operated bot commits: see `CONTRIBUTING.md`); the `DCO` check enforces it, and the `prepare-commit-msg` hook
   installed by `npm ci` backstops it. A `Co-Authored-By` trailer may disclose
   AI assistance but does not replace your sign-off.

## Working practices

- **Branch from `main`**, one issue per branch, one branch per pull request.
  If you or your agent run several tasks in parallel, give each its own
  `git worktree` so they cannot overwrite each other's files:
  `git worktree add ../wt-<slug> -b <type>/<slug> origin/main`.
- Use conventional commit messages (`feat:`, `fix:`, `docs:`, `test:`,
  `chore:`, optionally scoped, for example `fix(checkout): ...`).
- Keep PRs focused. Do not mix refactors, formatting sweeps, or dependency bumps
  into a feature or fix.
- If a change affects what organizers, attendees, speakers, or sponsors see,
  update the matching guide under `docs/user/`.
- Verify acceptance criteria with a test or a reproducible check, and report
  failures verbatim rather than summarizing them as passing.

## Pull requests

- Open PRs against `main` and fill in `.github/pull_request_template.md`.
  `Closes #N` links the issue.
- CI's quality job reads two lines from the PR body: exactly one
  `- Active-work claim: <kebab-case-slug>` (unique across open PRs, for
  example the branch name) and one `- Isolation: dedicated worktree` (or
  `isolated hosted checkout`). The template already has both.
- Required checks: `quality`, `build-e2e-required`, and `DCO`. A push
  invalidates earlier review, so expect review on the final head.
- Say what you tested and how. For UI changes include screenshots at desktop
  and mobile widths.
- A change merges on green required checks plus one passing review of the
  exact head from an agent that wrote none of it. That covers schema,
  payments, auth and consent changes too. The full rule is
  [`docs/runbooks/risk-based-development.md`](docs/runbooks/risk-based-development.md).
- Changes to the review and merge controls, CI workflows, or this file are
  merged by a maintainer. Production migrations, production promotion and
  releases are handled by maintainers
  ([`docs/RELEASING.md`](docs/RELEASING.md)); contributors never push to
  `release`.

## Further reading

- [`docs/README.md`](docs/README.md) — documentation index and precedence rules
- [`GETTING_STARTED.md`](GETTING_STARTED.md) — local setup and integrations
- [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) — code conventions
- [`docs/testing-strategy.md`](docs/testing-strategy.md) — test layers and gates
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — environments and deployment
- [`docs/MCP-RBAC.md`](docs/MCP-RBAC.md) — the MCP server and its permissions
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — licensing of contributions and the DCO

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
