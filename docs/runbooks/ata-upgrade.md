# Runbook: upgrading the All Things AI (ATA) production instance

`conference-os-ata` (`events.allthingsai.org`) is a separate Vercel project
and Neon database from both the flagship product and `conference-os-demo`.
It runs real production data — real registrants, real sponsors, real
attendee PII — and has no automated tracking branch today. This runbook
exists because that combination (real data + no established upgrade path)
caused real confusion the first time it was attempted (2026-08-06).

## Why this needed its own runbook

`docs/runbooks/demo-refresh.md` covers `conference-os-demo`, which is
fictional sample data and can be reseeded destructively at will. ATA cannot:
it is a live community's real conference history. The two projects look
similar in the Vercel dashboard but must not be treated the same way.

## Safety boundaries

- ATA's Neon database contains real attendee/registrant PII. Never point a
  Preview or test deployment's env pull at it directly without the
  Preview-branch cloning setup in §2 — a raw clone is still real PII sitting
  in a nonprod environment, which is exactly what
  `scripts/purge-ata-from-nonprod.ts` exists to clean up. Don't leave a
  clone-backed Preview deployment running longer than the test requires.
- Protection is split across two mechanisms, and they do not cover the same
  ground. Know which one you are relying on:
  - **Canonical resolver** (`config/protected-database-hosts.json`, read by
    `scripts/database-env-guard.mjs` and `src/lib/protected-database-hosts.ts`)
    now lists `ep-noisy-wildflower-amb4t05z` and `ep-misty-poetry-awxezivj`
    (ATA production, added in #1257 — previously nothing stopped a nonprod
    environment from pointing straight at live ATA data). This is what guards
    build-time DATABASE_URL isolation.
  - **Legacy per-script markers** hardcoded in `scripts/seed-organization.ts`,
    `scripts/seed-orbital-summit-2026.ts` and `scripts/purge-demo-data.ts`
    still list only `ep-noisy-wildflower-amb4t05z` and `quiet-dust-32833531`.
    They substring-match against `URL.hostname`, and `quiet-dust-32833531` is
    a Neon *project* id — it would match a hostname that happened to contain
    it, but it does not match ATA's actual endpoint. **These three do not
    protect ATA production.** Do not assume a seed or purge script will refuse
    to run against it. Migration to the canonical resolver: #1268.
  - `scripts/purge-ata-from-nonprod.ts` had the same stale list while its own
    header claimed it "refuses any production host" — pointed at ATA
    production it would have deleted the real ATA events. #1257 adds the ATA
    marker there, because that script exists to delete exactly those rows.
    Its list is still hardcoded; #1268 covers the migration.
- Agents must not run any `--apply` / `--force` seed or migration step
  against ATA's real production database. Operator-run only, same posture
  as `scripts/seed-ai-space-jam.ts` and `scripts/seed-orbital-summit-2026.ts`.

## 1. The Ignored Build Step gotcha

