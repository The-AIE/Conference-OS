# Runbook: Replace Clerk development keys in Production (#120)

**Audience:** Vercel team Owner for a verified real/canonical production
install and Clerk Production instance admin. The team slug and provider target
are not stored in this file.
**Agents:** code guard and documentation only. **Do not** create, rotate, copy,
or paste real Clerk keys. **Do not** change Vercel Production environment
variables from an agent session.

**Scope stop:** The recorded 1.0 decision keeps Clerk development keys on the
served demo at `dev.conferenceos.io`, recorded as Vercel project
`conference-os-vercel` from `release`. Do not run this live-key cutover against
that served-demo target and do not infer a target from the repository install
key. Resolve and verify the provider project, domain, and environment first.
This runbook applies only to a real/canonical production install; an unknown or
dual-role target is a hard stop before changing keys.

**Status:** The code guard is live. A real/canonical production install
requires live keys without the escape hatch. The evidence table below remains
empty until that cutover is performed on a verified in-scope target.

Related:

- Issue: #120
- Launch cutover / remove override: #1348
- Install doctor (prefix check): `npm run bootstrap -- --prod` (`scripts/bootstrap.ts`)
- Build-time hard-assert: `scripts/build.mjs` → `scripts/clerk-production-keys.mjs`
- Startup hard-assert: `src/lib/clerk-production-keys.ts` (imported from auth + middleware)
- Deployment safety policy: [`docs/DEPLOYMENT.md`](../DEPLOYMENT.md)
- Auth setup overview: [`docs/runbooks/production-setup.md`](./production-setup.md) §2

---

## 0. Why this exists

During issue #86 verification, Production env pulled into a local server
produced Clerk session refresh redirect loops. On 2026-07-18 the browser
console confirmed the canonical Production deployment was serving **Clerk
development keys** (`pk_test_…`). Public routes may still return HTTP 200,
but auth is bound to a development instance with strict usage limits — not a
Production Clerk application.

Repository guards (this runbook’s code) refuse `pk_test_` / `sk_test_` when
`VERCEL_ENV=production` or `NEXT_PUBLIC_APP_ENV=production`. They do **not**
replace secrets for you.

### Scoped served-demo escape hatch (`ALLOW_CLERK_TEST_KEYS=1`)

The served-demo Vercel Production target uses Clerk **development** keys under
the recorded 1.0 exception. The exception prevents the production-key guard
from failing that served-demo build; it is not an exception for a
real/canonical production install.

The guard's behavior remains:

| Env var | Effect |
|---|---|
| `ALLOW_CLERK_TEST_KEYS=1` | Suppresses the hard throw when production has `pk_test_` / `sk_test_` |
| unset (default) | Production + test-key prefixes → **throw** (build and module load) |

Shape matches the database break-glass guard:

- `ALLOW_PRODUCTION_DATABASE_URL` (`scripts/database-env-guard.mjs`)

The historical `ALLOW_MISSING_SECRETS_ENCRYPTION_KEY` setting is not a live
escape hatch: the encryption-key guard ignores it, and production still requires
`SECRETS_ENCRYPTION_KEY`.

**Warning, not silence:** when the override is active **and** test-key
prefixes are detected in a production auth environment, every Production
build (`scripts/build.mjs`) and every module load of the assert emits a loud,
multi-line `console.warn` stating that production is running Clerk development
keys, that auth is not production-grade, and that issue **#1348** tracks
removing the override. Live keys under the override produce **no** warning
(nothing to warn about). Non-production environments never emit this warning.

For a verified real/canonical production install, issue #1348 tracks installing
matched `pk_live_` / `sk_live_` keys, removing `ALLOW_CLERK_TEST_KEYS` from
Production (and from any Preview set), redeploying, and confirming the guard
passes without the hatch. That instruction does not apply to the recorded 1.0
served-demo exception. Never remove keys or add/remove the hatch on an
unverified target.

