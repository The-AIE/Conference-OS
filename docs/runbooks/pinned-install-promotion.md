# Pinned-install promotion (design point + runbook)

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

## Live installs

| Install | Vercel project | Pin branch | Domain |
| --- | --- | --- | --- |
| All Things AI | `conference-os-ata` (`prj_t24vsP1kOklbmse8E53xR3pTej9d`) | `ata/release` | events.allthingsai.org |

## Promotion runbook

1. **Pick the target commit.** It must be an ancestor of `origin/release`
   (i.e. already blessed by the normal release promotion). Never promote an
   install to a commit that is only on `main`.
2. **Check the migration delta** between the install's current pin and the
   target: `git diff <current-pin>..<target> -- prisma/migrations/`. It must be
   additive-only (the build's own additive gate in `scripts/build.mjs` also
   enforces this at deploy time, against the install's database).
3. **Advance the pin branch.** If the target SHA was already built in that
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
4. **Watch the deployment** on the install's Vercel project until the
   Production deployment for the pin-branch commit is READY. Vercel only
   switches the domain alias on READY, so a failed build leaves the old
   version serving.
5. **Verify the live site**: `/api/status` must report the new **deployed**
   short SHA (`version` is actual `VERCEL_GIT_COMMIT_SHA`, not a separately
   recorded pin — see [version-pinning-model.md §7.2](../release-architecture/version-pinning-model.md)),
   and the homepage must render the ConferenceOS default template from the
   install's Organization data. Preflight the promote with
   `node scripts/promote-install.mjs --site <install> --target <sha> --dry-run`
   and rehearse on Preview first via
   [tenant-upgrade-pipeline.md](./tenant-upgrade-pipeline.md) (#1090).

## Hard rules

- **Never delete a pin branch.** The `ata/release` branch was deleted from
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

1. Create the Vercel project (framework Next.js, team the-aie), link the repo.
2. Set Production Branch to `<install>/release`.
3. Provision a dedicated database; configure the full env-var set (see
   [DEPLOYMENT.md](../DEPLOYMENT.md) for the canonical variable inventory).
   Never reuse another install's or the canonical project's database.
4. Push the pin branch at the chosen release ancestor; verify the Production
   deployment goes READY and the domain serves it.
5. Add the install to the table above.
6. Either disable feature-branch preview builds (Vercel Ignored Build Step:
   "Only build production", as `conference-os-ata` does today) **or** give
   Preview a throwaway database distinct from the install production
   database. Add the install production host to
   `config/protected-database-hosts.json` / `PROTECTED_DATABASE_HOSTS`.
   Preview/branch builds refuse to apply migrations against any protected
   host (#1097), but they should not be pointed at that host at all.

## Install-owned imagery (#1106)

A healthy install serves speaker photos, sponsor logos, event banners, org
marquee logos, and slide decks from **its own storage** (UploadThing, via
the same provider as the #1099 `eventImage` route). `IMAGE_REMOTE_HOSTS`
(#1100) is a bridge for legacy/CDN hosts so `next/image` will still render
them — it is not the destination. A database dump plus install-owned
storage should be enough to stand the site up; URLs that still point at a
third-party deployment (historically `allthingsai-org.vercel.app`) or the
dying Vercel Blob store are a portability risk.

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

After a successful ATA run, zero image URLs should point at
`allthingsai-org.vercel.app`.
