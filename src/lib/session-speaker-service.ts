/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { appError, type ActionResult } from "./errors";
import type { Prisma } from "@prisma/client";
import { auditedWriteResult, type ChangedRow, type PersistedAudit, type AuditedWriteResult } from "./services/audited-write";
import { prisma } from "@/lib/db";
import {
  lockSessionForSpeakerLinkSql,
  normalizeSpeakerPersonName,
  strictSpeakerNameKey,
  writeSessionWithSpeakerLinkGuard,
  accountUnlinkedBySpeakerNameChange,
  type SpeakerLinkClear,
} from "@/lib/speaker-account-link";
import { assertPresenterConfirmedForPublish, lockSessionsForPublish } from "@/lib/session-publish-guard";
import { SESSION_LOCK_WAITER_TX } from "@/lib/session-lock-tx";
import {
  findPrimarySpeakerRow,
  normalizeCoSpeakers,
  primaryRowUpdateData,
  SESSION_PRIMARY_BEFORE_SELECT,
  SessionSpeakerInputError,
  syncSessionSpeakerRows,
  type CoSpeaker,
  type SessionPrimaryBefore,
} from "@/lib/session-speakers";

/**
 * Add and remove lineup members inside one transaction that takes the same Session lock as account
 * linking, preventing duplicate people and displayOrder races; when creating the first row,
 * materialize the flat primary speaker at order zero with its existing account link so public pages
 * do not lose that person. Normalize names consistently, never link a newly added person, and
 * refuse to remove a linked row because account linking and unlinking are separate operations.
 */

export type SessionSpeakerErrorCode =
  | "not_found"
  | "invalid_input"
  | "conflict"
  | "internal_error";

/** Message starts with the stable code, e.g. "not_found: Session not found". */
export class SessionSpeakerServiceError extends Error {
  constructor(
    readonly code: SessionSpeakerErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "SessionSpeakerServiceError";
  }
}

export type SessionSpeakerRow = {
  id: string;
  sessionId: string;
  name: string;
  title: string | null;
  company: string | null;
  imageUrl: string | null;
  linkedinUrl: string | null;
  bio: string | null;
  displayOrder: number;
  clerkUserId: string | null;
};

const ROW_SELECT = {
  id: true,
  sessionId: true,
  name: true,
  title: true,
  company: true,
  imageUrl: true,
  linkedinUrl: true,
  bio: true,
  displayOrder: true,
  clerkUserId: true,
} as const;

/** Statuses after acceptance (the speaker-account-link rule). */
const ACCEPTED_CFP_STATUSES = new Set(["ACCEPTED", "CONFIRMED"]);

export type SpeakerSource =
  | { kind: "cfp"; submissionId: string }
  | {
      kind: "fields";
      name: unknown;
      title?: unknown;
      company?: unknown;
      imageUrl?: unknown;
      linkedinUrl?: unknown;
      bio?: unknown;
    };

/** Writes the audit row on the same transaction client as the change. */
export type AuditWriter = (
  tx: Prisma.TransactionClient,
  entityId: string,
  diff: Record<string, unknown>,
) => Promise<PersistedAudit | void>;

type PersonFields = Omit<CoSpeaker, "id">;

/**
 * The row for this person: an exact strict-key match first, then the
 * normalizeSpeakerPersonName match create_speaker deduplicates by.
 */
function findPersonRow<T extends { name: string; displayOrder: number }>(
  rows: readonly T[],
  personName: string | null | undefined,
): T | null {
  const strict = findPrimarySpeakerRow(rows, personName);
  if (strict) return strict;
  const key = normalizeSpeakerPersonName(personName);
  if (!key) return null;
  return (
    [...rows]
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .find((row) => normalizeSpeakerPersonName(row.name) === key) ?? null
  );
}

function toPerson(raw: Record<string, unknown>): PersonFields {
  try {
    const [person] = normalizeCoSpeakers([raw]);
    return {
      name: person!.name,
      title: person!.title,
      company: person!.company,
      imageUrl: person!.imageUrl,
      linkedinUrl: person!.linkedinUrl,
      bio: person!.bio,
    };
  } catch (error) {
    if (error instanceof SessionSpeakerInputError) {
      throw new SessionSpeakerServiceError(
        "invalid_input",
        error.message.replace(/^Co-speaker 1 /, "The speaker "),
      );
    }
    throw error;
  }
}