Agents must **not** set or clear this env var on Vercel. Owner-only.

---

## 1. What “matched Production Clerk keys” means

| Variable | Required Production prefix | Must match |
|---|---|---|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `pk_live_` | Same Clerk **Production** instance as the secret |
| `CLERK_SECRET_KEY` | `sk_live_` | Same Clerk **Production** instance as the publishable key |

Rules:

1. Both keys come from **one** Clerk application, **Production** instance
   (not Development).
2. Replace them **atomically** in Vercel Production scope (both vars in one
   save / one deploy). A mixed `pk_live_` + `sk_test_` pair will still fail
   the guard or produce auth loops.
3. Never paste full key values into GitHub issues, PR bodies, agent chats, or
   git. At most record a short prefix fingerprint (`pk_live_…` / first 8
   visible chars after the prefix) in the evidence table.
4. Preview and Development keep **development** keys (`pk_test_` / `sk_test_`)
from a separate Clerk development instance; see [Preview authentication](../DEPLOYMENT.md#preview-authentication).

---

## 2. Preconditions

- [ ] Clerk dashboard access for the ConferenceOS application
- [ ] Vercel team Owner (or env-var write access) on the independently verified
  real/canonical production project. If you cannot resolve the project and
  prove it is not the served-demo target, stop; do not infer it from an
  install-map key.
  The team slug is not stored in this file. If you cannot read it from the
  Vercel project, stop. Do not guess a team.
- [ ] Production origin known: the public origin that project serves, plus any
  custom domains. Do not copy a host from this file. An unknown origin means
  stop before adding Clerk allowed origins.
- [ ] Maintenance window optional but recommended for first cutover (signed-in
  sessions on the old development instance will not carry over)

---

## 3. Procedure (owner-only)

### 3.1 Create or open the Clerk Production instance

1. Open [Clerk Dashboard](https://dashboard.clerk.com) → the ConferenceOS app.
2. Switch to the **Production** instance (not Development).
3. Enable the same OAuth providers you rely on in Development (Google,
   Microsoft, GitHub, LinkedIn as applicable — see production-setup §2).
4. Under **Domains / Allowed origins**, add the install's public origins
   (and satellite domains if using #3 custom event domains). An origin you
   have not read from the project is not an allowed origin.
5. Copy **only** into your password manager / Vercel UI (not chat):
   - Publishable key → must start with `pk_live_`
   - Secret key → must start with `sk_live_`

### 3.2 Set Vercel Production env (atomic)

1. Vercel → the team that owns the independently verified real/canonical production project → Settings → Environment
   Variables.
2. For **Production** scope only (leave Preview/Development on test keys):
   - Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` = `pk_live_…`
   - Set `CLERK_SECRET_KEY` = `sk_live_…`
3. Confirm both are scoped to **Production** and not accidentally shared with
   Preview.
4. Do **not** commit `.env` files.

### 3.3 Grant yourself admin in Production Clerk

Clerk Dashboard → Production instance → Users → your user → public metadata:

```json
{"role": "admin"}
```

(First-run admin claim flows still apply for other operators; this is the
fastest owner bootstrap.)

### 3.4 Redeploy Production

Trigger a Production redeploy of the current `main` SHA (Vercel Deployments →
Redeploy, or empty commit only if you intentionally want a new SHA).

Expected:

- `scripts/build.mjs` runs with `VERCEL_ENV=production`
- Clerk test-key assert **passes** (live prefixes)
- Deploy becomes Ready

If the build fails with `Production refuses Clerk development keys (issue #120)`:

- A verified real/canonical Production env still has `pk_test_` / `sk_test_`:
  install matched live keys. Do not set `ALLOW_CLERK_TEST_KEYS=1`; that hatch
  is reserved for the separately provider-verified served-demo exception in §0.
- Do **not** bypass by unsetting keys to “green the build”; missing keys fail
  closed to `/setup-required` and leave Production without auth

### 3.5 Verify (post-deploy)

Record pass/fail only — no key material:

| Check | How | Expected |
|---|---|---|
| Public event route | Browser → Production `/events/…` | HTTP 200, no Clerk redirect loop |
| `/sign-in` | Open sign-in | Clerk Production widget; browser network shows live Frontend API host |
| `/sign-up` | Open sign-up | Same instance as sign-in |
| Protected organizer | Signed-in admin → `/organizer` | Renders (not infinite redirect) |
| Fail-closed | Temporarily (Preview only) remove keys and hit a protected route | Redirect/setup-required behavior still documented; do not experiment on Production |
| Doctor | Local: `VERCEL_ENV=production` is **not** required; use `npm run bootstrap -- --prod` against a **sanitized** env file with live *prefixes* only if testing doctor — never pull Production secrets into agent logs | Doctor accepts `pk_live_` / `sk_live_` |

Browser console must **not** report development keys on the Production host.

---

## 4. What the code guard does (and does not)

| Layer | Location | When it fires |
|---|---|---|
| Doctor | `scripts/bootstrap.ts` (`--prod` / `VERCEL_ENV=production` / `NEXT_PUBLIC_APP_ENV=production`) | CLI readiness check; rejects non-`pk_live_` / non-`sk_live_` |
| Build | `scripts/build.mjs` + `scripts/clerk-production-keys.mjs` | Vercel Production build only (`VERCEL_ENV=production`) |
| Startup | `src/lib/clerk-production-keys.ts` via `auth.ts` + `middleware.ts` | Module load when production auth env is detected |

Override (`ALLOW_CLERK_TEST_KEYS=1`):

- Suppresses the **throw** on build and startup when test-key prefixes are present
- Still emits a loud multi-line **warning** on those same paths (prefix-only;
  never key material)
- Does **not** warn when live keys are configured (nothing to warn about)
- Does **not** affect non-production (no warning spam in local/dev/preview)

Does **not** fire for:

- Local `npm run build` / `next build` (NODE_ENV=production alone)
- Vercel Preview (`VERCEL_ENV=preview`)
- Vercel Development
- Staging (`NEXT_PUBLIC_APP_ENV=staging`) with test keys

Does **not**:

- Rotate or invent keys
- Print key values (prefix names only in messages)
- Change Vercel env from CI

---

## 5. Rollback

If Production auth breaks after cutover:

1. Confirm both Production env vars still point at the **same** Clerk
   Production instance (prefix `pk_live_` / `sk_live_`).
2. Confirm Allowed origins include the live hostname.
3. Re-deploy the last known-good SHA only after keys are corrected — rolling
   back code while leaving test keys will fail the build assert on current
   `main`. Do not add `ALLOW_CLERK_TEST_KEYS=1` to a real/canonical production
   install; it is scoped to the separately verified served-demo target.
4. Restoring `pk_test_` to Production without the override is **not** a
   supported rollback on builds that include the #120 guard.

---

## 6. Evidence table (fill after execution)

| Step | Date (UTC) | Operator | Result (redacted) |
|---|---|---|---|
| Clerk Production instance ready + domains | | | e.g. `pk_live_` present; origins listed |
| Vercel Production env updated (both keys) | | | both vars Production-scoped; no values |
| Production redeploy SHA | | | SHA + Ready |
| `/sign-in` + `/sign-up` verified | | | pass/fail |
| Organizer protected route verified | | | pass/fail |
| Public event route verified | | | pass/fail |
| Browser no longer reports development keys | | | pass/fail |

When the table is complete, close #120 with a short comment linking this
runbook and the delivering PR for the code guard. Clearing the Clerk cutover
item on the launch checklist (#1348) requires removing `ALLOW_CLERK_TEST_KEYS`
from Vercel and confirming a clean Production deploy on live keys only.
