# Clerk authz CI lane (real sessions)

Issue: #690  
Related matrix: #588 / `tests/e2e/authz-route-guard-matrix.spec.ts`

## Why this exists

The secret-free pull-request `CI` workflow never receives Clerk credentials, so
authenticated route-guard rows **skip**. That is intentional for forks and
untrusted contexts. It also means organizer, site-admin, event-member, denial,
and cross-event behavior are **not** exercised with real browser sessions on
ordinary PRs.

This protected lane closes that gap without weakening fail-closed auth and
without exposing secrets to untrusted PR code.

## What runs

| Item | Detail |
|---|---|
| Workflow | `.github/workflows/clerk-authz-matrix.yml` |
| Job name | `clerk-authz-matrix` |
| Triggers | `schedule` (daily), `workflow_dispatch`, `push` to `main` on auth/authz-related paths |
| **Not** triggered | `pull_request`, `pull_request_target` (forks never see secrets) |
| Environment | GitHub Environment **`clerk-authz-ci`** |
| Flag | `AUTHZ_REQUIRE_REAL_CLERK=1` — missing keys **fail**, never skip |
| Spec | `tests/e2e/authz-route-guard-matrix.spec.ts` (`desktop-chrome` only) |
| DB | Ephemeral Postgres 16 service + migrate + seed (same shape as main CI) |

Coverage under require mode:

- Anonymous fail-closed on protected routes; public event allows
- Global Clerk admin (site admin / organizer) allow rows
- EventMember REVIEWER / ADMIN / OWNER denial and reviewer redirect rows
- Cross-event: members of event A cannot `allow` privileged routes on event B
- Nav reachability (#554 regression)
- Deterministic cleanup of ephemeral Clerk users and both event fixtures

## Owner setup (one-time)

Do **not** reuse Production Clerk credentials. Provision an **isolated** Clerk
application (development/test instance) used only for CI.

### 1. Create a Clerk test application

1. Clerk Dashboard → create (or reuse) a dedicated **Development** application
   for ConferenceOS CI only.
2. Copy the **Publishable key** (`pk_test_…`) and **Secret key** (`sk_test_…`).
3. Ensure Agent Tasks / backend user APIs are available for that instance
   (the suite uses `@clerk/backend` `users.createUser` + `agentTasks.create`).

### 2. Create the GitHub Environment

Repository → **Settings → Environments → New environment**

- Name: `clerk-authz-ci` (exact)
- Optional: deployment branch policy limited to `main`
- Optional: required reviewers if you want manual promotion for dispatch runs

### 3. Add environment secrets

On environment `clerk-authz-ci` → **Environment secrets**:

| Secret name | Value |
|---|---|
| `CLERK_SECRET_KEY` | isolated `sk_test_…` only |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | matched `pk_test_…` |

Until both secrets are set, the job fails at
`node scripts/clerk-authz-ci-preflight.mjs` with an actionable message that
**names the missing secret keys** and never prints values.

### 4. Verify

1. Actions → **Clerk authz matrix** → **Run workflow**
2. Expect preflight OK → build → matrix green
3. On failure: open the Playwright HTML artifact; check redacted server logs

## Local developer run (optional)

```bash
export DATABASE_URL=postgresql://…@localhost:5432/cos_local
export CLERK_SECRET_KEY=sk_test_…          # isolated instance only
export NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_…
export AUTHZ_REQUIRE_REAL_CLERK=1
export BASE_URL=http://localhost:3111

npx prisma migrate deploy && npm run seed
npm run build && npm run start &
npx playwright test tests/e2e/authz-route-guard-matrix.spec.ts --project=desktop-chrome
```

Without `AUTHZ_REQUIRE_REAL_CLERK=1`, authenticated rows still **skip** when
keys are absent (secret-free PR behavior).

## Failure triage (no credential leakage)

| Symptom | Likely cause | Action |
|---|---|---|
| Preflight `::error::` missing keys | Environment secrets not set | Add secrets on `clerk-authz-ci` |
| Preflight placeholder | Value still contains `placeholder` | Replace with real test keys |
| Agent task / sign-in timeout | Wrong instance, network, or Agent Tasks disabled | Confirm keys match the app instance; check Clerk dashboard |
| Matrix outcome mismatch | Authz regression in app code | Fix product code; do **not** skip the row |
| Fixture / localhost error under require mode | `DATABASE_URL` not loopback | CI must use the service container URL |

Logs and artifacts must never dump `CLERK_SECRET_KEY` / publishable values.
The workflow redacts `sk_*` / `pk_*` shaped tokens in server logs before upload.

## Relationship to other gates

| Lane | Secrets | Authenticated matrix |
|---|---|---|
| `.github/workflows/ci.yml` (PR + main) | None for Clerk | Skip authenticated rows; anonymous always runs |
| `.github/workflows/clerk-authz-matrix.yml` | Environment `clerk-authz-ci` | **Required** (fail if missing) |
| Production / Vercel | Live keys only (`pk_live_` / `sk_live_`) | Not this lane — see `issue-120-clerk-production-keys.md` |

Branch protection: after secrets are provisioned and the workflow is green on
`main`, the owner may optionally require the `clerk-authz-matrix` check for
merges that touch auth paths. That is an owner decision; the workflow itself
does not block ordinary secret-free PR CI.

## Security rules

1. Isolated test instance only — never Production keys.
2. Environment-scoped secrets — not repository-wide unless you intentionally
   duplicate (prefer environment only).
3. No `pull_request_target` and no PR checkout that executes untrusted code
   with these secrets.
4. Fail closed: `AUTHZ_REQUIRE_REAL_CLERK=1` never widens auth when keys are
   missing; the **app** still redirects to `/setup-required` without keys.

Before local production build/start commands, configure the [required server keys](../testing-strategy.md#local-production-servers-534).
