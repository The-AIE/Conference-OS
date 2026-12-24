/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Share validation, normalized-email membership upserts, and activity recording between event-team
 * and site-admin screens, whose callers must enforce administrator access. Members may be added
 * before account creation and obtain access after signing in with that email.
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
  /** With memberId: the role the caller confirmed. A row whose role changed since is left in place and reported as roleChanged. */
  expectedRole?: EventMemberRole;
}): Promise<
  | {
      ok: true;
      removed: boolean;
      /** False when the removal committed but writing its activity entry failed. */
      activityRecorded?: boolean;
      /** The row is now linked to a different account; nothing was removed. */
      ownerChanged?: true;
      /** The row's role differs from expectedRole; nothing was removed. */
      roleChanged?: true;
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
  let activityRecorded = true;
  if (params.memberId) {
    const ownerCheck = params.expectedUserId !== undefined;
    const owners = [...new Set([params.expectedUserId ?? null, ...(params.orUserId ? [params.orUserId] : [])])];
    const ownerMatches = (userId: string | null | undefined) => owners.includes(userId ?? null);
    const ownerChanged = (row: { id: string; role: EventMemberRole }) => ({
      ok: true as const,
      removed: false,
      ownerChanged: true as const,
      memberId: row.id,
      email: email.trim(),
      previousRole: row.role,
      event,
    });
    existing = null;
    removed = false;
    // The write repeats the owner check and the role and updatedAt it read, so
    // a link or a role change that lands between the read and the write leaves
    // the row alone.
    // One guarded write, pinned to the role and updatedAt read. It is not
    // retried after a miss: a remove and re-add reuses the id and can finish
    // before a retry reads, so a replacement grant looks like a role change.
    if (params.memberId) {
      const row = await prisma.eventMember.findFirst({
        where: { id: params.memberId, eventId: event.id, status: "ACTIVE" },
        select: { id: true, role: true, email: true, userId: true, updatedAt: true },
      });
      // The row is chosen by id, so record and report its own address, never
      // whatever email the caller sent with the id.
      if (row?.email) email = row.email;
      if (row) {
        if (ownerCheck && !ownerMatches(row.userId)) return ownerChanged(row);
        if (params.expectedRole !== undefined && row.role !== params.expectedRole) {
          return { ...ownerChanged(row), ownerChanged: undefined, roleChanged: true as const };
        }
        existing = { id: row.id, role: row.role };
        const result = await prisma.eventMember.updateMany({
          where: {
            id: row.id,
            status: "ACTIVE",
            role: row.role,
            // Pinned to the version read, except that an invitation read
            // unlinked may since have linked to the person (orUserId) on
            // sign-in, which moves updatedAt; the role and owner still match.
            ...(row.userId === null && params.orUserId
              ? { AND: [{ OR: [{ updatedAt: row.updatedAt }, { userId: params.orUserId }] }] }
              : { updatedAt: row.updatedAt }),
            ...(!ownerCheck ? {} : owners.length === 1 ? { userId: owners[0] } : { OR: owners.map((userId) => ({ userId })) }),
          },
          data: { status: "REMOVED" },
        });
        removed = result.count > 0;
      }
    }
    if (existing && !removed) {
      // The guarded write changed nothing. Re-read to say why: linked to
      // someone else since the read (left in place), or already gone. Still
      // active under the expected owner (the role kept changing under every
      // attempt) can't be explained, so report it as unconfirmed rather than
      // as gone.
      const after = await prisma.eventMember.findFirst({
        where: { id: existing.id, eventId: event.id },
        select: { status: true, userId: true },
      });
      if (after?.status === "ACTIVE") {
        if (ownerCheck && !ownerMatches(after.userId)) return ownerChanged(existing);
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
      const recorded = await recordActivity({
        eventId: event.id,
        name: ACTIVITY_EVENT_NAMES.projectTeamMemberRemoved,
        summary: `${email.trim()} removed from the team`,
        fields: { email: email.trim() },
        actorType: "HUMAN",
        actorId: params.actorId,
      });
      // recordActivity reports a failed write by returning ok: false.
      if (!recorded.ok) activityRecorded = false;
    } catch (error) {
      logError("Team member removal activity write failed", error, { scope: "event-team" });
      activityRecorded = false;
    }
  }

  return {
    ok: true,
    removed,
    memberId: existing?.id ?? null,
    email: email.trim(),
    previousRole: existing?.role ?? null,
    event,
    // False only when the removal committed but its activity entry did not.
    activityRecorded,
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
    select: { id: true, role: true, email: true, updatedAt: true },
  });
  if (!existing) return notOnTeam;

  const role = params.role as EventMemberRole;
  // The write repeats the role and updatedAt it read, so it applies only to
  // the grant the operator saw. A row removed and re-added reuses its id, but
  // every write to it moves updatedAt, so a replacement grant is never
  // overwritten by a change meant for the earlier one. The audit's
  // previousRole is the role this write replaced.
  const result = await prisma.eventMember.updateMany({
    where: { id: existing.id, status: "ACTIVE", role: existing.role, updatedAt: existing.updatedAt },
    data: { role },
  });
  if (result.count > 0) {
    return { ok: true, id: existing.id, email: existing.email, previousRole: existing.role, role, event };
  }
  const current = await prisma.eventMember.findFirst({
    where: { id: existing.id, eventId: event.id, status: "ACTIVE" },
    select: { id: true },
  });
  if (!current) return notOnTeam;
  return { ok: false, error: "Their access changed while this ran, so nothing was changed. Refresh and try again." };
}
