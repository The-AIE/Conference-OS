/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
/**
 * Organizer review of community partner applications (#885).
 *
 * Every read and every decision first requires event:manage on the exact
 * event, then scopes the application ID to that event. A decline is one
 * conditional statement, so of two racing reviewers exactly one changes the
 * row and the other changes nothing. Reads and decisions both run inside
 * `whileAuthorized`: an event member's grant is locked and the member is
 * authorized again in the same transaction as the query, so removing, demoting
 * or reassigning a manager cannot land between the access check and the
 * applicant data that check released, or the decision it allowed. A site
 * administrator's role lives with the identity provider and cannot be locked;
 * it is checked again immediately before the query, which narrows that window
 * without closing it. Declining creates no partner, no invitation and no
 * message. Approval lives in `community-partner-provision.ts` (#888).
 *
 * Never log applicant names, addresses or group details from this module.
 */

import type { CommunityPartnerApplicationStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireEventMemberAction, type EventMemberAccess } from "@/lib/event-member";

export const APPLICATION_STATUSES = ["PENDING", "APPROVED", "DECLINED"] as const satisfies
  readonly CommunityPartnerApplicationStatus[];
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export type ApplicationStatusFilter = ApplicationStatus | "ALL";

/** Applications per page of the queue. Every page is reachable, so none is ever hidden. */
export const APPLICATION_PAGE_SIZE = 50;

export type ApplicationForReview = {
  id: string;
  groupName: string;
  website: string | null;
  description: string | null;
  status: ApplicationStatus;
  createdAt: Date;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  organizers: { id: string; name: string; email: string }[];
};

export type ReviewFailure = "forbidden" | "not_found";
export type DeclineFailure = ReviewFailure | "demo" | "already_decided";

export type DeclineResult =
  | { ok: true; application: ApplicationForReview }
  /** `status` is set only for `already_decided`: the decision that stands. */
  | { ok: false; reason: DeclineFailure; status?: ApplicationStatus };

