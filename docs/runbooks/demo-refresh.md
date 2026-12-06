# Runbook: `conference-os-demo` compatibility-install refresh (#1061)

## Served-demo stop

The recorded 1.0 release decision says `dev.conferenceos.io` is served from
Vercel project `conference-os-vercel` and `release`; it is not the
`conference-os-demo` install-map key addressed by this runbook. Repository
automation still actively consumes that compatibility key, but the repository
does not prove what provider project or domain, if any, it currently binds.

There is no supported destructive refresh path in this tree for the served
demo at `dev.conferenceos.io`. **Do not use any command below to refresh it.**
Do not relink a checkout, deploy, change environment variables, rotate
credentials, migrate, purge, or seed based on the recorded release context or
the install-map label alone.

The remaining procedures are retained only for the active compatibility
install. Before creating a Neon resource, an operator must resolve the exact
team, Vercel project, domain, intended Neon project and branch, and environment
scope from authoritative provider settings; verify that the target is a
deliberately isolated compatibility install; and record authorization for that
exact target. An existing resource also requires its resolved database
fingerprint to be compared with every protected-install fingerprint before any
use. For a new resource, make the same comparison once its endpoint fingerprint
exists and before any migration, purge, seed, or other use of its `DATABASE_URL`.
An unknown value, an `@operator/` placeholder, a protected fingerprint match,
or any claim that the target is `dev.conferenceos.io` is a hard stop before the
first hosted or destructive action.

## Safety boundaries

- The canonical Production automation key is the `conference-os-vercel`
  install. Its endpoint
  fingerprint is that install's `neon.production.endpointFingerprint` in the
  committed install map. The sample sentinel `ep-example-prod` is not that
  host. Do not change the canonical install in this runbook. A missing or
  example-valued map does not identify it.
- The deprecated duplicate Vercel project stays disconnected. Its project id
  and public alias are not stored in this tree. Do not reconnect it.
- Never paste a connection string, password, Clerk secret, or payment secret in
  git, chat, logs, screenshots, or an issue comment. Record hostnames and
  endpoint fingerprints only.
- If the verified compatibility install is deliberately operated as a
  non-contacting demo, it accepts Clerk development keys (`pk_test_` /
  `sk_test_`) only. This does not authorize changing Clerk keys or adding
  `ALLOW_CLERK_TEST_KEYS=1` on an unverified target. Payment setup is tracked
  separately in #1072 and is not part of this refresh.
- `scripts/seed-ai-space-jam.ts` is operator-run. Agents must not execute it
  against a database. The script changes only the `ai-space-jam` event, but it
  is still a destructive refresh of that event's child rows.
- The seeder has no Production override. It also requires the non-secret
  `DEMO_DATABASE_HOST_MARKER` runtime value to match the dedicated demo
  endpoint fingerprint in the actual `DATABASE_URL` hostname before Prisma is
  constructed. Read it from the demo install's `neon.production.endpointFingerprint`
  in committed `config/install-database-map.json`; do not copy a live host here.
- Use a **separate git worktree** for every mutating session; treat the shared
  checkout as read-only. Do not run destructive or irreversible Production-scope
  demo data operations outside a **claimed, logged task**.
