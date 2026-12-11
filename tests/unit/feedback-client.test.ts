/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReviewsClient } from "@/app/(admin)/organizer/events/[slug]/reviews/reviews-client";
const mocks = vi.hoisted(() => ({ action: vi.fn(), refresh: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("sonner", () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock("@/app/(admin)/organizer/events/[slug]/reviews/actions", () => ({
  setEventReviewStatus: mocks.action, toggleEventReviewHighlight: mocks.action, deleteEventReview: mocks.action,
}));
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);
it.each([
  { button: "Hide", updated: "Hidden" }, { button: "☆ Highlight", updated: "★ Highlight" },
].flatMap(test => [false, true].map(conflict => ({ ...test, conflict }))))(
  "$button only changes displayed feedback after success (conflict=$conflict)", async ({ button, updated, conflict }) => {
    let finish!: () => void;
    mocks.action.mockReturnValue(new Promise((resolve, reject) => {
      finish = () => conflict ? reject(new Error("Request conflicts with current resource state")) : resolve({ success: true });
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
