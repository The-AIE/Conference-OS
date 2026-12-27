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
  counts: { PENDING: 2, APPROVED: 0, DECLINED: 0 }, page: 1, pageCount: 1,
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

  it("disarms when the armed application is closed and reopened, or left and returned to", () => {
    const view = render(createElement(CommunityApplicationsClient, props(appA)));
    for (const between of [null, appB]) {
      fireEvent.click(screen.getByRole("button", { name: "Decline" }));
      expect(screen.getByRole("button", { name: "Confirm decline" })).toBeTruthy();
      view.rerender(createElement(CommunityApplicationsClient, props(between)));
      view.rerender(createElement(CommunityApplicationsClient, props(appA)));
      expect(screen.getByRole("heading", { name: "River Guild" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Confirm decline" })).toBeNull();
      expect(screen.getByRole("button", { name: "Decline" })).toBeTruthy();
    }
    expect(declineAction).not.toHaveBeenCalled();
  });

  it("names the declined application and cannot arm another while the request is in flight", async () => {
    let finish!: (result: unknown) => void;
    declineAction.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const view = render(createElement(CommunityApplicationsClient, props(appA)));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm decline" }));
    expect(declineAction).toHaveBeenCalledTimes(1);
    expect(declineAction).toHaveBeenCalledWith("summit", "event-1", "app-1");

    // The manager opens another application before the first request returns.
    view.rerender(createElement(CommunityApplicationsClient, props(appB)));
    const declineB = screen.getByRole("button", { name: "Decline" }) as HTMLButtonElement;
    expect(declineB.disabled).toBe(true);
    fireEvent.click(declineB);
    expect(screen.queryByRole("button", { name: "Confirm decline" })).toBeNull();

    finish({ success: true, status: "DECLINED" });
    expect((await screen.findByRole("status")).textContent)
      .toBe("Declined River Guild. No partner was created and no invitations were sent.");
    expect(screen.getByRole("heading", { name: "Hill Circle" })).toBeTruthy();
    await vi.waitFor(() =>
      expect((screen.getByRole("button", { name: "Decline" }) as HTMLButtonElement).disabled).toBe(false));
    expect(declineAction).toHaveBeenCalledTimes(1);
  });

  it("names the application in a refusal", async () => {
    declineAction.mockResolvedValue({ success: false, error: "This application was already declined. Nothing changed." });
    render(createElement(CommunityApplicationsClient, props(appA)));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm decline" }));
    expect((await screen.findByRole("alert")).textContent)
      .toBe("River Guild: This application was already declined. Nothing changed.");
  });

  it("links to every page and resets the page when the filter changes", () => {
    const hrefs = () => screen.getAllByRole("link").map(link => link.getAttribute("href"));
    const base = "/organizer/events/summit/community-applications";
    const view = render(createElement(CommunityApplicationsClient,
      { ...props(null), status: "PENDING" as const, page: 2, pageCount: 3 }));
    expect(screen.getByText("Page 2 of 3")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Newer" }).getAttribute("href")).toBe(`${base}?status=PENDING`);
    expect(screen.getByRole("link", { name: "Older" }).getAttribute("href")).toBe(`${base}?status=PENDING&page=3`);
    expect(screen.getByRole("link", { name: "River Guild" }).getAttribute("href"))
      .toBe(`${base}?status=PENDING&page=2&application=app-1`);
    expect(hrefs()).toContain(`${base}?status=DECLINED`);
    expect(hrefs()).toContain(base);

    view.rerender(createElement(CommunityApplicationsClient, { ...props(null), page: 3, pageCount: 3 }));
    expect(screen.queryByRole("link", { name: "Older" })).toBeNull();
    view.rerender(createElement(CommunityApplicationsClient, props(null)));
    expect(screen.queryByText(/^Page /)).toBeNull();
  });
});
