/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Meetup recordings → past VIRTUAL events.
 *
 * A deployment's Meetup group records online sessions to a public YouTube
 * channel. Each recording becomes a COMPLETED Event (eventType VIRTUAL,
 * eventFormat VIRTUAL) with one published Session and a VirtualSession that
 * carries the YouTube id, so it lands in the events archive with its
 * thumbnail and gets a recording-first event page.
 *
 * Same shape as the Meetup schedule sync (src/lib/meetup.ts + meetup-history.ts):
 *
 * 1. Backfill the reviewed seed list (prisma/seed-data/meetup-recordings.json),
 *    create-only, exactly like backfillHostedMeetupHistory.
 * 2. Pull the channel RSS + Meetup past events and match them with the
 *    matcher (./source/recordings.mjs — title overlap ≥ 0.6 with ≥ 2 shared
 *    tokens, video published 0–45 days after an ONLINE event). Create an
 *    event for every new match. The group and channel come from the caller;
 *    a missing one fails the run.
 *
 * ADD-ONLY, keyed by youtubeId (VirtualSession.youtubeVideoId). An existing
 * recording event is never rewritten or deleted, so organizer edits always
 * win. To hide one, set the event CANCELLED or PRIVATE — deleting it lets the
 * next run add it back, same as removing a row from the reviewed seed.
 *
 * CANNOT-EVALUATE IS A FAILURE. Any fetch or parse problem throws a
 * ContentSyncError before a single write; it is never reported as "no new
 * recordings".
 */
import type { EventType, EventFormat, PrismaClient, SessionType } from "@prisma/client";
import seed from "../../../prisma/seed-data/meetup-recordings.json";
import { slugify } from "../slug";
import {
  isYoutubeId,
  youtubeThumbnailUrl,
  youtubeWatchUrl,
} from "../recording-event";
import { ContentSyncError } from "./source/errors.mjs";
import {
  syncRecordings,
  normalizeMeetupUrl,
  TIME_ZONE,
  assertMeetupGroup,
  youtubeRssUrlForChannel,
} from "./source/recordings.mjs";
import { wallClockToEpoch } from "./source/tz.mjs";

export { describeError } from "./source/errors.mjs";

export type RecordingFormat = "Lunch and learn" | "Workshop";

export interface MeetupRecording {
  youtubeId: string;
  title: string;
  format: RecordingFormat;
  /** YYYY-MM-DD, America/New_York. */
  recordedOn: string;
  durationMinutes: number | null;
  presenter: { name: string; affiliation?: string | null } | null;
  summary: string;
  meetupUrl: string;
  materials?: { label: string; url: string } | null;
}

export const MEETUP_RECORDINGS_SEED: readonly MeetupRecording[] = (
  seed as { recordings: MeetupRecording[] }
).recordings;

/** Env flag that turns the sync on for a deployment (name only, not a secret). */
export const MEETUP_RECORDINGS_SYNC_ENV = "MEETUP_RECORDINGS_SYNC_ENABLED";
/** Meetup group urlname. Required when a sync actually runs. Not a secret. */
export const MEETUP_RECORDINGS_GROUP_ENV = "MEETUP_RECORDINGS_GROUP";
/** YouTube channel id (UC + 22 characters). Required when a sync actually runs. */
export const MEETUP_RECORDINGS_CHANNEL_ENV = "MEETUP_RECORDINGS_YOUTUBE_CHANNEL_ID";

export function isMeetupRecordingsSyncEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return ["1", "true", "yes"].includes((env[MEETUP_RECORDINGS_SYNC_ENV] ?? "").trim().toLowerCase());
}

/** Lunch and learns start at noon ET; the page shows the date, not the time. */
const START_HOUR = 12;
const DEFAULT_DURATION_MINUTES = 60;
const SLUG_TITLE_MAX = 60;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function recordingStart(recordedOn: string): Date {
  const m = recordedOn.match(DATE);
  if (!m) throw new ContentSyncError("FILE_BAD_SHAPE", { source: "recordings", field: "recordedOn" });
  return new Date(
    wallClockToEpoch(
      { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), h: START_HOUR, mi: 0, s: 0 },
      TIME_ZONE,
    ),
  );
}

