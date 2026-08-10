# Design: Decouple Schema Migration From Deploy

**Status:** scoped, not started — needs Mark's decision before any implementation
**Date:** 2026-08-10
**Backlog:** filed as this doc, not yet a BACKLOG.md row (add one once a direction is picked)
**Why this doc exists:** raised 2026-08-10 as one of three build-process improvements
("if I had unlimited compute, ranked by leverage") after a session that ran 5 concurrent
Grok lanes and hit real hand-serialization overhead from schema-touching PRs. This is the
one item of the three that touches the live migration mechanism against a shared,
prod-adjacent database — too much blast radius to implement blind. The other two
(continuous backlog scoping, parallel multi-lens PR review) are lower-risk and are being
built directly in this same session, not gated behind a design doc.

## What's actually there today (surveyed, not assumed)

This repo already has a genuinely sophisticated migration-safety system — this is not a
gap in diligence, it's a real architectural coupling that the existing safety layer works
within rather than around:

| Piece | What it does |
|---|---|
| `scripts/build.mjs` | Runs **inside the Vercel build itself** (`process.env.VERCEL !== "1"` throws — this only runs as part of an actual Vercel build, never standalone). Reads live schema drift, then calls `prisma migrate deploy` synchronously, before the Next.js build completes. |
| `scripts/schema-diff-guard.mjs` (2,234 lines) | Classifies every pending SQL statement as additive vs. destructive, parses PL/pgSQL blocks, matches drift exceptions — the engine that decides whether a diff is safe to apply. |
| `scripts/migrate-deploy-policy.mjs` | Production **always** runs `migrate deploy` on every build (`shouldRunMigrateDeploy` returns `true` unconditionally for `production`). Preview/dev only run it when there's actual pending drift, to avoid Postgres advisory-lock contention between overlapping preview builds (#678). |
| `.github/workflows/schema-migration-guard.yml` | CI-time ordering gate — a migration directory name must sort after everything already on `main`. |
| This session's own practice | Migration timestamps allocated centrally by the coordinator, schema-touching lanes assigned disjoint regions of `schema.prisma`, merged in ascending timestamp order — all hand-processes working around the coupling below, not a missing safety net. |

## The actual coupling, precisely

**Schema migration and code deploy are the same event in production.** `scripts/build.mjs`
runs `prisma migrate deploy` as a build step — there is no way today to merge code to
`release` without that merge's build also being the moment the production database gets
migrated, synchronously, before the build can succeed. Two consequences, both observed
today:

1. **A slow or failing migration blocks the deploy**, not just the schema change. There is
   no "ship the code now, apply the schema on a controlled schedule" path.
2. **Schema-touching PRs cannot merge in true parallel**, even when their changes are
   additive and touch disjoint parts of the schema. Each one's migration directory name must
   sort after whatever is already on `main` at merge time, so the coordinator has to
   pre-allocate timestamps and enforce merge order by hand — exactly what happened today
   with three concurrent schema-touching lanes (#20's `Organization` fields, #20's
   `TermsAcceptance` model, F-4's idempotency table).

Point 2 is partially inherent to any system using ordered migration files (two migrations
touching genuinely *overlapping* schema will always need ordering, regardless of deploy
coupling) — but point 1, and the *degree* of point 2's serialization overhead, are specific
consequences of applying schema changes synchronously inside the same build that ships code.

## Options

### (a) Status quo — keep coupled, just get better at the hand-process

Cheapest, zero migration risk. The coordinator keeps centrally allocating timestamps and
schema regions per lane, same as today. Does not remove the actual constraint (a
slow/failing migration still blocks deploy); only makes the human workaround smoother
(e.g., automate the timestamp allocation instead of doing it by hand in a scratchpad).

### (b) Decouple migration *application* from the build, keep single-branch deploy

Split `scripts/build.mjs`'s migration step out of the build into its own explicit
pre-deploy or post-deploy step (a separate script/workflow run before or after the Next.js
build, not inside it) — e.g. a GitHub Action or Vercel deploy hook that runs
`prisma migrate deploy` against production on a controlled trigger (manual approval, or
automatically but *after* the build succeeds and *before* traffic cuts over), rather than
as a build-blocking step. Code can build and be verified independent of whether the
migration step has run yet. Requires: the app code must tolerate a brief window where the
database schema is either one migration behind or ahead of what the deployed code expects
(classic **expand/contract** discipline — new code must work against both old and new
schema during rollout, additive-only isn't sufficient on its own once application and
migration are decoupled in time, not just in code).

### (c) Fully isolated staging DB with deliberate promotion

Go further than (b): give schema changes their own promotion path, separate from code
promotion — apply and verify a migration against a staging/rehearsal database first (the
existing `conference-os-nonprod` separation already gives a start here), then promote the
*migration* to production on its own schedule, decoupled from any specific code deploy.
This is closer to `docs/release-architecture/staged-promotion-pipeline.md` (#462,
already-designed rehearsal → freeze → promote → verify → rollback pipeline) — likely the
right long-term home for this, rather than a separate mechanism.

## What this doc is NOT saying

Not proposing feature-flagged schema fields, version columns, or any specific ORM-level
pattern for individual mutations — that's F-4 §2's territory
(`docs/design/f4-agent-native-service-layer.md`), a different layer of the same general
"safe incremental rollout" problem. This doc is specifically about *when* a migration
applies relative to a deploy, not how individual application code tolerates schema
transitions once decoupled (though (b) above does require the same expand/contract
discipline F-4 §2 already established as a pattern).

## Recommendation

**(b) is the right next step, not (c).** (c) is a bigger lift than the actual pain observed
today justifies, and #462's staged-promotion-pipeline epic already owns that territory —
building a second, competing mechanism would fragment ownership. (b) directly removes the
"failing migration blocks deploy" risk and meaningfully loosens the merge-ordering
constraint (migrations could apply on a controlled schedule instead of gating every build),
without requiring a new database topology. It does require committing to expand/contract
discipline repo-wide going forward, which is a real process change, not just a script
change — worth being explicit about that cost rather than presenting this as free.

## Open question for Mark

Confirm (b) as the direction, or say if (c) via #462 is worth pulling forward instead. Also:
who/what triggers the now-separate migration-apply step in (b) — fully automatic
immediately after a successful build, or a manual approval gate? That's a real
availability-vs-safety tradeoff or a real 1.0-adjacent human speed for a single-organizer
production system.

## Readiness

Not dispatch-ready. Once a direction is picked, the actual implementation needs: the exact
new script/workflow shape, how `scripts/build.mjs` changes (does the drift-check logic move
wholesale, or stay for verification while only the `migrate deploy` call itself moves), and
an explicit rollback story if a migration applied under the new decoupled flow needs to be
reverted after code already deployed against it.
