/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Shared event-team writes.
 *
 * The event Team page (`/organizer/events/[slug]/projects/team`, #970) and
 * Site Admin → Users & roles both call these functions, so validation, the
 * (eventId, normalized email) upsert, and the activity entry cannot drift
 * between the two surfaces. Authorization is the caller's job: both callers
 * require a site admin before calling.
 *
 * Adding works whether or not the person has an account yet — access
 * resolves when they sign in with that email (getEventMemberAccess).
 */

import { prisma } from "@/lib/db";
import { recordActivity } from "@/lib/activity-write-server";
import { logError } from "@/lib/logger";
import { ACTIVITY_EVENT_NAMES } from "@/lib/activity-write";
import { EVENT_MEMBER_ROLES, isEventMemberRole } from "@/lib/authz";
import {
  softRemoveEventMember,
  upsertEventMember,
  type EventMemberRole,
} from "@/lib/event-member";
import { normalizeEmailAddress } from "@/lib/identity/verified-emails";

const TEAM_EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Returned when the event no longer exists (deleting an event removes its team rows). */
export const EVENT_NOT_FOUND = "Event not found";
/** A guarded removal changed nothing, yet the row still looks removable. */
export const REMOVAL_UNCONFIRMED = "Couldn't confirm the removal. Check the event's Team page.";

export type EventTeamFailure = {
  ok: false;
  error: string;
  /** Set when the event no longer exists, so callers branch on this, not the message. */
  code?: "event-not-found";
};

export type AddEventTeamMemberResult =
  | {
      ok: true;
      id: string;
      changed: boolean;
      event: { id: string; name: string; slug: string };
      role: EventMemberRole;
    }
  | EventTeamFailure;

async function findEvent(eventId: string) {
  if (!eventId || typeof eventId !== "string") return null;
  return prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, name: true, slug: true },
  });
}

/**
 * Add a team member, or reactivate / re-role an existing row for the same
 * (eventId, normalized email). Never creates a duplicate row.
 */
export async function addEventTeamMember(params: {
  eventId: string;
  email: string;
  role: string;
  actorId: string;
}): Promise<AddEventTeamMemberResult> {
  const trimmedEmail = typeof params.email === "string" ? params.email.trim() : "";
  if (!trimmedEmail || !TEAM_EMAIL_SHAPE.test(trimmedEmail)) {
    return { ok: false, error: "Enter a valid email address" };
  }
  if (!isEventMemberRole(params.role)) {
    return {
      ok: false,
      error: `Role must be one of: ${EVENT_MEMBER_ROLES.join(", ")}`,
    };
  }
  const role = params.role as EventMemberRole;

  const event = await findEvent(params.eventId);
  if (!event) return { ok: false, error: EVENT_NOT_FOUND, code: "event-not-found" };

  const { id, changed } = await upsertEventMember({
    eventId: event.id,
    email: trimmedEmail,
    role,
  });

  if (changed) {
    await recordActivity({
      eventId: event.id,
      name: ACTIVITY_EVENT_NAMES.projectTeamMemberAdded,
      summary: `${trimmedEmail} added as ${role}`,
      fields: { email: trimmedEmail, role },
      actorType: "HUMAN",
      actorId: params.actorId,
    });
  }

  return { ok: true, id, changed, event, role };
}

/**
 * Soft-remove (status REMOVED) an ACTIVE member of any role.
 *
 * With `memberId`, exactly that row is removed. Without it, the row is found
 * by its normalized email. Pass the id whenever the caller already chose a
 * row: (eventId, email) is unique only case-sensitively, so an event can hold
 * `Bob@example.com` and `bob@example.com` as two people's rows, and removing
 * by normalized email would take the wrong one.
 */
export async function removeEventTeamMember(params: {
  eventId: string;
  email: string;
  actorId: string;
  memberId?: string;
  /**
   * With memberId: the account the row must still be linked to (null for an
   * unlinked invitation). A row linked to someone else since the caller read
   * it is left in place and reported as `ownerChanged`.
   */
  expectedUserId?: string | null;
  /**
   * With expectedUserId: also remove the row if it is now linked to this
   * account. Delete passes the person being removed, so an invitation that
   * linked to them on sign-in since the read is still removed.
   */
  orUserId?: string;
}): Promise<
  | {
      ok: true;
      removed: boolean;
      /** The row is now linked to a different account; nothing was removed. */
      ownerChanged?: true;
      memberId: string | null;
      /** The removed row's stored email when found, else the email given. */
      email: string;
      previousRole: EventMemberRole | null;
      event: { id: string; name: string; slug: string };
    }
  | EventTeamFailure
