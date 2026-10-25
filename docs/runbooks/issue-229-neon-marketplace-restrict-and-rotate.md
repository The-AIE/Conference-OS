# Runbook: Restrict legacy Neon Marketplace resource + rotate credentials (#229)

**Audience:** Mark (Vercel team Owner of the canonical install).  
**Agents:** investigation, documentation, and app-side fail-closed guards only.
**Do not** change Marketplace Allowed Environments, rotate Neon passwords,
rewrite Production env values, or redeploy Production from this issue unless
Mark is executing this runbook in person.

**Status:** procedure + app guards ready — live execution incomplete until the
evidence table at the bottom is filled with dates and redacted fingerprints.

Related:

- Blocks-launch issue: [#229](https://github.com/The-AIE/conference-os/issues/229)
- Predecessor isolation: [#88](https://github.com/The-AIE/conference-os/issues/88)
  (Preview/Development cut over to `the nonproduction resource named in the committed install map`)
- Canonical deploy map: [`docs/DEPLOYMENT.md`](../DEPLOYMENT.md)
- Install / operator notes: [`docs/runbooks/production-setup.md`](./production-setup.md)
- Risk register: [`docs/RISKS.md`](../RISKS.md)
- App guards: `src/lib/database-url.ts`, `scripts/database-env-guard.mjs`,
  `src/lib/db.ts`, `scripts/build.mjs`, `scripts/bootstrap.ts`

---

## 0. Why this exists

Issue #88 moved **project-level** Production Neon aliases to Production scope
and pointed Preview/Development `DATABASE_URL` at a separate Neon resource
(`the nonproduction resource named in the committed install map`). That is necessary but not sufficient.

The **legacy Neon Marketplace resource** attached to Vercel project
`conference-os-vercel` still reported **Allowed Environments: All
environments**. That control is Owner-only. Until it is locked to Production
and its credentials are rotated:

1. A Marketplace **resync**, **reconnect**, or **credential refresh** can
   re-inject Production database credentials into Preview and/or Development.
2. Predecessor secrets remain valid until rotated, so any leaked or
   snapshot-retained connection string still works against live Production
   data.

No secret values belong in GitHub issues, PR bodies, agent transcripts, or this
file.

---

## 1. What “legacy Neon Marketplace resource” means

| Label | Where to read it | Role |
|---|---|---|
| **Canonical production Neon Marketplace resource** | The production project named in the committed install map (sample `projectName` `example-conf-production` is not a live resource) | Production database. The host the guards refuse is that map's `neon.production.endpointFingerprint`, not the sample sentinel. |
| **Nonproduction Neon Marketplace resource** | The nonproduction project named in the same map | Preview + Development. Its fingerprint is the map's preview `endpointFingerprint`. |
| **Canonical app variable** | Unprefixed **`DATABASE_URL`** | The only DB URL the application and Prisma read (`prisma/schema.prisma` → `env("DATABASE_URL")`). |
| **Historical doc name `conferenceos_*`** | **Not present** in the live env list as of 2026-07-23 | #88 / older docs referred to Production integration aliases as `conferenceos_DATABASE_URL`, `conferenceos_POSTGRES_URL`, etc. Live Production now carries the **unprefixed** Neon Marketplace set scoped to Production only (see inventory below). Treat “legacy `conferenceos_*`” in older text as “Production Neon Marketplace sidecar vars.” |

### Vercel project

- Team and project: the canonical install in the runtime map (sample key `conference-os-vercel`). Do not copy a sample project id.
- Do **not** use the deprecated duplicate Vercel project. Its id is not stored in this file.

### Application code safety (guards — issue #229)

| Check | Result |
|---|---|
| Prisma datasource | `url = env("DATABASE_URL")` only — no hardcoded host or password |
| Canonical resolver | `getCanonicalDatabaseUrl()` reads **only** unprefixed `DATABASE_URL`. Never falls back to `conferenceos_*`, `POSTGRES_URL`, or `POSTGRES_PRISMA_URL` |
| Legacy-alias-only misconfig | If `DATABASE_URL` is unset but a sidecar/legacy URL key is set, startup throws a loud error (`assertCanonicalDatabaseUrlSource`) |
| Non-Production host isolation | If `VERCEL_ENV` is `preview` / `development` (or unset) and the host matches an install production fingerprint from the runtime map, runtime and Vercel build **fail closed** (`assertNonProductionDatabaseIsolation` / `assertBuildDatabaseIsolation`). A missing or example-valued map does not make every host safe. |
| Seed prod guard | Host marker in `prisma/seed.ts` / `scripts/seed-demo.ts` — host identity only, not a credential |
| Build script | `scripts/build.mjs` uses environment-scoped `DATABASE_URL`; logs hostname only; refuses Production host outside Production |
| Bootstrap doctor | Auth failures print rotation guidance (`databaseAuthFailureHint`); flags Production host outside prod |
| Escape hatches | `ALLOW_INSECURE_DATABASE_URL=1` (TLS only); `ALLOW_PRODUCTION_DATABASE_URL=1` (deliberate laptop Production doctor — **never** set on Vercel Preview/Dev) |

**Implication for rotation:** rotating Marketplace passwords is safe for the
app *as long as* Production’s unprefixed `DATABASE_URL` is updated (or
auto-refreshed by the integration) and Production is redeployed before old
secrets are invalidated. The app does **not** hardcode the predecessor secret.
If a Marketplace resync reintroduces Production credentials into Preview, the
build/runtime guard fails loudly instead of silently serving Production data.

---

## 2. What must be rotated (names only)

Rotate the **database role password** on the canonical production database
from the runtime map (`neon.production`; example database name `neondb`).
Do not rotate the example sentinel.
After rotation, every secret that embeds that password must be refreshed.

### Production — rotate / refresh these (Production scope only)

| Priority | Env key | Notes |
|---|---|---|
| **1 (canonical)** | `DATABASE_URL` | **Required.** Pooled (`…-pooler…`) connection string the app + Prisma use. |
| 2 | `DATABASE_URL_UNPOOLED` | Sidecar; refresh with integration or drop if unused. |
| 3 | `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `POSTGRES_URL_NON_POOLING`, `POSTGRES_URL_NO_SSL` | Marketplace sidecars; app does **not** read them at runtime. |
| 4 | `POSTGRES_PASSWORD`, `PGPASSWORD` | Password fragments if present. |
| 5 | `POSTGRES_USER`, `POSTGRES_HOST`, `POSTGRES_DATABASE`, `PGUSER`, `PGHOST`, `PGHOST_UNPOOLED`, `PGDATABASE` | Usually stable; re-sync if integration rewrites them. |
| 6 | `NEON_PROJECT_ID` | Identity, not a password; should remain Production-scoped. |

### Do **not** rotate as part of this issue

| Resource / key | Why |
|---|---|
| `the nonproduction resource named in the committed install map` Marketplace resource | Separate nonprod; leave passwords unless independently compromised. |
| Preview / Development `DATABASE_URL` | Must stay on nonprod; only re-check host fingerprints. |
| `COS_NONPROD_*` | Nonprod sidecars; out of scope. |
| Clerk, Stripe, Resend, etc. | Unrelated secrets. |

### Predecessor secrets to invalidate

- Previous Neon role password for the Production project (password reset
  invalidates it automatically).
- Any personal copies of old Production connection strings (1Password /
  notes): mark **revoked** after verification — do not leave them labeled
  “still valid.”
- Do **not** retain Production URLs in Preview/Development “for rollback”
  (that reopened #88).

---

## 3. Live environment inventory (names only — 2026-07-23)

Read-only: `vercel env list` after linking the canonical project from the runtime map.
Values were never copied into git.

### Production (legacy resource sidecar + canonical)

Unprefixed Neon Marketplace variables, **Production scope only**:

- `DATABASE_URL` ← **canonical**
- `DATABASE_URL_UNPOOLED`
- `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `POSTGRES_URL_NON_POOLING`, `POSTGRES_URL_NO_SSL`
- `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_HOST`, `POSTGRES_DATABASE`
- `PGUSER`, `PGPASSWORD`, `PGHOST`, `PGHOST_UNPOOLED`, `PGDATABASE`
- `NEON_PROJECT_ID`

No `conferenceos_*` keys were present.

> Note: `vercel env pull --environment production` returned **empty** values for
> these keys (Sensitive / non-exportable). Confirm host fingerprints in the
> Vercel dashboard or from a Production build log line that prints only the
> hostname (`scripts/build.mjs`), never by pasting full connection strings into
> chat.

### Preview

- `DATABASE_URL` — default Preview + branch overrides (`staging`,
  `stabilize/queue-1-2026-07-17`,
  `design/homepage-events-2026-07-17`,
  `agent/issue-88-nonprod-db-isolation`, …)
- Full `COS_NONPROD_*` sidecar set (Preview + Development)
- Clerk Preview keys (unrelated to this runbook)

Must **not** contain Production Neon sidecar names
(`POSTGRES_*` / `PG*` / `NEON_PROJECT_ID` unprefixed from the Production
resource) or historical `conferenceos_*`.

### Development

- `DATABASE_URL` → the canonical install's preview fingerprint from the
  runtime map (pooled host). The example sentinels are not that host.
- Full `COS_NONPROD_*` set shared with Preview
- Must **not** contain Production Neon sidecar vars

---

## 4. What breaks mid-rotation (expect this)

Execute steps in order so the failure window is short and recoverable.
Nothing in this section authorizes widening Allowed Environments again.

| Window | Symptom | Why | Operator action |
|---|---|---|---|
| **After password reset, before Production `DATABASE_URL` refresh** | Production app 5xx / Prisma `P1000` auth failures; bootstrap prints rotation hint | Live pods still have the old password in env | Let Marketplace refresh Production env vars, or manually set new pooled `DATABASE_URL`; **do not** widen Marketplace scope |
| **After env refresh, before Production redeploy** | Some instances OK (new deploys), others fail (old env snapshot) | Vercel freezes env at deploy time | Redeploy Production immediately; record new `dpl_…` |
| **During Preview redeploy if Production host leaked into Preview** | Preview **build fails closed** with “refuses Production Neon host” | App guards (#229) refuse prod host outside `VERCEL_ENV=production` | Remove Production keys from Preview; ensure `DATABASE_URL` is nonprod; redeploy |
| **Stale laptop `.env` after rotation** | Local doctor: auth failed + rotation hint | Local file still has old password | `vercel env pull` for Development (nonprod) only; never re-copy Production URL into shared local env |
| **Marketplace resync while Allowed Environments still “All”** | Risk of Production credentials reappearing under Preview/Development | Resource-level control not locked | **Restrict first** (Step B), then rotate (Step D). If leakage appears, treat as #88 incident |

**Will not break (if order is followed):**

- Preview/Development traffic (independent nonprod resource and password).
- Schema / migrations (this issue forbids schema work).
- Clerk/Stripe and other non-DB integrations.

**Hard rule:** never “fix” a mid-rotation Production outage by pasting
Production `DATABASE_URL` into Preview.

---

## 5. Execution order (Mark only)

Do steps **in this order**. Restrict **before** rotate so a rotation/resync
cannot repaint nonproduction.

### Step A — Preflight (read-only, ~10 min)

1. Confirm you are a **Vercel team Owner** of the canonical install (Member/Developer
   cannot change Marketplace Allowed Environments).
2. Open **Vercel → the canonical project from the runtime map →**
   Settings → Environment Variables**.
3. Record **names + scopes only** (screenshot OK if values are masked):
   - Production has unprefixed `DATABASE_URL` + Neon sidecar set, Production-only.
   - Preview/Development have `DATABASE_URL` + `COS_NONPROD_*` only for DB.
   - Zero `conferenceos_*` anywhere (expected post-#88).
4. Open **Integrations / Storage** (Marketplace resources) and identify:
   - the canonical production Marketplace resource → this runbook’s target
   - the nonproduction Marketplace resource → leave alone
5. Open the canonical production resource detail and note current
   **Allowed Environments** (issue states it was **All environments**).
6. Optional redacted identity check (no secret printout):
   ```bash
   # Development only — proves nonprod target
   vercel env pull /tmp/cos-dev.env --environment development --yes
   # Inspect hostnames only, then shred:
   # python/node: print URL hostnames for DATABASE_URL and COS_NONPROD_*; never log passwords
   rm -P /tmp/cos-dev.env 2>/dev/null || rm -f /tmp/cos-dev.env
   ```
7. Confirm a recent **Neon PITR** window exists for the Production project
   before rotating (see #90 for full backup drill; do not skip a basic
   “PITR available” glance).

**Stop conditions (do not proceed):**

- Preview or Development `DATABASE_URL` host matches the canonical production
  fingerprint from the runtime map → reopen #88; fix isolation first. A
  missing map, or a host you could not read, is not "isolated".
- You are not Owner → hand off; do not partial-edit project env vars as a
  substitute for the resource-level control.
- An active production incident or freeze window is open → defer rotation.

### Step B — Restrict Allowed Environments (Owner UI)

1. Vercel → Marketplace / Storage → the canonical production resource from the runtime map.
2. Set **Allowed Environments** from **All environments** to
   **Production environment only**.
3. Save. Re-open the panel and screenshot the new setting (no secrets).
4. Do **not** change Allowed Environments on `the nonproduction resource named in the committed install map` (it must
   remain Preview + Development).

### Step C — Confirm project-level aliases still Production-only

1. Project → Environment Variables.
2. Every unprefixed Production Neon key listed in §2 / §3 must still be scoped
   **Production** only (not Preview, not Development).
3. If any Production Neon key appears under Preview/Development after Step B,
   **stop**, remove it from nonprod scopes, and redeploy those environments
   before rotating.

### Step D — Rotate / reissue Production credentials

Preferred path (keeps Marketplace wiring consistent):

1. From the canonical production Marketplace resource (or Neon console for the
   same project), **reset / rotate** the database role password (or use Neon’s
   “reset password” / connection-string reissue for `neondb_owner` or the
   role the integration manages).
2. Allow the Vercel Neon integration to **refresh** Production env vars so
   `DATABASE_URL` and sidecar keys receive the new secret.
3. If the integration does **not** auto-update:
   - Manually set Production `DATABASE_URL` to the new **pooled** connection
     string (and update sidecar keys the integration documents).
   - Prefer Vercel UI “Sensitive” storage; never commit values.
4. **Invalidate predecessor secrets** (Neon password reset does this). Do not
   keep old connection strings in 1Password as “still valid” once rotation
   succeeds — mark them revoked.

Hard rules:

- Never paste full connection strings into GitHub, Slack, agent chat, or this
  runbook.
- Never copy the new Production `DATABASE_URL` into Preview, Development, or
  a local `.env` that is shared with nonprod work.
- Do **not** run `prisma migrate deploy`, `db push`, seed, or data mutations as
  part of this issue (#89 / seed guards are separate).

### Step E — Redeploy so rotated values take effect

1. **Production:** Redeploy the current Production deployment (or promote an
   already-good Production deployment after env refresh). Record the new
   deployment ID (e.g. `dpl_…`).
2. **Preview default:** Trigger one clean Preview deploy (empty PR branch or
   redeploy latest Preview) to prove env resolution after the resource scope
   change. Record deployment ID. Build must log a **nonprod** hostname.
3. **Development:** No serverless redeploy required for local; anyone with a
   stale local `.env` that pointed at Production must re-pull Development
   (`vercel env pull`) — they should already be on nonprod after #88.

### Step F — Verify (redacted evidence only)

#### F1. Production identity + health

| Check | How | Pass criteria |
|---|---|---|
| `DATABASE_URL` scope | Vercel env UI | Production only |
| Host fingerprint | Build log hostname **or** dashboard masked URL | Matches the canonical `neon.production.endpointFingerprint` from the runtime map. If Neon renames the endpoint, update that map. Do not write the new host into this file. The example sentinel is not the marker. |
| Non-mutating health | GET the canonical project's public origin | 200; site renders |
| Optional DB ping | `ALLOW_PRODUCTION_DATABASE_URL=1 npm run bootstrap -- --prod` with **Production** env pulled into a throwaway file, then delete the file | Connects; doctor does not fail on missing `DATABASE_URL` |
| Sidecar scopes | Env UI | All Production Neon sidecar keys still Production-only |

#### F2. Preview / Development isolation

| Check | Pass criteria |
|---|---|
| Preview `DATABASE_URL` host | **Not** a production fingerprint from the runtime map; matches that install's preview fingerprint. An example sentinel is not a pass. |
| Development `DATABASE_URL` host | Same nonprod resource |
| No Production sidecar names in Preview/Development | Zero unprefixed `POSTGRES_*` / `PG*` / `NEON_PROJECT_ID` from the Production resource; zero `conferenceos_*` |
| `COS_NONPROD_*` present | Preview + Development only (expected) |
| Preview deploy build log hostname | Nonprod host; build green or known non-DB failure only |
| Guard still armed | A deliberate dry-run mental check: if Preview `DATABASE_URL` were Production host, build would fail with “refuses Production Neon host” |

#### F3. Negative checks

- The canonical production Marketplace resource's Allowed Environments =
  **Production only** (re-read after 5 minutes; no UI revert).
- A forced “sync env” / reconnect of the resource does **not** create new
  Production keys under Preview (spot-check env list after any sync).

### Step G — Record evidence (this file + issue #229)

Fill the table in §7. Comment on #229 with:

- Date (UTC)
- Resource name + new Allowed Environments value
- Production deployment ID after rotation
- Preview deployment ID used for isolation check
- Redacted host fingerprints (hostname only)
- Explicit statement: no schema change, no seed, no Production data mutation

Then close #229 acceptance criteria checkboxes.

---

## 6. Rollback / abort

| Situation | Action |
|---|---|
| Production app 5xx after redeploy (auth to DB fails) | Confirm Production `DATABASE_URL` was refreshed to the **new** password; re-copy pooled string from Neon if integration lag; redeploy again. Do **not** widen Allowed Environments back to All. Do **not** paste Production URL into Preview. |
| Cannot obtain new password / locked out of Neon | Use Vercel Owner + Neon account recovery; PITR is for data loss, not for “remember old password.” |
| Preview build fails: “refuses Production Neon host” | **Isolation working as designed.** Remove Production host from Preview `DATABASE_URL`; restore nonprod URL; redeploy. Investigate Marketplace resync. |
| Preview suddenly points at Production host (pre-guard deploys) | **Incident:** remove Production-scoped leakage from Preview env, redeploy Preview, reopen #88, delay credential invalidation until isolation is restored if still mid-rotate. |
| Wrong resource restricted (`the nonproduction resource named in the committed install map`) | Undo Allowed Environments on nonprod to Preview+Development; leave Production resource restricted. |
| Need to abort mid-rotation before password reset | Stop; no rollback needed if password not yet rotated. If Allowed Environments already Production-only, **leave it** — that is the desired end state. |
| Need to abort **after** password reset but env not refreshed | Prioritize refreshing Production `DATABASE_URL` + redeploy; outage continues until that completes. |

Never “fix” isolation by pasting Production `DATABASE_URL` into Preview.

---

## 7. Evidence log (fill when executed)

| Field | Value |
|---|---|
| Executed by | _Mark / date UTC_ |
| Resource restricted | _canonical production resource name from the runtime map_ |
| Allowed Environments after | _Production only_ |
| Credential rotation completed | _yes/no + date UTC_ |
| Predecessor secrets invalidated | _yes/no_ |
| Production deployment ID | _dpl_…_ |
| Preview verification deployment ID | _dpl_…_ |
| Production host fingerprint (hostname only) | _ep-…_ |
| Preview/Development host fingerprint (hostname only) | _ep-…_ |
| Production `DATABASE_URL` scope | Production only |
| Preview/Development free of Production Neon sidecars + `conferenceos_*` | _yes/no_ |
| Schema / seed / data mutation | **None** (required) |
| Issue #229 | _closed / still open_ |

---

## 8. Out of scope (do not fold into this change)

- #89 Production `_prisma_migrations` reconciliation
- #90 full PITR restore drill
- Decommission of the deprecated duplicate Vercel project / orphan Neon (#101). Its project id is not stored in this file.
- Changing Prisma schema or seed data
- Updating Production host marker constants if Neon renames the endpoint
  (separate claimed PR: `PRODUCTION_DATABASE_HOST_MARKER` in
  `src/lib/database-url.ts` + `scripts/database-env-guard.mjs` + seed guards)
- Rotating Clerk, Stripe, or non-DB secrets

---

## 9. Agent / PR checklist when only the runbook + guards ship

- [x] No live credential rotation performed by the agent
- [x] No Allowed Environments change performed by the agent
- [x] App confirmed to read only `env("DATABASE_URL")` (no hardcoded Neon URL)
- [x] Fail-closed guards for Production host in non-Production + legacy-alias-only env
- [x] Live inventory of env **names** and Marketplace resource names documented
- [x] Mid-rotation breakage + rollback tables documented
- [ ] Mark executes §§5–7 and closes #229
