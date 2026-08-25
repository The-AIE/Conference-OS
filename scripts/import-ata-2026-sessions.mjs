/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * import-ata-2026-sessions.mjs
 *
 * Idempotent importer for the 64 real All Things AI 2026 sessions
 * (sourced from allthingsai.org's sessions-data.ts) into the
 * COMPLETED "all-things-ai-2026" event (Mar 23-24 2026) already
 * present in conference-os. Upserts Session rows keyed on the unique
 * Session.slug column, so re-running is always safe.
 *
 * SOURCE: reads ALL_SESSIONS_2026 directly out of allthingsai-org's
 * sessions-data.ts (63 literal object entries across 14 concatenated
 * per-block arrays) via a tsx subprocess (extract-ata-2026-source.mjs)
 * — never hand-copied. If that sibling repo isn't present on this
 * machine, falls back to the cached extraction checked in at
 * prisma/seed-data/sessions-2026.json (kept in sync by the same
 * extraction path; see that file's header).
 *
 * TARGET EVENT: this importer ONLY ever touches the event whose slug
 * is exactly "all-things-ai-2026" (the COMPLETED Mar 23-24 2026
 * event). It looks that event up and refuses to run if it isn't
 * found — it never creates an event and never falls back to any
 * other slug (in particular, it will never touch
 * "all-things-ai-2027", the staged April 2027 event with its own 12
 * sessions).
 *
 * FIELD MAPPING / JUDGMENT CALLS:
 *   - day -> real event date: monday -> 2026-03-23, tuesday ->
 *     2026-03-24. The per-record `date` string in the source data is
 *     IGNORED — one record (building-agents-with-granite) carries a
 *     stale "March 18, 2026" even though day="monday" says otherwise.
 *     See scripts/ata-2026-mapping.mjs for the full rationale and
 *     scripts/import-ata-2026-sessions.test.mjs for the regression
 *     test pinning this behavior.
 *   - time range -> startTime/endTime, always America/New_York
 *     (-04:00, correct for both event days) — see
 *     scripts/ata-2026-mapping.mjs.
 *   - track -> Track rows are find-or-created on the target event by
 *     (eventId, name); source track strings are used verbatim
 *     (trimmed) as track names, matching how the source site already
 *     presents them (session-format labels like "Keynote"/"Workshop"
 *     alongside the six real content tracks).
 *   - type -> SessionType: workshop->WORKSHOP, keynote->KEYNOTE,
 *     session->TALK, deep-thoughts->TALK, demo->TALK,
 *     lightning->LIGHTNING, social->NETWORKING. deep-thoughts and demo
 *     both fold into TALK because the Prisma SessionType enum has no
 *     DEMO/DEEP_THOUGHTS value. lightning/social are mapped for
 *     forward-compatibility with the source type union even though 0
 *     of the 64 current sessions use them.
 *   - speakers[] -> one SessionSpeaker row per speaker (displayOrder =
 *     array index), replaced wholesale on every update (cheap and
 *     trivially idempotent for at-most-3-speaker sessions). speakers[0]
 *     also populates the denormalized Session.speakerName/Title/
 *     Company/Bio/Photo/Linkedin convenience fields (speakerName joins
 *     every speaker's name with " & " when there's more than one).
 *     JUDGMENT CALL: sessions-data.ts almost never carries
 *     imageUrl/linkedinUrl on its embedded SessionSpeaker entries (see
 *     recon: declared in the interface but "never used"), yet prod
 *     already has real speaker headshots/LinkedIn URLs enriched in by
 *     an earlier pass. So for imageUrl/linkedinUrl specifically, a
 *     missing source value falls back to whatever is already on the
 *     existing row/session instead of being nulled out — every other
 *     re-run must not erase that enrichment. New sessions simply get
 *     no photo/LinkedIn, matching the source exactly.
 *   - tags, slideCount, slidesBaseUrl, recordingUrl -> copied as-is;
 *     downloadUrl -> slidesUrl (falls back to slidesBaseUrl when a
 *     session has slides but no direct download link).
 *   - isPublished is always set to true (all 64 are archived, public
 *     sessions from a COMPLETED event).
 *   - Room is deliberately NOT touched by this importer — it isn't
 *     part of the field mapping this script owns. On update, roomId is
 *     simply omitted from the write so any existing value is left
 *     alone; new sessions are created with no room.
 *
 * SAFETY: DATABASE_URL must be set explicitly by the caller (this
 * script does not read .env files, per repo convention — local .env
 * points at a different database than prod).
 *
 * Usage:
 *   DATABASE_URL="<url>" node scripts/import-ata-2026-sessions.mjs --dry-run
 *   DATABASE_URL="<url>" node scripts/import-ata-2026-sessions.mjs
 *
 * Optional: ATA_SOURCE_PATH=/custom/path/to/sessions-data.ts to
 * override the default sibling-repo source location.
 *
 * Live extraction is not a provenance source. Company and identity
 * values loaded from ATA_SOURCE_PATH are fail-closed against the
 * committed cache on the real-content manifest
 * (prisma/seed-data/sessions-2026.json) — the live file is never
 * listed there and is never passed as sourcePath (#1480). Refreshing
 * with genuinely NEW archive content (a speaker or talk that is not
 * already in the committed cache) requires updating
 * prisma/seed-data/sessions-2026.json FIRST, then importing. Every
 * published identity value must be reviewable in the repo (#1475).
 * importProgram validates the entire source set BEFORE any Track
 * create, so a provenance/required-column refusal persists ZERO
 * lookup rows (#1509). The write-loop try/catch records unexpected
 * write errors; it does not swallow validation refusals.
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { isMainModule } from "./lib/is-main.mjs";
import { createPrismaClient } from "./lib/prisma-client.mjs";
import {
  assertRealArchiveCompanyAllowed,
  assertRealArchiveTextAllowed,
  assertRequiredArchiveValue,
} from "./lib/seed-fixture-guards.mjs";
import {
  mapSessionType,
  normalizeTrack,
  parseSessionTime,
} from './ata-2026-mapping.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDryRun = process.argv.includes('--dry-run');

const EVENT_SLUG = 'all-things-ai-2026';
const FORBIDDEN_SLUG = 'all-things-ai-2027'; // staged 2027 event — never touch

export const DEFAULT_SOURCE_PATH =
  '/Users/mrhinkle/allthingsai-org/client/src/lib/sessions-data.ts';
/** Manifest-listed committed cache. Live ATA_SOURCE_PATH values are
 *  fail-closed against this file — never against the live TS (#1480). */
export const ATA_2026_ARCHIVE_SOURCE_PATH = "prisma/seed-data/sessions-2026.json";
const CACHE_PATH = path.join(__dirname, '..', ATA_2026_ARCHIVE_SOURCE_PATH);
const EXTRACT_SCRIPT = path.join(__dirname, 'extract-ata-2026-source.mjs');

let prisma;

/**
 * Load the 2026 program. Prefers a live ATA_SOURCE_PATH / sibling-repo
 * TypeScript module when present, else the committed cache. Provenance
 * is always the cache: importSessionRecord never passes the live path
 * as sourcePath (#1480).
 */
export function loadSourceSessions(
  sourcePath = process.env.ATA_SOURCE_PATH || DEFAULT_SOURCE_PATH
) {
  if (fs.existsSync(sourcePath)) {
    try {
      const out = execFileSync('npx', ['tsx', EXTRACT_SCRIPT, sourcePath], {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024 * 20,
      });
      const sessions = JSON.parse(out);
      console.log(`Loaded ${sessions.length} sessions live from ${sourcePath}`);
      return sessions;
    } catch (err) {
      console.warn(
        `Live extraction from ${sourcePath} failed (${err.message.split('\n')[0]}); falling back to cached copy.`
      );
    }
  } else {
    console.warn(`Source repo not found at ${sourcePath}; falling back to cached copy.`);
  }
  const sessions = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
  console.log(`Loaded ${sessions.length} sessions from cached copy ${CACHE_PATH}`);
  return sessions;
}

function sameArray(a, b) {
  const x = a ?? [];
  const y = b ?? [];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function sessionDiffers(existing, desired) {
  return (
    existing.title !== desired.title ||
    (existing.description ?? null) !== (desired.description ?? null) ||
    (existing.trackId ?? null) !== (desired.trackId ?? null) ||
    (existing.speakerName ?? null) !== (desired.speakerName ?? null) ||
    (existing.speakerTitle ?? null) !== (desired.speakerTitle ?? null) ||
    (existing.speakerCompany ?? null) !== (desired.speakerCompany ?? null) ||
    (existing.speakerBio ?? null) !== (desired.speakerBio ?? null) ||
    (existing.speakerPhoto ?? null) !== (desired.speakerPhoto ?? null) ||
    (existing.speakerLinkedin ?? null) !== (desired.speakerLinkedin ?? null) ||
    existing.startTime.getTime() !== desired.startTime.getTime() ||
    existing.endTime.getTime() !== desired.endTime.getTime() ||
    existing.sessionType !== desired.sessionType ||
    !sameArray(existing.tags, desired.tags) ||
    (existing.slideCount ?? 0) !== (desired.slideCount ?? 0) ||
    (existing.slidesBaseUrl ?? null) !== (desired.slidesBaseUrl ?? null) ||
    (existing.slidesUrl ?? null) !== (desired.slidesUrl ?? null) ||
    (existing.recordingUrl ?? null) !== (desired.recordingUrl ?? null) ||
    existing.isPublished !== desired.isPublished
  );
}

function speakersDiffer(existingRows, desiredRows) {
  if (existingRows.length !== desiredRows.length) return true;
  return existingRows.some((row, i) => {
    const d = desiredRows[i];
    return (
      row.name !== d.name ||
      (row.title ?? null) !== (d.title ?? null) ||
      (row.company ?? null) !== (d.company ?? null) ||
      (row.imageUrl ?? null) !== (d.imageUrl ?? null) ||
      (row.linkedinUrl ?? null) !== (d.linkedinUrl ?? null) ||
      (row.bio ?? null) !== (d.bio ?? null) ||
      row.displayOrder !== d.displayOrder
    );
  });
}

/**
 * Per-record provenance / required-column validation plus mapping
 * checks that can throw. Pure — no Prisma. importProgram runs this
 * over the entire source set BEFORE any Track create so a refusal
 * persists ZERO lookup rows (#1509). importSessionRecord still calls
 * it so a direct write cannot skip the guard.
 */
export function validateSessionRecord(sx) {
  const { start, end } = parseSessionTime(sx.day, sx.time);
  const trackName = normalizeTrack(sx.track);
  const sessionType = mapSessionType(sx.type);
  const speakers = sx.speakers ?? [];
  const primary = speakers[0];
  // Guard each live-source identity value before any write. Joined
  // speakerName strings do not occur in sessions-2026.json, so build
  // the join from the guarded per-speaker names — never pass the
  // join to a provenance assert (#1475).
  const guardedSpeakers = speakers.map((sp) => ({
    name: assertRealArchiveTextAllowed(sp.name, {
      sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
      label: sx.title,
    }),
    title: assertRealArchiveTextAllowed(sp.title ?? null, {
      sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
      label: sx.title,
    }),
  }));
  for (const row of guardedSpeakers) {
    assertRequiredArchiveValue(row.name, {
      field: "SessionSpeaker.name",
      sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
      label: sx.title,
    });
  }

  // Persist the assert *return*, not the local. Local seeding only: the
  // ordinary after-read / before-write race is accepted.
  // Real ATA 2026 archive — company writes are allowed by provenance
  // (manifest-listed committed cache), not the fictional-company allowlist
  // (#1469). Live ATA_SOURCE_PATH values are checked against that cache,
  // never against the live file (#1480).
  const desired = {
    title: assertRealArchiveTextAllowed(sx.title, {
      sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
      label: sx.title,
    }),
    description: assertRealArchiveTextAllowed(sx.description ?? null, {
      sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
      label: sx.title,
      kind: "description",
    }),
    speakerTitle: assertRealArchiveTextAllowed(primary?.title ?? null, {
      sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
      label: sx.title,
    }),
    speakerCompany: assertRealArchiveCompanyAllowed(primary?.company ?? null, {
      sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
      label: sx.title,
    }),
    speakerBio: assertRealArchiveTextAllowed(primary?.bio ?? null, {
      sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
      label: sx.title,
      kind: "bio",
    }),
  };
  assertRequiredArchiveValue(desired.title, {
    field: "Session.title",
    sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
    label: sx.title,
  });
  const speakerIdentity = speakers.map((sp) => ({
    company: assertRealArchiveCompanyAllowed(sp.company ?? null, {
      sourcePath: "prisma/seed-data/sessions-2026.json",
      label: sx.title,
    }),
    bio: assertRealArchiveTextAllowed(sp.bio ?? null, {
      sourcePath: "prisma/seed-data/sessions-2026.json",
      label: sx.title,
      kind: "bio",
    }),
  }));
  return {
    start,
    end,
    trackName,
    sessionType,
    speakers,
    primary,
    guardedSpeakers,
    desired,
    speakerIdentity,
  };
}

export async function importSessionRecord({
  prisma,
  session: sx,
  event,
  isDryRun,
  trackIdByName,
  stats,
}) {
  const {
    start,
    end,
    trackName,
    sessionType,
    speakers,
    primary,
    guardedSpeakers,
    desired: identity,
  } = validateSessionRecord(sx);
  const trackId = trackIdByName[trackName] ?? null;
  const speakerNameJoined =
    guardedSpeakers.map((sp) => sp.name).join(' & ') || null;

  const existing = await prisma.session.findUnique({
    where: { slug: sx.slug },
    include: { speakers: { orderBy: { displayOrder: 'asc' } } },
  });

  const desired = {
    ...identity,
    trackId,
    speakerName: speakerNameJoined,
    // fall back to whatever is already there — see the
    // "JUDGMENT CALL" note above the field-mapping docs
    speakerPhoto: primary?.imageUrl ?? existing?.speakerPhoto ?? null,
    speakerLinkedin: primary?.linkedinUrl ?? existing?.speakerLinkedin ?? null,
    startTime: start,
    endTime: end,
    sessionType,
    tags: sx.tags ?? [],
    slideCount: sx.slideCount ?? 0,
    slidesBaseUrl: sx.slidesBaseUrl ?? null,
    slidesUrl: sx.downloadUrl ?? sx.slidesBaseUrl ?? null,
    recordingUrl: sx.recordingUrl ?? null,
    isPublished: true,
  };
  const desiredSpeakers = speakers.map((sp, i) => {
    const existingRow = existing?.speakers?.[i];
    return {
      name: guardedSpeakers[i].name,
      title: guardedSpeakers[i].title,
      company: assertRealArchiveCompanyAllowed(sp.company ?? null, {
        sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
        label: sx.title,
      }),
      imageUrl: sp.imageUrl ?? existingRow?.imageUrl ?? null,
      linkedinUrl: sp.linkedinUrl ?? existingRow?.linkedinUrl ?? null,
      bio: assertRealArchiveTextAllowed(sp.bio ?? null, {
        sourcePath: ATA_2026_ARCHIVE_SOURCE_PATH,
        label: sx.title,
        kind: "bio",
      }),
      displayOrder: i,
    };
  });

  if (!existing) {
    stats.created++;
    console.log(`${isDryRun ? '[dry-run] would create' : '+ creating'} "${sx.title}" (${sx.slug})`);
    if (!isDryRun) {
      const saved = await prisma.session.create({
        data: { ...desired, eventId: event.id, slug: sx.slug },
      });
      if (desiredSpeakers.length) {
        await prisma.sessionSpeaker.createMany({
          data: desiredSpeakers.map((sp) => ({ ...sp, sessionId: saved.id })),
        });
      }
    }
    return;
  }

  const fieldsChanged = sessionDiffers(existing, desired);
  const speakersChanged = speakersDiffer(existing.speakers, desiredSpeakers);
  if (!fieldsChanged && !speakersChanged) {
    stats.unchanged++;
    return;
  }

  stats.updated++;
  const what = [fieldsChanged && 'fields', speakersChanged && 'speakers'].filter(Boolean).join('+');
  console.log(`${isDryRun ? '[dry-run] would update' : '~ updating'} "${sx.title}" (${sx.slug}) [${what}]`);
  if (!isDryRun) {
    await prisma.session.update({ where: { id: existing.id }, data: desired });
    if (speakersChanged) {
      await prisma.sessionSpeaker.deleteMany({ where: { sessionId: existing.id } });
      if (desiredSpeakers.length) {
        await prisma.sessionSpeaker.createMany({
          data: desiredSpeakers.map((sp) => ({ ...sp, sessionId: existing.id })),
        });
      }
    }
  }
}

async function main() {
  prisma ??= createPrismaClient();
  let host = '(unknown host)';
  try {
    host = new URL(process.env.DATABASE_URL || '').hostname;
  } catch {
    /* surfaced by Prisma below */
  }
  console.log(
    `Importing All Things AI 2026 sessions into ${host}${isDryRun ? ' [DRY RUN — no writes]' : ''}\n`
  );

  const sourceSessions = loadSourceSessions();
  if (sourceSessions.length !== 64) {
    console.warn(`⚠️  Expected 64 source sessions, found ${sourceSessions.length}.`);
  }
  const slugs = sourceSessions.map((s) => s.slug);
  if (new Set(slugs).size !== slugs.length) {
    throw new Error('Duplicate slugs found in source data — refusing to import.');
  }

  const event = await prisma.event.findUnique({ where: { slug: EVENT_SLUG } });
  if (!event) {
    throw new Error(
      `Event with slug "${EVENT_SLUG}" not found. This importer only targets the ` +
        `existing COMPLETED 2026 event and will never create one — verify prod state first.`
    );
  }
  if (event.slug === FORBIDDEN_SLUG) {
    // Can't actually happen given the findUnique above, but a hard
    // stop here documents the invariant this script must never violate.
    throw new Error(`Refusing to touch ${FORBIDDEN_SLUG}.`);
  }
  console.log(
    `Target event: "${event.name}" (${event.id}), status=${event.status}, slug=${event.slug}\n`
  );

  await importProgram(sourceSessions, { prisma, event, isDryRun });
}

/**
 * Tracks + sessions for a resolved target event. Whole-set validation
 * runs BEFORE any Track create so a refusal persists ZERO lookup rows
 * (#1509), mirroring importSponsors' guardedRoster in the 2025 importer.
 */
export async function importProgram(sourceSessions, options = {}) {
  const db = options.prisma ?? prisma;
  const dryRun = options.isDryRun ?? isDryRun;
  const event = options.event;
  if (!event?.id) {
    throw new Error("importProgram requires a target event");
  }

  // Whole-set provenance validation BEFORE any mutation, including
  // Track create: a refusal must not leave lookup rows (#1509).
  for (const sx of sourceSessions) {
    validateSessionRecord(sx);
  }

  // ── Tracks: find-or-create by (eventId, name) ──
  const trackNames = [...new Set(sourceSessions.map((s) => normalizeTrack(s.track)))];
  const trackIdByName = {};
  let tracksCreated = 0;
  for (const name of trackNames) {
    const existing = await db.track.findFirst({ where: { eventId: event.id, name } });
    if (existing) {
      trackIdByName[name] = existing.id;
      continue;
    }
    tracksCreated++;
    console.log(`${dryRun ? '[dry-run] would create' : '+ creating'} track "${name}"`);
    if (!dryRun) {
      const created = await db.track.create({ data: { eventId: event.id, name } });
      trackIdByName[name] = created.id;
    }
  }

  // ── Sessions: upsert by slug ──
  const stats = { created: 0, updated: 0, unchanged: 0 };
  const errors = [];

  for (const sx of sourceSessions) {
    try {
      await importSessionRecord({
        prisma: db,
        session: sx,
        event,
        isDryRun: dryRun,
        trackIdByName,
        stats,
      });
    } catch (err) {
      errors.push(`${sx.slug}: ${err.message}`);
    }
  }

  console.log(
    `\nSessions: ${stats.created} created, ${stats.updated} updated, ${stats.unchanged} unchanged ` +
      `(of ${sourceSessions.length} source records). Tracks: ${tracksCreated} created.`
  );

  if (!dryRun) {
    const finalCount = await db.session.count({ where: { eventId: event.id } });
    console.log(`Event "${EVENT_SLUG}" now has ${finalCount} sessions.`);
  }

  if (errors.length) {
    console.error(`\n❌ ${errors.length} session(s) failed to map/import:`);
    for (const e of errors) console.error(`   - ${e}`);
    process.exitCode = 1;
  } else {
    console.log(dryRun ? '\n✅ Dry run complete — no changes written.' : '\n✅ Import complete.');
  }

  return { stats, tracksCreated, errors };
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  prisma = createPrismaClient();
  main()
    .catch((err) => {
      console.error('❌ Import failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma?.$disconnect();
    });
}
