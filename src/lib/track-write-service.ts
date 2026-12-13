/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { appError } from "./errors";
import type { Prisma, Track } from "@prisma/client";
import { prisma } from "./db";
import { normalizeTrackName, readTrackName } from "./track-management";
import { isPrismaSerializationConflict, SERIALIZABLE_CONFLICT, withSerializableRetry } from "./prisma-retry";
import { auditedWriteResult, type PersistedAudit, type AuditedChange } from "./services/audited-write";

type Client = Prisma.TransactionClient;
export type TrackChanges = Partial<Pick<Track, "name" | "description" | "color" | "roomId" | "icon" | "marketingDescription" | "orderIndex" | "listed">>;
const include = { event: { select: { slug: true } } } as const;
type StoredTrack = Prisma.TrackGetPayload<{ include: typeof include }>;
type Audit = (tx: Client, row: Track, patch: TrackChanges, previous: TrackChanges) => Promise<unknown>;
type CreateAudit = (...args: Parameters<Audit>) => Promise<PersistedAudit | void>;

/** One deterministic collision predicate for all create/rename doors. */
export async function findNamedTrack(client: Pick<Client, "track">, eventId: string, name: string, excludeId?: string) {
  const tracks = await client.track.findMany({ where: { eventId }, orderBy: { id: "asc" } });
  return tracks.find(track => track.id !== excludeId && normalizeTrackName(track.name) === normalizeTrackName(name));
}

/** Preserve PostgreSQL's production case-insensitive preference matching. */
export function resolvePreferredTrack(client: Pick<Client, "track">, eventId: string, preference: string) {
  return client.track.findFirst({
    where: { eventId, name: { equals: preference, mode: "insensitive" } },
    orderBy: { id: "asc" }, select: { id: true },
  });
}

async function serializable<T>(work: (tx: Client) => Promise<T>): Promise<T> {
  try {
    return await withSerializableRetry(work, { classifier: "driver" });
  } catch (error) {
    if (isPrismaSerializationConflict(error, "driver")) {
      throw Object.assign(appError(SERIALIZABLE_CONFLICT.code), { status: SERIALIZABLE_CONFLICT.status });
    }
    throw error;
  }
}

export async function createTrackRecord<Row = Track>(eventId: string, input: TrackChanges & { name: string }, options: { idempotent?: boolean; audit?: CreateAudit; project?: (row: Track) => Row } = {}) {
  const data = { ...input, name: readTrackName(input.name) };
  const prepare = (row: Track, slug: string, created: boolean, mutation?: { audit: PersistedAudit | void; changed: AuditedChange["changed"] }) => {
    const business = { row: options.project ? options.project(row) : row as unknown as Row, slug, created };
    // Only a caller's small projection is validated under the lock; full legacy rows wait for commit.
    return options.project ? auditedWriteResult(business, mutation) : { business, mutation };
  };
  const result = await serializable(async tx => {
    const event = await tx.event.findUnique({ where: { id: eventId }, select: { slug: true } });
    if (!event) throw appError("ERR_API_002", { message: "Event not found" });
    const existing = await findNamedTrack(tx, eventId, data.name);
    if (existing) {
      if (!options.idempotent) throw appError("ERR_API_006", { message: "Track name already exists in this event" });
      return prepare(existing, event.slug, false);
    }
    const persisted = { ...data, eventId, seedBatch: null };
    const row = await tx.track.create({ data: persisted });
    const changed = [{ entityType: "track", entityId: row.id, data: persisted }];
    const audit = await options.audit?.(tx, row, data, {});
    return prepare(row, event.slug, true, { audit, changed });
  });
  return "mutation" in result ? auditedWriteResult(result.business, result.mutation) : result;
}

function changedFields(row: Track, input: TrackChanges): TrackChanges {
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== undefined && value !== row[key as keyof TrackChanges]));
}

/** Authorization is checked both before path selection and inside every attempt. */
export async function updateTrackRecord(trackId: string, input: TrackChanges, options: { authorize: (row: StoredTrack) => void; audit?: Audit; notFound?: string }) {
  const data = { ...input };
  if (data.name !== undefined) data.name = readTrackName(data.name);
  const read = async (client: Pick<Client, "track">) => {
    const row = await client.track.findUnique({ where: { id: trackId }, include });
    if (!row) throw new Error(options.notFound ?? "Track not found");
    options.authorize(row);
    return row;
  };
  const before = await read(prisma);
  const supplied = changedFields(before, data);
  if (!Object.keys(supplied).length) return { row: before, changed: false, renamed: false };
  const work = async (tx: Client) => {
    const existing = await read(tx);
    const patch = changedFields(existing, supplied);
    if (!Object.keys(patch).length) return { row: existing, changed: false, renamed: false };
    const renamed = patch.name !== undefined;
    if (renamed) {
      // Normalization alone can redirect case-insensitive CFP lookup to a sibling.
      if (await findNamedTrack(tx, existing.eventId, patch.name!, trackId)) {
        throw new Error("Track name already exists in this event");
      }
      // Resolve each distinct preference with the SAME database predicate as scheduling,
      // before changing the name. This also avoids stealing a legacy sibling's references.
      const preferences = await tx.cfpSubmission.findMany({
        where: { eventId: existing.eventId, trackPreference: { not: null } },
        select: { trackPreference: true }, distinct: ["trackPreference"],
      });
      const matched: string[] = [];
      for (const { trackPreference } of preferences) {
        if (trackPreference && (await resolvePreferredTrack(tx, existing.eventId, trackPreference))?.id === trackId) matched.push(trackPreference);
      }
      if (matched.length) await tx.cfpSubmission.updateMany({
        where: { eventId: existing.eventId, trackPreference: { in: matched } }, data: { trackPreference: patch.name },
      });
    }
    const row = await tx.track.update({ where: { id: trackId }, data: patch, include });
    const previous = Object.fromEntries(Object.keys(patch).map(key => [key, existing[key as keyof TrackChanges]]));
    await options.audit?.(tx, row, patch, previous);
    return { row, changed: true, renamed };
  };
  return supplied.name !== undefined ? serializable(work) : prisma.$transaction(work);
}
