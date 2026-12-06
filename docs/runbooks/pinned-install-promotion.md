# Pinned-install promotion (design point + runbook)

Audience: maintainers/operators of install-map Vercel deployments and pin
branches. Self-hosters should use the
[self-hosted upgrade procedure](../user/self-hosting.md#upgrade-an-instance-you-run-yourself).

ConferenceOS customer installs are **pinned, not continuously deployed**. This
is a deliberate design point, confirmed by the Owner on 2026-08-06: mainline
development must never change what a live customer install serves. Each install
advances only by a deliberate, human-initiated promotion.

## The pattern

One customer install =

1. **One dedicated Vercel project** (never the canonical
   `conference-os-vercel`), git-linked to `The-AIE/conference-os`, with its
   own database and full env-var set.
2. **One pin branch** named `<install>/release` whose tip is exactly what that
   install serves. The Vercel project's Production Branch is set to this pin
   branch.
3. **Promotion = fast-forwarding the pin branch** to a commit already on
   `release` (the blessed promotion branch), then letting the git-triggered
   Production deployment go READY. Nothing else deploys to the install's
   production target.

Mainline merges to `main` and even promotions of the canonical `release`
branch have zero effect on an install until someone advances its pin branch.

## Sample row (not a live inventory)

An install's topology and pin branch come from the committed
install map (`config/install-database-map.json`). Infrastructure slots resolve
from private `CONFERENCEOS_DATABASE_IDENTIFIERS`; configure the public origin
with `NEXT_PUBLIC_APP_URL`. The example file is a
fictional template for forks. The example pinned entry uses
`vercelProject` `example-install`, `slug` `pinned`, `pinBranch`
`pinned/release`, and `branchPrefix` `pinned/`.

| Install | Vercel project | Pin branch | Domain |
| --- | --- | --- | --- |
| Example Conf (fictional sample) | `example-install` (sample `vercelProject`, not a live project) | `pinned/release` (sample `pinBranch`) | the install's own origin, not stored here |

## Novice path (Updates panel)

Site admins who should not need git use the in-app **Updates** panel:

1. Open **Site Admin → Updates** (`/organizer/admin/updates`) on the
   install (`https://<install-public-origin>/organizer/admin/updates`).
2. The page shows the **running version** (build SHA + date, same identity as
   `/api/status`), the **blessed release** tip, skew age, and a short changelog.
3. If an update is available, press **Update**. That advances the install's
   `<install>/release` pin the same way the manual flow below does. Vercel
   only swaps the domain alias when the Production deploy is **READY**; a
   failed build leaves the previous version serving, and the panel says so.
4. You can leave the page while it is building. Coming back reloads progress
   from the pin branch and Vercel — it is not stored in the browser tab.

The panel **refuses** to move `release` or `main` (canonical promotion stays
on [RELEASING.md](../RELEASING.md)). It also refuses:

- any deployment that is not this install's Production (`VERCEL_ENV=production`
  **and** `VERCEL_PROJECT_NAME` **and** `VERCEL_GIT_COMMIT_REF` must all
  match the install-map entry — a Preview of the same Vercel project cannot
  write the pin);
- a target that is not an ancestor of `origin/release`, or that is not a
  **strict forward** of the currently-serving commit (no downgrades);
- **any** `prisma/migrations` delta (additive included). Production builds
  do not run `prisma migrate deploy` against the install database
  (`scripts/build.mjs`), so a schema-changing pin can go READY while the
  live DB still lacks the column. Schema-changing releases stay on the
  operator git + migrate path below.
- an incomplete GitHub compare / truncated tree inventory (fail closed);
- a live-event freeze. There is **no freeze-override** on the panel or on
  MCP `promote_install` — a caller-supplied name is not authorization.
  HOTFIX-now during a freeze is this runbook, by hand.

**Install env (operator-set, not secrets in git):**

| Name | Why |
| --- | --- |
| `GITHUB_INSTALL_PROMOTE_TOKEN` | Dedicated GitHub App installation token (Contents read+write, Issues read) on `The-AIE/conference-os`. Never fall back to a human `GITHUB_TOKEN`. Status is read-only; Update writes the pin branch. |
| `GITHUB_INSTALL_PROMOTE_BOT_NAME` / `GITHUB_INSTALL_PROMOTE_BOT_EMAIL` | Matching author **and** committer for the promotion marker (`something[bot]` + `…@users.noreply.github.com`), with a DCO `Signed-off-by` trailer. |
| `VERCEL_TOKEN` | Optional. Polls Production deployments so the panel can show building / READY / failed. Without it, progress still recovers from pin SHA vs running SHA, and the panel times out to “status unknown, check Vercel directly” rather than polling forever. |

