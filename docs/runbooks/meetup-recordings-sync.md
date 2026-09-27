# Meetup recordings sync

All Things AI (Live) lunch and learns and workshops that are published on the
YouTube channel become past **virtual events** on the events site: they show in
the Archive (`/#past`) with their YouTube thumbnail and get a recording-first
event page (click-to-play player plus a "Watch on YouTube" button).

## How it works

Same shape as the Meetup schedule sync (`/api/meetup/sync`, `src/lib/meetup.ts`):

| Piece | Where |
|---|---|
| Daily Vercel Cron, 13:15 UTC (after the 13:00 schedule sync) | `vercel.json` → `/api/meetup/recordings-sync` |
| Route (CRON_SECRET bearer or admin session; `?dryRun=1`) | `src/app/api/meetup/recordings-sync/route.ts` |
| Sync logic + data mapping | `src/lib/meetup-recordings/index.ts` |
| Matcher, vendored verbatim from allthingsai-org `tools/content-sync` | `src/lib/meetup-recordings/source/*.mjs` |
| Reviewed seed (the 9 recordings from allthingsai-org `shared/webinar-recordings.json`) | `prisma/seed-data/meetup-recordings.json` |
| Manual runner (dry run by default) | `npm run sync:meetup-recordings` |

Each run:

1. **Backfills the seed** — inserts any seed recording the database lacks
   (create-only, like the Meetup history backfill).
2. **Matches new videos** — reads the public channel RSS and Meetup past events
   for `all-things-ai-live`; a video becomes an event only when it matches an
   ONLINE Meetup event (title overlap ≥ 0.6 with ≥ 2 shared tokens, video
   published 0–45 days after the event). Conference talks on the same channel
   stay out. Private and unlisted videos are never in the RSS.

Data model (no schema change): one `Event` (`eventType` VIRTUAL, `eventFormat`
VIRTUAL, `status` COMPLETED, `bannerUrl` = `https://i.ytimg.com/vi/<id>/hqdefault.jpg`,
`websiteUrl` = the Meetup event URL, `description` = summary) with one published
`Session` (`speakerName`/`speakerCompany` = presenter, `recordingUrl` = watch URL,
`slidesUrl` = materials, `tags` = [format]) and a `VirtualSession`
(`provider` YOUTUBE_LIVE, `youtubeVideoId`, `status` ENDED). The key is
`VirtualSession.youtubeVideoId`.

## Rules

- **Add-only.** An existing recording event is never updated or deleted, so
  edits made in the organizer UI always win. New matches start with no presenter
  or duration (60 min default); fill them in by hand.
- **To hide a recording, set its event to CANCELLED or PRIVATE — do not delete
  it.** A deleted event is re-added on the next run, exactly as removing a row
  from the allthingsai-org JSON would be.
- **Failure is failure.** Any non-200, redirect, malformed feed, GraphQL error
  or 60 s budget overrun returns HTTP 502 with a `code` (for example
  `FEED_STATUS`, `API_BAD_SHAPE`, `SOURCE_BUDGET`) and adds nothing from the
  feeds. It is never reported as "no new recordings".
- **All or nothing.** Fetching and matching happen first with reads only;
  then the seed backfill and the new matches are written together in one
  transaction. A fetch failure writes nothing (seed included), and a failure
  mid-write rolls the whole batch back.
- **Overlap-safe.** The write transaction takes a Postgres advisory lock
  (`pg_advisory_xact_lock(7240118930526410)`) and re-checks existing
  youtubeIds under it, so a cron run and a manual run that overlap cannot
  create the same video twice. (There is deliberately no unique constraint on
  `VirtualSession.youtubeVideoId`; adding one would be a schema change.)
- **Off by default.** Crons fire on every project built from this repo, so the
  route does nothing unless `MEETUP_RECORDINGS_SYNC_ENABLED=1` is set on the
  deployment (only the All Things AI project should set it).

## Operating it

```bash
# Dry run against whatever DATABASE_URL points at: prints the plan, writes nothing
npm run sync:meetup-recordings

# Write (nonproduction). A protected Production host is refused unless SEED_FORCE=1.
npm run sync:meetup-recordings -- --apply

# Seed backfill only, no network
npm run sync:meetup-recordings -- --seed-only --apply

# On a deployment, as the cron would (dry run first)
curl -H "Authorization: Bearer $CRON_SECRET" "https://events.allthingsai.org/api/meetup/recordings-sync?dryRun=1"
curl -H "Authorization: Bearer $CRON_SECRET" "https://events.allthingsai.org/api/meetup/recordings-sync"
```

The response lists `backfilled`, `added` (youtubeId, slug, title) and
`unmatched` (public videos with no Meetup match, reason `no_match` or
`no_summary`).

## Updating the matcher

`src/lib/meetup-recordings/source/` is a verbatim copy of allthingsai-org
`tools/content-sync/{recordings,xml,http,tz,errors}.mjs` at `fb3a3f0`, and
`tests/unit/meetup-recordings-matcher.test.mjs` is its test file. When the
matcher changes there, copy the files again and keep the header lines.