- **`npm run purge:demo -- --apply` now refuses demo production unless
  `SEED_FORCE=1`.** `scripts/purge-demo-data.ts` resolves against every
  install production fingerprint, including the demo install's production
  fingerprint. An older pin-only set omitted it because `pinBranch` is
  `null`. The sample sentinel `ep-example-demo` is not that host.
  Dry-run (`npm run purge:demo` with no `--apply`) is unchanged.
  Purging a production-scoped database must be deliberate (#1470). To
  apply against the dedicated demo database:

  ```bash
  SEED_FORCE=1 npm run purge:demo -- --apply
  ```

## Recorded compatibility provisioning (2026-08-05; not current provider evidence)

This is an Owner control-plane step because it creates credentials and may
affect Neon billing.

1. Only after the served-demo stop above is satisfied, open the provider
   project independently verified as the target corresponding to
   **`conference-os-demo`** → **Storage**. The team slug is not stored in this
   file. If you cannot resolve it from the provider, stop. Do not guess a team
   or infer the project from the install key.
2. Create a new Neon Postgres resource and connect it to that verified
   compatibility project only, **Production** environment only. For
   Preview, use a separate resource with Preview scope only. Do not select
   `conference-os-vercel` or the deprecated duplicate project. Do not copy a
   project name or region from `config/install-database-map.example.json`.
3. In the Neon resource, confirm the application connection is pooled
   (PgBouncer). Record only its endpoint fingerprint in the runtime install
   map (`conference-os-demo` → `neon.production.endpointFingerprint`). Do not
   write the host into this file or into `docs/DEPLOYMENT.md`. Never record
   the URL.
4. In the independently verified compatibility project → **Settings →
   Environment Variables**, verify:

   - `DATABASE_URL` is the dedicated pooled demo URL in Production only;
   - `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` begins `pk_test_`;
   - `CLERK_SECRET_KEY` begins `sk_test_` and belongs to the same development
     Clerk instance;
   - `ALLOW_CLERK_TEST_KEYS=1` is present because the stable demo alias is a
     Vercel Production target; and
   - no Clerk variable value begins `pk_live_` or `sk_live_`.

5. Only after the dedicated resource is attached and `DATABASE_URL` points to
   its endpoint, disconnect the canonical install's nonproduction Neon
   resource from the independently verified compatibility project only.
   Re-list integrations and prove no other provider project or environment was
   changed. The install map cannot provide this proof.

Stop if the demo endpoint equals Production or the default Preview endpoint.
Do not deploy, migrate, or seed an ambiguous target.

## Choose and deploy an exact revision

1. Choose a commit that is already known good on ConferenceOS `main` after the
   intended Mercury merges **and that matches the migration set already applied
   on the dedicated demo databases**. Record the full 40-character SHA.
2. **Do not redeploy the historical cutover pin**
   (`3afd40a93bc3ec2fecd3d7d1be05ce2e06ccc44b`) against a database that has
   already received later migrations. The Vercel deployment id from that
   cutover is not stored in this tree. That pin only knew the migration set
   at that SHA. Redeploying it onto a database with later migrations fails
   the additive-only drift gate with DROP-shaped SQL and leaves the previous
   alias in place. Count `prisma/migrations/` rather than a stored total.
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
   # From the claimed worktree, project linked to conference-os-demo.
   # Read the team slug from that Vercel project. If it is unknown, stop.
   # Omitting --scope can target the wrong team.
   vercel deploy --prod --scope <vercel-team-slug>
   ```

5. Inspect the build log. It must log only the demo database hostname (never a
   secret), pass the non-Production database isolation check, and scan committed
   migrations. The demo **Production** build does **not** apply migrations — it
   never has, per #1420 Option A, same as the canonical install and every other install production database. Expect the refuse
   line (`matches protected install production marker <marker>; refusing
   build-time migrate deploy (#1097 / #1375)`). Do **not** expect the
   shared-production skip line (`skipping migrate deploy in the Vercel build
   (#1290)`): that line is for the canonical install's production
   fingerprint from the runtime map (`neon.production.endpointFingerprint`).
   The example sentinel `ep-example-prod` is not that host (#1365). If additive drift is pending, the
   build also logs `<N> pending additive change(s) deferred to the
   post-release production-migrate workflow (#1290)`. Rehearse and then
   dispatch `production-migrate` with `install: conference-os-demo` and the
   exact reviewed `payload_sha` from `release`. Demo keeps `pinBranch: null`
   because it does not participate in customer pin promotion; its separate
   `controlledApplyBranch: release` governs only the trusted migration payload
   (#1759). `db push` is no longer the apply path and must never be
   reintroduced (#89).
6. Confirm the new deployment is `READY` and that
   `GET https://<demo-public-origin>/api/status` reports database + auth
   **operational** before treating the refresh as complete. The origin is
   the alias that project serves. It is not stored in this file. An
   unreachable or unparseable status is unverified, not operational. A READY
   deployment with those two services operational does **not** prove schema
   parity: #1756 was exactly this case (Ready deployment, Prisma P2022 on
   render, homepage falling back to a static page that masked the error).
   Schema drift is a separate, unverified dimension of completeness.

## Credential rotation (Neon role password)

As a credential-safety step after provisioning (or after any suspected
credential exposure):

1. Reset `neondb_owner` on **both** demo Neon projects. Read the project ids
   from the committed install map key `conference-os-demo`:
   `neon.production.projectId` and `neon.preview.projectId`. The example
   file's `example-demo-1234` and `example-demo-preview-1234` are not live
   projects. A missing, unparseable, or example-valued map means stop. Do
   not call Neon. Use Neon Console or the Neon API
   `POST /projects/{id}/branches/{branch}/roles/neondb_owner/reset_password`.
   Never print or commit the new password.
2. The Vercel Marketplace Neon integration auto-syncs rotated credentials into
   the project's encrypted env vars within about a minute. Confirm with
   `vercel env ls` that Production and Preview `DATABASE_URL` (and related
   `POSTGRES_*` / `PG*`) rows show a fresh `created` timestamp.
3. **Redeploy Production** so the running deployment loads the new env. A
   password rotate without redeploy leaves `/api/status` database **outage**
   until the next READY Production deployment.
4. Re-check `GET https://<demo-public-origin>/api/status` (database + auth
   operational). An unreachable or unparseable status is unverified. Optional services (jobs, payments, email, SMS) may remain
   `not_configured` on the shop window.

## Seed or refresh AI Space Jam

**Preconditions (required):**

- Open a **claimed, logged task** for this refresh (issue or Active-work claim).
  Do not run the Production-scope demo seed without that claim.
- Work from an **isolated git worktree** dedicated to this task. Leave the
  shared checkout read-only.
- Confirm `DEMO_DATABASE_HOST_MARKER` matches the demo production
  `endpointFingerprint` in the committed install map. The example sentinel
  `ep-example-demo` is not that value. Do not copy a sentinel into the env.

Obtain a short-lived Production connection string **without putting secrets on
the shell history**. Preferred: `neonctl connection-string` for the demo
production project id from the runtime map (pooled). Do not pass
`example-demo-1234`, `org-example-00000000`, or `ep-example-demo`. Those are
sentinels in `config/install-database-map.example.json`. A missing,
unparseable, or example-valued map means stop before `neonctl`. `vercel env
pull` may return empty `DATABASE_URL` for Marketplace-injected secrets even
when the live deployment is healthy. An empty pull is not proof the database
is missing, and it is not a connection string.

```bash
# From the claimed worktree only.
# Export these from the committed install map key conference-os-demo first.
# Example sentinels are refused. An unset value stops the script.
set -euo pipefail
: "${DEMO_PROJECT_ID:?set neon.production.projectId from the runtime map}"
: "${NEON_ORG_ID:?set neonOrgId from the runtime map}"
: "${MARKER:?set neon.production.endpointFingerprint from the runtime map}"
case "$DEMO_PROJECT_ID" in
  example-*) echo "example project id is not a live project" >&2; exit 1;;
esac
case "$NEON_ORG_ID" in
  org-example-*) echo "example org id is not a live org" >&2; exit 1;;
esac
case "$MARKER" in
  ep-example*) echo "example fingerprint is not a live host" >&2; exit 1;;
esac
CS_FILE=$(mktemp)
chmod 600 "$CS_FILE"
trap 'rm -f "$CS_FILE"' EXIT   # clean up on any exit path, including failure
neonctl connection-string \
  --project-id "$DEMO_PROJECT_ID" \
  --org-id "$NEON_ORG_ID" \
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
