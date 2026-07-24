/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure visibility predicates for public search (#12).
 * Keep these free of Prisma so unit tests can assert draft/private exclusion
 * without a database.
 */

/** Event statuses visible in the public events index and public search. */
export const PUBLIC_EVENT_STATUSES = ["PUBLISHED", "COMPLETED"] as const;

export type PublicEventStatus = (typeof PUBLIC_EVENT_STATUSES)[number];

export function isPublicEventStatus(
  status: string | null | undefined
): status is PublicEventStatus {
  return (
    status === "PUBLISHED" || status === "COMPLETED"
  );
}

/**
 * #116: PRIVATE events are unlisted. Null/PUBLIC = listed (today's default).
 */
export function isPrivateEventVisibility(
  visibility: string | null | undefined
): boolean {
  return visibility === "PRIVATE";
}

/** Status + visibility both required for public index/search listing. */
export function isPubliclyListedEvent(input: {
  status: string | null | undefined;
  visibility?: string | null;
}): boolean {
  return (
    isPublicEventStatus(input.status) &&
    !isPrivateEventVisibility(input.visibility)
  );
}

/**
 * Schedule is public when not explicitly DRAFT.
 * Null is legacy "already live" (see schedule-visibility.ts).
 */
export function isPublicScheduleStatus(
  scheduleStatus: string | null | undefined
): boolean {
  return scheduleStatus !== "DRAFT";
}

/** Sessions only surface publicly when published on a public schedule. */
export function isPublicSession(input: {
  isPublished: boolean;
  eventStatus: string;
  scheduleStatus: string | null | undefined;
}): boolean {
  return (
    input.isPublished === true &&
    isPublicEventStatus(input.eventStatus) &&
    isPublicScheduleStatus(input.scheduleStatus)
  );
}

/** FAQ / policy "pages" only when published on a public event. */
export function isPublicPage(input: {
  isPublished: boolean;
  eventStatus: string;
}): boolean {
  return input.isPublished === true && isPublicEventStatus(input.eventStatus);
}

/** Sponsors / tracks on public events only. */
export function isPublicEventScoped(eventStatus: string): boolean {
  return isPublicEventStatus(eventStatus);
}

/**
 * Organizer search must never return rows whose eventId differs from the
 * active workspace event.
 */
export function isEventScoped(
  rowEventId: string | null | undefined,
  activeEventId: string
): boolean {
  return Boolean(activeEventId) && rowEventId === activeEventId;
}