/** `vibe-coding-for-business-users-2026-08-25` — readable and stable. */
export function recordingEventSlug(recording: Pick<MeetupRecording, "title" | "recordedOn">): string {
  // Drop apostrophes ("Meta's" → "metas") and cut on a word boundary.
  let title = slugify(recording.title.replace(/['\u2019]/g, ""));
  if (title.length > SLUG_TITLE_MAX) {
    const cut = title.lastIndexOf("-", SLUG_TITLE_MAX);
    title = title.slice(0, cut > 0 ? cut : SLUG_TITLE_MAX);
  }
  title = title.replace(/-+$/, "");
  return `${title || "recording"}-${recording.recordedOn}`;
}

/** Deterministic fallback when the readable slug is already taken. */
export function recordingEventFallbackSlug(recording: Pick<MeetupRecording, "title" | "recordedOn" | "youtubeId">): string {
  return `${recordingEventSlug(recording)}-${slugify(recording.youtubeId) || "yt"}`;
}

/** Shape check for one recording, seed or sync. Throws, never skips. */
export function assertRecording(value: unknown, index: number): MeetupRecording {
  const bad = (field: string) =>
    new ContentSyncError("FILE_BAD_SHAPE", { source: "recordings", field, index });
  if (!value || typeof value !== "object" || Array.isArray(value)) throw bad("row");
  const r = value as Record<string, unknown>;
  if (!isYoutubeId(r.youtubeId)) throw bad("youtubeId");
  if (typeof r.title !== "string" || !r.title.trim()) throw bad("title");
  if (r.format !== "Lunch and learn" && r.format !== "Workshop") throw bad("format");
  if (typeof r.recordedOn !== "string" || !DATE.test(r.recordedOn)) throw bad("recordedOn");
  if (r.durationMinutes !== null && !(Number.isInteger(r.durationMinutes) && (r.durationMinutes as number) > 0)) {
    throw bad("durationMinutes");
  }
  if (r.presenter !== null) {
    const p = r.presenter as Record<string, unknown> | undefined;
    if (!p || typeof p !== "object" || typeof p.name !== "string" || !p.name.trim()) throw bad("presenter");
  }
  if (typeof r.summary !== "string" || !r.summary.trim()) throw bad("summary");
  if (typeof r.meetupUrl !== "string" || !normalizeMeetupUrl(r.meetupUrl)) throw bad("meetupUrl");
  if (r.materials != null) {
    const m = r.materials as Record<string, unknown>;
    if (typeof m.url !== "string" || !/^https:\/\//.test(m.url)) throw bad("materials");
  }
  return value as MeetupRecording;
}

/**
 * The nested Event create for one recording. Pure — unit tested directly.
 * Event → one published Session → VirtualSession(youtubeVideoId), so the
 * directory's existing replay query and the recap page both see it.
 */
export function recordingEventCreateData(recording: MeetupRecording, slug: string) {
  const start = recordingStart(recording.recordedOn);
  const minutes = recording.durationMinutes ?? DEFAULT_DURATION_MINUTES;
  const end = new Date(start.getTime() + minutes * 60_000);
  const watchUrl = youtubeWatchUrl(recording.youtubeId);
  const sessionType: SessionType = recording.format === "Workshop" ? "WORKSHOP" : "TALK";
  const eventType: EventType = "VIRTUAL";
  const eventFormat: EventFormat = "VIRTUAL";
  return {
    name: recording.title,
    slug,
    description: recording.summary,
    startDate: start,
    endDate: end,
    timezone: TIME_ZONE,
    status: "COMPLETED" as const,
    scheduleStatus: "PUBLISHED" as const,
    visibility: "PUBLIC" as const,
    eventType,
    eventFormat,
    bannerUrl: youtubeThumbnailUrl(recording.youtubeId),
    websiteUrl: normalizeMeetupUrl(recording.meetupUrl),
    agentEnabled: false,
    sessions: {
      create: [
        {
          title: recording.title,
          description: recording.summary,
          speakerName: recording.presenter?.name ?? null,
          speakerCompany: recording.presenter?.affiliation ?? null,
          startTime: start,
          endTime: end,
          sessionType,
          tags: [recording.format],
          recordingUrl: watchUrl,
          slidesUrl: recording.materials?.url ?? null,
          isPublished: true,
          virtualSession: {
            create: {
              provider: "YOUTUBE_LIVE" as const,
              youtubeVideoId: recording.youtubeId,
              recordingUrl: watchUrl,
              status: "ENDED" as const,
            },
          },
        },
      ],
    },
  };
}

/**
 * The Prisma surface the sync touches. Passed in rather than imported:
 * `@/lib/db` is server-only, and scripts/sync-meetup-recordings.ts runs this
 * module under tsx with its own client.
 */
export type MeetupRecordingsTx = Pick<PrismaClient, "event" | "virtualSession" | "$executeRaw">;
export type MeetupRecordingsDb = MeetupRecordingsTx & Pick<PrismaClient, "$transaction">;
type Db = MeetupRecordingsDb;
type Tx = MeetupRecordingsTx;

/**
 * Transaction-scoped Postgres advisory lock key for this sync (an arbitrary,
 * stable bigint). Overlapping cron/admin runs serialize on it, so the
 * youtubeId existence re-check inside the transaction is authoritative even
 * though VirtualSession.youtubeVideoId has no unique constraint.
 */
export const MEETUP_RECORDINGS_LOCK_KEY = "7240118930526410";

/** Interactive-transaction limits: nine nested creates are well inside these. */
const TX_OPTIONS = { maxWait: 15_000, timeout: 60_000 } as const;

export interface RecordingWriteResult {
  created: Array<{ youtubeId: string; slug: string; title: string }>;
  /** Already present (by youtubeId) — never touched. */
  existing: string[];
}

/** youtubeIds that already have a recording event, with what the matcher needs. */
async function knownRecordings(db: Tx) {
  const rows = await db.virtualSession.findMany({
    where: { youtubeVideoId: { not: null } },
    select: {
      youtubeVideoId: true,
      session: { select: { event: { select: { websiteUrl: true, startDate: true } } } },
    },
  });
  return rows
    .filter((row) => isYoutubeId(row.youtubeVideoId))
    .map((row) => ({
      youtubeId: row.youtubeVideoId as string,
      meetupUrl: row.session.event.websiteUrl ?? undefined,
      recordedOn: row.session.event.startDate.toISOString().slice(0, 10),
    }));
}

type PlannedCreate = { recording: MeetupRecording; slug: string };

/** Reads only: which recordings are missing, and the slug each would get. */
async function planRecordingEvents(
  db: Tx,
  recordings: readonly MeetupRecording[],
): Promise<{ toCreate: PlannedCreate[]; existing: string[] }> {
  const ids = recordings.map((r) => r.youtubeId);
  const present = new Set(
    (
      await db.virtualSession.findMany({
        where: { youtubeVideoId: { in: ids } },
        select: { youtubeVideoId: true },
      })
    ).map((row) => row.youtubeVideoId),
  );

  const toCreate: PlannedCreate[] = [];
  const existing: string[] = [];
  const seen = new Set<string>();
  const plannedSlugs = new Set<string>();
  for (const recording of recordings) {
    if (seen.has(recording.youtubeId)) continue;
    seen.add(recording.youtubeId);
    if (present.has(recording.youtubeId)) {
      existing.push(recording.youtubeId);
      continue;
    }

    let slug = recordingEventSlug(recording);
    const taken = async (candidate: string) =>
      plannedSlugs.has(candidate) ||
      (await db.event.findUnique({ where: { slug: candidate }, select: { id: true } })) !== null;
    if (await taken(slug)) slug = recordingEventFallbackSlug(recording);
    if (await taken(slug)) {
      throw new ContentSyncError("SLUG_TAKEN", { source: "recordings", field: "slug" });
    }
    plannedSlugs.add(slug);
    toCreate.push({ recording, slug });
  }
  return { toCreate, existing };
}

function toResult(plan: { toCreate: PlannedCreate[]; existing: string[] }): RecordingWriteResult {
  return {
    created: plan.toCreate.map(({ recording, slug }) => ({
      youtubeId: recording.youtubeId,
      slug,
      title: recording.title,
    })),
    existing: plan.existing,
  };
}

/**
 * Create an event for every recording whose youtubeId is not in the database.
 * Create-only and idempotent: a second run with the same input writes nothing.
 *
 * All-or-nothing: every row is validated first, then the whole batch is
 * written in one transaction that holds MEETUP_RECORDINGS_LOCK_KEY and
 * re-checks existing youtubeIds under that lock. Any error rolls back every
 * create, and two overlapping runs can never both insert the same video.
 * `dryRun` computes the same plan (including slugs) with reads only.
 */
export async function createMissingRecordingEvents(
  recordings: readonly MeetupRecording[],
  { db, dryRun = false }: { db: Db; dryRun?: boolean },
): Promise<RecordingWriteResult> {
  recordings.forEach((r, i) => assertRecording(r, i));
  if (dryRun) return toResult(await planRecordingEvents(db, recordings));

  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(7240118930526410)`;
    const plan = await planRecordingEvents(tx, recordings);
    for (const { recording, slug } of plan.toCreate) {
      await tx.event.create({ data: recordingEventCreateData(recording, slug) });
    }
    return toResult(plan);
  }, TX_OPTIONS);
}

export interface MeetupRecordingsSyncResult {
  dryRun: boolean;
  /** Seed rows inserted this run; 0 once the backfill is complete. */
  backfilled: RecordingWriteResult["created"];
  /** New channel videos matched to Meetup events and inserted this run. */
  added: RecordingWriteResult["created"];
  /** Public videos that matched no ONLINE Meetup event (talks, promos, …). */
  unmatched: Array<{ youtubeId: string; reason: string }>;
}

/**
 * Backfill the reviewed seed and add new matched channel videos. Shared by
 * /api/meetup/recordings-sync (Vercel Cron) and scripts/sync-meetup-recordings.ts.
 *
 * Order matters: validate the seed, fetch and match (reads only — a
 * ContentSyncError here leaves the database untouched, seed included), then
 * write seed + matches together in one locked transaction.
 */
export async function syncMeetupRecordings({
  db,
  dryRun = false,
  fetchImpl,
  seedRecordings = MEETUP_RECORDINGS_SEED,
  meetupGroup = process.env[MEETUP_RECORDINGS_GROUP_ENV],
  youtubeChannelId = process.env[MEETUP_RECORDINGS_CHANNEL_ENV],
}: {
  db: Db;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  seedRecordings?: readonly MeetupRecording[];
  meetupGroup?: string;
  youtubeChannelId?: string;
}): Promise<MeetupRecordingsSyncResult> {
  // Fail before any read or write. An unset group or channel is not an
  // empty match list, and it must not fall back to some other install.
  // Empty string fails the same shape check as a missing value.
  const group = assertMeetupGroup(meetupGroup ?? "");
  const channelId = youtubeChannelId ?? "";
  youtubeRssUrlForChannel(channelId);

  seedRecordings.forEach((r, i) => assertRecording(r, i));

  // What the matcher treats as already published: the database plus the seed
  // (inserted in the same transaction below), so the matcher never re-adds a
  // seed video or reuses a seed row's Meetup event.
  const known = await knownRecordings(db);
  const knownIds = new Set(known.map((r) => r.youtubeId));
  const previous = {
    recordings: [...known, ...seedRecordings.filter((r) => !knownIds.has(r.youtubeId))],
  };
  for (const r of previous.recordings) knownIds.add(r.youtubeId);

  // Throws ContentSyncError on any fetch/parse failure — nothing is written.
  const { payload, unmatched } = await syncRecordings({
    previous,
    fetchImpl,
    meetupGroup: group,
    youtubeChannelId: channelId,
  });
  const fresh = (payload.recordings as MeetupRecording[]).filter(
    (r) => r && !knownIds.has(r.youtubeId),
  );

  const seedIds = new Set(seedRecordings.map((r) => r.youtubeId));
  const written = await createMissingRecordingEvents([...seedRecordings, ...fresh], {
    db,
    dryRun,
  });

  return {
    dryRun,
    backfilled: written.created.filter((c) => seedIds.has(c.youtubeId)),
    added: written.created.filter((c) => !seedIds.has(c.youtubeId)),
    unmatched,
  };
}
