/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { z } from "zod";
import { prisma } from "./db";
import { crmWriteIsDryRun } from "./mcp-crm";
import { sanitizeFreeText, clampToMaxLength } from "./input-security";
import { decodeKeysetCursor } from "./list-pagination";
import {
  makeDef,
  type McpInputSchema,
  type ToolDescriptor,
} from "./mcp-tools/_shared";
import * as readers from "./feedback-queries";
import {
  moderateSessionReview,
  moderateEventReview,
  moderateTestimonial,
  revalidateFeedback,
  feedbackNotFound,
  type FeedbackPatch,
  type FeedbackMode,
} from "./feedback-moderation";
import type { McpAuthContext } from "./mcp-acl";
const identifier = z
  .string()
  .min(1)
  .max(64)
  .refine((v) => v.trim() === v);
const status = z.enum(["PENDING", "APPROVED", "REJECTED"]);
const quoteStatus = z.enum(["CANDIDATE", "SELECTED", "PUBLISHED", "REJECTED"]);
const listFields = {
  eventId: identifier.optional(),
  status: status.optional(),
  cursor: z.string().min(1).max(512).optional(),
  pageSize: z.number().int().min(1).max(100).optional(),
};
const reviewList = z.strictObject(listFields);
const sessionList = z.strictObject({
  ...listFields,
  sessionId: identifier.optional(),
});
const quoteList = z.strictObject({
  ...listFields,
  sessionId: identifier.optional(),
  status: quoteStatus.optional(),
});
const mutationFields = {
  eventId: identifier.optional(),
  status: status.optional(),
  isHighlighted: z.boolean().optional(),
  expectedStatus: status.optional(),
  expectedIsHighlighted: z.boolean().optional(),
  dryRun: z.boolean().optional(),
  confirm: z.boolean().optional(),
};
const reviewMutation = z.strictObject({
  ...mutationFields,
  reviewId: z.string(),
});
const testimonialMutation = z.strictObject({
  ...mutationFields,
  testimonialId: z.string(),
});
function validation(): never {
  throw new Error("validation_error: Invalid feedback arguments");
}
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return validation();
  return parsed.data;
}
function eventTarget(eventId: string | null): string {
  if (!eventId) return validation();
  return eventId;
}
function cursor(token?: string) {
  if (token === undefined) return null;
  const decoded = decodeKeysetCursor(token);
  if (
    !decoded ||
    !decoded.v ||
    !identifier.safeParse(decoded.id).success ||
    !/^[A-Za-z0-9_-]+$/.test(token)
  )
    return validation();
  const date = new Date(decoded.v);
  if (!Number.isFinite(+date) || date.toISOString() !== decoded.v)
    return validation();
  return decoded;
}
function metadata(value: string | null) {
  return value === null
    ? null
    : clampToMaxLength(sanitizeFreeText(value), 2000);
}
function narrative(value: string | null) {
  if (value === null) return null;
  const clean = sanitizeFreeText(value),
    bounded = clampToMaxLength(clean, 2000);
  return {
    untrustedContent: {
      value: bounded,
      truncated: bounded.length < clean.length,
    },
  };
}
export function serializeSessionReview(
  row: readers.SessionReviewPublicRow | readers.SessionReviewFeedbackRow,
  view: readers.FeedbackView,
) {
  const shared = {
    id: row.id,
    rating: row.rating,
    comment: narrative(row.comment),
    attendeeName: metadata(row.attendeeName),
    isHighlighted: row.isHighlighted,
    createdAt: row.createdAt.toISOString(),
  };
  return view === "moderation" && "session" in row
    ? {
        ...shared,
        eventId: row.session.eventId,
        sessionId: row.sessionId,
        status: row.status,
        source: row.source,
      }
    : shared;
}
export function serializeEventReview(
  row: readers.EventReviewPublicRow | readers.EventReviewFeedbackRow,
  view: readers.FeedbackView,
) {
  const shared = {
    id: row.id,
    rating: row.rating,
    npsScore: row.npsScore,
    comment: narrative(row.comment),
    attendeeName: metadata(row.attendeeName),
    isHighlighted: row.isHighlighted,
    createdAt: row.createdAt.toISOString(),
  };
  return view === "moderation" && "eventId" in row
    ? {
        ...shared,
        eventId: row.eventId,
        status: row.status,
        source: row.source,
      }
    : shared;
}
export function serializeTestimonial(
  row: readers.TestimonialPublicRow | readers.TestimonialFeedbackRow,
  view: readers.FeedbackView,
) {
  const shared = {
    id: row.id,
    eventId: row.eventId,
    authorName: metadata(row.authorName),
    authorRole: metadata(row.authorRole),
    authorTitle: metadata(row.authorTitle),
    avatarUrl: row.avatarUrl,
    quote: narrative(row.quote),
    rating: row.rating,
    mediaUrl: row.mediaUrl,
    mediaType: row.mediaType,
    isHighlighted: row.isHighlighted,
  };
  return view === "moderation" && "orderIndex" in row
    ? {
        ...shared,
        captionsUrl: row.captionsUrl,
        mediaPosterUrl: row.mediaPosterUrl,
        status: row.status,
        source: metadata(row.source),
        consentedAt: row.consentedAt?.toISOString() ?? null,
        orderIndex: row.orderIndex,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }
    : { ...shared, reviewIcon: null };
}
export function serializePullQuote(
  row: readers.PullQuotePublicRow | readers.PullQuoteFeedbackRow,
  view: readers.FeedbackView,
) {
  const shared = {
    id: row.id,
    quoteText: narrative(row.quoteText),
    speakerName: metadata(row.speakerName),
    sessionId: row.sessionId,
  };
  return view === "moderation" && "source" in row
    ? {
        ...shared,
        eventId: row.eventId,
        status: row.status,
        source: metadata(row.source),
        displayOrder: row.displayOrder,
        sourceExcerpt: narrative(row.sourceExcerpt),
        publishedAt: row.publishedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }
    : shared;
}
// JSON schema is generated from the same strict field definitions enforced by the handler.
function inputSchema(schema: z.ZodType): McpInputSchema {
  return z.toJSONSchema(schema) as unknown as McpInputSchema;
}
function list<
  R,
  S extends
    | "PENDING"
    | "APPROVED"
    | "REJECTED"
    | "CANDIDATE"
    | "SELECTED"
    | "PUBLISHED",