async function loadSessionInEvent(sessionId: string, eventId: string) {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { id: true, eventId: true },
  });
  // A session in another event is reported exactly like a missing one.
  if (!session || session.eventId !== eventId) {
    throw new SessionSpeakerServiceError("not_found", "Session not found for this event.");
  }
  return session;
}

async function personFromSource(
  source: SpeakerSource,
  eventId: string,
  sessionId: string,
): Promise<PersonFields> {
  if (source.kind === "fields") {
    return toPerson({
      name: typeof source.name === "string" ? source.name : "",
      title: source.title,
      company: source.company,
      imageUrl: source.imageUrl,
      linkedinUrl: source.linkedinUrl,
      bio: source.bio,
    });
  }
  const submission = await prisma.cfpSubmission.findUnique({
    where: { id: source.submissionId },
    select: {
      eventId: true,
      sessionId: true,
      status: true,
      firstName: true,
      lastName: true,
      jobTitle: true,
      organization: true,
      bio: true,
      photoUrl: true,
      linkedinUrl: true,
    },
  });
  if (!submission || submission.eventId !== eventId) {
    throw new SessionSpeakerServiceError("not_found", "CFP submission not found for this event.");
  }
  if (!ACCEPTED_CFP_STATUSES.has(submission.status)) {
    throw new SessionSpeakerServiceError(
      "invalid_input",
      `The CFP submission is ${submission.status}; only an accepted submission can be added to a session.`,
    );
  }
  if (submission.sessionId && submission.sessionId !== sessionId) {
    throw new SessionSpeakerServiceError(
      "conflict",
      "The CFP submission is attached to a different session.",
    );
  }
  return toPerson({
    name: `${submission.firstName} ${submission.lastName}`,
    title: submission.jobTitle,
    company: submission.organization,
    bio: submission.bio,
    imageUrl: submission.photoUrl,
    linkedinUrl: submission.linkedinUrl,
  });
}

export type CreateSessionSpeakerResult =
  | { dryRun: true; wouldCreate: Omit<SessionSpeakerRow, "id">; wouldCreatePrimary: Omit<SessionSpeakerRow, "id"> | null }
  | ({ dryRun: false; created: boolean; primaryCreated: boolean } & SessionSpeakerRow)
  | ({ dryRun: true; created: false } & SessionSpeakerRow);

function wrapInternal(error: unknown): never {
  if (error instanceof SessionSpeakerServiceError) throw error;
  throw new SessionSpeakerServiceError(
    "internal_error",
    "The speaker change could not be saved. Nothing was changed.",
  );
}

/**
 * Add a person to a session's lineup. An existing row for the same person
 * (normalizeSpeakerPersonName) is returned unchanged with created: false.
 */
export async function createSessionSpeaker(input: {
  eventId: string;
  sessionId: string;
  source: SpeakerSource;
  dryRun: boolean;
  audit: AuditWriter;
}): Promise<AuditedWriteResult<CreateSessionSpeakerResult>> {
  const { eventId, sessionId, dryRun } = input;
  await loadSessionInEvent(sessionId, eventId);
  const person = await personFromSource(input.source, eventId, sessionId);
  const personKey = normalizeSpeakerPersonName(person.name);

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw(lockSessionForSpeakerLinkSql(sessionId));
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: {
          eventId: true,
          speakerName: true,
          speakerTitle: true,
          speakerCompany: true,
          speakerPhoto: true,
          speakerLinkedin: true,
          speakerBio: true,
          speakerClerkUserId: true,
        },
      });
      if (!session || session.eventId !== eventId) {
        throw new SessionSpeakerServiceError("not_found", "Session not found for this event.");
      }
      const rows = await tx.sessionSpeaker.findMany({
        where: { sessionId },
        select: ROW_SELECT,
        orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
      });

      const existing = rows.find(
        (row) => normalizeSpeakerPersonName(row.name) === personKey,
      );
      if (existing) {
        return auditedWriteResult(dryRun
          ? { dryRun: true as const, created: false as const, ...existing }
          : { dryRun: false as const, created: false, primaryCreated: false, ...existing });
      }

      // The first row on a session with a named primary who is someone else:
      // put the primary on the lineup first so public pages keep showing them.
      const primaryName = session.speakerName?.trim() || null;
      const primaryIsThisPerson =
        primaryName !== null && normalizeSpeakerPersonName(primaryName) === personKey;
      const primaryRow: Omit<SessionSpeakerRow, "id"> | null =
        rows.length === 0 && primaryName && !primaryIsThisPerson
          ? primaryRowFromSession(sessionId, primaryName, session, 0)
          : null;

      const maxOrder = rows.reduce((max, row) => Math.max(max, row.displayOrder), -1);
      const next: Omit<SessionSpeakerRow, "id"> = {
        sessionId,
        ...person,
        displayOrder: primaryRow ? 1 : maxOrder + 1,
        // The person added is never linked here, even when they are the
        // primary. A later /profile visit links the row only through the
        // usual checks (an accepted proposal tied to this session whose
        // account, email and name match).
        clerkUserId: null,
      };

      if (dryRun) {
        return auditedWriteResult({ dryRun: true as const, wouldCreate: next, wouldCreatePrimary: primaryRow });
      }

      const changed: ChangedRow[] = [];
      if (primaryRow) {
        const savedPrimary = await tx.sessionSpeaker.create({ data: primaryRow, select: { id: true } });
        changed.push({ entityType: "session_speaker", entityId: savedPrimary.id, data: primaryRow });
      }
      const created = await tx.sessionSpeaker.create({ data: next, select: ROW_SELECT });
      changed.push({ entityType: "session_speaker", entityId: created.id, data: next });
      const audit = await input.audit(tx, created.id, {
        eventId,
        sessionId,
        created,
        primaryRowCreated: primaryRow,
      });
      return auditedWriteResult({
        dryRun: false as const,
        created: true,
        primaryCreated: primaryRow !== null,
        ...created,
      }, { audit, changed });
    }, SESSION_LOCK_WAITER_TX);
  } catch (error) {
    wrapInternal(error);
  }
}