export const reviewSelect = {
  id: true, groupName: true, website: true, description: true, status: true,
  createdAt: true, reviewedBy: true, reviewedAt: true,
  organizers: { select: { id: true, name: true, email: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
} satisfies Prisma.CommunityPartnerApplicationSelect;

export function parseApplicationStatusFilter(value: unknown): ApplicationStatusFilter {
  return APPLICATION_STATUSES.find(status => status === value) ?? "ALL";
}

/** Only an http or https address is safe to render as a link. */
export function safeApplicationWebsite(website: string | null): string | null {
  if (!website) return null;
  try {
    const url = new URL(website);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** The reviewer's access, or null. Denied attempts write nothing. */
export async function reviewerFor(eventId: string): Promise<EventMemberAccess | null> {
  if (typeof eventId !== "string" || !eventId) return null;
  const access = await requireEventMemberAction(eventId, "event:manage", { linkIdentity: false });
  return access?.clerkUserId?.trim() ? access : null;
}

export const DENIED = Symbol("denied");

/**
 * Lock the reviewer's grant and authorize again inside `tx`. See `whileAuthorized`. Approval
 * (#888) calls this as the first statement of its own serializable transaction.
 */
export async function stillAuthorized(
  tx: Prisma.TransactionClient, eventId: string, access: EventMemberAccess,
): Promise<boolean> {
  if (access.kind === "member") {
    await tx.$queryRaw`
      SELECT "id" FROM "EventMember" WHERE "id" = ${access.memberId} AND "eventId" = ${eventId} FOR SHARE`;
    const current = await reviewerFor(eventId);
    return current?.kind === "member" && current.memberId === access.memberId;
  }
  // Site-admin is a Clerk role, not an EventMember row. Recheck it immediately before the query.
  const current = await reviewerFor(eventId);
  return current?.kind === "global_admin" && current.clerkUserId === access.clerkUserId;
}

/**
 * Run `work` only while `access` still stands, in one transaction.
 *
 * For an event member the grant row is share-locked first. A change to it that is already in
 * flight finishes before the lock is granted and a later one waits until `work` commits, so the
 * second authorization below sees the grant exactly as it is for the whole of `work`. Rechecking
 * only role and status would miss a membership handed to someone else, so the signed-in account
 * must still resolve to this exact row and still hold event:manage. Which account a row belongs
 * to is decided by the shared matching rule (linked account or verified address), not here.
 */
async function whileAuthorized<T>(
  eventId: string,
  access: EventMemberAccess,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T | typeof DENIED> {
  return prisma.$transaction(async tx => {
    if (!(await stillAuthorized(tx, eventId, access))) return DENIED;
    return work(tx);
  }, { maxWait: 5_000, timeout: 10_000 });
}

export function parseApplicationPage(value: unknown): number {
  const page = typeof value === "string" && /^[1-9][0-9]{0,6}$/.test(value) ? Number(value) : 1;
  return Number.isSafeInteger(page) ? page : 1;
}

export async function listApplicationsForReview(input: {
  eventId: string;
  status?: ApplicationStatusFilter;
  /** 1-based. A page past the end returns the last page. */
  page?: number;
}): Promise<
  | {
      ok: true;
      applications: ApplicationForReview[];
      counts: Record<ApplicationStatus, number>;
      page: number;
      pageCount: number;
    }
  | { ok: false; reason: "forbidden" }
> {
  const access = await reviewerFor(input.eventId);
  if (!access) return { ok: false, reason: "forbidden" };
  const status = parseApplicationStatusFilter(input.status);
  const where = { eventId: input.eventId, ...(status === "ALL" ? {} : { status }) };
  const requested = Number.isSafeInteger(input.page) && (input.page as number) > 0 ? (input.page as number) : 1;
  const listed = await whileAuthorized(input.eventId, access, async tx => {
    // The count and the rows are separate reads, so a concurrent decline can empty the page the
    // count pointed at. Count again and clamp again rather than show an empty page that has rows.
    for (let attempt = 0; ; attempt++) {
      const grouped = await tx.communityPartnerApplication.groupBy({
        by: ["status"], where: { eventId: input.eventId }, _count: { _all: true },
      });
      const counts: Record<ApplicationStatus, number> = { PENDING: 0, APPROVED: 0, DECLINED: 0 };
      for (const group of grouped) counts[group.status] = group._count._all;
      const matching = status === "ALL" ? counts.PENDING + counts.APPROVED + counts.DECLINED : counts[status];
      const pageCount = Math.max(1, Math.ceil(matching / APPLICATION_PAGE_SIZE));
      const page = Math.min(requested, pageCount);
      const applications = await tx.communityPartnerApplication.findMany({
        where, select: reviewSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * APPLICATION_PAGE_SIZE, take: APPLICATION_PAGE_SIZE,
      });
      const stale = applications.length === 0 && page > 1;
      if (!stale || attempt >= 2) {
        // After the retries a still-empty later page reports itself as the last page it can prove.
        return { counts, applications, page, pageCount: stale ? page : pageCount };
      }
    }
  });
  return listed === DENIED ? { ok: false, reason: "forbidden" } : { ok: true, ...listed };
}

export async function getApplicationForReview(input: {
  eventId: string;
  applicationId: string;
}): Promise<{ ok: true; application: ApplicationForReview } | { ok: false; reason: ReviewFailure }> {
  const access = await reviewerFor(input.eventId);
  if (!access) return { ok: false, reason: "forbidden" };
  if (typeof input.applicationId !== "string" || !input.applicationId) return { ok: false, reason: "not_found" };
  const application = await whileAuthorized(input.eventId, access, tx => tx.communityPartnerApplication.findFirst({
    where: { id: input.applicationId, eventId: input.eventId }, select: reviewSelect,
  }));
  if (application === DENIED) return { ok: false, reason: "forbidden" };
  return application ? { ok: true, application } : { ok: false, reason: "not_found" };
}

/**
 * Decline one pending application in the authorized event.
 *
 * The reviewer and time are written only by the statement that moves the row
 * out of PENDING. A repeat, a lost race, a demo event, another event's ID, an
 * unauthorized caller and a member whose grant was withdrawn before the write
 * all leave every row exactly as it was.
 */
export async function declineApplication(input: {
  eventId: string;
  applicationId: string;
  now?: Date;
}): Promise<DeclineResult> {
  const access = await reviewerFor(input.eventId);
  if (!access) return { ok: false, reason: "forbidden" };
  const reviewedBy = access.clerkUserId;
  const { eventId, applicationId } = input;
  if (typeof applicationId !== "string" || !applicationId) return { ok: false, reason: "not_found" };

  // The decision and the row it reports are read under the same held grant.
  const outcome = await whileAuthorized(eventId, access, async tx => {
    const changed = await tx.communityPartnerApplication.updateMany({
      where: { id: applicationId, eventId, status: "PENDING", NOT: { event: { demoMode: true } } },
      data: { status: "DECLINED", reviewedBy, reviewedAt: input.now ?? new Date() },
    });
    const current = await tx.communityPartnerApplication.findFirst({
      where: { id: applicationId, eventId },
      select: { ...reviewSelect, event: { select: { demoMode: true } } },
    });
    return { changed, current };
  });
  if (outcome === DENIED) return { ok: false, reason: "forbidden" };
  const { changed, current } = outcome;
  if (!current) return { ok: false, reason: "not_found" };
  const { event, ...application } = current;
  if (changed.count === 1) return { ok: true, application };
  if (application.status !== "PENDING") return { ok: false, reason: "already_decided", status: application.status };
  // Still pending and unchanged: the demo guard refused the write.
  return { ok: false, reason: event.demoMode === true ? "demo" : "not_found" };
}
