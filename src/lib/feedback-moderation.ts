/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import type { ReviewStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { appError } from "./errors";
import type { McpAuthContext } from "./mcp-acl";
import { auditLogCreateData } from "./mcp-tools/_shared";
import {
  SESSION_REVIEW_FEEDBACK_SELECT,
  EVENT_REVIEW_FEEDBACK_SELECT,
  TESTIMONIAL_FEEDBACK_SELECT,
  type FeedbackDb,
} from "./feedback-queries";
export type FeedbackPatch = { status?: ReviewStatus; isHighlighted?: boolean };
export type FeedbackMode =
  | { kind: "organizer" }
  | {
      kind: "mcp";
      dryRun: boolean;
      expectedStatus?: ReviewStatus;
      expectedIsHighlighted?: boolean;
    };
type State = { id: string; status: ReviewStatus; isHighlighted: boolean };
type Result<R> = {
  applied: boolean;
  code: "preview" | "applied" | "conflict" | "no_change";
  row: R;
  paths: string[];
};
export function feedbackNotFound(): never {
  throw new Error("not_found: Feedback not found");
}
async function moderate<R extends State>(
  db: FeedbackDb,
  eventId: string,
  id: string,
  patch: FeedbackPatch,
  actor: McpAuthContext | null,
  mode: FeedbackMode,
  model: "SessionReview" | "EventReview" | "EventTestimonial",
  read: () => Promise<R | null>,
  write: (expected: FeedbackPatch) => Promise<{ count: number }>,
): Promise<Result<R>> {
  if (
    mode.kind === "mcp" &&
    !mode.dryRun &&
    (mode.expectedStatus === undefined ||
      mode.expectedIsHighlighted === undefined)
  ) {
    throw new Error("validation_error: Invalid feedback arguments");
  }
  const current = await read();
  if (!current) return feedbackNotFound();
  const result = (code: Result<R>["code"], row: R = current): Result<R> => ({
    code,
    row,
    applied: code === "applied",
    paths: [],
  });
  const withPaths = async (outcome: Result<R>): Promise<Result<R>> => {
    if (model !== "SessionReview") {
      const event = await db.event.findFirst({
        where: { id: eventId },
        select: { slug: true },
      });
      if (!event) return feedbackNotFound();
      outcome.paths = [
        "/organizer/reviews",
        `/events/${event.slug}`,
        `/organizer/events/${event.slug}/settings`,
      ];
      if (model === "EventReview")
        outcome.paths.push(
          `/organizer/events/${event.slug}/reviews`,
          `/events/${event.slug}/review`,
        );
    }
    return outcome;
  };
  if (
    mode.kind === "mcp" &&
    ((mode.expectedStatus !== undefined &&
      mode.expectedStatus !== current.status) ||
      (mode.expectedIsHighlighted !== undefined &&
        mode.expectedIsHighlighted !== current.isHighlighted))
  )
    return result("conflict");
  const before: FeedbackPatch = {},
    after: FeedbackPatch = {};
  if (patch.status !== undefined && patch.status !== current.status) {
    before.status = current.status;
    after.status = patch.status;
  }
  if (
    patch.isHighlighted !== undefined &&
    patch.isHighlighted !== current.isHighlighted
  ) {
    before.isHighlighted = current.isHighlighted;
    after.isHighlighted = patch.isHighlighted;
  }
  const unchanged = Object.keys(after).length === 0;
  if (unchanged && mode.kind === "mcp") return result("no_change");
  if (mode.kind === "mcp" && mode.dryRun)
    return result("preview", { ...current, ...after });
  const expected =
    mode.kind === "mcp"
      ? {
          status: mode.expectedStatus,
          isHighlighted: mode.expectedIsHighlighted,
        }
      // Same-value writes verify requested fields and hold the row until commit.
      : unchanged ? patch : {};
  const updated = await write(expected);
  const row = await read();
  if (!row) return feedbackNotFound();
  if (!updated.count) {
    if (mode.kind === "organizer") throw appError("ERR_API_006");
    return result("conflict", row);
  }
  if (mode.kind === "mcp") {
    if (!actor) throw new Error("validation_error: Missing audit actor");
    const action =
      model === "SessionReview"
        ? "session_review"
        : model === "EventReview"
          ? "event_review"
          : "testimonial";
    await db.auditLog.create({
      data: auditLogCreateData(actor, `mcp.${action}.moderate`, model, id, {
        before,
        after,
      }),
    });
  }
  // Both status and highlight retries can recover a failed post-commit invalidation.
  return withPaths(result(unchanged ? "no_change" : "applied", row));
}
export function revalidateFeedback(result: {
  applied: boolean;
  paths: string[];
}) {
  for (const path of result.paths) revalidatePath(path);
}
// Call only after the transaction resolves: cache failure cannot uncommit the write.
export function committedFeedbackHighlight(result: Result<State>) {
  let warning: string | undefined;
  try {
    revalidateFeedback(result);
  } catch {
    // Preserve confirmed state while reporting the failed post-commit side effect.
    warning = "Highlight saved, but pages could not refresh.";
  }
  return { committed: true as const, isHighlighted: result.row.isHighlighted, warning };
}

export function moderateSessionReview(
  db: FeedbackDb,
  eventId: string,
  id: string,
  patch: FeedbackPatch,
  actor: McpAuthContext | null,
  mode: FeedbackMode,
) {
  const where = { id, session: { eventId } };
  return moderate(
    db,
    eventId,
    id,
    patch,
    actor,
    mode,
    "SessionReview",
    () =>
      db.sessionReview.findFirst({
        where,
        select: SESSION_REVIEW_FEEDBACK_SELECT,
      }),
    (expected) =>
      db.sessionReview.updateMany({
        where: { ...where, ...expected },
        data: patch,
      }),
  );
}
export function moderateEventReview(
  db: FeedbackDb,
  eventId: string,
  id: string,
  patch: FeedbackPatch,
  actor: McpAuthContext | null,
  mode: FeedbackMode,
) {
  const where = { id, eventId };
  return moderate(
    db,
    eventId,
    id,
    patch,
    actor,
    mode,
    "EventReview",
    () =>
      db.eventReview.findFirst({ where, select: EVENT_REVIEW_FEEDBACK_SELECT }),
    (expected) =>
      db.eventReview.updateMany({
        where: { ...where, ...expected },
        data: patch,
      }),
  );
}
export function moderateTestimonial(
  db: FeedbackDb,
  eventId: string,
  id: string,
  patch: FeedbackPatch,
  actor: McpAuthContext | null,
  mode: FeedbackMode,
) {
  const where = { id, eventId };
  return moderate(
    db,
    eventId,
    id,
    patch,
    actor,
    mode,
    "EventTestimonial",
    () =>
      db.eventTestimonial.findFirst({
        where,
        select: TESTIMONIAL_FEEDBACK_SELECT,
      }),
    (expected) =>
      db.eventTestimonial.updateMany({
        where: { ...where, ...expected },
        data: patch,
      }),
  );
}
