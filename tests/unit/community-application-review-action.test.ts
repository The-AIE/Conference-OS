/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  access: vi.fn(), findEvent: vi.fn(), decline: vi.fn(), revalidate: vi.fn(), logError: vi.fn(), order: [] as string[],
  groupBy: vi.fn(), findMany: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: m.revalidate }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: m.logError }) }));
vi.mock("@/lib/event-member", () => ({
  requireEventMemberAction: (...args: unknown[]) => { m.order.push("authorize"); return m.access(...args); },
}));
vi.mock("@/lib/db", () => ({ prisma: {
  $transaction: async (work: (tx: unknown) => Promise<unknown>) => work({
    $queryRaw: async () => [{ id: "m" }],
    communityPartnerApplication: {
      groupBy: (...args: unknown[]) => m.groupBy(...args),
      findMany: (...args: unknown[]) => m.findMany(...args),
    },
  }),
  event: { findUnique: (...args: unknown[]) => { m.order.push("event"); return m.findEvent(...args); } },
  communityPartnerApplication: {
    groupBy: (...args: unknown[]) => m.groupBy(...args),
    findMany: (...args: unknown[]) => m.findMany(...args),
  },
} }));
vi.mock("@/lib/community-partner-application-review", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  declineApplication: (...args: unknown[]) => { m.order.push("decline"); return m.decline(...args); },
}));

import * as actions from "@/app/(admin)/organizer/events/[slug]/community-applications/actions";
import CommunityApplicationsClient, { type ApplicationRow }
  from "@/app/(admin)/organizer/events/[slug]/community-applications/community-applications-client";
import * as review from "@/lib/community-partner-application-review";

const decline = () => actions.declineCommunityApplicationAction("summit", "event-1", "app-1");

beforeEach(() => {
  vi.clearAllMocks();
  m.order.length = 0;
  m.access.mockResolvedValue({ kind: "member", clerkUserId: "user-1", eventMemberRole: "OWNER", memberId: "m" });
  m.findEvent.mockResolvedValue({ id: "event-1" });
  m.decline.mockResolvedValue({ ok: true, application: { id: "app-1", status: "DECLINED" } });
});

describe("declineCommunityApplicationAction", () => {
  it("authorizes event management on the supplied event before any read, without linking identity", async () => {
    expect(await decline()).toEqual({ success: true, status: "DECLINED" });
    expect(m.order).toEqual(["authorize", "event", "decline"]);
    expect(m.access).toHaveBeenCalledWith("event-1", "event:manage", { linkIdentity: false });
    expect(m.decline).toHaveBeenCalledWith({ eventId: "event-1", applicationId: "app-1" });
    expect(m.revalidate).toHaveBeenCalledWith("/organizer/events/summit/community-applications");
  });

  it("stops an unauthorized caller before the event lookup and the decision", async () => {
    m.access.mockResolvedValue(null);
    expect(await decline()).toEqual({ success: false, error: "Not authorized for this event" });
    expect(m.order).toEqual(["authorize"]);
    expect(m.revalidate).not.toHaveBeenCalled();
  });

  it("rejects a slug that names another event or none", async () => {
    for (const event of [null, { id: "event-2" }]) {
      m.findEvent.mockResolvedValue(event);
      expect(await decline()).toEqual({ success: false, error: "Application not found" });
    }
    expect(m.decline).not.toHaveBeenCalled();
  });

  it("reports refusals from the review module without claiming a change", async () => {
    const cases = [
      [{ ok: false, reason: "not_found" }, { success: false, error: "Application not found" }],
      [{ ok: false, reason: "forbidden" }, { success: false, error: "Not authorized for this event" }],
      [{ ok: false, reason: "demo" }, { success: false, error: "Changes are not saved in Demo Mode." }],
      [{ ok: false, reason: "already_decided", status: "DECLINED" },
        { success: false, status: "DECLINED", error: "This application was already declined. Nothing changed." }],
      [{ ok: false, reason: "already_decided", status: "APPROVED" },
        { success: false, status: "APPROVED", error: "This application was already decided. Nothing changed." }],
    ] as const;
    for (const [result, expected] of cases) {
      m.decline.mockResolvedValue(result);
      expect(await decline()).toEqual(expected);
    }
  });

  it("reports the decision that stands when the queue refresh fails after it", async () => {
    m.revalidate.mockImplementation(() => { throw new Error("cache down for organizer@example.test"); });
    const cases = [
      [{ ok: true, application: { id: "app-1", status: "DECLINED" } }, { success: true, status: "DECLINED" }],
      [{ ok: false, reason: "already_decided", status: "DECLINED" },
        { success: false, status: "DECLINED", error: "This application was already declined. Nothing changed." }],
      [{ ok: false, reason: "already_decided", status: "APPROVED" },
        { success: false, status: "APPROVED", error: "This application was already decided. Nothing changed." }],
    ] as const;
    for (const [result, expected] of cases) {
      m.decline.mockResolvedValue(result);
      expect(await decline()).toEqual(expected);
    }
    expect(m.revalidate).toHaveBeenCalledTimes(3);
    expect(m.logError).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(m.logError.mock.calls)).not.toContain("example.test");
  });

  it("keeps applicant details out of the response and the log when a write fails", async () => {
    m.decline.mockRejectedValue(new Error("constraint failed for organizer@example.test"));
    const result = await decline();
    expect(result).toEqual({ success: false, error: "Could not decline the application. Try again." });
    expect(JSON.stringify(m.logError.mock.calls)).not.toContain("example.test");
  });

  it("exposes no approval action or review function before #888", () => {
    expect(Object.keys(actions)).toEqual(["declineCommunityApplicationAction"]);
    expect(Object.keys(review).filter(name => /approv/i.test(name))).toEqual([]);
  });
});

