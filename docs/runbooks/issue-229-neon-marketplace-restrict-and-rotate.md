# Runbook: Restrict legacy Neon Marketplace resource + rotate credentials (#229)

**Audience:** Mark (Vercel team Owner on `the-aie`).  
**Agents:** investigation and documentation only. **Do not** change Marketplace
Allowed Environments, rotate Neon passwords, rewrite Production env values, or
redeploy Production from this issue unless Mark is executing this runbook in
person.

**Status:** procedure only — execution incomplete until the evidence table at
the bottom is filled with dates and redacted fingerprints.

Related:

- Blocks-launch issue: [#229](https://github.com/mrhinkle/conference-os/issues/229)
- Predecessor isolation: [#88](https://github.com/mrhinkle/conference-os/issues/88)
  (Preview/Development cut over to `conference-os-nonprod`)
- Canonical deploy map: [`docs/DEPLOYMENT.md`](../DEPLOYMENT.md)
- Install / operator notes: [`docs/runbooks/production-setup.md`](./production-setup.md)
- Risk register: [`docs/RISKS.md`](../RISKS.md)

---

## 0. Why this exists

Issue #88 moved **project-level** Production Neon aliases to Production scope
and pointed Preview/Development `DATABASE_URL` at a separate Neon resource
(`conference-os-nonprod`). That is necessary but not sufficient.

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

| Label | Live identity (2026-07-23 inventory) | Role |
|---|---|---|
| **Legacy / Production Neon Marketplace resource** | Vercel integration resource name **`neon-aquamarine-mountain`** (Neon product, integration `neon`) | Production database. Docs also name Neon project `quiet-dust-32833531` / endpoint host marker `ep-noisy-wildflower-amb4t05z` (see `docs/DEPLOYMENT.md`, seed guards). |
| **Nonproduction Neon Marketplace resource** | Vercel integration resource name **`conference-os-nonprod`** | Preview + Development. Neon project id fingerprint `late-bird-18331789`; pooled host fingerprint `ep-little-sound-avxpucoh…` (Development pull, redacted). |
| **Canonical app variable** | Unprefixed **`DATABASE_URL`** | The only DB URL the application and Prisma read (`prisma/schema.prisma` → `env("DATABASE_URL")`). |
| **Historical doc name `conferenceos_*`** | **Not present** in the live env list as of 2026-07-23 | #88 / older docs referred to Production integration aliases as `conferenceos_DATABASE_URL`, `conferenceos_POSTGRES_URL`, etc. Live Production now carries the **unprefixed** Neon Marketplace set scoped to Production only (see inventory below). Treat “legacy `conferenceos_*`” in older text as “Production Neon Marketplace sidecar vars.” |

### Vercel project

- Team: **the-aie**
- Project: **`conference-os-vercel`** (`prj_w7ADWVbL…`)
- Do **not** use deprecated project `conference-os` (puce)

### Application code safety (pre-check — already true)

| Check | Result |
|---|---|
| Prisma datasource | `url = env("DATABASE_URL")` only — no hardcoded host or password |
| App / scripts | Read `process.env.DATABASE_URL` (or explicit `SOURCE_` / `TARGET_` for one-off importers). **No** code path reads `conferenceos_*` or `COS_NONPROD_*` for runtime queries |
| Seed prod guard | Host marker `ep-noisy-wildflower-amb4t05z` in `prisma/seed.ts` / `scripts/seed-demo.ts` — host identity only, not a credential |
| Build script | `scripts/build.mjs` uses the environment-scoped `DATABASE_URL`; logs hostname only, never the full URL |

**Implication for rotation:** rotating Marketplace passwords is safe for the
app *as long as* Production’s unprefixed `DATABASE_URL` is updated (or
auto-refreshed by the integration) and Production is redeployed before old
secrets are invalidated. The app does **not** hardcode the predecessor secret.

---

## 2. Live environment inventory (names only — 2026-07-23)

Read-only: `vercel env list` after linking `the-aie/conference-os-vercel`.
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
  `stabilize/queue-1-2026-07-17`, `design/homepage-events-2026-07-17`,
  `agent/issue-88-nonprod-db-isolation`, …)
- Full `COS_NONPROD_*` sidecar set (Preview + Development)
- Clerk Preview keys (unrelated to this runbook)

Must **not** contain Production Neon sidecar names
(`POSTGRES_*` / `PG*` / `NEON_PROJECT_ID` unprefixed from the Production
resource) or historical `conferenceos_*`.

### Development

- `DATABASE_URL` → verified host fingerprint
  `ep-little-sound-avxpucoh-pooler…` / project `late-bird-18331789`
  (nonprod)
- Full `COS_NONPROD_*` set shared with Preview
- Must **not** contain Production Neon sidecar vars

---

## 3. Execution order (Mark only)

Do steps **in this order**. Restrict **before** rotate so a rotation/resync
cannot repaint nonproduction.

### Step A — Preflight (read-only, ~10 min)

1. Confirm you are a **Vercel team Owner** on `the-aie` (Member/Developer
   cannot change Marketplace Allowed Environments).
2. Open **Vercel → Team the-aie → Project `conference-os-vercel` →
   Settings → Environment Variables**.
3. Record **names + scopes only** (screenshot OK if values are masked):
   - Production has unprefixed `DATABASE_URL` + Neon sidecar set, Production-only.
   - Preview/Development have `DATABASE_URL` + `COS_NONPROD_*` only for DB.
   - Zero `conferenceos_*` anywhere (expected post-#88).
4. Open **Integrations / Storage** (Marketplace resources) and identify:
   - `neon-aquamarine-mountain` → Production resource (this runbook’s target)
   - `conference-os-nonprod` → leave alone (nonprod)
5. Open the **`neon-aquamarine-mountain`** resource detail and note current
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

- Preview or Development `DATABASE_URL` host matches Production endpoint marker
  `ep-noisy-wildflower-amb4t05z` → reopen #88; fix isolation first.
- You are not Owner → hand off; do not partial-edit project env vars as a
  substitute for the resource-level control.
- An active production incident or freeze window is open → defer rotation.

### Step B — Restrict Allowed Environments (Owner UI)

1. Vercel → Marketplace / Storage → resource **`neon-aquamarine-mountain`**.
2. Set **Allowed Environments** from **All environments** to
   **Production environment only**.
3. Save. Re-open the panel and screenshot the new setting (no secrets).
4. Do **not** change Allowed Environments on `conference-os-nonprod` (it must
   remain Preview + Development).

### Step C — Confirm project-level aliases still Production-only

1. Project → Environment Variables.
2. Every unprefixed Production Neon key listed in §2 must still be scoped
   **Production** only (not Preview, not Development).
3. If any Production Neon key appears under Preview/Development after Step B,
   **stop**, remove it from nonprod scopes, and redeploy those environments
   before rotating.

### Step D — Rotate / reissue Production credentials

Preferred path (keeps Marketplace wiring consistent):

1. From the **`neon-aquamarine-mountain`** resource (or Neon console for the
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
   change. Record deployment ID.
3. **Development:** No serverless redeploy required for local; anyone with a
   stale local `.env` that pointed at Production must re-pull Development
   (`vercel env pull`) — they should already be on nonprod after #88.

### Step F — Verify (redacted evidence only)

#### F1. Production identity + health

| Check | How | Pass criteria |
|---|---|---|
| `DATABASE_URL` scope | Vercel env UI | Production only |
| Host fingerprint | Build log hostname **or** dashboard masked URL | Matches Production marker `ep-noisy-wildflower-amb4t05z` (or updated Production endpoint if Neon renamed it — then update seed markers in a **separate** claimed PR) |
| Non-mutating health | `GET https://conference-os-vercel.vercel.app/` (or production domain) | 200; site renders |
| Optional DB ping | `npm run bootstrap` with **Production** env pulled into a throwaway file, then delete the file | Connects; doctor does not fail on missing `DATABASE_URL` |
| Sidecar scopes | Env UI | All Production Neon sidecar keys still Production-only |

#### F2. Preview / Development isolation

| Check | Pass criteria |
|---|---|
| Preview `DATABASE_URL` host | **Not** Production marker; matches nonprod fingerprint family (`ep-little-sound-avxpucoh…` / project `late-bird-18331789` or current `conference-os-nonprod` endpoint) |
| Development `DATABASE_URL` host | Same nonprod resource |
| No Production sidecar names in Preview/Development | Zero unprefixed `POSTGRES_*` / `PG*` / `NEON_PROJECT_ID` from the Production resource; zero `conferenceos_*` |
| `COS_NONPROD_*` present | Preview + Development only (expected) |
| Preview deploy build log hostname | Nonprod host; build green or known non-DB failure only |

#### F3. Negative checks

- Marketplace resource `neon-aquamarine-mountain` Allowed Environments =
  **Production only** (re-read after 5 minutes; no UI revert).
- A forced “sync env” / reconnect of the resource does **not** create new
  Production keys under Preview (spot-check env list after any sync).

### Step G — Record evidence (this file + issue #229)

Fill the table in §5. Comment on #229 with:

- Date (UTC)
- Resource name + new Allowed Environments value
- Production deployment ID after rotation
- Preview deployment ID used for isolation check
- Redacted host fingerprints (hostname only)
- Explicit statement: no schema change, no seed, no Production data mutation

Then close #229 acceptance criteria checkboxes.

---

## 4. Rollback / abort

| Situation | Action |
|---|---|
| Production app 5xx after redeploy (auth to DB fails) | Confirm Production `DATABASE_URL` was refreshed; re-copy pooled string from Neon if integration lag; redeploy again. Do **not** widen Allowed Environments back to All. |
| Cannot obtain new password / locked out of Neon | Use Vercel Owner + Neon account recovery; PITR is for data loss, not for “remember old password.” |
| Preview suddenly points at Production host | **Incident:** remove Production-scoped leakage from Preview env, redeploy Preview, reopen #88, delay credential invalidation until isolation is restored if still mid-rotate. |
| Wrong resource restricted (`conference-os-nonprod`) | Undo Allowed Environments on nonprod to Preview+Development; leave Production resource restricted. |

Never “fix” isolation by pasting Production `DATABASE_URL` into Preview.

---

## 5. Evidence log (fill when executed)

| Field | Value |
|---|---|
| Executed by | _Mark / date UTC_ |
| Resource restricted | `neon-aquamarine-mountain` |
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

## 6. Out of scope (do not fold into this change)

- #89 Production `_prisma_migrations` reconciliation
- #90 full PITR restore drill
- Decommission of deprecated Vercel project `conference-os` (puce) / orphan Neon (#101)
- Changing Prisma datasource, seed markers, or build guard behavior (only if
  Production endpoint hostname changes permanently — separate PR)
- Rotating Clerk, Stripe, or non-DB secrets

---

## 7. Agent / PR checklist when only the runbook ships

- [x] No live credential rotation performed by the agent
- [x] No Allowed Environments change performed by the agent
- [x] App confirmed to read only `env("DATABASE_URL")` (no hardcoded Neon URL)
- [x] Live inventory of env **names** and Marketplace resource names documented
- [ ] Mark executes §§3–5 and closes #229