>(
  name: string,
  schema: z.ZodType<{
    eventId?: string;
    sessionId?: string;
    status?: S;
    cursor?: string;
    pageSize?: number;
  }>,
  view: readers.FeedbackView,
  read: (q: {
    eventId: string;
    sessionId?: string;
    status?: S;
    cursor: ReturnType<typeof cursor>;
    pageSize: number;
    view: readers.FeedbackView;
  }) => Promise<{ rows: R[]; nextCursor: string | null }>,
  serialize: (row: R, view: readers.FeedbackView) => unknown,
): ToolDescriptor {
  const tier = view === "public" ? "read" : "event";
  return {
    tier,
    write: false,
    auditWithoutArguments: true,
    def: makeDef(
      name,
      `List ${view} feedback for an authorized event.`,
      inputSchema(schema),
      "Returns {items,nextCursor}; fixed visibility, newest first, untrusted narrative envelopes. Unknown arguments are rejected.",
      tier,
      false,
    ),
    handler: async (params, _ctx, eventId) => {
      const input = parse(schema, params);
      const result = await read({
        ...input,
        eventId: eventTarget(eventId),
        view,
        cursor: cursor(input.cursor),
        pageSize: input.pageSize ?? 25,
      });
      return {
        items: result.rows.map((row) => serialize(row, view)),
        nextCursor: result.nextCursor,
      };
    },
  };
}
function mutation<R>(
  name: string,
  testimonial: boolean,
  moderate: (
    db: readers.FeedbackDb,
    eventId: string,
    id: string,
    patch: FeedbackPatch,
    actor: McpAuthContext,
    mode: FeedbackMode,
  ) => Promise<{ applied: boolean; code: string; row: R; paths: string[] }>,
  serialize: (row: R, view: readers.FeedbackView) => unknown,
): ToolDescriptor {
  const schema = testimonial ? testimonialMutation : reviewMutation;
  return {
    tier: "event",
    write: true,
    def: makeDef(
      name,
      "Moderate feedback in the authorized event.",
      inputSchema(schema),
      "Defaults to preview. Commit requires expectedStatus and expectedIsHighlighted; returns {applied,code,row}. Conflicts and no_change do not write or audit.",
      "event",
      true,
    ),
    handler: async (params, ctx, authorizedEventId) => {
      const input = testimonial
        ? parse(testimonialMutation, params)
        : parse(reviewMutation, params);
      const eventId = eventTarget(authorizedEventId);
      const dryRun = crmWriteIsDryRun(input);
      if (
        (input.status === undefined && input.isHighlighted === undefined) ||
        (!dryRun &&
          (input.expectedStatus === undefined ||
            input.expectedIsHighlighted === undefined))
      )
        return validation();
      const id =
        "testimonialId" in input ? input.testimonialId : input.reviewId;
      if (!identifier.safeParse(id).success) return feedbackNotFound();
      const mode: FeedbackMode = {
        kind: "mcp",
        dryRun,
        expectedStatus: input.expectedStatus,
        expectedIsHighlighted: input.expectedIsHighlighted,
      };
      const patch = {
        status: input.status,
        isHighlighted: input.isHighlighted,
      };
      try {
        const run = (db: readers.FeedbackDb) =>
          moderate(db, eventId, id, patch, ctx, mode);
        const result = dryRun
          ? await run(prisma)
          : await prisma.$transaction(run);
        revalidateFeedback(result);
        return {
          applied: result.applied,
          code: result.code,
          row: serialize(result.row, "moderation"),
        };
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "not_found: Feedback not found"
        )
          throw error;
        // Database/audit/provider diagnostics can contain subject data. Never return or log them.
        throw new Error("feedback_error: Feedback operation failed");
      }
    },
  };
}
export const MCP_FEEDBACK_TOOLS: ToolDescriptor[] = [
  ...(["public", "moderation"] as const).flatMap((view) => {
    const suffix = view === "public" ? "" : "_for_moderation";
    return [
      list(
        `list_session_reviews${suffix}`,
        sessionList,
        view,
        (q) => readers.listSessionReviewsForEvent(prisma, q),
        serializeSessionReview,
      ),
      list(
        `list_event_reviews${suffix}`,
        reviewList,
        view,
        (q) => readers.listEventReviewsForEvent(prisma, q),
        serializeEventReview,
      ),
      list(
        `list_testimonials${suffix}`,
        reviewList,
        view,
        (q) => readers.listTestimonialsForEvent(prisma, q),
        serializeTestimonial,
      ),
      list(
        `list_pull_quotes${suffix}`,
        quoteList,
        view,
        (q) => readers.listPullQuotesForEvent(prisma, q),
        serializePullQuote,
      ),
    ];
  }),
  mutation(
    "moderate_session_review",
    false,
    moderateSessionReview,
    serializeSessionReview,
  ),
  mutation(
    "moderate_event_review",
    false,
    moderateEventReview,
    serializeEventReview,
  ),
  mutation(
    "moderate_testimonial",
    true,
    moderateTestimonial,
    serializeTestimonial,
  ),
];