`conference-os-ata`'s Vercel project has an **Ignored Build Step**
(`commandForIgnoringBuildStep` on `GET /v9/projects/{id}`). Live command
(patched 2026-08-22, #1477; **exit 1 = BUILD, exit 0 = SKIP**):

<!-- ata-preview-rule:conference-os-ata -->
```sh
if [ "$VERCEL_ENV" == "production" ] || [[ "$VERCEL_GIT_COMMIT_REF" == ata/* ]]; then exit 1; else exit 0; fi
```

Net effect: Production builds, `ata/*` previews build, every other branch
(`main`, `release`, `feat/*`, `docs/*`, etc.) is silently skipped. This
project is connected to the same GitHub repo as every other ConferenceOS
Vercel project, so without this filter it would rebuild on every unrelated
PR push across the whole repo.

`autoExposeSystemEnvs` is `true` on this project, so `VERCEL_ENV` is set
for the ignore command. `conference-os-demo` is a different project and
remains production-only — do not apply this `ata/*` exception there.

The previous tracking branch, `ata/release`, was deleted at some point
after its last deploy (2026-07-25), which is why Production sat stale for
~2 weeks with nothing able to build. **Any branch used to test or upgrade
ATA must be named `ata/<something>`**, or the build silently cancels with
no useful error beyond the build log. That prefix is a live Vercel project
setting, not something this repo enforces: `scripts/rehearse-install-upgrade.mjs`
keeps rehearsal names under `ata/` because of it, and the rehearsal path
skips silently if the setting changes. Re-read with
`GET /v9/projects/{id}` and compare `commandForIgnoringBuildStep` (needs a Vercel token).

## 2. Safe upgrade testing (Preview-branch database cloning)

`conference-os-ata`'s Neon store must have **both Production and Preview**
environment scopes connected (Vercel → project → Storage → the store card →
add the Preview scope alongside the existing Production one). Once set,
every Preview deployment gets automatically issued a **fresh, disposable,
copy-on-write clone** of the real database — real data shape, zero contact
with the live site or its real database.

### Preferred: rehearsal script (#1090)

```bash
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --name <descriptive-name>
# Plan only:
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --dry-run
```

This pushes an `ata/<name>` branch, deploys Preview on `conference-os-ata`,
and scans the build log for the `[database-env-isolation]` and `[schema]`
signals below. It never touches `ata/release` or Production. Full pipeline
context: [tenant-upgrade-pipeline.md](./tenant-upgrade-pipeline.md).

### Manual fallback (same steps the script wraps)

```bash
# From the shared checkout (read-only otherwise)
git fetch origin main
git push origin origin/main:refs/heads/ata/<descriptive-name>
```

Vercel auto-builds a Preview deployment for that branch. If GitHub webhook
delivery is delayed (check https://www.githubstatus.com if builds don't
appear within a minute or two), trigger it directly instead:

```bash
git worktree add /tmp/cos-ata-preview ata/<descriptive-name>
cd /tmp/cos-ata-preview
vercel link --yes --project conference-os-ata --scope the-aie
# Same cwd: deploy uses .vercel/project.json. Do not pass --project
# (CLI v50 rejects it; -p on deploy is --public).
vercel deploy --yes --scope the-aie
```

Check the build log for the `[database-env-isolation]` hardening check —
it must report **"Non-production environments are not targeting a
protected Production host"** before you trust anything else about the
build. Also check the `[schema]` drift-scan output for the pending
migration count and confirm it says **additive-only, no destructive SQL**
before treating the migration batch as safe.

### Credential resolution (why hand-hunting failed on 2026-08-06)

`DATABASE_URL` is type=sensitive on Production and Preview, so
`vercel env pull` writes an **empty** value. CLI deploys also skip pullable
branch-scoped env overrides. Use:

```bash
node scripts/resolve-deployment-database-url.mjs <deployment-id-or-url> --host-only
node scripts/resolve-deployment-database-url.mjs \
  --project conference-os-ata --branch ata/<descriptive-name> --target preview
```

That path uses `neonctl` + `config/install-database-map.json` instead of
`vercel env pull` (see tenant-upgrade-pipeline.md §1).

Preview deployments are gated behind Vercel's deployment protection. Get a
shareable access link via the Vercel toolbar's `get_access_to_vercel_url`
(or the dashboard's own share-link feature) rather than disabling
protection project-wide.

## 3. The Organization identity gap (post-#657 upgrades)

As of the refactor tracked informally as "#657" (2026-07-27 era), the
public homepage (`src/app/(public)/page.tsx`) no longer hardcodes site
identity — name, logo, socials, FAQ, stats, featured speakers — as string
literals. All of that now comes from a single `Organization` database row
(see `scripts/seed-organization.ts`). Absence of that row is handled
gracefully (the page renders a generic "ConferenceOS" shell and still
returns 200), but it means **any tenant whose database predates this
refactor will lose its branding entirely on upgrade** until the identity
row is (re)seeded.

ATA's production database predates this refactor. **Any upgrade past it
requires running the identity seed once, after the code/schema upgrade is
live.**

`scripts/seed-organization.ts` (`npm run seed:org`) is **not** this script —
it is hardcoded to the AI Space Jam demo identity (`FEATURED_EVENT_SLUG =
"ai-space-jam"`, Space Jam branding literals) and used by
`conference-os-demo`. Running it against ATA would write the wrong brand.
ATA has its own sibling script instead:

```bash
npm run seed:org:ata                 # dry run — review before writing anything
npm run seed:org:ata -- --apply      # writes the singleton row
```

Real content sourced 2026-08-06 from the pre-refactor homepage (`git show
d801f594^:"src/app/page.tsx"`) plus direct confirmation from Mark — see
`scripts/seed-organization-ata.ts` for the full field list and sourcing
notes. This is idempotent (updates the existing row, refuses to create a
second one) and has its own production-host guard. Still operator-run
only — same rule as every other seed script referenced in this runbook.

Tested successfully against a Preview-clone rehearsal on 2026-08-06; see
§2 above for how that environment was provisioned. Tooling that wraps §2
(credential resolution, Preview deploy, build-log safety scan) shipped in
#1090 — see [tenant-upgrade-pipeline.md](./tenant-upgrade-pipeline.md) and:

```bash
node scripts/resolve-deployment-database-url.mjs --project conference-os-ata --branch ata/<name> --target preview
node scripts/rehearse-install-upgrade.mjs ata <target-sha> --name <descriptive-name>
node scripts/check-freeze-window.mjs
node scripts/promote-install.mjs --site ata --target <tag-or-sha> --dry-run
```

The manual steps in this runbook remain the documented fallback and the
source of truth for ATA-specific gotchas (Ignored Build Step, identity seed).

**Add this step explicitly to any ATA upgrade or promotion checklist.** It
is easy to miss because nothing errors — the site just silently loses its
identity and looks like a fresh, empty install.

## 4. Promoting a verified upgrade to real Production

**Do this first (#289).** Before the build that ships this change, and
before promoting, set `IMAGE_REMOTE_HOSTS` on the `conference-os-ata`
Vercel project for Production and Preview. Include
`allthingsai-org.vercel.app` (comma-separated hostnames, no scheme).
Upstream no longer hard-codes `https://allthingsai-org.vercel.app` in the
Content-Security-Policy `img-src` directive. Without that variable, legacy
sponsor logos and past-event images from that host stop rendering.

`next.config.ts` reads `IMAGE_REMOTE_HOSTS` at build time
(`images.remotePatterns`; see GETTING_STARTED.md). CSP `img-src` uses the
same list. Set the variable before the build that ships this change. An
env edit alone may not trigger a new build: §1's Ignored Build Step skips
every branch that is not Production or named `ata/*`. Change the variable,
then build or rebuild the deployment you promote.

Not yet exercised end-to-end as of this runbook's writing (2026-08-06) —
the Preview-clone test in §2–3 validated the code, migration, and identity
steps work, but promotion to the real `events.allthingsai.org` domain is a
separate, explicitly authorized action, following the same posture as
`demo-refresh.md`: obtain independent Owner/Release-Manager authorization,
record the exact deployment id and Git SHA, and only then promote. Update
this section once that path has actually been run once, rather than
speculating about it here.

## 5. Cleanup

Once a Preview-clone test is done — pass or fail — delete the test
deployment and its Neon branch clone rather than leaving real ATA data
sitting in a nonprod environment. Do not run
`scripts/purge-ata-from-nonprod.ts` against anything that isn't confirmed
nonprod first; it has its own production-host refusal but double-check by
hand anyway, per the safety boundaries above.

## 6. Upgrade notes: generic replacements for removed special cases

Each subsection below describes one upstream change that replaced a
slug- or host-specific branch with a generic rule. Read the relevant notes
before upgrading past the release that contains them.

### Save-the-date link on the unpublished schedule (#288)

While an event's schedule is unpublished, the schedule, tracks and track
pages show a "Get program announcements" link to
`/events/<slug>/save-the-date` only when the event status is `COMING_SOON`
or `PUBLISHED`. A `PUBLISHED` event whose dates have passed keeps the link
until its status is moved to `COMPLETED`. The link is hidden for `DRAFT`,
`CANCELLED`, and `COMPLETED`. The same rule decides whether the save-the-date
page shows its form and whether `POST /api/events/<slug>/notify` accepts
`kind: save_the_date`. The link was previously shown for one hard-coded
event slug only. No setting needs to be applied: after upgrading, a downstream
event keeps the link when its status is `COMING_SOON` or `PUBLISHED`.

### Legacy image host in CSP `img-src` (#289)

Do this before promoting. The steps are at the top of §4: set
`IMAGE_REMOTE_HOSTS` (include `allthingsai-org.vercel.app`) before the
build that ships this change. `next.config.ts` reads that variable at
build time, and §1's Ignored Build Step means an env edit alone may not
produce a new build.

### Keystone social kit removed upstream (#290, 2026-11-23)

The unlisted social kit page and its images leave upstream in this release.
Removed paths:

- `src/app/(public)/keystone-social-kit/page.tsx`
- `public/events/keystone-ai-kickoff-lunch-and-learn/hero-bg.jpg`
- `public/events/keystone-ai-kickoff-lunch-and-learn/social/lunch-learn-landscape-1200x630.jpg`
- `public/events/keystone-ai-kickoff-lunch-and-learn/social/lunch-learn-portrait-1080x1350.jpg`
- `public/events/keystone-ai-kickoff-lunch-and-learn/social/lunch-learn-square-1080x1080.jpg`
- `public/events/keystone-ai-kickoff-lunch-and-learn/social/lunch-learn-story-1080x1920.jpg`
- `public/events/keystone-ai-leadership-summit-2027/social/summit-landscape-1200x630.jpg`
- `public/events/keystone-ai-leadership-summit-2027/social/summit-portrait-1080x1350.jpg`
- `public/events/keystone-ai-leadership-summit-2027/social/summit-square-1080x1080.jpg`
- `public/events/keystone-ai-leadership-summit-2027/social/summit-story-1080x1920.jpg`

If the downstream deployment still needs the page or any of these files, host
them in the downstream repository first. The upstream deletion neither
migrates files nor rewrites records in the downstream deployment: any event
image field (`Event.bannerUrl`, `EventPageConfig.heroImageUrl`,
`EventPageConfig.heroPosterUrl` or another) that points at a removed
`/events/...` path will 404 after the upgrade unless the file is hosted
downstream.