Agents: MCP tools `install_status` (read-only) and `promote_install` (same
gates as the button; `confirm` defaults false, returns `state=planned`).
`cos_admin` API keys only — Clerk mcpAdmin humans use the panel, not these
tools. Every promote attempt (success or failure) writes an `AuditLog` row.

## Promotion runbook (operators / git)

1. **Pick the target commit.** It must be an ancestor of `origin/release`
   (i.e. already blessed by the normal release promotion). Never promote an
   install to a commit that is only on `main`.
2. **Check the migration delta** between the install's current pin and the
   target: `git diff <current-pin>..<target> -- prisma/migrations/`. It must be
   additive-only. The build checks the delta but does not apply migrations to
   a production install database.
3. **If the delta contains migrations, apply them before moving the pin.** In
   GitHub Actions, dispatch **`production-migrate`** from the default branch
   (`main`). Select this install's key from `config/install-database-map.json`
   and enter the target's full 40-character SHA as `payload_sha`. First run it
   with `rehearsal_target` set to a Neon branch cloned from this install's
   production branch and inspect the successful run. Then dispatch the same
   `install` and `payload_sha` with an empty `rehearsal_target`, complete any
   configured install-specific production approval, and wait for the production
   run to succeed. Do not advance the pin after a failed or unverified migration
   run.
   This order leaves the old application on the backward-compatible additive
   schema until the new deployment is ready; neither the pin deployment nor
   the application build applies production migrations.
4. **Advance the pin branch.** If the target SHA was already built in that
   Vercel project, Vercel may skip the push silently — create an explicit
   promotion marker commit instead:

   ```
   git worktree add /tmp/promote <target-sha>
   cd /tmp/promote
   git commit --allow-empty -s -m "chore(<install>): promote <domain> to release <target-sha>"
   git push origin HEAD:refs/heads/<install>/release --force-with-lease
   ```

   The marker commit also gives the promotion an auditable author, timestamp,
   and rationale in the branch history.
5. **Watch the deployment** on the install's Vercel project until the
   Production deployment for the pin-branch commit is READY. Vercel only
   switches the domain alias on READY, so a failed build leaves the old
   version serving.