> {
  const event = await findEvent(params.eventId);
  if (!event) return { ok: false, error: EVENT_NOT_FOUND, code: "event-not-found" };
  let email = typeof params.email === "string" ? params.email : "";

  let existing: { id: string; role: EventMemberRole } | null;
  let removed: boolean;
  if (params.memberId) {
    const row = await prisma.eventMember.findFirst({
      where: { id: params.memberId, eventId: event.id, status: "ACTIVE" },
      select: { id: true, role: true, email: true, userId: true },
    });
    // The row is chosen by id, so record and report its own address, never
    // whatever email the caller sent with the id.
    if (row?.email) email = row.email;
    const ownerCheck = params.expectedUserId !== undefined;
    const owners = [...new Set([params.expectedUserId ?? null, ...(params.orUserId ? [params.orUserId] : [])])];
    const ownerMatches = (userId: string | null | undefined) => owners.includes(userId ?? null);
    if (row && ownerCheck && !ownerMatches(row.userId)) {
      return {
        ok: true,
        removed: false,
        ownerChanged: true,
        memberId: row.id,
        email: email.trim(),
        previousRole: row.role,
        event,
      };
    }
    existing = row ? { id: row.id, role: row.role } : null;
    const result = existing
      ? await prisma.eventMember.updateMany({
          // The owner check repeats in the write, so a link that lands
          // between the read and the write still leaves the row alone.
          where: {
            id: existing.id,
            status: "ACTIVE",
            ...(!ownerCheck ? {} : owners.length === 1 ? { userId: owners[0] } : { OR: owners.map((userId) => ({ userId })) }),
          },
          data: { status: "REMOVED" },
        })
      : { count: 0 };
    removed = result.count > 0;
    if (existing && !removed && ownerCheck) {
      // The guarded write changed nothing. Re-read to say why: linked to
      // someone else since the read (left in place), or already gone. Still
      // active under the expected owner can't be explained, so report it
      // as unconfirmed rather than as gone.
      const after = await prisma.eventMember.findFirst({
        where: { id: existing.id, eventId: event.id },
        select: { status: true, userId: true },
      });
      if (after?.status === "ACTIVE") {
        if (!ownerMatches(after.userId)) {
          return {
            ok: true,
            removed: false,
            ownerChanged: true,
            memberId: existing.id,
            email: email.trim(),
            previousRole: existing.role,
            event,
          };
        }
        return { ok: false, error: REMOVAL_UNCONFIRMED };
      }
    }
  } else {
    const normalized = normalizeEmailAddress(email);
    // Literal equality on the normalized address, never Prisma's ILIKE-backed
    // case-insensitive filter.
    existing = normalized
      ? await prisma.eventMember.findFirst({
          where: { eventId: event.id, email: normalized, status: "ACTIVE" },
          select: { id: true, role: true },
        })
      : null;
    ({ removed } = await softRemoveEventMember({ eventId: event.id, email }));
  }

  if (removed) {
    // The removal has committed. An activity-log failure must not hide that
    // from the caller, which audits and counts only removals it committed.
    try {
      await recordActivity({
        eventId: event.id,
        name: ACTIVITY_EVENT_NAMES.projectTeamMemberRemoved,
        summary: `${email.trim()} removed from the team`,
        fields: { email: email.trim() },
        actorType: "HUMAN",
        actorId: params.actorId,
      });
    } catch (error) {
      logError("Team member removal activity write failed", error, { scope: "event-team" });
    }
  }

  return {
    ok: true,
    removed,
    memberId: existing?.id ?? null,
    email: email.trim(),
    previousRole: existing?.role ?? null,
    event,
  };
}

/**
 * Change the role on an ACTIVE membership only — never reactivates a removed
 * row. Matches the stored email literally after normalization.
 */
export async function changeEventTeamMemberRole(params: {
  eventId: string;
  email: string;
  role: string;
  /** The row the caller chose; when given, exactly that row changes. */
  memberId?: string;
}): Promise<
  | {
      ok: true;
      id: string;
      /** The changed row's stored email. */
      email: string;
      previousRole: EventMemberRole;
      role: EventMemberRole;
      event: { id: string; name: string; slug: string };
    }
  | EventTeamFailure
> {
  if (!isEventMemberRole(params.role)) {
    return {
      ok: false,
      error: `Role must be one of: ${EVENT_MEMBER_ROLES.join(", ")}`,
    };
  }
  const email = normalizeEmailAddress(params.email);
  if (!params.memberId && !email) return { ok: false, error: "Enter a valid email address" };

  const event = await findEvent(params.eventId);
  if (!event) return { ok: false, error: EVENT_NOT_FOUND, code: "event-not-found" };

  const notOnTeam: EventTeamFailure = {
    ok: false,
    error: "That person is no longer on this event's team.",
  };
  // By id when the caller chose a row: (eventId, email) is unique only
  // case-sensitively, so a normalized-email lookup can find another person's.
  const existing = await prisma.eventMember.findFirst({
    where: params.memberId
      ? { id: params.memberId, eventId: event.id, status: "ACTIVE" }
      : { eventId: event.id, email: email as string, status: "ACTIVE" },
    select: { id: true, role: true, email: true },
  });
  if (!existing) return notOnTeam;

  const role = params.role as EventMemberRole;
  const result = await prisma.eventMember.updateMany({
    where: { id: existing.id, status: "ACTIVE" },
    data: { role },
  });
  if (result.count === 0) return notOnTeam;
  return { ok: true, id: existing.id, email: existing.email, previousRole: existing.role, role, event };
}