export type DeleteSessionSpeakerResult =
  | { dryRun: true; wouldDelete: SessionSpeakerRow | null }
  | { dryRun: false; deleted: boolean; sessionSpeakerId: string };

/**
 * Remove one row from a session's lineup. An absent row is a no-op
 * (deleted: false). A row linked to an account is refused, and so is the
 * primary speaker's row while others remain (the lineup would drop the
 * primary from public pages; change the primary in the session editor).
 */
export async function deleteSessionSpeaker(input: {
  eventId: string;
  sessionSpeakerId: string;
  dryRun: boolean;
  audit: AuditWriter;
}): Promise<AuditedWriteResult<DeleteSessionSpeakerResult>> {
  const { eventId, sessionSpeakerId, dryRun } = input;
  const found = await prisma.sessionSpeaker.findUnique({
    where: { id: sessionSpeakerId },
    select: { sessionId: true, session: { select: { eventId: true } } },
  });
  if (!found) {
    return auditedWriteResult(dryRun
      ? { dryRun: true as const, wouldDelete: null }
      : { dryRun: false as const, deleted: false, sessionSpeakerId });
  }
  if (found.session.eventId !== eventId) {
    throw new SessionSpeakerServiceError("not_found", "Session speaker not found for this event.");
  }
  const sessionId = found.sessionId;

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw(lockSessionForSpeakerLinkSql(sessionId));
      const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { speakerName: true },
      });
      const rows = await tx.sessionSpeaker.findMany({
        where: { sessionId },
        select: ROW_SELECT,
        orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
      });
      const row = rows.find((r) => r.id === sessionSpeakerId);
      if (!row) {
        return auditedWriteResult(dryRun
          ? { dryRun: true as const, wouldDelete: null }
          : { dryRun: false as const, deleted: false, sessionSpeakerId });
      }
      if (row.clerkUserId) {
        throw new SessionSpeakerServiceError(
          "conflict",
          "This speaker is linked to an account. Unlink the account in the session editor first.",
        );
      }
      const primary = findPersonRow(rows, session?.speakerName);
      if (primary?.id === row.id && rows.length > 1) {
        throw new SessionSpeakerServiceError(
          "conflict",
          "This row is the session's primary speaker. Change the primary speaker in the session editor first.",
        );
      }
      if (dryRun) return auditedWriteResult({ dryRun: true as const, wouldDelete: row });

      await tx.sessionSpeaker.delete({ where: { id: row.id } });
      const changed = [{ entityType: "session_speaker", entityId: row.id, data: null }];
      const audit = await input.audit(tx, row.id, { eventId, sessionId, deleted: row });
      return auditedWriteResult({ dryRun: false as const, deleted: true, sessionSpeakerId }, { audit, changed });
    }, SESSION_LOCK_WAITER_TX);
  } catch (error) {
    wrapInternal(error);
  }
}

