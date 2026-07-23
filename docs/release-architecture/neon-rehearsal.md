# Neon schema rehearsal (CI)

**Issue:** [#585](https://github.com/mrhinkle/conference-os/issues/585)  
**Pipeline stage:** Rehearsal in [staged-promotion-pipeline.md](./staged-promotion-pipeline.md)  
**Workflow:** `.github/workflows/schema-migration-guard.yml` → job `neon-schema-rehearsal`

When a pull request touches any path under `prisma/**`, CI creates an instant
Neon **copy-on-write** branch off the Production project's default branch,
applies committed migrations with `prisma migrate deploy` (same path as
`scripts/build.mjs` on Vercel), runs `npx vitest run` against that branch, and
always deletes the branch. Merge to `main` still applies schema on live
Production; this job is the pre-merge safety net so a bad migration fails the
PR instead of the production deploy.

Non-schema PRs never run the rehearsal job and never require Neon secrets.

## Secrets Mark must provision

Add these as **repository** GitHub Actions secrets
(`Settings → Secrets and variables → Actions`):

| Secret | Value | Where to get it |
|---|---|---|
| `NEON_API_KEY` | Neon API key (Bearer token) | [Neon Console → Account → API keys](https://console.neon.tech/app/settings/api-keys) — org or personal key with branch create/delete on the Production project |
| `NEON_PROJECT_ID` | Production Neon project id | Neon Console → Production project → Settings (looks like `quiet-dust-32833531`; also on Vercel Production as `NEON_PROJECT_ID`) |

Until both secrets are set, **any PR that changes `prisma/**` fails** the
`Neon schema rehearsal` job with an explicit error naming the missing secret(s).
PRs that do not touch `prisma/**` are unaffected.

### Optional verification after provisioning

1. Open a draft PR that only touches a harmless file under `prisma/` (or re-run
   checks on an existing schema PR).
2. Confirm the job creates a branch named
   `ci-rehearsal-pr-<n>-<run_id>-<attempt>`, migrates, tests, and deletes it.
3. In the Neon Console, confirm no orphaned `ci-rehearsal-pr-*` branches remain
   (branches also set `expires_at` ~6 hours out as a safety net).

## What the job does (flow)

```text
detect-prisma-paths ──prisma/** unchanged──► skip rehearsal (success)
        │
        └── prisma/** changed
                │
                ▼
        secrets present? ──no──► FAIL (loud; names NEON_API_KEY / NEON_PROJECT_ID)
                │ yes
                ▼
        Neon API: create COW branch off Production default (+ read_write endpoint)
                │
                ▼
        connection_uri (masked; never logged) → DATABASE_URL
                │
                ▼
        prisma migrate deploy + zero-drift migrate diff
                │
                ▼
        npx vitest run
                │
                ▼
        ALWAYS: DELETE Neon branch (if: always(); expires_at backup)
```

## Safety constraints

- **No new npm deps** — branch lifecycle uses `curl` + `jq` against the Neon
  HTTP API only.
- **Connection strings are masked** (`::add-mask::`) and never printed; logs
  show only the hostname.
- **Production is not mutated** — only a child branch receives `migrate deploy`.
- **Cleanup always runs** — primary delete on success/failure; `expires_at` if
  delete fails.
- **Role/database defaults:** `neondb` / `neondb_owner` (Production defaults in
  `docs/DEPLOYMENT.md`). If Neon renames the owner role, update the workflow
  `NEON_ROLE_NAME` env.

## Related

- [Staged promotion pipeline](./staged-promotion-pipeline.md) — rehearsal stage design  
- [Migration safety checklist](./migration-safety-checklist.md) — #460 pre-promote checklist  
- [DEPLOYMENT.md](../DEPLOYMENT.md) — Production Neon identity  
