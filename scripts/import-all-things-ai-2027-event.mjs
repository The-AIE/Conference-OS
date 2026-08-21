/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * import-all-things-ai-2027-event.mjs
 *
 * Fixes: the staged "all-things-ai-2027" event (PUBLISHED, seeded via
 * prisma/seed.ts) exists on the dev/staging database but was never
 * imported into production, so https://.../events/all-things-ai-2027
 * 404s and the event is absent from /events. It was likely never
 * imported because prisma/seed.ts refuses to run against prod (it's
 * destructive — see assertNotProductionDatabase() there) and no
 * other script ever created the base Event row on prod.
 *
 * This script copies the "all-things-ai-2027" Event, its Venue, its
 * Tracks, and its Sessions from a source database to a target
 * database. It never touches any other event, and never deletes
 * anything.
 *
 * Sessions are included (not just the bare Event row) because
 * src/app/(public)/events/page.tsx routes any event with zero
 * sessions AND zero registrations AND a websiteUrl out to that
 * external websiteUrl instead of linking into the in-app event page
 * (the "preplatform import" heuristic — see EventCard there). This
 * event has a websiteUrl (https://allthingsai.org) and is a native
 * ConferenceOS event with real staged sessions, so importing only the
 * bare Event row would make the /events card silently send visitors
 * off to the marketing site instead of the in-app registration/CFP/
 * schedule pages this event has enabled. Importing its sessions too
 * avoids that misclassification.
 *
 * DRIFT NOTE: the source (dev/staging) database's Session table
 * predates several columns present in the current prisma/schema.prisma
 * (slug, tags, slideCount, slidesBaseUrl) — selecting sessions via the
 * Session Prisma model against that DB would error ("column does not
 * exist"). Sessions are therefore read from source with a raw SQL
 * query naming only the columns that actually exist there; missing
 * newer columns are simply left at their schema defaults on the
 * target (which is NOT drifted — see `prisma migrate diff` run before
 * this script was written).
 *
 * Idempotent: upserts the Event by its unique slug, the Venue by
 * (name, city), Tracks by (eventId, name), and Sessions by (eventId,
 * title, startTime) — safe to re-run; re-running just re-syncs the
 * target rows to match the source.
 *
 * Deliberately does NOT copy TicketTypes, registrations, CFP
 * submissions, or FAQ items — out of scope for the verified defect
 * (event missing => 404 + absent from listing / mislinked listing).
 * TicketTypes have their own narrower, dry-run-first importer at
 * scripts/import-all-things-ai-2027-tickets.mjs so re-running this
 * broader event import cannot overwrite production ticket settings.
 *
 * SAFETY: both SOURCE_DATABASE_URL and TARGET_DATABASE_URL must be
 * passed explicitly by the caller (no .env reading, no defaults) so
 * this can never accidentally run against the wrong database.
 *
 * Usage:
 *   SOURCE_DATABASE_URL="<staging-url>" TARGET_DATABASE_URL="<prod-url>" \
 *     node scripts/import-all-things-ai-2027-event.mjs --dry-run
 *   SOURCE_DATABASE_URL="<staging-url>" TARGET_DATABASE_URL="<prod-url>" \
 *     node scripts/import-all-things-ai-2027-event.mjs
 */

import { createPrismaClient } from "./lib/prisma-client.mjs";
import { assertSeedSpeakerCompanyAllowed } from "./lib/seed-fixture-guards.mjs";

const isDryRun = process.argv.includes('--dry-run');
const EVENT_SLUG = 'all-things-ai-2027';

const sourceUrl = process.env.SOURCE_DATABASE_URL;
const targetUrl = process.env.TARGET_DATABASE_URL;

if (!sourceUrl || !targetUrl) {
  console.error(
    '🛑 Both SOURCE_DATABASE_URL and TARGET_DATABASE_URL must be set explicitly.\n' +
      '   This script never reads .env files and never assumes a default DB.'
  );
  process.exit(1);
}

if (sourceUrl === targetUrl) {
  console.error('🛑 SOURCE_DATABASE_URL and TARGET_DATABASE_URL are identical — nothing to import.');
  process.exit(1);
}

const source = createPrismaClient(sourceUrl);
const target = createPrismaClient(targetUrl);

async function main() {
  console.log(`📋 Importing "${EVENT_SLUG}" from source DB into target DB${isDryRun ? ' [dry run]' : ''}...\n`);

  const sourceEvent = await source.event.findUnique({
    where: { slug: EVENT_SLUG },
    include: { venue: true },
  });

  if (!sourceEvent) {
    throw new Error(`Source event "${EVENT_SLUG}" not found — nothing to import.`);
  }

  const existingTarget = await target.event.findUnique({ where: { slug: EVENT_SLUG } });
  if (existingTarget) {
    console.log(`✓  "${EVENT_SLUG}" already exists on target (id ${existingTarget.id}) — will sync fields.`);
  } else {
    console.log(`+  "${EVENT_SLUG}" not found on target — will create.`);
  }

  // ─── Venue ────────────────────────────────────────────────
  let targetVenueId = null;
  if (sourceEvent.venue) {
    const v = sourceEvent.venue;
    const existingVenue = await target.venue.findFirst({
      where: { name: v.name, city: v.city },
    });
    if (existingVenue) {
      targetVenueId = existingVenue.id;
      console.log(`✓  Venue "${v.name}, ${v.city}" already exists on target (id ${existingVenue.id})`);
    } else {
      console.log(`+  Venue "${v.name}, ${v.city}"${isDryRun ? ' (would create)' : ''}`);
      if (!isDryRun) {
        const created = await target.venue.create({
          data: {
            name: v.name,
            address: v.address,
            city: v.city,
            state: v.state,
            zip: v.zip,
            country: v.country,
            website: v.website,
            mapUrl: v.mapUrl,
            parkingInfo: v.parkingInfo,
            accessibilityInfo: v.accessibilityInfo,
            wifiNetwork: v.wifiNetwork,
            wifiPassword: v.wifiPassword,
            emergencyContact: v.emergencyContact,
            floorPlanUrl: v.floorPlanUrl,
          },
        });
        targetVenueId = created.id;
      }
    }
  }

  // ─── Event ────────────────────────────────────────────────
  // Strip identity / relation fields we replace for the target venue.
  const {
    id,
    createdAt,
    updatedAt,
    venueId,
    venue,
    ...eventFields
  } = sourceEvent;
  void id;
  void createdAt;
  void updatedAt;
  void venueId;
  void venue;

  const eventData = { ...eventFields, venueId: targetVenueId };

  console.log(
    `\n${existingTarget ? '~  Updating' : '+  Creating'} event "${sourceEvent.name}" (${sourceEvent.status}, ` +
      `${sourceEvent.startDate.toISOString().slice(0, 10)} – ${sourceEvent.endDate.toISOString().slice(0, 10)})` +
      `${isDryRun ? ' (dry run)' : ''}`
  );

  let targetEventId = existingTarget?.id ?? null;
  if (!isDryRun) {
    const upserted = await target.event.upsert({
      where: { slug: EVENT_SLUG },
      create: eventData,
      update: eventData,
    });
    targetEventId = upserted.id;
  }

  if (!targetEventId) {
    console.log(
      '\n(dry run, event does not exist on target yet — skipping track/session preview, nothing to diff against)'
    );
    console.log(`\n✅ Done (dry run, nothing written).`);
    return;
  }

  // ─── Tracks ───────────────────────────────────────────────
  console.log('\n🎯 Syncing tracks...');
  const sourceTracks = await source.track.findMany({ where: { eventId: sourceEvent.id } });
  const targetTracks = await target.track.findMany({ where: { eventId: targetEventId } });
  const trackNameToTargetId = new Map(targetTracks.map((t) => [t.name, t.id]));
  const sourceTrackIdToTargetId = new Map();

  for (const t of sourceTracks) {
    let targetId = trackNameToTargetId.get(t.name);
    if (targetId) {
      console.log(`✓  Track "${t.name}" already exists on target`);
    } else {
      console.log(`+  Track "${t.name}"${isDryRun ? ' (would create)' : ''}`);
      if (!isDryRun) {
        const created = await target.track.create({
          data: { eventId: targetEventId, name: t.name, description: t.description, color: t.color },
        });
        targetId = created.id;
        trackNameToTargetId.set(t.name, targetId);
      }
    }
    sourceTrackIdToTargetId.set(t.id, targetId ?? null);
  }

  // ─── Sessions ─────────────────────────────────────────────
  // Raw query: see DRIFT NOTE above — only selects columns that exist
  // on the source (dev/staging) Session table today.
  console.log('\n🎟️  Syncing sessions...');
  const sourceSessions = await source.$queryRaw`
    SELECT id, "trackId", "roomId", title, description, "speakerName", "speakerTitle",
           "speakerCompany", "speakerBio", "speakerPhoto", "speakerXHandle", "speakerLinkedin",
           "startTime", "endTime", "capacityOverride", "sessionType", "slidesUrl", "recordingUrl",
           "isPublished"
    FROM "Session" WHERE "eventId" = ${sourceEvent.id}
    ORDER BY "startTime"
  `;

  for (const s of sourceSessions) {
    const targetTrackId = s.trackId ? sourceTrackIdToTargetId.get(s.trackId) ?? null : null;
    assertSeedSpeakerCompanyAllowed(s.speakerCompany, {
      label: s.title,
      bio: s.speakerBio,
    });
    const data = {
      eventId: targetEventId,
      trackId: targetTrackId,
      title: s.title,
      description: s.description,
      speakerName: s.speakerName,
      speakerTitle: s.speakerTitle,
      speakerCompany: s.speakerCompany,
      speakerBio: s.speakerBio,
      speakerPhoto: s.speakerPhoto,
      speakerXHandle: s.speakerXHandle,
      speakerLinkedin: s.speakerLinkedin,
      startTime: s.startTime,
      endTime: s.endTime,
      capacityOverride: s.capacityOverride,
      sessionType: s.sessionType,
      slidesUrl: s.slidesUrl,
      recordingUrl: s.recordingUrl,
      isPublished: s.isPublished,
    };

    const existingSession = await target.session.findFirst({
      where: { eventId: targetEventId, title: s.title, startTime: s.startTime },
    });

    if (existingSession) {
      console.log(`✓  Session "${s.title}" already exists on target — syncing`);
      if (!isDryRun) await target.session.update({ where: { id: existingSession.id }, data });
    } else {
      console.log(`+  Session "${s.title}"${isDryRun ? ' (would create)' : ''}`);
      if (!isDryRun) await target.session.create({ data });
    }
  }

  console.log(`\n✅ Done${isDryRun ? ' (dry run, nothing written)' : ''}.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await source.$disconnect();
    await target.$disconnect();
  });
