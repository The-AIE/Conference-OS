# Runbook: isolated ConferenceOS demo refresh (#1061)

Use this runbook to provision or deliberately refresh the persistent
`demo.conferenceos.io` shop window. The demo is a separate Vercel project with
its own Neon database. It must never use Production Neon or the shared
`conference-os-nonprod` Preview pool.

## Safety boundaries

- Canonical Production is `conference-os-vercel` + Neon endpoint fingerprint
  `ep-noisy-wildflower-amb4t05z`. Do not change either one in this runbook.
- The deprecated `conference-os` (puce) Vercel project stays disconnected.
- Never paste a connection string, password, Clerk secret, or payment secret in
  git, chat, logs, screenshots, or an issue comment. Record hostnames and
  endpoint fingerprints only.
- Demo accepts Clerk development keys (`pk_test_` / `sk_test_`) only. Payment
  setup is tracked separately in #1072 and is not part of this refresh.
- `scripts/seed-ai-space-jam.ts` is operator-run. Agents must not execute it
  against a database. The script changes only the `ai-space-jam` event, but it
  is still a destructive refresh of that event's child rows.
- The seeder has no Production override. It also requires the non-secret
  `DEMO_DATABASE_HOST_MARKER` from `docs/DEPLOYMENT.md` to match the actual
  `DATABASE_URL` hostname before Prisma is constructed.
- Use a **separate git worktree** for every mutating session; treat the shared
  checkout as read-only. Do not run destructive or irreversible Production-scope
  demo data operations outside a **claimed, logged task**.