6. **Verify the live site**: `/api/status` must report the new **deployed**
   short SHA (`version` is actual `VERCEL_GIT_COMMIT_SHA`, not a separately
   recorded pin — see [version-pinning-model.md §7.2](../release-architecture/version-pinning-model.md)),
   and the homepage must render the ConferenceOS default template from the
   install's Organization data. Preflight the promote with
   `node scripts/promote-install.mjs --site <install> --target <sha> --dry-run`
   and rehearse on Preview first via
   [tenant-upgrade-pipeline.md](./tenant-upgrade-pipeline.md) (#1090).

## Recovering a stuck one-button Update (COMMITTING claim never released)

The one-button Update panel (#1096) serializes concurrent promotes with a
lease (`IdempotencyClaim`, scope `install.promote.lock`). Immediately before
the pin write, the lease transitions to a COMMITTING state (a `#committing`
suffix on `requestHash`) that is **deliberately never auto-reclaimed by TTL**
— this is what closes a real race where a stalled caller's delayed write
could otherwise land after a different caller's newer promotion and silently
downgrade production while both callers report success. The claim is left
COMMITTING (not released) in two situations, both deliberate:

- The process holding it genuinely crashes (killed mid-request, out of
  memory, a hard timeout) before it reaches its own `release()`.
- The pin-update result did not positively confirm success (a network error,
  a timeout, or any outcome short of a clean confirmed write) — in this case
  the code intentionally does NOT release even though it returned normally,
  because a client-side error does not prove GitHub never applied the write;
  it may complete moments later. Releasing anyway would let a reclaiming
  caller write a newer promotion that this already-submitted PATCH could
  then silently overwrite once it lands.

Either way, every future promote attempt refuses with `promote-in-progress`
until an operator clears it by hand. This should be rare, but when it
happens, **a single point-in-time check can prove success, but it cannot
prove a submitted-but-ambiguous PATCH will never land** — GitHub's REST ref
API gives no way to cancel or definitively confirm abandonment of a request
your client already sent. Do not treat "the pin hasn't moved yet" as proof
it's safe to clear; that reopens the exact race COMMITTING exists to
prevent (a delayed PATCH landing after a reclaiming caller has already
completed a newer promotion).

1. **Check for confirmed success first.** Compare `/api/status`'s reported
   commit against the target the stuck attempt was promoting to. If it
   already shows that target: the write succeeded, there is nothing to
   retry, and it is safe to clear the claim (step 3) purely as bookkeeping —
   nothing is still in flight because the outcome is already observed.
2. **If it does NOT show the target, do not clear yet.** An ambiguous
   client-side failure (network error, timeout) does not mean GitHub never
   received or is still processing the PATCH — only that your side didn't
   get a response. Wait a generous margin — comfortably longer than any
   real GitHub API call could plausibly still be executing, at least 15
   minutes — then re-check `/api/status` and the pin ref again. If it now
   shows the target: treat it as case 1. If it still doesn't: the risk of
   the write eventually landing is low but genuinely not provable to be
   zero from this side; clearing and retrying at that point is an accepted
   judgment call under residual risk (the same REST-API limitation
   documented on `updateRef` in `src/lib/install-updates.ts`), not a
   proven-safe action. Note the wait and your decision in the retry.
3. Inspect the claim: query `IdempotencyClaim` where `scope =
   'install.promote.lock'` and `idempotencyKey = '<installKey>'`. If
   `requestHash` ends in `#committing`, it's stuck in the non-reclaimable
   state. Check server logs for `"promote lease left COMMITTING"` or
   `"promote lease release() failed"` around the same time for the specific
   reason and target SHA.
4. Clear it by hand — delete the row, or set its `status` to `FAILED`
   (either makes it reclaimable again on the next attempt) — only after
   step 1 confirmed success (bookkeeping only) or step 2's wait-and-recheck
   did not observe the target landing.
5. Retry the promote from the Updates panel or `promote-install.mjs` only
   in the step-2 not-observed case. If step 1 already confirmed success,
   there is nothing to retry.

## Hard rules

- **Never delete a pin branch.** The `pinned/release` branch was deleted from
  origin after the 2026-07-25 deploy; the install then froze silently on a
  stale build for 12 days with no branch left to audit or advance. Pin
  branches are permanent install state, not feature branches to clean up.
- **Never point an install's Vercel project at `main` or `release`** — that
  converts a pinned install into continuous deployment and defeats the design
  point.
- **No hardcoded install branding in app code.** Install identity comes from
  the Organization singleton and the database
  (`tests/unit/public-link-names.test.ts` guards the public surfaces). If an
  install needs different content, it's a data change, not a fork.

## New install checklist

1. Create the Vercel project (framework Next.js) in the team that will own the install. The team slug is not stored in this file. Read it from the Vercel account. If you cannot read it, stop. Do not guess a team. Link the repo.
2. Set Production Branch to `<install>/release`.
3. Provision a dedicated database; configure the full env-var set (see
   [DEPLOYMENT.md](../DEPLOYMENT.md) for the canonical variable inventory).
   Never reuse another install's or the canonical project's database.
4. Push the pin branch at the chosen release ancestor; verify the Production
   deployment goes READY and the domain serves it.
5. Record the install in the committed install map. Do not add a live
   project id or hostname to this file.
6. Set the Ignored Build Step so Production and branches under the
   install's `branchPrefix` build, and every other branch skips (see
   [DEPLOYMENT.md](../DEPLOYMENT.md)). The exact shell is the live
   `commandForIgnoringBuildStep`, not a command stored here. **Or** give
   Preview a throwaway database distinct from the install production
   database. Add the install production host to
   the install topology with a private endpoint slot; `PROTECTED_DATABASE_HOSTS`
   can only add extra hosts.
   Preview/branch builds refuse to apply migrations against any protected
   host (#1097), but they should not be pointed at that host at all.

## Install-owned imagery (#1106)

A healthy install serves speaker photos, sponsor logos, event banners, org
marquee logos, and slide decks from **its own storage** (UploadThing, via
the same provider as the #1099 `eventImage` route). `IMAGE_REMOTE_HOSTS`
(#1100) is a bridge for legacy/CDN hosts so `next/image` will still render
them — it is not the destination. A database dump plus install-owned
storage should be enough to stand the site up. URLs that still point at
another deployment or a retiring blob store are a portability risk.

Audit (no fetches, no writes):

```
node scripts/ingest-external-images.mjs --dry-run
```

Re-host and rewrite URL columns after the new upload is confirmed durable
(never deletes the source; re-running is a no-op for already-migrated
rows). `--live` against a protected DATABASE_URL is owner-gated:

```
node scripts/ingest-external-images.mjs --live
node scripts/ingest-external-images.mjs --live --allow-protected-db
```

After a successful re-host, image URLs should point at that install's own
storage. This tree does not name a third-party host to compare against.
