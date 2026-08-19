# Launch checklist — All Things AI

**Hard date: 2026-09-15.** Standing as of **2026-08-17**.

This file is the checklist for **owner-gated launch work**: the things that only
get done by a person in a dashboard — keys, DNS, env vars, workflow dispatches,
and decisions. It is deliberately a file in the repo rather than a GitHub issue.

## Why this is a file and not an issue

Owner configuration tasks cannot be merged, they are blocked on the owner rather
than on review capacity, and as issues they inflate the milestone so that "five
open" reads like five build tasks when it is really two. Code work stays where it
belongs — issues and PRs on the **ATA Launch** milestone. Configuration status
lives here.

**Runbooks are not duplicated here.** Procedures stay in
[`runbooks/`](./runbooks/) and version with the code that references them; this
file links to them and tracks only *whether the step is done*.

Decision of record: Mark, 2026-08-17. Related epic: **#1348**.

## How to read a row

| Marker | Meaning |
|---|---|
| **Owner only** | An agent must not do this — credentials, money, or a production gate |
| **Owner then agents** | Owner unblocks it, agents finish and verify |
| **Agents** | No owner action needed; listed because launch depends on it |

Per [`README.md`](./README.md)'s precedence rules, executable code beats this
file. Every claim below cites what proves it; if a citation and this prose
disagree, believe the citation and fix this file.

---

## This week — 2026-08-18 to 08-22

### 1. Rehearse the never-run production migration — *owner then agents*

`production-migrate.yml` is `workflow_dispatch`-only and **has zero runs, ever**.
The first real run of this path should not happen on launch weekend.

- Owner: click **Run workflow** from the default branch. Choose `install`
  (`conference-os-vercel` or `conference-os-ata`). For rehearsal, set
  `rehearsal_target` to a Neon branch cloned from that install's production
  branch — the trusted script refuses a target that resolves to the
  production branch id. An empty `rehearsal_target` is the live production
  apply. Manual dispatch *is* the gate until per-install environment
  required-reviewers are configured by the owner (GitHub billing API still
  rejects the protection rule; see the workflow header).
- Agents: prepare the promotion PR and the dispatch checklist.
- Tracking: **#1375**. PR **#1380** is superseded (closed, DO NOT MERGE): it
  ran the pinned branch's apply script. The redesign takes only
  `*/migration.sql` from the pin and resolves the target from the trusted
  default-branch map.

> **ATA is now a selectable install**, not a hardcoded canonical lookup.
> `conference-os-ata` is pinned to `ata/release` against Neon
> `flat-wind-42132327` and has its own backlog of **20 migrations**. Dispatch
> it as its own `install` (and its own `production-migrate-conference-os-ata`
> environment). An approval to migrate ATA must not be reusable as an
> approval to migrate canonical production — the owner still has to attach
> required-reviewers to each environment in repo settings.

### 2. Declare the database binding on three Vercel projects — *owner only*

Set `EXPECTED_DATABASE_HOST` on each project's **Production** environment. Done 2026-08-17.
It was unset on all three when PR **#1381** was reviewed; the guard fails closed
and `assertBuildHardeningPass` throws on fail-severity findings, so merging
before the declarations existed would have aborted every production build. The
declarations are now in place, which unblocks that PR.

| Project | Value | Basis |
|---|---|---|
| `conference-os-vercel` | `ep-little-sound-avxpucoh` | Neon `late-bird-18331789`; owner's #1361 repoint to nonprod |
| `conference-os-ata` | `ep-misty-poetry-awxezivj` | Neon `flat-wind-42132327` per `config/install-database-map.json` |
| `conference-os-demo` | `ep-divine-mud-aub01pjx` | Neon `spring-meadow-12232651` per the same map |

**All three were set on 2026-08-17** and resolved from Neon directly, not
inferred. This corrects the first revision, which had ATA as
`ep-noisy-wildflower-amb4t05z` and floated `ep-misty-poetry-awxezivj` as a demo
candidate — **both wrong**. `ep-noisy-wildflower-amb4t05z` is the *canonical*
`conference-os-vercel` production endpoint (Neon `quiet-dust-32833531`), which
[`DEPLOYMENT.md`](./DEPLOYMENT.md) line 21 states explicitly; it was never ATA's.

The demo value is the map's **declared** target. If demo's actual
`DATABASE_URL` points at the staging project (`ep-autumn-pine-aw2vw5gd`)
instead, the check will fail on its next production build — which is the drift
this guard exists to surface, not a misconfiguration of the guard.

### 3. Confirm the demo project's database host — *owner only*

One answer; unblocks row 2 and therefore PR #1381.

---

## Before the freeze — by 2026-09-05

### 4. Clerk production keys — *done for ATA; owner only for the canonical install*

**Done for the launch surface, verified 2026-08-17.** This corrects the first
revision, which called it the longest-lead item. `conference-os-ata` — the
project serving events.allthingsai.org — already runs Clerk **production** keys:
its publishable key decodes to `clerk.allthingsai.org`, its build log reports
`✓ [clerk-production-keys] Clerk keys are not development prefixes in this
production context`, and all five Clerk CNAMEs resolve on allthingsai.org
(`clerk`, `accounts`, `clkmail`, `clk._domainkey`, `clk2._domainkey`).

