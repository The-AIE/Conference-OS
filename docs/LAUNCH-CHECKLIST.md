# Launch checklist — All Things AI

**Hard date: 2026-09-15.** Standing as of **2026-08-28**.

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

Decisions of record: Mark, 2026-08-17 and 2026-08-28. Related epic: **#1348**.

## September scope and current live evidence

September 15 is the ATA content/operations launch, not the ticket-sales cutover.
Per Mark's 2026-08-28 decision, Stripe is not required in either TEST or LIVE
mode for this date. Registration-payment-refund rehearsal, Stripe keys, webhook
configuration, Tax, and real-money exercises are October ticket-sales gates.
Green payment code and historical smoke tests do not change that separation.

Read-only verification on 2026-08-28 found:

- `events.allthingsai.org` returns HTTP 200.
- Vercel reports the latest `conference-os-ata` production deployment READY
  from `ata/release` at `4a7963a585e38cb43086b9f8f60bd13e22da9270`.
- `dev.conferenceos.io` returns HTTP 200, and Vercel reports
  `conference-os-vercel` READY from exact `main`
  `ede2036eec5e000e1d6b875a65124aab51bb0a33`.

These checks prove only deployment availability and provenance. They do not
prove provider configuration, database currency, content approval, legal
approval, or completion of the final owner cutover.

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

## Cleared infrastructure rehearsal

### 1. Rehearse the production-migration path for ATA — *cleared*

The path is no longer untested. Workflow-dispatch run
[`33116351363`](https://github.com/The-AIE/conference-os/actions/runs/33116351363)
completed successfully on 2026-08-27 against the ATA install's guarded shadow
target. #1375 is closed on that evidence. The earlier failed rehearsal remains
useful negative-path evidence; neither run authorizes a later live production
apply.

- Rehearsal evidence: run `33116351363`, default-branch head
  `c62a05f60d6e73b73580497bb0fee0b8b59a0463`.
- A live apply still requires a separate owner dispatch with the exact install,
  release SHA, target, and migration log verified afterward.
- Approval for `conference-os-ata` must not be reused for
  `conference-os-vercel` or any other install.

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

### 3. Confirm the demo project's database host on its next release — *owner only; not a September ATA gate*

The expected binding is declared, but the live demo `DATABASE_URL` remains an
owner-visible provider fact. Reverify it before the next demo production
release. It does not block the ATA content launch.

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

### 5. Decide what legal documents the September content launch requires — *owner decides, agents draft from sources*

Only a Privacy Policy exists at allthingsai.org. #1112 was closed as an
operations/content task rather than a new generic template system; the existing
`OrganizationLegalDocument` store is the implementation path. Purchase
clickwrap documents must be complete before October ticket sales, but that does
not make Stripe or Terms of Sale a September 15 engineering gate. Mark still
decides what public legal content the content/operations launch itself needs.

- Runbook: [`runbooks/legal-documents.md`](./runbooks/legal-documents.md)
- Agents may draft from owner-supplied sources. **Agents must not invent legal
  text.**

### 6. Pick the transactional sending address — *owner only*

The sending domain is already warm from the newsletter, so this is an address or
subdomain choice, not a deliverability project. No weeks-long lead time.

- Runbook: [`runbooks/domain-and-email.md`](./runbooks/domain-and-email.md)

---

## At T-2 — 2026-09-05 to 09-12

### 7. Select and verify the ATA freeze candidate — *owner only (the gate)*

`conference-os-ata` already serves production from `ata/release`; the 2026-08-28
read-only snapshot is READY at `4a7963a585e38cb43086b9f8f60bd13e22da9270`.
Before the freeze, the owner selects the blessed `ata/release` SHA. Agents may
then verify the exact deployment, public HTTP behavior, approved launch content,
authentication/admin access, and support intake. No payment or refund exercise
is part of this September gate.

- Runbook: [`RELEASING.md`](./RELEASING.md),
  [`runbooks/release-manager-protocol.md`](./runbooks/release-manager-protocol.md)

**2026-09-12 to 09-15 is buffer. Nothing lands but hotfixes.**

---

## October — ticket-sales cutover

Deferred deliberately (owner, reaffirmed 2026-08-28): **tickets do not go on
sale on 2026-09-15**, so no Stripe mode is launch-blocking.

### 8. Stripe TEST and LIVE readiness, tax, and the real-card round trip — *owner only*

First prove the intended ticket ladder in TEST mode. Then configure live keys,
the live webhook plus signing secret, Stripe Tax with the North Carolina
registration (checkout runs `automatic_tax: { enabled: true }`), and one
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
schema guard approves. Row 1 proves the guarded rehearsal path; a live apply
still needs its own owner dispatch and post-apply read-back.

## Open decisions

| Question | Recommendation |
|---|---|
| ATA deploy health: required check or monitored signal? (**#1357**) | Monitored. ATA skips non-production builds by design via its Ignored Build Step, so as a required check it mostly emits noise; the daily sensor loop already fixes the silent-failure mode. |
| Configure Inngest on the ATA install for support workflows/alerts (**#879**)? | Optional for launch. Cases are created either way; only alerts are lost, and the emit failure is non-fatal by design. |
| Resolve the ~9 inbound test cases sitting in the general queue | Housekeeping, any time. |
