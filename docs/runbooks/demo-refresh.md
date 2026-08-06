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
   intended Mercury merges. Record the full 40-character SHA. Do not substitute
   a newer descendant for the reviewed SHA.
2. Verify its existing `conference-os-demo` build, or redeploy that exact
   deployment after the environment cutover. For the provisioning-time pin:

   ```bash
   vercel redeploy dpl_HE8jK2jS69E2icMUGoEDd7D5Qxmy \
     --scope the-aie
   ```

3. Inspect the build log. It must name the selected Git SHA, log only the new
   demo database hostname, pass the non-Production database isolation check,
   scan committed migrations, and complete `prisma migrate deploy`. The
   checked-in `scripts/build.mjs` is the migration path — `db push` does not exist as a supported apply path here (#89).
4. Confirm the new deployment is `READY` before allowing any alias promotion.
   A failed build leaves the previous known-good alias in place and is not a
   refresh.
5. **Authorization before alias promotion.** Demo aliases are Vercel Production
   targets. Before promoting any Production demo alias, obtain **independent
   approval** and **recorded authorization** from the Owner or Release Manager.
   Document the authorizer, the exact deployment id, and the Git SHA in the
   claim or issue before running any promote/alias command. READY status alone
   is not sufficient.

## Seed or refresh AI Space Jam

**Preconditions (required):**

- Open a **claimed, logged task** for this refresh (issue or Active-work claim).
  Do not run the Production-scope demo seed without that claim.
- Work from an **isolated git worktree** dedicated to this task. Leave the
  shared checkout read-only.
- Confirm `DEMO_DATABASE_HOST_MARKER` matches the fingerprint in
  `docs/DEPLOYMENT.md`.

Link the worktree to the demo project, pull Production env into a **gitignored**
local file (never commit it), then run the seed. This matches other ConferenceOS
seed runbooks (`vercel env pull`); do not put secrets on the command line.

```bash
# From the claimed worktree only
set -euo pipefail
# Clear any leftover env file so a stale pull is never sourced by mistake
rm -f .env.demo.local
vercel link --yes --project conference-os-demo --scope the-aie
vercel env pull .env.demo.local --environment=production --yes
# Ensure .env.demo.local is gitignored and delete it after the run
set -a && source .env.demo.local && set +a
DEMO_DATABASE_HOST_MARKER="<fingerprint from docs/DEPLOYMENT.md>" \
  npx tsx scripts/seed-ai-space-jam.ts
rm -f .env.demo.local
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
2. redeploy it so guarded migrations finish on the dedicated demo database;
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