- **`npm run purge:demo -- --apply` now refuses demo production unless
  `SEED_FORCE=1`.** `scripts/purge-demo-data.ts` resolves against every
  install production fingerprint, including demo production
  `ep-divine-mud-aub01pjx` (previously omitted because `pinBranch` is
  `null`). Dry-run (`npm run purge:demo` with no `--apply`) is unchanged.
  Purging a production-scoped database must be deliberate (#1470). To
  apply against the dedicated demo database:

  ```bash
  SEED_FORCE=1 npm run purge:demo -- --apply
  ```

## One-time owner provisioning (completed 2026-08-05)

This is an Owner control-plane step because it creates credentials and may
affect Neon billing.

1. In Vercel, open team **The AIE Network** → project
   **`conference-os-demo`** → **Storage**.
2. Create a new Neon Postgres resource named **`conference-os-demo`** in
   `aws-us-east-1`. Connect it to **`conference-os-demo` only** and allow the
   **Production** environment only. For Preview, use the separate
   **`conference-os-demo-staging`** resource with Preview scope only. Do not
   select `conference-os-vercel` or the deprecated puce project.
3. In the Neon resource, confirm the application connection is pooled
   (PgBouncer). Record only its `ep-...` endpoint fingerprint in the Demo
   environment section of `docs/DEPLOYMENT.md`; never record the URL.
4. In `conference-os-demo` → **Settings → Environment Variables**, verify:

   - `DATABASE_URL` is the dedicated pooled demo URL in Production only;
   - `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` begins `pk_test_`;
   - `CLERK_SECRET_KEY` begins `sk_test_` and belongs to the same development
     Clerk instance;
   - `ALLOW_CLERK_TEST_KEYS=1` is present because the stable demo alias is a
     Vercel Production target; and
   - no Clerk variable value begins `pk_live_` or `sk_live_`.

5. Only after the dedicated resource is attached and `DATABASE_URL` points to
   its endpoint, disconnect **`conference-os-nonprod`** from
   **`conference-os-demo` only**. Re-list integrations and prove
   `conference-os-vercel` still has its intended Production and nonproduction
   resources.

Stop if the demo endpoint equals Production or the default Preview endpoint.
Do not deploy, migrate, or seed an ambiguous target.

## Choose and deploy an exact revision

1. Choose a commit that is already known good on ConferenceOS `main` after the
   intended Mercury merges **and that matches the migration set already applied
   on the dedicated demo databases**. Record the full 40-character SHA.
2. **Do not redeploy the historical cutover pin**
   (`3afd40a93bc3ec2fecd3d7d1be05ce2e06ccc44b` /
   `dpl_HE8jK2jS69E2icMUGoEDd7D5Qxmy`) against a database that has already
   received later migrations. That pin only knew 74 migrations; both demo
   databases now carry the full 83-migration set. Redeploying it fails the
   additive-only drift gate with DROP-shaped SQL and leaves the previous alias
   in place.
3. **Authorization gate — before deploying, not after.** Demo aliases are
   Vercel Production targets. If this deploy promotes a **new** SHA (not
   simply restoring the already-authorized pin after credential-rotation
   recovery — see "Credential rotation" below), obtain and record
   Owner/Release-Manager authorization on the claim or issue **before**
   running the command in step 4. Do not deploy first and seek authorization
   afterward.
4. Prefer a Production deploy from the claimed worktree (or a git-linked
   deployment of the exact reviewed SHA) so `scripts/build.mjs` runs against the
   Production-scoped demo `DATABASE_URL`:

   ```bash
   # From the claimed worktree, project linked to conference-os-demo
   vercel deploy --prod --scope the-aie
   ```

5. Inspect the build log. It must log only the demo database hostname (never a
   secret), pass the non-Production database isolation check, and scan committed
   migrations. The demo **Production** build does **not** apply migrations — it
   never has, per #1420 Option A, same as canonical and ATA. Expect the refuse
   line (`matches protected install production marker <marker>; refusing
   build-time migrate deploy (#1097 / #1375)`). Do **not** expect the
   shared-production skip line (`skipping migrate deploy in the Vercel build
   (#1290)`): that applies only when `DATABASE_URL` fingerprints as
   `ep-noisy-wildflower-amb4t05z` (#1365). If additive drift is pending, the
   build also logs `<N> pending additive change(s) deferred to the
   post-release production-migrate workflow (#1290)`. Rehearse and then
   dispatch `production-migrate` with `install: conference-os-demo` and the
   exact reviewed `payload_sha` from `release`. Demo keeps `pinBranch: null`
   because it does not participate in customer pin promotion; its separate
   `controlledApplyBranch: release` governs only the trusted migration payload
   (#1759). `db push` is no longer the apply path and must never be
   reintroduced (#89).
6. Confirm the new deployment is `READY` and that
   `https://demo.conferenceos.io/api/status` reports database + auth
   **operational** before treating the refresh as complete. A READY
   deployment with those two services operational does **not** prove schema
   parity: #1756 was exactly this case (Ready deployment, Prisma P2022 on
   render, homepage falling back to a static page that masked the error).
   Schema drift is a separate, unverified dimension of completeness.

## Credential rotation (Neon role password)

As a credential-safety step after provisioning (or after any suspected
credential exposure):

1. Reset `neondb_owner` on **both** demo Neon projects
   (`spring-meadow-12232651` Production-scoped,
   `soft-sunset-92466014` Preview-scoped) via Neon Console or the Neon API
   `POST /projects/{id}/branches/{branch}/roles/neondb_owner/reset_password`.
   Never print or commit the new password.
2. The Vercel Marketplace Neon integration auto-syncs rotated credentials into
   the project's encrypted env vars within about a minute. Confirm with
   `vercel env ls` that Production and Preview `DATABASE_URL` (and related
   `POSTGRES_*` / `PG*`) rows show a fresh `created` timestamp.
3. **Redeploy Production** so the running deployment loads the new env. A
   password rotate without redeploy leaves `/api/status` database **outage**
   until the next READY Production deployment.
4. Re-check `https://demo.conferenceos.io/api/status` (database + auth
   operational). Optional services (jobs, payments, email, SMS) may remain
   `not_configured` on the shop window.

## Seed or refresh AI Space Jam

**Preconditions (required):**

- Open a **claimed, logged task** for this refresh (issue or Active-work claim).
  Do not run the Production-scope demo seed without that claim.
- Work from an **isolated git worktree** dedicated to this task. Leave the
  shared checkout read-only.
- Confirm `DEMO_DATABASE_HOST_MARKER` matches the fingerprint in
  `docs/DEPLOYMENT.md`.

Obtain a short-lived Production connection string **without putting secrets on
the shell history**. Preferred: `neonctl connection-string` for Neon project
`spring-meadow-12232651` (pooled). `vercel env pull` may return empty
`DATABASE_URL` for Marketplace-injected secrets even when the live deployment
is healthy — do not treat an empty pull as proof the DB is missing.

```bash
# From the claimed worktree only
set -euo pipefail
MARKER=ep-divine-mud-aub01pjx   # fingerprint from docs/DEPLOYMENT.md
CS_FILE=$(mktemp)
chmod 600 "$CS_FILE"
trap 'rm -f "$CS_FILE"' EXIT   # clean up on any exit path, including failure
neonctl connection-string \
  --project-id spring-meadow-12232651 \
  --org-id org-purple-math-31407388 \
  --pooled > "$CS_FILE"
# Prove host matches the documented fingerprint before any write
node -e '
  const u=new URL(require("fs").readFileSync(process.argv[1],"utf8").trim());
  if (!u.hostname.startsWith(process.argv[2]+"-pooler")) process.exit(2);
' "$CS_FILE" "$MARKER"
set +x   # never let shell tracing echo the connection string below
DATABASE_URL="$(cat "$CS_FILE")" \
  DEMO_DATABASE_HOST_MARKER="$MARKER" \
  npx tsx scripts/seed-ai-space-jam.ts
```

The guard must print/refuse before connecting if the URL is missing, malformed,
protected Production, or does not match the documented demo fingerprint. Do
not set `SEED_FORCE`; this script intentionally has no Production escape hatch.

After a successful run, use an operator-owned read-only query surface to
confirm:

- exactly one Event has slug `ai-space-jam`;
- that Event has `demoMode=true`, `status=PUBLISHED`, and
  `scheduleStatus=PUBLISHED`; and
- tracks, sessions, speakers, registrations, CFP submissions, and sponsors are
  present for that Event.

## When to refresh after Mercury merges

Refresh deliberately after a Mercury merge changes the demo-visible app,
Prisma migrations, or `scripts/seed-ai-space-jam.ts`. Pure internal changes do
not require a reseed. The order is always:

1. select and record the exact known-good SHA;
2. redeploy it so the Production alias serves the selected SHA (this does
   not apply or finish migrations on the demo Production database — pick a
   SHA whose migration set is already applied, per step 1 of "Choose and
   deploy an exact revision");
3. obtain Owner/Release-Manager authorization before alias promotion;
4. re-seed only from a claimed worktree when fixture content or schema
   expectations changed; and
5. complete the smoke checklist below.

Never seed first and never auto-promote an unverified descendant.

## Smoke checklist

Record the deployment id, exact Git SHA, demo endpoint fingerprint, timestamp,
and each route result without secrets.

- [ ] `/` returns 200 and shows AI Space Jam content.
- [ ] `/events/ai-space-jam?demo=attendee` returns 200 and renders the event.
- [ ] `/events/ai-space-jam/cfp?demo=attendee` renders the CFP submission page.
- [ ] `/events/ai-space-jam/schedule?demo=attendee` renders published sessions.
- [ ] The orange **Demo Mode** bar is visible and says the persona is
  read-only.
- [ ] A harmless public mutation attempt against `ai-space-jam` returns the
  Demo Mode denial (HTTP 403 / `Mutations are not permitted in Demo Mode`) and
  a read-back proves no row changed.
- [ ] Payment surfaces remain out of scope until #1072; no real-card flow is
  attempted during this refresh.
- [ ] Build/runtime evidence names the dedicated demo endpoint fingerprint,
  not Production and not the shared Preview endpoint.

If any check fails, keep the prior known-good alias, do not seed again, and
leave issue #1061 open with the exact failed boundary.
