/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { strictSpeakerNameKey } from "@/lib/speaker-display";
import { normalizeOptionalHttpUrl } from "@/lib/url-validation";

/**
 * When SessionSpeaker rows exist, treat them as the complete ordered public lineup: row zero
 * mirrors the flat primary speaker and later rows are co-speakers; without co-speakers, remove
 * extras while retaining and refreshing a lone imported primary row. Preserve a row account link
 * only while its strict person key is unchanged, clear it on a rename to another person, and keep
 * the primary link synchronized with Session.speakerClerkUserId.
 */

export const MAX_CO_SPEAKERS = 20;
export const MAX_SPEAKER_NAME_LENGTH = 200;
export const MAX_SPEAKER_BIO_LENGTH = 5_000;

/** A validation problem the organizer can fix; safe to show verbatim. */
export class SessionSpeakerInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SessionSpeakerInputError";
  }
}

const optionalText = (max: number) =>
  z
    .string()
    .max(max)
    .nullish()
    .transform((value) => value?.trim() || null);

export const coSpeakerInputSchema = z.object({
  /** Existing SessionSpeaker id when editing a row; absent for a new person. */
  id: z.string().min(1).max(200).nullish(),
  name: z.string().max(MAX_SPEAKER_NAME_LENGTH),
  title: optionalText(200),
  company: optionalText(200),
  imageUrl: optionalText(2_048),
  linkedinUrl: optionalText(2_048),
  bio: optionalText(MAX_SPEAKER_BIO_LENGTH),
});

export type CoSpeakerInput = z.input<typeof coSpeakerInputSchema>;

export type CoSpeaker = {
  id: string | null;
  name: string;
  title: string | null;
  company: string | null;
  imageUrl: string | null;
  linkedinUrl: string | null;
  bio: string | null;
};

/**
 * Validate and normalize organizer input. Throws SessionSpeakerInputError
 * with an organizer-readable message. Duplicate names within the list are
 * refused here; a clash with the primary speaker is checked by the planner,
 * which knows the saved primary.
 */
export function normalizeCoSpeakers(input: unknown): CoSpeaker[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    throw new SessionSpeakerInputError("Co-speakers must be a list.");
  }
  if (input.length > MAX_CO_SPEAKERS) {
    throw new SessionSpeakerInputError(
      `A session can have at most ${MAX_CO_SPEAKERS} co-speakers.`,
    );
  }

  const seen = new Set<string>();
  return input.map((raw, index) => {
    const parsed = coSpeakerInputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new SessionSpeakerInputError(
        `Co-speaker ${index + 1} has a field that is too long or invalid.`,
      );
    }
    const name = parsed.data.name.trim().replace(/\s+/gu, " ");
    if (!name) {
      throw new SessionSpeakerInputError(
        `Co-speaker ${index + 1} needs a name.`,
      );
    }
    const key = strictSpeakerNameKey(name);
    if (seen.has(key)) {
      throw new SessionSpeakerInputError(
        `${name} is listed more than once on this session.`,
      );
    }
    seen.add(key);

    let imageUrl: string | null;
    let linkedinUrl: string | null;
    try {
      imageUrl = normalizeOptionalHttpUrl(parsed.data.imageUrl, {
        label: `${name}'s photo URL`,
        kind: "image",
      });
      linkedinUrl = normalizeOptionalHttpUrl(parsed.data.linkedinUrl, {
        label: `${name}'s LinkedIn URL`,
      });
    } catch (error) {
      throw new SessionSpeakerInputError(
        error instanceof Error ? error.message : `Check ${name}'s links.`,
      );
    }

    return {
      id: parsed.data.id ?? null,
      name,
      title: parsed.data.title,
      company: parsed.data.company,
      imageUrl,
      linkedinUrl,
      bio: parsed.data.bio,
    };
  });
}

/** Session.speaker* after the write, as the planner sees it. */
export type PrimarySpeaker = {
  name: string | null;
  title: string | null;
  company: string | null;
  photo: string | null;
  linkedin: string | null;
  bio: string | null;
  clerkUserId: string | null;
};