**What remains is `conference-os-vercel`, which is not the launch surface.** That
project still runs `pk_test_`/`sk_test_` under `ALLOW_CLERK_TEST_KEYS=1` and
prints the override warning on every build. It should be cut over before it is
used for anything real, but it does not gate 2026-09-15.

> **Read "production" carefully in this repo.** Most docs, including the Clerk
> runbook, use it to mean `conference-os-vercel`. For the ATA launch the
> production surface is `conference-os-ata`. Both of this file's first-revision
> errors came from conflating them.

- Runbook: [`runbooks/issue-120-clerk-production-keys.md`](./runbooks/issue-120-clerk-production-keys.md)
- The runbook forbids agents from creating, rotating, copying, or pasting these
  keys, and from changing Production env vars. Owner performs; agents verify from
  deploy logs and the startup asserts.
- Done when: `pk_live_`/`sk_live_` installed, `ALLOW_CLERK_TEST_KEYS` removed,
  and a clean production deploy on live keys only.

### 5. Decide what legal documents launch requires — *owner decides, agents draft*

Only a Privacy Policy exists at allthingsai.org. The clickwrap acceptance flow
ships and binds acceptance to a document snapshot, so it needs real content
before anything is sold. Recommendation: Terms of Sale including the refund
policy — it is also the chargeback defense.

- Runbook: [`runbooks/legal-documents.md`](./runbooks/legal-documents.md)
- Agents may draft from owner-supplied sources. **Agents must not invent legal
  text.**

### 6. Pick the transactional sending address — *owner only*

The sending domain is already warm from the newsletter, so this is an address or
subdomain choice, not a deliverability project. No weeks-long lead time.

- Runbook: [`runbooks/domain-and-email.md`](./runbooks/domain-and-email.md)

---

## At T-2 — 2026-09-05 to 09-12

### 7. Promote to production and rehearse end to end — *owner only (the gate)*

Promote via the `release` branch, then run a full registration and payment
rehearsal on production infrastructure in **Stripe TEST mode**. If row 1 has been
done in August, this is no longer a first-time operation.

- Runbook: [`RELEASING.md`](./RELEASING.md),
  [`runbooks/release-manager-protocol.md`](./runbooks/release-manager-protocol.md)

**2026-09-12 to 09-15 is buffer. Nothing lands but hotfixes.**

---

## October — ticket-sales cutover

Deferred deliberately (owner, 2026-08-17): **tickets do not go on sale on
2026-09-15**, so Stripe live mode is not launch-blocking.

### 8. Stripe live mode, tax, and the real-card round trip — *owner only*

Live keys, the live webhook plus signing secret, Stripe Tax with the North
Carolina registration (checkout runs `automatic_tax: { enabled: true }`), and one
real-card charge-and-refund. External refund and dispute handling merged in
**#1293**, which is what makes selling under this safe.

Webhook endpoint `POST /api/webhooks/stripe` must subscribe to exactly the nine
events in `src/lib/registration-payment-state.ts`
(`CHECKOUT_STRIPE_EVENT_TYPES` + `PAYMENT_LIFECYCLE_EVENT_TYPES`) — read them
from the code rather than copying a list that can rot.

### 9. Verify checkout end to end against the real ticket ladder — *agents, once row 8 lands*

**The ladder is already configured** — eleven ticket types across GA, executive,
workshop and scholarship groups (**#1366**, 2026-08-16). Correction to this
file's first revision, which wrongly listed the ladder as still to be entered.

What is missing is the ability to *exercise* it: checkout builds prices from
`TicketType` records via `price_data` rather than from Stripe products, so the
ladder is mode-agnostic — but with no Stripe configuration on the ATA project,
the single flow that must work on on-sale day has never been run end to end even
once. Everything downstream assumes it works: six-tier
`tierProgressionRule` unlock-on-sellout, the no-stacking discount rule,
scholarship types, Executive Pass versus Executive Afternoon entitlements, and
transfers.

Acceptance lives on **#1366**; that issue is **P0 for the October on-sale, not
for 2026-09-15**.

---

## Cleared

| Item | Verified |
|---|---|
| Support inbound live — `support@allthingsai.org` → Google routing → Resend → `/api/inbound-email` → `SupportCase` | 2026-08-17, end to end incl. the forwarded-mail routing branch (**#1216**) |
| ATA + demo deploy surfaces restored — dead Git links after the org move | 2026-08-16 (**#1357**) |
| Production deploys off `main` restored | 2026-08-16 (**#1361**) |
| All launch-critical build issues closed — refunds/disputes, partner onboarding, authz matrix, contact spine, sponsor contacts, logo upload, brand | 2026-08-16, ~12 days ahead of the epic's own T-4 target |

**A green production deploy is not proof the production database is current.**
A database that is merely *behind* emits only additive statements, which the
schema guard approves. Row 1 is what actually closes that gap.

## Open decisions

| Question | Recommendation |
|---|---|
| ATA deploy health: required check or monitored signal? (**#1357**) | Monitored. ATA skips non-production builds by design via its Ignored Build Step, so as a required check it mostly emits noise; the daily sensor loop already fixes the silent-failure mode. |
| Configure Inngest on the ATA install for support workflows/alerts (**#879**)? | Optional for launch. Cases are created either way; only alerts are lost, and the emit failure is non-fatal by design. |
| Resolve the ~9 inbound test cases sitting in the general queue | Housekeeping, any time. |
