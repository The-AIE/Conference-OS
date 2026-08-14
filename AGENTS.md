<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Proprietary / IP posture

ConferenceOS is proprietary software owned by **Mark R. Hinkle**:
Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved. It is licensed, not
sold; `LICENSE`, `docs/EULA.md`, `AUTHORSHIP.md`, and `CONTRIBUTING.md` are the
authoritative ownership and contribution terms.

1. **Do not describe ConferenceOS as open source and do not add an OSI or other
   public software license.** References to third-party open-source projects or
   communities are fine when factually necessary, but must not imply that
   ConferenceOS itself is open source.
2. **Every new first-party `.ts`, `.tsx`, `.mjs`, or `.js` source file must carry
   the standard copyright header.** Stage new source files, run
   `node scripts/add-copyright-headers.mjs`, review the diff, and restage the
   stamped files before committing. The script is safe to rerun and preserves
   shebangs plus `use client` / `use server` directives.
3. **Contributions are accepted only under the IP-assignment CLA in
   `CONTRIBUTING.md`.** Create commits with `git commit -s` so every commit has
   a `Signed-off-by` trailer attesting that the contributor is authorized to
   submit the work. The DCO workflow checks every pull-request commit.
   After `npm install` / `npm ci`, `postinstall` runs `scripts/setup-hooks.sh`,
   which sets `core.hooksPath` to `.githooks`. The `prepare-commit-msg` hook
   then appends a missing `Signed-off-by` from your git committer identity
   automatically — a safety net so unsigned commits never leave the machine.
   Prefer `git commit -s` still; run `bash scripts/setup-hooks.sh` once if you
   skip install.
4. **Do not imply unfinished legal controls are live.** First-run EULA
   acceptance is tracked in issue #107, and copyright/trademark/entity work is
   tracked in issue #108.

Fresh agents must also read `docs/CODEX-HANDOFF.md` before mutating the repo,
and **`MEMORY.md`** (repo root) for shared operational lessons (claim/PR gates,
attestation, known pitfalls). Longer fleet notes: `docs/fleet-memory.md`.
**Before your first commit, read `STATE.md`** (repo root): agent work committed
under the owner's git identity cannot be owner-attested (the #925 same-actor
check reads both author and committer), so it cannot pass `review-evidence`.
`STATE.md` has the lane bot identity and the commit-and-push recipe.
For model routing, bounded worker context, checkpoint testing, and token/cost
controls, follow `docs/runbooks/agent-efficiency.md`. That runbook changes how
work reaches the gate; it does not weaken the gate.

### Memory updates — no CI loop

**Pure agent-memory commits do not require the green gate or CI.**

If a commit touches **only** shared memory markdown — typically root `MEMORY.md`
and/or `docs/fleet-memory.md` (and nothing under `src/`, `prisma/`, `package.json`,
workflows, or other product code) — then:

- Do **not** run `tsc` / lint / test / build for that commit.
- Do **not** open a product PR or wait for required checks, review-evidence, or
  owner attestation.
- Prefer a fast signed commit that lands on `main` (or a memory-only branch
  merged without the product gate) so other agents get the lesson immediately.
- Still dual-write durable notes; still never put secrets, tokens, or Production
  connection strings in memory files.

Any commit that mixes memory with product code follows the normal PR + CI path.

For PR role separation, follow
`docs/runbooks/three-role-pr-workflow.md`: one implementer owns all writes in
the task worktree, one independent reviewer inspects the exact committed head
read-only, and one merge captain owns the serialized merge decision. Any push
or rebase invalidates prior review. Reviewers and merge captains send code
changes back to the implementer; if either edits the branch, they become an
implementer and a fresh independent exact-head review is required.

**Merge authorization — who must be in the loop.** Purely technical,
non-opinion changes do not require the owner's sign-off. As a **repository
rule**, they may merge once the required checks are green and an _independent_
reviewer has posted exact-head review evidence. Agents review each other's work,
never their own: the implementer of a PR must never be its own reviewer or
attester, and a second, distinct reviewer (another agent through a configured
trusted provider, or a human) must supply the evidence.

