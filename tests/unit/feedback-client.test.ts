/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as EventActions from "@/app/(admin)/organizer/events/[slug]/reviews/actions";
import type * as AdminActions from "@/app/(admin)/organizer/reviews/actions";
import { createFeedbackHarness } from "../fixtures/mcp-feedback-fixture";
import { ReviewsAdminClient } from "@/app/(admin)/organizer/reviews/reviews-admin-client";
import { ReviewsClient } from "@/app/(admin)/organizer/events/[slug]/reviews/reviews-client";
const mocks = vi.hoisted(() => ({ action: vi.fn(), refresh: vi.fn(), success: vi.fn(), error: vi.fn(), client: undefined as unknown, revalidate: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@/app/(admin)/organizer/events/[slug]/reviews/actions", () => ({
  setEventReviewStatus: mocks.action, toggleEventReviewHighlight: mocks.action, deleteEventReview: mocks.action,
}));
vi.mock("@/app/(admin)/organizer/reviews/actions", async importOriginal => ({
  ...await importOriginal<object>(), toggleConferenceReviewHighlight: mocks.action, toggleTestimonialHighlight: mocks.action,
}));
vi.mock("@/lib/db", () => ({ get prisma() { return mocks.client; } }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("@/lib/event-permission", () => ({ requireEventPermission: vi.fn(), requireSiteAdmin: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);
it.each([
  { button: "Hide", updated: "Hidden" }, { button: "☆ Highlight", updated: "★ Highlight" },
].flatMap(test => [false, true].map(conflict => ({ ...test, conflict }))))(
  "$button only changes displayed feedback after success (conflict=$conflict)", async ({ button, updated, conflict }) => {
    let finish!: () => void;
    mocks.action.mockReturnValue(new Promise((resolve, reject) => {
      finish = () => conflict ? reject(new Error("Request conflicts with current resource state")) : resolve({ success: true, committed: true, isHighlighted: true });
    }));
    render(createElement(ReviewsClient, {
      event: { id: "event-a", name: "Fixture", slug: "event-a", reviewIcon: null }, sessionReviews: [],
      conferenceReviews: [{ id: "review-a", rating: 4, npsScore: null, comment: "Fixture", attendeeName: null,
        isHighlighted: false, status: "APPROVED", source: "WEB", createdAt: "2026-09-01T12:00:00Z" }],
    }));
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(mocks.action).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: updated })).toBeNull();
    await act(async () => finish());
    expect(screen.getByRole("button", { name: conflict ? button : updated })).toBeTruthy();
    if (conflict) {
      expect(mocks.error).toHaveBeenCalledWith("Request conflicts with current resource state");
      expect(mocks.success).not.toHaveBeenCalled();
    } else {
      expect(mocks.success).toHaveBeenCalledWith(button === "Hide" ? "Hidden from public" : "Highlighted");
      expect(mocks.error).not.toHaveBeenCalled();
    }
  },
);

it.each(["event", "conference", "testimonial"].flatMap(door => [false, true].flatMap(initial =>
  ["success", "refresh failure", "write failure"].map(outcome => ({ door, initial, outcome })),
)))("$door highlight from $initial: $outcome keeps the control and database aligned through retry", async ({ door, initial, outcome }) => {
  const h = createFeedbackHarness();
  mocks.client = h.database();
  const model = door === "testimonial" ? "eventTestimonial" : "eventReview";
  const row = h.state[model][0];
  row.isHighlighted = initial;
  const eventActions = await vi.importActual<typeof EventActions>("@/app/(admin)/organizer/events/[slug]/reviews/actions");
  const adminActions = await vi.importActual<typeof AdminActions>("@/app/(admin)/organizer/reviews/actions");
  const call = door === "event" ? () => eventActions.toggleEventReviewHighlight(String(row.id), "event-a", !initial)
    : door === "conference" ? () => adminActions.toggleConferenceReviewHighlight(String(row.id), !initial)
    : () => adminActions.toggleTestimonialHighlight(String(row.id), !initial);
  mocks.action.mockImplementation(door === "event" ? eventActions.toggleEventReviewHighlight
    : door === "conference" ? adminActions.toggleConferenceReviewHighlight : adminActions.toggleTestimonialHighlight);
  h.writeFailure = outcome === "write failure";
  if (outcome === "refresh failure") mocks.revalidate.mockImplementationOnce(() => { throw new Error("Revalidation failed"); });
  const common = { id: String(row.id), isHighlighted: initial, rating: 4, status: "APPROVED" as const,
    createdAt: "2026-09-01T12:00:00Z", eventId: "event-a", eventName: "Fixture", eventSlug: "event-a", reviewIcon: null };
  const conference = { ...common, npsScore: null, comment: "Fixture", attendeeName: null, source: "WEB" };
  let refreshRows: ((value: boolean) => void) | undefined;
  if (door === "event") render(createElement(ReviewsClient, {
    event: { id: "event-a", name: "Fixture", slug: "event-a", reviewIcon: null }, sessionReviews: [], conferenceReviews: [conference],
  }));
  else {
    const props = { rows: [{ ...common, authorName: "Fixture", authorRole: null, authorTitle: null, quote: "Fixture" }],
      conferenceRows: [conference], events: [], initialFilters: { eventId: "ALL", status: "ALL", rating: "ALL" } };
    const view = render(createElement(ReviewsAdminClient, props));
    refreshRows = value => view.rerender(createElement(ReviewsAdminClient, { ...props,
      rows: props.rows.map(row => ({ ...row, isHighlighted: value })),
      conferenceRows: props.conferenceRows.map(row => ({ ...row, isHighlighted: value })),
    }));
    if (door === "testimonial") fireEvent.click(screen.getByRole("tab", { name: "Testimonials (1)" }));
  }
  const label = (value: boolean) => door === "event" ? `${value ? "★" : "☆"} Highlight` : value ? "Unhighlight" : "Highlight";
  const aligned = (value: boolean) => {
    expect(h.state[model][0].isHighlighted).toBe(value);
    expect(screen.getByRole("button", { name: label(value) })).toBeTruthy();
    expect(h.state.auditLog).toEqual([]);
  };
  await act(async () => fireEvent.click(screen.getByRole("button", { name: label(initial) })));
  const saved = outcome !== "write failure";
  aligned(saved ? !initial : initial);
  expect(mocks.action.mock.calls[0]).toEqual(door === "event" ? [row.id, "event-a", !initial] : [row.id, !initial]);
  if (saved) {
    expect(await mocks.action.mock.results[0].value).toMatchObject({ committed: true, isHighlighted: !initial });
    if (outcome === "refresh failure") {
      expect(mocks.error).toHaveBeenCalledWith("Highlight saved, but pages could not refresh.");
      expect(mocks.success).not.toHaveBeenCalled();
    } else expect(mocks.success).toHaveBeenCalledWith(initial ? "Unhighlighted" : "Highlighted");
    // A repeated request or a second stale tab must retain the original intent.
    expect(await call()).toMatchObject({ committed: true, isHighlighted: !initial });
    refreshRows?.(initial); // A stale refresh must not overwrite the committed result.
    aligned(!initial);
    refreshRows?.(!initial); // Acknowledgment releases the override for subsequent updates.
    if (refreshRows) {
      h.state[model][0].isHighlighted = initial;
      refreshRows(initial);
      aligned(initial);
    }
  } else {
    expect(mocks.success).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.revalidate).not.toHaveBeenCalled();
    h.writeFailure = false;
    await act(async () => fireEvent.click(screen.getByRole("button", { name: label(initial) })));
    aligned(!initial);
  }
});
