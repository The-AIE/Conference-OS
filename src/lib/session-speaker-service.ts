/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  lockSessionForSpeakerLinkSql,
  normalizeSpeakerPersonName,
} from "@/lib/speaker-account-link";
import {
  findPrimarySpeakerRow,
  normalizeCoSpeakers,
  SessionSpeakerInputError,
  type CoSpeaker,
} from "@/lib/session-speakers";

/**
 * Add one person to a session's lineup, or remove one (#159). Used by the MCP
 * create_speaker and unlink_speaker_from_session tools.
 *
 * Every write runs in one transaction that first takes the same Session row
 * lock as speaker-account linking, then reads the rows. So two creates for the
 * same person cannot both insert, and two creates never get the same
 * displayOrder.
 *
 * Lineup rules match the organizer editor (session-speakers.ts): once a
 * session has any SessionSpeaker rows, public pages show only those rows. So
 * when the first row is added to a session whose primary speaker exists only
 * on the flat Session.speaker* fields, the primary's row is created first at
 * displayOrder 0, carrying the session's existing account link for that same
 * person, so the primary stays on the public lineup with the same profile.
 *
 * Neither function links or unlinks accounts: create never sets a link on the
 * person it adds, and delete refuses a linked row.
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
) => Promise<void>;

type PersonFields = Omit<CoSpeaker, "id">;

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
}): Promise<CreateSessionSpeakerResult> {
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
        return dryRun
          ? { dryRun: true as const, created: false as const, ...existing }
          : { dryRun: false as const, created: false, primaryCreated: false, ...existing };
      }

      // The first row on a session with a named primary who is someone else:
      // put the primary on the lineup first so public pages keep showing them.
      const primaryName = session.speakerName?.trim() || null;
      const primaryIsThisPerson =
        primaryName !== null && normalizeSpeakerPersonName(primaryName) === personKey;
      const primaryRow: Omit<SessionSpeakerRow, "id"> | null =
        rows.length === 0 && primaryName && !primaryIsThisPerson
          ? {
              sessionId,
              name: primaryName,
              title: session.speakerTitle?.trim() || null,
              company: session.speakerCompany?.trim() || null,
              imageUrl: session.speakerPhoto?.trim() || null,
              linkedinUrl: session.speakerLinkedin?.trim() || null,
              bio: session.speakerBio?.trim() || null,
              displayOrder: 0,
              clerkUserId: session.speakerClerkUserId ?? null,
            }
          : null;

      const maxOrder = rows.reduce((max, row) => Math.max(max, row.displayOrder), -1);
      const next: Omit<SessionSpeakerRow, "id"> = {
        sessionId,
        ...person,
        displayOrder: primaryRow ? 1 : maxOrder + 1,
        // The primary's own first row keeps the session's link for them.
        clerkUserId:
          rows.length === 0 && primaryIsThisPerson ? (session.speakerClerkUserId ?? null) : null,
      };

      if (dryRun) {
        return { dryRun: true as const, wouldCreate: next, wouldCreatePrimary: primaryRow };
      }

      if (primaryRow) {
        await tx.sessionSpeaker.create({ data: primaryRow, select: { id: true } });
      }
      const created = await tx.sessionSpeaker.create({ data: next, select: ROW_SELECT });
      await input.audit(tx, created.id, {
        eventId,
        sessionId,
        created,
        primaryRowCreated: primaryRow,
      });
      return {
        dryRun: false as const,
        created: true,
        primaryCreated: primaryRow !== null,
        ...created,
      };
    });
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
}): Promise<DeleteSessionSpeakerResult> {
  const { eventId, sessionSpeakerId, dryRun } = input;
  const found = await prisma.sessionSpeaker.findUnique({
    where: { id: sessionSpeakerId },
    select: { sessionId: true, session: { select: { eventId: true } } },
  });
  if (!found) {
    return dryRun
      ? { dryRun: true, wouldDelete: null }
      : { dryRun: false, deleted: false, sessionSpeakerId };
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
        return dryRun
          ? { dryRun: true as const, wouldDelete: null }
          : { dryRun: false as const, deleted: false, sessionSpeakerId };
      }
      if (row.clerkUserId) {
        throw new SessionSpeakerServiceError(
          "conflict",
          "This speaker is linked to an account. Unlink the account in the session editor first.",
        );
      }
      const primary = findPrimarySpeakerRow(rows, session?.speakerName);
      if (primary?.id === row.id && rows.length > 1) {
        throw new SessionSpeakerServiceError(
          "conflict",
          "This row is the session's primary speaker. Change the primary speaker in the session editor first.",
        );
      }
      if (dryRun) return { dryRun: true as const, wouldDelete: row };

      await tx.sessionSpeaker.delete({ where: { id: row.id } });
      await input.audit(tx, row.id, { eventId, sessionId, deleted: row });
      return { dryRun: false as const, deleted: true, sessionSpeakerId };
    });
  } catch (error) {
    wrapInternal(error);
  }
}
