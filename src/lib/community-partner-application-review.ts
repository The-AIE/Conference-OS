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
 * row and the other changes nothing. Declining creates no partner, no
 * invitation and no message. Approval is not implemented here. See #888.
 *
 * Never log applicant names, addresses or group details from this module.
 */

import type { CommunityPartnerApplicationStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireEventMemberAction } from "@/lib/event-member";

export const APPLICATION_STATUSES = ["PENDING", "APPROVED", "DECLINED"] as const satisfies
  readonly CommunityPartnerApplicationStatus[];
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export type ApplicationStatusFilter = ApplicationStatus | "ALL";

/** The most applications one page of the queue loads. */
export const APPLICATION_QUEUE_LIMIT = 200;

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

const reviewSelect = {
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

/** The reviewer's account ID, or null. Denied attempts write nothing. */
async function reviewerFor(eventId: string): Promise<string | null> {
  if (typeof eventId !== "string" || !eventId) return null;
  const access = await requireEventMemberAction(eventId, "event:manage", { linkIdentity: false });
  return access?.clerkUserId?.trim() ? access.clerkUserId : null;
}

export async function listApplicationsForReview(input: {
  eventId: string;
  status?: ApplicationStatusFilter;
}): Promise<
  | { ok: true; applications: ApplicationForReview[]; counts: Record<ApplicationStatus, number>; truncated: boolean }
  | { ok: false; reason: "forbidden" }
> {
  if (!(await reviewerFor(input.eventId))) return { ok: false, reason: "forbidden" };
  const status = parseApplicationStatusFilter(input.status);
  const where = { eventId: input.eventId, ...(status === "ALL" ? {} : { status }) };
  const [rows, grouped] = await Promise.all([
    prisma.communityPartnerApplication.findMany({
      where, select: reviewSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: APPLICATION_QUEUE_LIMIT + 1,
    }),
    prisma.communityPartnerApplication.groupBy({
      by: ["status"], where: { eventId: input.eventId }, _count: { _all: true },
    }),
  ]);
  const counts: Record<ApplicationStatus, number> = { PENDING: 0, APPROVED: 0, DECLINED: 0 };
  for (const group of grouped) counts[group.status] = group._count._all;
  return {
    ok: true, counts, truncated: rows.length > APPLICATION_QUEUE_LIMIT,
    applications: rows.slice(0, APPLICATION_QUEUE_LIMIT),
  };
}

export async function getApplicationForReview(input: {
  eventId: string;
  applicationId: string;
}): Promise<{ ok: true; application: ApplicationForReview } | { ok: false; reason: ReviewFailure }> {
  if (!(await reviewerFor(input.eventId))) return { ok: false, reason: "forbidden" };
  if (typeof input.applicationId !== "string" || !input.applicationId) return { ok: false, reason: "not_found" };
  const application = await prisma.communityPartnerApplication.findFirst({
    where: { id: input.applicationId, eventId: input.eventId }, select: reviewSelect,
  });
  return application ? { ok: true, application } : { ok: false, reason: "not_found" };
}

/**
 * Decline one pending application in the authorized event.
 *
 * The reviewer and time are written only by the statement that moves the row
 * out of PENDING. A repeat, a lost race, a demo event, another event's ID and
 * an unauthorized caller all leave every row exactly as it was.
 */
export async function declineApplication(input: {
  eventId: string;
  applicationId: string;
  now?: Date;
}): Promise<DeclineResult> {
  const reviewedBy = await reviewerFor(input.eventId);
  if (!reviewedBy) return { ok: false, reason: "forbidden" };
  const { eventId, applicationId } = input;
  if (typeof applicationId !== "string" || !applicationId) return { ok: false, reason: "not_found" };

  const changed = await prisma.communityPartnerApplication.updateMany({
    where: { id: applicationId, eventId, status: "PENDING", NOT: { event: { demoMode: true } } },
    data: { status: "DECLINED", reviewedBy, reviewedAt: input.now ?? new Date() },
  });

  const current = await prisma.communityPartnerApplication.findFirst({
    where: { id: applicationId, eventId },
    select: { ...reviewSelect, event: { select: { demoMode: true } } },
  });
  if (!current) return { ok: false, reason: "not_found" };
  const { event, ...application } = current;
  if (changed.count === 1) return { ok: true, application };
  if (application.status !== "PENDING") return { ok: false, reason: "already_decided", status: application.status };
  // Still pending and unchanged: the demo guard refused the write.
  return { ok: false, reason: event.demoMode === true ? "demo" : "not_found" };
}