Policy is stronger than the current gate — do not assume the gate enforces the
independence rule on every path. The #925 same-actor check applies only to the
`owner-review-attestation:v1` path, where it compares the GitHub-resolved
author/committer accounts of the head commit against the attesting owner and
rejects a self-attestation. Trusted-provider `review-evidence:v1` comments are
authenticated by configured App identity, and per-provider same-actor
enforcement now varies (2026-08-02, #1009): the Codex connector entry still
has **no** distinct-implementer check by design (it comments as `mrhinkle`,
the account most heads/PRs already resolve to, so comparing would reject
genuine reviews instead of measuring independence) — reviewer independence
on that path must still be enforced operationally. The Devin provider entry
sets `requireDistinctImplementer: true` and is checked against
`pull_request.user.login` and head-commit author/committer, since Devin
comments and opens PRs under its own distinct bot identity. (Separately,
that Devin trust-config entry does not currently produce matching evidence
in practice — see `docs/runbooks/merge-cadence.md`'s "Devin Review as
default review-evidence" section.)

The owner (`mrhinkle`) is required only for (a) **style commitments** —
subjective product, UX, copy, naming, or taste decisions where reasonable
engineers disagree — and (b) the existing risk gates that remain genuinely
owner/manual: sensitive Tier-C (secrets, API keys, billing/pricing/payments,
Stripe, and control-plane files), major-version PRs, legal, and Production
release promotion. Schema and delegated Tier-C PRs are authorized by an
independent trusted provider whose configured capabilities match the risk
(`schema` or `tier-c-delegated`); see `docs/runbooks/merge-cadence.md`'s
"Tier C and schema fast path". The default routine implementation/review lane
is Grok advisory review; Devin, Codex, and Claude cover schema and delegated Tier-C, and
Devin covers merge-captain and high-value engineering work. Routing is
adjustable through `.github/review-evidence-trust.json` capabilities and the
runbook policy, as a reviewed configuration change rather than a gate
weakening. When a change is technically sound but you are unsure whether it
also carries a style commitment, flag it for the owner rather than
self-approving.

Owner attestation is a carve-out, not the default satisfier for routine technical
PRs: before attesting, the merge captain checks for a trusted-provider review on
the exact head and waits for or requests that verdict rather than attesting
around it. A stale `CHANGES_REQUESTED` result from a superseded head requires a
re-review at the new head; independence, exact-head, three-role, and owner-gate
requirements remain unchanged.

## Autonomous development contract

This repo is developed by humans and by coding agents, and it is deliberately
**oblivious to whichever harness is driving**. Everything a machine needs to work
here safely is stated in this file; no external doctrine is required. The
autonomous-development contract below is harness-neutral; later operational
notes may name a harness where its filesystem behavior requires a specific
workaround. The rules below are repo facts — your harness supplies its own
process on top, and never in place of, them.

### The green gate (definition of "green" here)

```bash
npx prisma generate
npm run typecheck:ci                              # plain `tsc --noEmit` OOMs on smaller machines
NODE_OPTIONS=--max-old-space-size=6144 npx eslint .   # ditto for plain `npm run lint`
npm test
npm run build
```

Zero **new** failures versus your branch point (`npx prisma generate && npm run
typecheck:ci` is the minimum before any commit — same memory-safe commands as
above; `npm run build` before anything reaches `main`). **Exception:** a pure
memory-only commit, as defined in "Memory updates — no CI loop" above, skips
this gate. Machine-readable twin: **`.agents/gate.json`**.

### Ground rules for machine contributors

Stated in full in the sections below; the short form is: own worktree, never the
shared checkout (§concurrent sessions rule 1) · claim through an open PR body
before you touch anything (rule 2) · hot files are single-claimant (rule 3) ·
gate → rebase → push (rule 4) · never review or approve your own work — the
implementer, the independent reviewer, and the merge captain are three different
agents, ideally different models (`docs/runbooks/three-role-pr-workflow.md`) ·
acceptance criteria are verified by a sensor, never by assertion · report
failures verbatim · clean up the worktree and release the claim after merge.

### Stop and ask a human for

Together with the style and risk owner gates in "Merge authorization" above,
the items below require a human:

- **Style commitments and major-version changes:** subjective product, UX,
  copy, naming, or taste decisions, plus major dependency/version PRs, require
  the owner decision paths already defined above.
- **Production promotion:** advancing `release`, cutting a Production tag, or
  promoting a deployment requires the independent approval and recorded
  owner/Release-Manager authorization in `docs/RELEASING.md` and
  `docs/runbooks/release-manager-protocol.md`. An autonomous agent may prepare
  the evidence and commands but must not execute the Production release without
  that authorization. Never force-push `release`.

- **Production data or schema:** any destructive or irreversible operation, and
  any ad-hoc Production data mutation outside a claimed, logged task. Merging a
  schema change to `main` applies it to the **shared nonproduction** database
  through the guarded Vercel build (`prisma migrate deploy` behind the
  additive-only gate), so serialize it and drift-check first
  (`docs/agent-harness.md`). **Production** builds never apply schema. After an
  authorized release captain updates `release`, an authorized operator must
  manually dispatch `production-migrate`, which is pinned to that branch
  (`docs/RELEASING.md`).
- **Money:** Stripe/billing code paths and anything that could charge a real card.
- **Auth and consent boundaries:** Clerk configuration, authorization middleware,
  attendee PII and consent handling (`docs/MCP-RBAC.md`, export/consent paths).
- **Secret values:** never read, print, create, or rotate one. Adding or renaming
  an env var name is fine.
- **Outward-facing acts:** sending attendee email/SMS, publishing a public launch,
  legal or pricing commitments.

Everything outside these items and the owner gates above — failing tests, flaky
CI, merge conflicts, unclear docs — you resolve yourself and keep moving.

## Running multiple concurrent sessions/agents against this repo

Full protocol: `docs/concurrent-agents.md` (v2). Summary — read that file before
starting any mutating work if another session might be active.

Canonical checkout:
`/Users/mrhinkle/Documents/Claude/Projects/ConferenceOS/cos-agent`

1. **The shared checkout is read-only. One git worktree per mutating session.**
   `git worktree add ../wt-<slug> -b feat/<slug> origin/main` and work there.
   Read-only recon/analysis agents are the only exception.
2. **Claim through GitHub, never through a commit.** Before editing and again
   before opening the PR, query all open pull requests with
   `gh api --paginate 'repos/mrhinkle/conference-os/pulls?state=open&per_page=100'`.
   Put exactly one `- Active-work claim: <lowercase-kebab-slug>` line in the
   PR body; this open-PR body is the shared claim state. Describe the file
   scope in the PR and stop to ask Mark if it overlaps another live claim.
   Claims expire after 24 hours without fresher GitHub PR activity and release
   automatically when the PR closes or merges. Claim, renewal, and release
   produce zero commits. The API check is best-effort rather than an atomic
   lock, so re-query immediately before publishing and serialize any overlap.
   `docs/active-work.md` is only a pointer to the retired historical ledger.
3. **Hot files are append-only, one claimant at a time:**
   `prisma/schema.prisma` (additive only — never rename/reformat existing
   lines; name your models in the PR scope), and `package.json` (new deps in
   their own commit; prefer REST fetch over a new dep, like `src/lib/twilio.ts`
   does). Organizer nav tabs and reports are auto-discovered (`*.nav.ts` /
   `definitions/*.report.ts` + `*.runner.ts`) — do not hand-edit generated
   barrels; run `npm run gen:nav` / `npm run gen:reports` instead.
4. **Green gate, then rebase, then push.** Before committing:
   `npx prisma generate && npm run typecheck:ci` — zero NEW errors vs your branch
   point. `npm run build` before merging to `main`. Before pushing:
   `git fetch && git rebase origin/main`. Merge small units fast (PR or
   fast-forward); never force-push `main`. Then remove the worktree; PR closure
   releases the claim.
   **Exception:** pure memory-only commits (see "Memory updates — no CI loop"
   above) skip this gate.
5. **Databases are environment-scoped; Production schema applies serialize.**
   `vercel.json` runs `scripts/build.mjs`, which diffs the deployment's scoped
   `DATABASE_URL` as an additive-only gate (rejects destructive/unknown SQL and
   required fields **without a default** on existing tables before any write —
   `NOT NULL DEFAULT ...` is allowed since Postgres backfills it). Preview and
   Development builds then apply pending drift via `prisma migrate deploy` —
   full migration history, issue #89 reconciled 2026-07-22.
   The `db push` path is historical and must never be reintroduced. Merging
   schema to `main` applies it to the shared nonproduction
   database through the Integration Preview build; serialize changes and
   drift-check first (`docs/agent-harness.md`). Production builds keep the
   read-only drift check but never apply. After the release captain updates the
   Vercel Production Branch, an operator must manually dispatch
   `production-migrate`, whose checkout is pinned to `release`
   (`docs/RELEASING.md`). Local `npm run build` never applies Production schema.
   No ad-hoc Production data mutation outside a claimed, logged task.

**Cloud Cowork sessions:** never run git through the mounted folder
(`device_bash`) — the FUSE mount breaks git lock cleanup, leaves
`.fuse_hidden*` junk, and has no network. Run ALL git + verification through
Desktop Commander (`start_process`) against the native `/Users/mrhinkle/...`
path. `.fuse_hidden*` files are mount artifacts: never commit them
(gitignored); they vanish on their own.

## Deployment (canonical)

Production is the **`conference-os-vercel`** Vercel project (team the-aie), domain
`conference-os-vercel.vercel.app`. Its configured Production Branch is
**`release`**; `main` produces the Integration Preview and does not advance the
canonical Production deployment. Production DB is Neon endpoint
`ep-noisy-wildflower-amb4t05z` (`neondb`). Vercel Preview and Development use
the separate `conference-os-nonprod` Neon resource; never copy the Production
URL into either scope or infer a local URL is safe without verifying its
environment. A schema merge to `main` applies to shared nonproduction through
the guarded Vercel build. Production builds keep the read-only drift check but
never apply; after an authorized `release` update, an operator manually
dispatches the release-pinned `production-migrate` workflow. Production
migration history was reconciled under #89 on 2026-07-22. The old
`conference-os` (puce) project is a deprecated duplicate; its git integration
was disconnected 2026-07-18. Full details,
caveats (test Clerk / placeholder Stripe), and the nonproduction
credential-removal and recovery procedure:
**`docs/DEPLOYMENT.md`**.

## Analytics: PostHog (available, not yet integrated)

We have a PostHog account; the SDK is **not** wired into this app yet. When a
feature needs product analytics, session replay, feature flags / A-B
experiments, in-app surveys, or error tracking, PostHog is the sanctioned tool
— don't add a competing analytics dependency. Estimated cost at current scale
is $0/mo (free tier: 1M events, 5K replays, 1M flag requests monthly). Two
rules when integrating: ConferenceOS gets its **own PostHog organization**
(don't share Chatterbuilt's — each org gets its own free tier), and sample
session replay (10–20%, or admin/organizer surfaces only) because event-week
attendee traffic would blow past the 5K free recordings.
