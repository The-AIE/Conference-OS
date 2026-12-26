/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "../helpers/component-render";
import type { ApplicationRow } from "@/app/(admin)/organizer/events/[slug]/community-applications/community-applications-client";

const declineAction = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(admin)/organizer/events/[slug]/community-applications/actions", () => ({
  declineCommunityApplicationAction: declineAction,
}));

import CommunityApplicationsClient
  from "@/app/(admin)/organizer/events/[slug]/community-applications/community-applications-client";

const pending = (id: string, groupName: string): ApplicationRow => ({
  id, groupName, website: null, websiteHref: null, description: "Meetups",
  status: "PENDING", createdAt: "2026-12-20T12:00:00.000Z", reviewedAt: null,
  organizers: [{ id: `${id}-o1`, name: "Ada Example", email: "ada@example.test" }],
});

const appA = pending("app-1", "River Guild");
const appB = pending("app-2", "Hill Circle");

const props = (selected: ApplicationRow | null) => ({
  eventId: "event-1", eventSlug: "summit", eventName: "Summit", status: "ALL" as const,
  visible: true, canDecide: true, demoMode: false, applications: [appA, appB],
  counts: { PENDING: 2, APPROVED: 0, DECLINED: 0 }, truncated: false,
  selected, selectedMissing: false,
});

beforeEach(() => {
  declineAction.mockReset();
  declineAction.mockResolvedValue({ success: true, status: "DECLINED" });
});

describe("CommunityApplicationsClient decline confirmation", () => {
  it("does not carry Confirm decline across a selected-id change", () => {
    const view = render(createElement(CommunityApplicationsClient, props(appA)));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(screen.getByRole("button", { name: "Confirm decline" })).toBeTruthy();

    view.rerender(createElement(CommunityApplicationsClient, props(appB)));
    expect(screen.queryByRole("button", { name: "Confirm decline" })).toBeNull();
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Hill Circle" })).toBeTruthy();
    expect(declineAction).not.toHaveBeenCalled();

    view.rerender(createElement(CommunityApplicationsClient, props(null)));
    view.rerender(createElement(CommunityApplicationsClient, props(appB)));
    expect(screen.queryByRole("button", { name: "Confirm decline" })).toBeNull();
    expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
    expect(declineAction).not.toHaveBeenCalled();
  });
});