type FlatPrimary = {
  speakerTitle: string | null;
  speakerCompany: string | null;
  speakerPhoto: string | null;
  speakerLinkedin: string | null;
  speakerBio: string | null;
  speakerClerkUserId: string | null;
};

/** A lineup row for the flat primary speaker, carrying the Session's link. */
function primaryRowFromSession(
  sessionId: string,
  primaryName: string,
  session: FlatPrimary,
  displayOrder: number,
): Omit<SessionSpeakerRow, "id"> {
  return {
    sessionId,
    name: primaryName,
    title: session.speakerTitle?.trim() || null,
    company: session.speakerCompany?.trim() || null,
    imageUrl: session.speakerPhoto?.trim() || null,
    linkedinUrl: session.speakerLinkedin?.trim() || null,
    bio: session.speakerBio?.trim() || null,
    displayOrder,
    clerkUserId: session.speakerClerkUserId ?? null,
  };
}

/**
 * After a write that changed the flat primary fields (MCP update_speaker or
 * update_session), bring the primary's lineup row in step, because public
 * pages render the rows once a session has any. Co-speaker rows and the
 * display order are left alone. A cleared primary name removes the previous
 * primary's row. A lineup whose primary changed to someone with no row (set
 * again after being cleared, or renamed from a label) gets the primary added
 * first, as the organizer editor does. A flat-only session stays flat, and an
 * unchanged name with no row is a combined-label import whose rows already
 * are the lineup.
 */
export async function syncPrimarySpeakerRow(
  tx: Prisma.TransactionClient,
  sessionId: string,
  before: SessionPrimaryBefore | null,
): Promise<void> {
  const session = await tx.session.findUnique({
    where: { id: sessionId },
    select: { ...SESSION_PRIMARY_BEFORE_SELECT, speakerClerkUserId: true },
  });
  if (!session) return;
  const rows = await tx.sessionSpeaker.findMany({
    where: { sessionId },
    select: ROW_SELECT,
    orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
  });
  const previousRow = findPrimarySpeakerRow(rows, before?.speakerName)
    ?? (before?.speakerClerkUserId ? findPersonRow(
      rows.filter((other) => other.clerkUserId === before.speakerClerkUserId), before.speakerName,
    ) : null);
  const primaryName = session.speakerName?.trim();
  if (!primaryName) {
    // The primary was cleared: take the previous primary's row off the
    // lineup, as the organizer editor does, so public pages stop showing
    // them. Other rows stay; the guard clears remaining owned links after synchronization.
    if (previousRow) {
      await tx.sessionSpeaker.deleteMany({ where: { id: previousRow.id, sessionId } });
    }
    return;
  }
  const primaryKey = strictSpeakerNameKey(primaryName);
  const samePrimary = strictSpeakerNameKey(before?.speakerName) === primaryKey;
  // Only the previous exact identity or its proven account association can depart.
  const row = previousRow ?? findPrimarySpeakerRow(rows, primaryName);
  if (!row) {
    if (rows.length > 0 && !samePrimary) {
      const firstOrder = Math.min(...rows.map((other) => other.displayOrder));
      await tx.sessionSpeaker.create({
        data: primaryRowFromSession(sessionId, primaryName, session, Math.min(0, firstOrder - 1)),
        select: { id: true },
      });
    }
    return;
  }
  const clash = rows.find(
    (other) => other.id !== row.id && strictSpeakerNameKey(other.name) === primaryKey,
  );
  if (clash && !samePrimary) {
    // Renaming the primary's row would list this person twice; the throw
    // rolls back the Session write in the same transaction.
    throw new SessionSpeakerServiceError(
      "conflict",
      `${clash.name} is already on this session's lineup. Remove that row before making them the primary speaker.`,
    );
  }
  const previous = before ?? session;
  await tx.sessionSpeaker.updateMany({
    where: { id: row.id, sessionId },
    data: primaryRowUpdateData(
      row,
      samePrimary && strictSpeakerNameKey(row.name) !== primaryKey ? row.name : primaryName,
      {
        title: session.speakerTitle,
        company: session.speakerCompany,
        photo: session.speakerPhoto,
        linkedin: session.speakerLinkedin,
        bio: session.speakerBio,
      },
      {
        title: previous.speakerTitle,
        company: previous.speakerCompany,
        photo: previous.speakerPhoto,
        linkedin: previous.speakerLinkedin,
        bio: previous.speakerBio,
      },
      strictSpeakerNameKey(row.name) === primaryKey ||
        (samePrimary && Boolean(session.speakerClerkUserId) && row.clerkUserId === session.speakerClerkUserId),
    ),
  });
}