describe("listApplicationsForReview paging under concurrent declines", () => {
  const pending = (n: number) => [{ status: "PENDING", _count: { _all: n } }];
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `app-${i}` }));
  const list = (page: number) => review.listApplicationsForReview({ eventId: "event-1", status: "PENDING", page });

  it("counts and clamps again when the counted page has emptied", async () => {
    // 51 pending puts one row on page 2. A decline lands between the count and the row read.
    m.groupBy.mockResolvedValueOnce(pending(51)).mockResolvedValueOnce(pending(50));
    m.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce(rows(50));
    const listed = await list(2);
    expect(listed).toMatchObject({ ok: true, page: 1, pageCount: 1, counts: { PENDING: 50 } });
    expect(listed.ok && listed.applications).toHaveLength(50);
    expect(m.findMany.mock.calls.map(([args]) => (args as { skip: number }).skip)).toEqual([50, 0]);
  });

  it("does not read twice for a page that has rows or for an empty first page", async () => {
    m.groupBy.mockResolvedValue(pending(51));
    m.findMany.mockResolvedValue(rows(1));
    expect(await list(2)).toMatchObject({ page: 2, pageCount: 2 });
    m.groupBy.mockResolvedValue([]);
    m.findMany.mockResolvedValue([]);
    expect(await list(1)).toMatchObject({ page: 1, pageCount: 1, applications: [] });
    expect(m.groupBy).toHaveBeenCalledTimes(2);
  });

  it("stops retrying and never reports pages past an empty one", async () => {
    m.groupBy.mockResolvedValue(pending(120));
    m.findMany.mockResolvedValue([]);
    expect(await list(3)).toMatchObject({ ok: true, page: 3, pageCount: 3, applications: [] });
    expect(m.groupBy).toHaveBeenCalledTimes(3);
  });
});

describe("review helpers", () => {
  it("falls back to every status for an unknown filter", () => {
    expect(["PENDING", "APPROVED", "DECLINED", "declined", ["PENDING"], undefined, "DROP"].map(review.parseApplicationStatusFilter))
      .toEqual(["PENDING", "APPROVED", "DECLINED", "ALL", "ALL", "ALL", "ALL"]);
  });

  it("reads only a plain positive page number", () => {
    expect(["1", "7", "250", "0", "-2", "1.5", "2e3", " 3", "abc", ["2"], undefined, "99999999"].map(review.parseApplicationPage))
      .toEqual([1, 7, 250, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it("links only http and https websites", () => {
    expect(review.safeApplicationWebsite("https://group.example.test/a")).toBe("https://group.example.test/a");
    expect(review.safeApplicationWebsite("http://group.example.test")).toBe("http://group.example.test/");
    for (const unsafe of ["javascript:alert(1)", "data:text/html,x", "group.example.test", "", null]) {
      expect(review.safeApplicationWebsite(unsafe)).toBeNull();
    }
  });
});

describe("CommunityApplicationsClient", () => {
  const row: ApplicationRow = {
    id: "app-1", groupName: "River Guild", website: "javascript:alert(1)", websiteHref: null, description: "Meetups",
    status: "PENDING", createdAt: "2026-12-20T12:00:00.000Z", reviewedAt: null,
    organizers: [
      { id: "o1", name: "Ada Example", email: "ada@example.test" },
      { id: "o2", name: "Ben Example", email: "ben@example.test" },
      { id: "o3", name: "Cy Example", email: "cy@example.test" },
    ],
  };
  const render = (over: Partial<Parameters<typeof CommunityApplicationsClient>[0]> = {}) =>
    renderToStaticMarkup(createElement(CommunityApplicationsClient, {
      eventId: "event-1", eventSlug: "summit", eventName: "Summit", status: "ALL", visible: true, canDecide: true,
      demoMode: false, applications: [row], counts: { PENDING: 1, APPROVED: 0, DECLINED: 0 }, page: 1, pageCount: 1,
      selected: row, selectedMissing: false, ...over,
    }));
  const button = (html: string, label: string) => html.match(new RegExp(`<button[^>]*>${label}</button>`))?.[0];

  it("shows every proposed organizer and keeps approval disabled while decline is offered", () => {
    const html = render();
    for (const organizer of row.organizers) {
      expect(html).toContain(organizer.name);
      expect(html).toContain(organizer.email);
    }
    expect(button(html, "Approve")).toContain('disabled=""');
    expect(button(html, "Decline")).not.toContain('disabled=""');
    expect(html).toContain("Approval is not available yet.");
    expect(html).not.toContain('href="javascript:');
  });

  it("offers no decline to a read-only viewer or on a decided application, and approval stays disabled", () => {
    for (const html of [render({ canDecide: false }), render({ selected: { ...row, status: "DECLINED" } }),
      render({ selected: { ...row, status: "APPROVED" } })]) {
      expect(button(html, "Decline")).toBeUndefined();
      expect(button(html, "Approve")).toContain('disabled=""');
    }
  });

  it("renders no applicant data for a viewer without event management", () => {
    const html = render({ visible: false, applications: [], selected: null });
    expect(html).toContain("visible only to organizers who manage this event");
    expect(html).not.toContain("River Guild");
  });
});
