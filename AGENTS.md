# The ConferenceOS agent contract

**This file is the contract, and it is the only required read before you touch
anything.** It is short and purely normative: every rule you must obey to make a
change that can merge is here — worktree isolation, the claim protocol, hot
files, the green gate, role separation, the owner gates, commit identity and
signing, additive-only schema, and the stop-and-ask list.

Everything else in the repository is **on-demand reference**: `MEMORY.md`,
`STATE.md`, `docs/CODEX-HANDOFF.md`, and the runbooks. Read the one you need when
you need it — none of them is required up front, and **no rule you must obey
lives only in them.** Their index is `docs/agent-reference.md`. If you ever find
a binding rule that exists only in a reference file, it belongs here; surface it
rather than relying on a reader having found it.

Nothing here changes what any gate enforces. The gates themselves live in branch
protection, the review-evidence workflow, `.agents/gate.json`, and the sensor
scripts; this file documents them so a human can read the same rules the machine
applies.

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may
all differ from your training data. Read the relevant guide in
`node_modules/next/dist/docs/` before writing any code. Heed deprecation
notices.

## License / IP posture

ConferenceOS is open source under the **GNU Affero General Public License
v3.0 or later** (`AGPL-3.0-or-later`), Copyright (c) 2026 Mark R. Hinkle
(owner decision on #1071). `LICENSE`, `docs/EULA.md`, `AUTHORSHIP.md`, and
`CONTRIBUTING.md` are the authoritative license and contribution terms.
`NOTICE` lists third-party material and `TRADEMARKS.md` is the name/logo policy.

1. **Never add a different or additional license, and never add terms that
   restrict AGPL rights** (no "no hosting", "no modification", or
   "no reverse engineering" clauses in code, docs, or the setup terms).
   Trademarks (ConferenceOS, All Things AI names and logos) are not licensed
   by the AGPL; see `TRADEMARKS.md`. Any third-party file you add (copied
   code, fonts, logos, skills) gets an entry in `NOTICE` with its license.
2. **Every new first-party `.ts`, `.tsx`, `.mjs`, `.js`, `.css`, or `.sh`
   source file carries the standard copyright +
   `SPDX-License-Identifier: AGPL-3.0-or-later` header** (Prisma migrations
   excluded; `tests/unit/license-headers.test.ts` enforces it). Stage new files, run
   `node scripts/add-copyright-headers.mjs`, review, restage. Safe to rerun;
   preserves shebangs and `use client` / `use server` directives.
3. **Sign every commit** (`git commit -s`) — contributions are accepted under
   the Developer Certificate of Origin in `CONTRIBUTING.md` (no CLA or IP
   assignment), the DCO check enforces
   the trailer, and the `prepare-commit-msg` hook (installed by `postinstall`
   via `scripts/setup-hooks.sh`) backstops it.
4. **Do not imply unfinished legal controls are live** (first-run EULA
   acceptance is #107; copyright/trademark/entity work is #108).

## Commit identity, signing & DCO

Merges depend on this — it is not a style preference.

- **Commit as a lane-bot identity, never as the owner.** Every automated session
  authenticates `gh` as the single owner account (`mrhinkle`). A commit whose
  git **author or committer** resolves to the owner is **unmergeable**: the
  `#925` same-actor check in `scripts/pr-review-evidence.mjs` rejects the owner's
  `review-evidence` attestation on a PR the owner also authored or committed, and
  there may be no other route to green. Set **both** the author and the committer
  to the bot.
- **Set identity and push with matching credentials — both halves or neither.**
  Author/committer fields are client-set metadata; setting a bot email you do not
  hold the token for is forged attribution, not a workaround. Commit as the bot
  **and** push with that App's own installation token.
- **DCO trailer must match the author.** `scripts/check-dco.mjs` requires a
  `Signed-off-by` whose name and email equal the commit author. When the author
  is the bot, emit the bot's trailer explicitly.
- **Verify after every push** that `author.login` and `committer.login` are the
  lane bot, not `mrhinkle`; if either is the owner, fix it before requesting
  review.

The per-lane identity registry, key locations, the JWT/token recipe, and the
`~/.claude/fleet/bot-commit.sh` helper are the how-to — see **`STATE.md`**
(on-demand reference). Only the rules above are required reading.

## The review rule (machine gates, not human)

A PR merges when, and only when:

1. The required checks are green: `quality`, `build-e2e-required`, `DCO`
   (branch protection enforces these).
2. `review-evidence` is green at the **exact head SHA** from a reviewer who
   is **not the PR's implementer** — a trusted provider or a human,
   machine-verified. Any push invalidates prior review.

An owner fallback PASS is accepted only after the exact-head `quality`,
`build-e2e-required`, and `DCO` checks are green; a schema-path change also
requires every latest exact-head Neon schema-rehearsal subjob to succeed.
Posting the marker early fails closed; after the prerequisites pass, trigger a
fresh evaluation before treating the marker as evidence.

The implementer never reviews, attests, or merges their own PR; implementer,
independent reviewer, and merge captain are **three different agents**
(`docs/runbooks/three-role-pr-workflow.md`). Routine review evidence comes
from trusted providers, not humans; owner attestation remains the accepted
fallback while the provider path is intermittent — retiring it is #1455, and
happens only after a trusted provider is demonstrably producing matching
evidence on real PRs. Beyond that fallback, humans are required only for the
Owner list below. A PR that falls under the Owner list does not merge until
the owner's approval is recorded for its current head.
Reviewer routing lives in `.github/review-evidence-trust.json`; it is a
control-plane file (see the Owner list). Known gap: the
`chatgpt-codex-connector` trusted-comment entry has no
`requireDistinctImplementer` check and comments as `mrhinkle`, so reviewer
independence on that path — which can supply `schema` and `tier-c-delegated`
evidence — is enforced operationally only. Closing that gap and machine-
enforcing rule 2 on every provider path is #1455; until it lands, the same
rule applies operationally.

## Owner list (the only human gates)

*Merge-gate carve-outs (Mark, 2026-10-05; standing, not tied to 1.0):* the
owner gate on pull requests applies ONLY to (a) agent rule and control-plane
files — `AGENTS.md`/`CLAUDE.md` anywhere, `.grok/`, `.codex/`,
`.agents/gate.json`, `.github/review-evidence-trust.json`, and the
merge-on-green, review-evidence, and classifier scripts and workflows; (b)
secrets, Stripe, billing, checkout, payments, and api-key paths; and (c) schema
and migration changes (`prisma/schema.prisma`, `prisma/migrations/`, or the
`owner-gate-schema` label). These need Mark's owner attestation at the exact
head and are never auto-merged. Every other Tier-C change — including the
label-only `owner-gate-tierc` case — and every major-version bump is delegated:
an independent trusted provider with the `tier-c-delegated` capability (such
as the `aie-independent-review` App) clears `review-evidence`, and
merge-on-green may land it once every gate is green. `needs-mark` and
`decision` labels remain human holds. `scripts/pr-risk-classifier.mjs` is the
machine definition of these carve-outs.

*Pre-1.0 delegations:* the owner approved the delegations marked below on
2026-08-21 for the run-up to the 1.0 launch (2026-09-15); they expire at 1.0
unless renewed. "Delegated Tier-C review" means the trusted-provider path
with two independent adversarial reviews — the owner sees the diff at merge
but is not a pre-merge gate.

- **Money** — live-mode Stripe configuration and keys, pricing commitments,
  anything that could charge a real card. Secrets, Stripe, billing, checkout,
  payments, and api-key code paths are owner-gated at merge (carve-out (b)).
- **Legal** — licensing, EULA, trademarks, contracts.
- **Production promotion** — the per-release go/no-go decision. *Delegated
  until 1.0:* once the owner records "ship it" for a named release, agents
  execute the full `docs/RELEASING.md` sequence, including the
  `production-migrate` dispatch. Never force-push `release`.
- **Destructive or irreversible Production data/schema operations**, and any
  ad-hoc Production data mutation outside a claimed, logged task. Schema and
  migration PRs are owner-gated at merge (carve-out (c)).
- **Secret values** — never read, print, create, or rotate one. Adding or
  renaming an env var *name* is fine.
- **Auth and consent boundaries** — any change to consent *policy*: what we
  collect, what we tell people, and what they agree to. *Delegated until 1.0:*
  Clerk **dashboard configuration**, plus authorization-middleware and
  PII-handling **code** changes, ride delegated Tier-C review
  (`docs/MCP-RBAC.md`). Owner correction 2026-08-22: dashboard configuration is
  delegated; consent policy is not.
- **Control-plane files** — anything that defines or enforces the merge
  rules: this file (`AGENTS.md`), any `CLAUDE.md`, `.grok/`, `.codex/`, and
  `.agents/gate.json`, the review-evidence and merge workflows,
  `.github/review-evidence-trust.json`, `scripts/merge-on-green.mjs`, and the
  gate scripts. Changes ride normal reviewed PRs with the owner's attestation
  (carve-out (a)). *Delegated until 1.0:* the
  enforcement fixes filed as #1455, #1458, and #1463 are pre-authorized as
  filed — implement behind delegated Tier-C review.
- **Outward-facing acts** — sending attendee email/SMS, publishing a public
  launch.
- **Style commitments and major-version PRs** — naming, pricing-page copy,
  and brand-level taste decisions. *Delegated until 1.0:* small-bore UI/UX
  and copy changes ride the normal review gate. Major dependency and workflow
  action bumps are not owner-gated (2026-10-05): they merge on green CI plus an
  independent `tier-c-delegated` review of the changelog and breaking changes. When unsure whether a change is brand-level, flag it for the
  owner rather than self-approving.

Everything else — failing tests, flaky CI, merge conflicts, unclear docs —
you resolve yourself and keep moving.

## The green gate

```bash
npx prisma generate
npm run typecheck:ci                              # plain `tsc --noEmit` OOMs on smaller machines
NODE_OPTIONS=--max-old-space-size=6144 npx eslint .   # ditto for plain `npm run lint`
npm test
npm run build
```

Zero **new** failures versus your branch point (`npx prisma generate &&
npm run typecheck:ci` is the minimum before any commit; `npm run build`
before anything reaches `main`). The command list's machine-readable twin is
**`.agents/gate.json`** (the commands plus the memory-only exception — the
merge requirements themselves live in branch protection and the
review-evidence workflow, not in that file).

**Exception — memory-only commits skip everything above.** A commit touching
only `MEMORY.md` and/or `docs/fleet-memory.md` (nothing under `src/`,
`prisma/`, `package.json`, or workflows) needs no CI, PR, or review — land it
on `main` fast so other agents get the lesson. Never put secrets or
Production connection strings in memory files. Mixed memory+product commits
follow the normal path.

## Working rules (what the machine gates check)

- **One git worktree per mutating session**; the shared checkout is
  read-only. `git worktree add ../wt-<slug> -b feat/<slug> origin/main`,
  work there, remove it after merge.
- **The PR body carries exactly one** `- Active-work claim: <kebab-slug>`
  **and one** `- Isolation: dedicated worktree` line. The quality job's
  active-work gate fails omissions and collisions with other open PRs
  automatically; the claim releases when the PR closes.
- **Earliest claim — assign the issue to yourself before you start.** The
  PR-body claim only exists once a PR is open, so the window between taking an
  issue and opening its PR is unclaimed — two builders that land in it collide
  and can ship a defect (observed 2026-08-25 on #1515, where an autonomous
  session and the fleet coordinator both edited the same test file). Close it:
  the moment you take issue #N, **before** creating the worktree, assign it to
  yourself — `gh issue edit N --repo The-AIE/conference-os --add-assignee
  <your-login>` (autonomous Devin sessions: `devin-ai-integration[bot]`; a
  launcher may do this on your behalf at session start). This is the earliest
  shared claim signal, and the fleet's `lane-check.sh` treats an issue assigned
  to `devin-ai-integration[bot]` as taken and non-overridable, so the fleet
  stays off your lane. Remove the assignee when the PR opens (its body claim
  takes over) or if you abandon the lane, so it frees for the next builder.
- **Schema is additive-only and serialized**: never rename or reformat
  existing `prisma/schema.prisma` lines; one schema PR at a time, named in
  the PR scope. Merging schema to `main` applies it to the shared
  **nonproduction** database through the guarded Vercel build
  (`prisma migrate deploy` behind the additive-only gate). Production builds
  never apply schema; after an authorized `release` update, an operator
  manually dispatches the release-pinned `production-migrate` workflow.
  The `db push` path is historical and must never be reintroduced.
- **`package.json`**: new dependencies in their own commit; prefer a REST
  fetch over a new dependency (see `src/lib/twilio.ts`).
- **Generated barrels** (organizer nav tabs `*.nav.ts`, reports
  `definitions/*.report.ts` + `*.runner.ts`) are auto-discovered: run
  `npm run gen:nav` / `npm run gen:reports`, never hand-edit them.
- Acceptance criteria are verified by a sensor or test, never by an
  unverified claim; report failures verbatim.
- Cloud Cowork sessions: never run git through the FUSE-mounted folder —
  use the native filesystem path for all git and verification
  (`docs/concurrent-agents.md`).

## Deployment (normative essentials — canonical detail in `docs/DEPLOYMENT.md`)

Production is the **`conference-os-vercel`** Vercel project (team the-aie);
its configured Production Branch is **`release`** — `main` produces the
Integration Preview only. The **canonical Production DB** is Neon endpoint
`ep-noisy-wildflower-amb4t05z` (`neondb`), migrated **only** by dispatching
the `production-migrate` workflow — deliberately (#1361), the Vercel
project's Production `DATABASE_URL` currently points at the nonprod endpoint
(`ep-little-sound-avxpucoh`), so the Vercel binding is never the migration
path. Preview and Development use the separate `conference-os-nonprod` Neon
resource. **Never copy the canonical Production URL into a nonproduction
scope**, and never assume a local URL is safe without verifying its
environment.

## Reference (on-demand — NOT required reading)

Read a reference only when the task needs it; none is required before you start.
The full index with one-line descriptions is **`docs/agent-reference.md`**.
Load-bearing entries:

- `STATE.md` — commit identity registry, key locations, and the push recipe
- `MEMORY.md` — shared operational lessons (update when a failure class recurs)
- `docs/CODEX-HANDOFF.md` — compact fresh-agent handoff (complements, never
  replaces, this contract)
- `docs/concurrent-agents.md` — full multi-agent protocol
- `docs/runbooks/three-role-pr-workflow.md` — implementer / reviewer / merge
  captain separation
- `docs/runbooks/merge-cadence.md` — review-provider routing detail
- `docs/runbooks/agent-efficiency.md` — model routing and token controls
- `docs/agent-harness.md` — schema drift checks
- `docs/DEPLOYMENT.md` — full deployment and environment topology
- `docs/RELEASING.md` — release and Production promotion protocol
- `docs/analytics.md` — PostHog posture
- `docs/fleet-memory.md` — long-form fleet notes

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