export type ExistingSpeakerRow = {
  id: string;
  name: string;
  title: string | null;
  company: string | null;
  imageUrl: string | null;
  linkedinUrl: string | null;
  bio: string | null;
  displayOrder: number;
  clerkUserId: string | null;
};

type RowFields = {
  name: string;
  title: string | null;
  company: string | null;
  imageUrl: string | null;
  linkedinUrl: string | null;
  bio: string | null;
  displayOrder: number;
};

export type SpeakerRowPlan = {
  deleteIds: string[];
  updates: Array<{ id: string; data: RowFields & { clerkUserId?: null } }>;
  creates: Array<RowFields & { clerkUserId: string | null }>;
};

function text(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * The row that is the primary speaker: the first row, by display order, with
 * the same strict name key. Null when the primary is unnamed or has no row.
 */
export function findPrimarySpeakerRow<T extends { name: string; displayOrder: number }>(
  rows: readonly T[],
  primaryName: string | null | undefined,
): T | null {
  const key = strictSpeakerNameKey(primaryName);
  if (!key) return null;
  return (
    [...rows]
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .find((row) => strictSpeakerNameKey(row.name) === key) ?? null
  );
}

/**
 * The co-speakers an organizer edits: every row except the primary's, in
 * display order. Mirrors what the planner treats as the primary row.
 */
export function coSpeakerRows<T extends { id: string; name: string; displayOrder: number }>(
  rows: readonly T[],
  primaryName: string | null | undefined,
): T[] {
  const primary = findPrimarySpeakerRow(rows, primaryName);
  return [...rows]
    .sort((a, b) => a.displayOrder - b.displayOrder)
    .filter((row) => row.id !== primary?.id);
}

/**
 * The primary speaker's lineup row as the flat fields now describe it. For
 * the same person (same strict name key) a flat field that was already blank
 * keeps the row's value, which an import may have supplied, while one just
 * cleared clears the row too; a different person gets only the flat fields
 * and loses the row's account link. displayOrder is the caller's.
 */
export function primaryRowUpdateData(
  row: Pick<ExistingSpeakerRow, "name" | "title" | "company" | "imageUrl" | "linkedinUrl" | "bio" | "clerkUserId">,
  primaryName: string,
  primary: Pick<PrimarySpeaker, "title" | "company" | "photo" | "linkedin" | "bio">,
  previousFields: PreviousPrimaryFields,
  /**
   * Whether the row and the primary are the same person. Defaults to the
   * strict name key; server callers may also verify an explicit shared
   * account link for an unchanged primary with a legacy spelling.
   */
  samePersonOverride?: boolean,
): Omit<RowFields, "displayOrder"> & { clerkUserId?: null } {
  const samePerson =
    samePersonOverride ??
    strictSpeakerNameKey(row.name) === strictSpeakerNameKey(primaryName);
  const field = (
    next: string | null,
    before: string | null,
    rowValue: string | null,
  ) => text(next) ?? (samePerson && !text(before) ? rowValue : null);
  const fields = {
    name: primaryName,
    title: field(primary.title, previousFields.title, row.title),
    company: field(primary.company, previousFields.company, row.company),
    imageUrl: field(primary.photo, previousFields.photo, row.imageUrl),
    linkedinUrl: field(primary.linkedin, previousFields.linkedin, row.linkedinUrl),
    bio: field(primary.bio, previousFields.bio, row.bio),
  };
  // A new person never inherits the previous person's account link.
  return !samePerson && row.clerkUserId ? { ...fields, clerkUserId: null } : fields;
}

/** Session.speaker* profile fields before this save. */
export type PreviousPrimaryFields = Pick<
  PrimarySpeaker,
  "title" | "company" | "photo" | "linkedin" | "bio"
>;

/**
 * Pure diff from the saved rows to the lineup [primary, ...coSpeakers].
 *
 * `previousPrimaryName` is Session.speakerName before this save. The primary
 * row is the one matching it, so renaming the primary updates that row in
 * place. When rows exist, none matched a named previous primary, and the name
 * is unchanged, the rows already define the lineup on their own (an import
 * that stored a combined label such as "Ada & Grace" on the session) and no
 * primary row is added. Replacing that label with someone new adds them.
 *
 * `previousFields` are the flat profile fields before this save (omitted:
 * unchanged). For the same primary person, a flat field the organizer cleared
 * clears the row; a field that was already blank keeps the row's own value,
 * which an import may have supplied.
 *
 * Throws SessionSpeakerInputError when a co-speaker repeats the primary.
 */
export function planSessionSpeakerRows(
  existing: readonly ExistingSpeakerRow[],
  primary: PrimarySpeaker,
  coSpeakers: readonly CoSpeaker[],
  previousPrimaryName: string | null,
  previousFields: PreviousPrimaryFields = primary,
): SpeakerRowPlan {
  const primaryName = text(primary.name);
  const primaryKey = strictSpeakerNameKey(primaryName);
  if (primaryKey) {
    const clash = coSpeakers.find(
      (speaker) => strictSpeakerNameKey(speaker.name) === primaryKey,
    );
    if (clash) {
      throw new SessionSpeakerInputError(
        `${clash.name} is already the primary speaker. Remove them from the co-speakers.`,
      );
    }
  }

  const plan: SpeakerRowPlan = { deleteIds: [], updates: [], creates: [] };
  const keep = new Set<string>();
  // The previous name first, so a rename updates the row in place; then the
  // new name, so a combined label can be replaced by one listed person.
  const primaryRow =
    findPrimarySpeakerRow(existing, previousPrimaryName) ??
    findPrimarySpeakerRow(existing, primaryName);
  const previousKey = strictSpeakerNameKey(previousPrimaryName);
  const rowsDefineLineup =
    existing.length > 0 && !primaryRow && Boolean(previousKey) && previousKey === primaryKey;

  if (primaryName) {
    if (primaryRow) {
      keep.add(primaryRow.id);
      // The organizer edits the primary on the flat fields, and public pages
      // render the row, so the row follows them.
      plan.updates.push({
        id: primaryRow.id,
        data: {
          ...primaryRowUpdateData(primaryRow, primaryName, primary, previousFields),
          displayOrder: 0,
        },
      });
    } else if (coSpeakers.length > 0 && !rowsDefineLineup) {
      // A primary row only matters once there is a lineup to put it in.
      plan.creates.push({
        name: primaryName,
        title: text(primary.title),
        company: text(primary.company),
        imageUrl: text(primary.photo),
        linkedinUrl: text(primary.linkedin),
        bio: text(primary.bio),
        displayOrder: 0,
        clerkUserId: primary.clerkUserId,
      });
    }
  }

  const byId = new Map(existing.map((row) => [row.id, row]));
  coSpeakers.forEach((speaker, index) => {
    const fields: RowFields = {
      name: speaker.name,
      title: speaker.title,
      company: speaker.company,
      imageUrl: speaker.imageUrl,
      linkedinUrl: speaker.linkedinUrl,
      bio: speaker.bio,
      displayOrder: index + 1,
    };
    const row = speaker.id ? byId.get(speaker.id) : undefined;
    if (row && !keep.has(row.id)) {
      keep.add(row.id);
      const renamed =
        strictSpeakerNameKey(row.name) !== strictSpeakerNameKey(speaker.name);
      plan.updates.push({
        id: row.id,
        data: renamed && row.clerkUserId ? { ...fields, clerkUserId: null } : fields,
      });
      return;
    }
    plan.creates.push({ ...fields, clerkUserId: null });
  });

  plan.deleteIds = existing
    .filter((row) => !keep.has(row.id))
    .map((row) => row.id);
  return plan;
}

const EXISTING_ROW_SELECT = {
  id: true,
  name: true,
  title: true,
  company: true,
  imageUrl: true,
  linkedinUrl: true,
  bio: true,
  displayOrder: true,
  clerkUserId: true,
} as const;

/**
 * Every MCP speaker field must be selected before synchronization. X handles
 * belong only to Session; new fields fail typechecking until covered here.
 */
export type SpeakerField = "speakerName" | "speakerTitle" | "speakerCompany" | "speakerPhoto" | "speakerLinkedin" | "speakerBio" | "speakerXHandle";
export const SESSION_PRIMARY_BEFORE_SELECT = {
  speakerName: true,
  speakerTitle: true,
  speakerCompany: true,
  speakerPhoto: true,
  speakerLinkedin: true,
  speakerBio: true,
} as const satisfies Record<Exclude<SpeakerField, "speakerXHandle">, true> & Prisma.SessionSelect;

/** Session.speaker* as read in the save's locked transaction before the write. */
export type SessionPrimaryBefore = Prisma.SessionGetPayload<{ select: typeof SESSION_PRIMARY_BEFORE_SELECT }> & { speakerClerkUserId?: string | null };

/**
 * Apply the lineup inside the caller's transaction, after the Session write.
 * Reads the primary as just written, so a rename (and any link it cleared) is
 * already reflected. `before` is the primary read in the same transaction
 * before that write (null for a new session). Only an explicit lineup uses this
 * planner; primary-only saves go through syncPrimarySpeakerRow and preserve order.
 */
export async function syncSessionSpeakerRows(
  tx: Prisma.TransactionClient,
  sessionId: string,
  coSpeakers: readonly CoSpeaker[],
  before: SessionPrimaryBefore | null,
): Promise<void> {
  const session = await tx.session.findUnique({
    where: { id: sessionId },
    select: {
      speakerName: true,
      speakerTitle: true,
      speakerCompany: true,
      speakerPhoto: true,
      speakerLinkedin: true,
      speakerBio: true,
      speakerClerkUserId: true,
    },
  });
  if (!session) {
    throw new SessionSpeakerInputError("Session not found for this event.");
  }
  const existing = await tx.sessionSpeaker.findMany({
    where: { sessionId },
    select: EXISTING_ROW_SELECT,
    orderBy: [{ displayOrder: "asc" }, { id: "asc" }],
  });

  const plan = planSessionSpeakerRows(
    existing,
    {
      name: session.speakerName,
      title: session.speakerTitle,
      company: session.speakerCompany,
      photo: session.speakerPhoto,
      linkedin: session.speakerLinkedin,
      bio: session.speakerBio,
      clerkUserId: session.speakerClerkUserId ?? null,
    },
    coSpeakers,
    before?.speakerName ?? null,
    before
      ? {
          title: before.speakerTitle,
          company: before.speakerCompany,
          photo: before.speakerPhoto,
          linkedin: before.speakerLinkedin,
          bio: before.speakerBio,
        }
      : undefined,
  );

  if (plan.deleteIds.length > 0) {
    await tx.sessionSpeaker.deleteMany({
      where: { sessionId, id: { in: plan.deleteIds } },
    });
  }
  for (const update of plan.updates) {
    await tx.sessionSpeaker.updateMany({
      where: { id: update.id, sessionId },
      data: update.data,
    });
  }
  if (plan.creates.length > 0) {
    await tx.sessionSpeaker.createMany({
      data: plan.creates.map((row) => ({ ...row, sessionId })),
    });
  }
}

/** Fields the organizer schedule needs to edit a lineup. */
export const ORGANIZER_SESSION_SPEAKER_SELECT = {
  id: true,
  name: true,
  title: true,
  company: true,
  imageUrl: true,
  linkedinUrl: true,
  bio: true,
  displayOrder: true,
  seedBatch: true,
} as const;

/** Complete, privacy-safe lineup returned to the organizer after a save. */
export const ORGANIZER_SESSION_SPEAKERS_INCLUDE = {
  select: ORGANIZER_SESSION_SPEAKER_SELECT,
  orderBy: [{ displayOrder: "asc" as const }, { id: "asc" as const }],
};