/** Fields whose writes synchronize the primary lineup row, shared with action response hydration. */
export function touchesSessionSpeakerFields(patch: Record<string, unknown>): boolean {
  return Object.keys(patch).some((key) => Object.hasOwn(SESSION_PRIMARY_BEFORE_SELECT, key));
}

/**
 * writeSessionWithSpeakerLinkGuard for a write that may change the flat
 * primary-speaker fields. When it does, the write and the primary-row sync
 * run in one transaction under the Session lock (taken here when the guard
 * would not take it, i.e. no name is written). Otherwise this is exactly the
 * guard, so other session writes keep their existing behavior.
 */
export async function writeSessionPrimaryWithLineupSync<T>(
  sessionId: string,
  nextSpeakerName: string | null | undefined,
  patch: Record<string, unknown>,
  write: (tx: Prisma.TransactionClient, clear: SpeakerLinkClear) => Promise<T>,
  coSpeakers?: readonly CoSpeaker[],
): Promise<T> {
  const touchesSpeakerFields = touchesSessionSpeakerFields(patch);
  // A write that publishes runs in one transaction that locks the Session row
  // and its linked submission before the write, including the publish-only
  // path that otherwise writes without a lock (#819).
  if (patch.isPublished === true) {
    return prisma.$transaction(async (tx) => {
      await lockSessionsForPublish(tx, [sessionId]);
      const [locked] = await tx.$queryRaw<
        { speakerName: string | null; speakerClerkUserId: string | null }[]
      >(lockSessionForSpeakerLinkSql(sessionId));
      const unlinked = locked
        ? accountUnlinkedBySpeakerNameChange(locked, nextSpeakerName)
        : null;
      const clear: SpeakerLinkClear = unlinked ? { speakerClerkUserId: null } : {};
      await assertPresenterConfirmedForPublish(tx, sessionId);
      let result: T;
      if (!touchesSpeakerFields && coSpeakers === undefined) {
        result = await write(tx, clear);
      } else {
        const before = await tx.session.findUnique({
          where: { id: sessionId },
          select: { ...SESSION_PRIMARY_BEFORE_SELECT, speakerClerkUserId: true },
        });
        result = await write(tx, clear);
        if (coSpeakers === undefined) await syncPrimarySpeakerRow(tx, sessionId, before);
        else await syncSessionSpeakerRows(tx, sessionId, coSpeakers, before);
      }
      if (unlinked) {
        await tx.sessionSpeaker.updateMany({
          where: { sessionId, clerkUserId: unlinked },
          data: { clerkUserId: null },
        });
      }
      return result;
    }, SESSION_LOCK_WAITER_TX);
  }
  if (!touchesSpeakerFields && coSpeakers === undefined) {
    return writeSessionWithSpeakerLinkGuard(sessionId, nextSpeakerName, write);
  }
  const writeAndSync = async (tx: Prisma.TransactionClient, clear: SpeakerLinkClear) => {
    const before = await tx.session.findUnique({
      where: { id: sessionId },
      select: { ...SESSION_PRIMARY_BEFORE_SELECT, speakerClerkUserId: true },
    });
    const result = await write(tx, clear);
    if (coSpeakers === undefined) await syncPrimarySpeakerRow(tx, sessionId, before);
    else await syncSessionSpeakerRows(tx, sessionId, coSpeakers, before);
    return result;
  };
  if (nextSpeakerName !== undefined) {
    return writeSessionWithSpeakerLinkGuard(sessionId, nextSpeakerName, writeAndSync);
  }
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw(lockSessionForSpeakerLinkSql(sessionId));
    return writeAndSync(tx, {});
  }, SESSION_LOCK_WAITER_TX);
}

/** Expected organizer conflict, serialized without names or account identifiers. */
export function sessionSpeakerActionError(error: unknown): Extract<ActionResult<never>, { success: false }> {
  if (error instanceof SessionSpeakerServiceError && error.code === "conflict") {
    return { success: false, ...appError("ERR_API_006", { message: "This speaker is already on the session lineup. Remove that row before making them the primary speaker." }).toPublicJSON() };
  }
  throw error;
}
