/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import type {
  Prisma,
  PrismaClient,
  ReviewStatus,
  PullQuoteStatus,
} from "@prisma/client";
import { publicEventListingWhere } from "./public-event-listing";
import { isSchedulePublished } from "./schedule-visibility";
import { findPublicEventSpeaker } from "./public-speaker-session";
import { peopleOnSession } from "./public-speaker-people";
import { slugify } from "./slug";
import {
  encodeKeysetCursor,
  sliceCursorPage,
  type KeysetCursor,
} from "./list-pagination";
export type FeedbackDb = Prisma.TransactionClient | PrismaClient;
export type FeedbackView = "public" | "moderation";
type Query<S> = {
  eventId: string;
  view: FeedbackView;
  sessionId?: string;
  status?: S;
  cursor: KeysetCursor | null;
  pageSize: number;
};
export const SESSION_REVIEW_PUBLIC_SELECT = {
  id: true,
  rating: true,
  comment: true,
  attendeeName: true,
  isHighlighted: true,
  createdAt: true,
} as const satisfies Prisma.SessionReviewSelect;
export const SESSION_REVIEW_FEEDBACK_SELECT = {
  ...SESSION_REVIEW_PUBLIC_SELECT,
  sessionId: true,
  status: true,
  source: true,
  session: { select: { eventId: true } },
} as const satisfies Prisma.SessionReviewSelect;
export const EVENT_REVIEW_PUBLIC_SELECT = {
  ...SESSION_REVIEW_PUBLIC_SELECT,
  npsScore: true,
} as const satisfies Prisma.EventReviewSelect;
export const EVENT_REVIEW_FEEDBACK_SELECT = {
  ...EVENT_REVIEW_PUBLIC_SELECT,
  eventId: true,
  status: true,
  source: true,
} as const satisfies Prisma.EventReviewSelect;
// Public DTO fields; moderation and cursor metadata are selected separately.
export const TESTIMONIAL_PUBLIC_SELECT = {
  id: true,
  eventId: true,
  authorName: true,
  authorRole: true,
  authorTitle: true,
  avatarUrl: true,
  quote: true,
  rating: true,
  mediaUrl: true,
  mediaType: true,
  isHighlighted: true,
} as const satisfies Prisma.EventTestimonialSelect;
export const TESTIMONIAL_FEEDBACK_SELECT = {
  ...TESTIMONIAL_PUBLIC_SELECT,
  createdAt: true,
  status: true,
  consentedAt: true,
  captionsUrl: true,
  mediaPosterUrl: true,
  source: true,
  orderIndex: true,
  updatedAt: true,
} as const satisfies Prisma.EventTestimonialSelect;
// createdAt is internal cursor position, never a public quote row field.
export const PULL_QUOTE_PUBLIC_SELECT = {
  id: true,
  quoteText: true,
  speakerName: true,
  sessionId: true,
} as const satisfies Prisma.SessionPullQuoteSelect;
export const PULL_QUOTE_FEEDBACK_SELECT = {
  ...PULL_QUOTE_PUBLIC_SELECT,
  createdAt: true,
  eventId: true,
  status: true,
  source: true,
  displayOrder: true,
  sourceExcerpt: true,
  publishedAt: true,
  updatedAt: true,
} as const satisfies Prisma.SessionPullQuoteSelect;
export type SessionReviewPublicRow = Prisma.SessionReviewGetPayload<{
  select: typeof SESSION_REVIEW_PUBLIC_SELECT;
}>;
export type SessionReviewFeedbackRow = Prisma.SessionReviewGetPayload<{
  select: typeof SESSION_REVIEW_FEEDBACK_SELECT;
}>;
export type EventReviewPublicRow = Prisma.EventReviewGetPayload<{
  select: typeof EVENT_REVIEW_PUBLIC_SELECT;
}>;
export type EventReviewFeedbackRow = Prisma.EventReviewGetPayload<{
  select: typeof EVENT_REVIEW_FEEDBACK_SELECT;
}>;
export type TestimonialPublicRow = Prisma.EventTestimonialGetPayload<{
  select: typeof TESTIMONIAL_PUBLIC_SELECT;
}>;
export type TestimonialFeedbackRow = Prisma.EventTestimonialGetPayload<{
  select: typeof TESTIMONIAL_FEEDBACK_SELECT;
}>;
export type PullQuotePublicRow = Prisma.SessionPullQuoteGetPayload<{
  select: typeof PULL_QUOTE_PUBLIC_SELECT;
}>;
export type PullQuoteFeedbackRow = Prisma.SessionPullQuoteGetPayload<{
  select: typeof PULL_QUOTE_FEEDBACK_SELECT;
}>;
const orderBy = [{ createdAt: "desc" }, { id: "desc" }] as const;
function position(cursor: KeysetCursor | null) {
  return cursor
    ? {
        OR: [
          { createdAt: { lt: new Date(cursor.v!) } },
          { createdAt: new Date(cursor.v!), id: { lt: cursor.id } },
        ],
      }
    : {};
}
function page<T extends { id: string; createdAt: Date }>(
  rows: T[],
  pageSize: number,
) {
  const { rows: result, nextCursor } = sliceCursorPage(rows, pageSize, (r) =>
    encodeKeysetCursor({ v: r.createdAt.toISOString(), id: r.id }),
  );
  return { rows: result, nextCursor };
}
async function publicEvent(db: FeedbackDb, eventId: string) {
  return db.event.findFirst({
    where: { AND: [{ id: eventId }, publicEventListingWhere()] },
    select: { id: true, slug: true, status: true, scheduleStatus: true },
  });
}
export async function listSessionReviewsForEvent(
  db: FeedbackDb,
  q: Query<ReviewStatus>,
) {
  if (q.view === "public") {
    const event = await publicEvent(db, q.eventId);
    if (!event || !isSchedulePublished(event.scheduleStatus))
      return page<SessionReviewPublicRow>([], q.pageSize);
  }
  const where: Prisma.SessionReviewWhereInput = {
    AND: [
      {
        session: { eventId: q.eventId },
        sessionId: q.sessionId,
        status: q.status,
      },
      q.view === "public"
        ? { status: "APPROVED", session: { isPublished: true } }
        : {},
      position(q.cursor),
    ],
  };
  const args = { where, orderBy: [...orderBy], take: q.pageSize + 1 };
  return q.view === "public"
    ? page(
        await db.sessionReview.findMany({
          ...args,
          select: SESSION_REVIEW_PUBLIC_SELECT,
        }),
        q.pageSize,
      )
    : page(
        await db.sessionReview.findMany({
          ...args,
          select: SESSION_REVIEW_FEEDBACK_SELECT,
        }),
        q.pageSize,
      );
}
export async function listEventReviewsForEvent(
  db: FeedbackDb,
  q: Query<ReviewStatus>,
) {
  if (q.view === "public" && !(await publicEvent(db, q.eventId)))
    return page<EventReviewPublicRow>([], q.pageSize);
  const where: Prisma.EventReviewWhereInput = {
    AND: [
      { eventId: q.eventId, status: q.status },
      q.view === "public" ? { status: "APPROVED" } : {},
      position(q.cursor),
    ],
  };
  const args = { where, orderBy: [...orderBy], take: q.pageSize + 1 };
  return q.view === "public"
    ? page(
        await db.eventReview.findMany({
          ...args,
          select: EVENT_REVIEW_PUBLIC_SELECT,
        }),
        q.pageSize,
      )
    : page(
        await db.eventReview.findMany({
          ...args,
          select: EVENT_REVIEW_FEEDBACK_SELECT,
        }),
        q.pageSize,
      );
}
export async function listTestimonialsForEvent(
  db: FeedbackDb,
  q: Query<ReviewStatus>,
) {
  if (q.view === "public" && !(await publicEvent(db, q.eventId)))
    return { rows: [] as TestimonialPublicRow[], nextCursor: null };
  const where: Prisma.EventTestimonialWhereInput = {
    AND: [
      { eventId: q.eventId, status: q.status },
      q.view === "public"
        ? { status: "APPROVED", consentedAt: { not: null } }
        : {},
      position(q.cursor),
    ],
  };
  const args = { where, orderBy: [...orderBy], take: q.pageSize + 1 };
  if (q.view === "moderation")
    return page(
      await db.eventTestimonial.findMany({
        ...args,
        select: TESTIMONIAL_FEEDBACK_SELECT,
      }),
      q.pageSize,
    );
  const result = page(
    await db.eventTestimonial.findMany({
      ...args,
      select: { ...TESTIMONIAL_PUBLIC_SELECT, createdAt: true },
    }),
    q.pageSize,
  );
  return {
    ...result,
    rows: result.rows.map(
      ({
        id,
        eventId,
        authorName,
        authorRole,
        authorTitle,
        avatarUrl,
        quote,
        rating,
        mediaUrl,
        mediaType,
        isHighlighted,
      }): TestimonialPublicRow => ({
        id,
        eventId,
        authorName,
        authorRole,
        authorTitle,
        avatarUrl,
        quote,
        rating,
        mediaUrl,
        mediaType,
        isHighlighted,
      }),
    ),
  };
}
export async function listPullQuotesForEvent(
  db: FeedbackDb,
  q: Query<PullQuoteStatus>,
) {
  const scope = {
    eventId: q.eventId,
    session: { eventId: q.eventId },
    sessionId: q.sessionId,
    status: q.status,
  };
  if (q.view === "moderation")
    return page(
      await db.sessionPullQuote.findMany({
        where: { AND: [scope, position(q.cursor)] },
        orderBy: [...orderBy],
        take: q.pageSize + 1,
        select: PULL_QUOTE_FEEDBACK_SELECT,
      }),
      q.pageSize,
    );
  const event = await publicEvent(db, q.eventId);
  if (!event || !isSchedulePublished(event.scheduleStatus))
    return { rows: [] as PullQuotePublicRow[], nextCursor: null };
  // Scan bounded batches until enough reachable rows exist. Hidden positions never escape.
  const eligible: (PullQuotePublicRow & { createdAt: Date })[] = [];
  const reachable = new Map<string, boolean>();
  let cursor = q.cursor;
  while (eligible.length <= q.pageSize) {
    const rows = await db.sessionPullQuote.findMany({
      where: {
        AND: [
          scope,
          {
            status: "PUBLISHED",
            session: { eventId: q.eventId, isPublished: true },
          },
          position(cursor),
        ],
      },
      orderBy: [...orderBy],
      take: q.pageSize + 1,
      select: { ...PULL_QUOTE_PUBLIC_SELECT, createdAt: true },
    });
    for (const row of rows) {
      let visible = reachable.get(row.sessionId);
      if (visible === undefined) {
        const session = await db.session.findFirst({
          where: { id: row.sessionId, eventId: q.eventId, isPublished: true },
          select: {
            speakerName: true,
            speakers: { select: { name: true, displayOrder: true } },
          },
        });
        visible = false;
        // Reuse the real profile resolver, including name collisions, window and membership gates.
        for (const key of [
          row.sessionId,
          ...peopleOnSession(session ?? {}).map((p) => slugify(p.name)),
        ]) {
          const profile = await findPublicEventSpeaker(event.slug, key);
          for (const visibleSession of profile?.sessions ?? [])
            reachable.set(visibleSession.id, true);
          if (profile?.sessions.some((s) => s.id === row.sessionId)) {
            visible = true;
            break;
          }
        }
        reachable.set(row.sessionId, visible);
      }
      if (visible) eligible.push(row);
      if (eligible.length > q.pageSize) break;
    }
    if (rows.length < q.pageSize + 1) break;
    const last = rows.at(-1)!;
    cursor = { id: last.id, v: last.createdAt.toISOString() };
  }
  const result = page(eligible, q.pageSize);
  return {
    ...result,
    rows: result.rows.map(
      ({ id, quoteText, speakerName, sessionId }): PullQuotePublicRow => ({
        id,
        quoteText,
        speakerName,
        sessionId,
      }),
    ),
  };
}
