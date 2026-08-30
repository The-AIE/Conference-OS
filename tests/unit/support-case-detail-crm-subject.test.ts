/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminOrDemoEvent: vi.fn(),
  getCurrentSubject: vi.fn(),
  eventFindUnique: vi.fn(),
  eventFindMany: vi.fn(),
  supportCaseFindFirst: vi.fn(),
  eventMemberFindMany: vi.fn(),
  supportQueueFindMany: vi.fn(),
  resolveCrmSubject: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
  getCurrentSubject: mocks.getCurrentSubject,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    event: {
      findUnique: mocks.eventFindUnique,
      findMany: mocks.eventFindMany,
    },
    supportCase: { findFirst: mocks.supportCaseFindFirst },
    eventMember: { findMany: mocks.eventMemberFindMany },
    supportQueue: { findMany: mocks.supportQueueFindMany },
  },
}));

vi.mock("@/lib/crm/subject", () => ({
  resolveCrmSubject: mocks.resolveCrmSubject,
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("next/link", () => ({
  default: (props: { href: string; children: React.ReactNode }) =>
    createElement("a", { href: props.href }, props.children),
}));
vi.mock(
  "../../src/app/(admin)/organizer/events/[slug]/support/cases/[caseId]/case-detail-client",
  () => ({ default: () => createElement("div", { "data-testid": "case-detail" }) }),
);

import SupportCaseDetailPage from "../../src/app/(admin)/organizer/events/[slug]/support/cases/[caseId]/page";

function supportCase(overrides: Record<string, unknown> = {}) {
  return {
    id: "case-1",
    number: 42,
    subject: "Need help",
    status: "OPEN",
    priority: "NORMAL",
    fromEmail: "sender@example.test",
    fromName: "Sender",
    assigneeClerkId: null,
    subjectKind: "REGISTRATION",
    subjectId: "registration-1",
    firstResponseAt: null,
    resolvedAt: null,
    tags: [],
    snoozedUntil: null,
    createdAt: new Date("2026-08-28T12:00:00.000Z"),
    updatedAt: new Date("2026-08-28T12:00:00.000Z"),
    queueId: "queue-1",
    queue: {
      id: "queue-1",
      name: "General",
      slug: "general",
      slaMinutes: 60,
      inboundAddress: "support@example.test",
    },
    messages: [],
    notes: [],
    participants: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdminOrDemoEvent.mockResolvedValue({ mode: "admin", readOnly: false });
  mocks.getCurrentSubject.mockResolvedValue("clerk-admin");
  mocks.eventFindUnique.mockResolvedValue({ id: "event-1", slug: "summit", name: "Summit" });
  mocks.eventFindMany.mockResolvedValue([]);
  mocks.supportCaseFindFirst.mockResolvedValue(supportCase());
  mocks.eventMemberFindMany.mockResolvedValue([]);
  mocks.supportQueueFindMany.mockResolvedValue([]);
  mocks.resolveCrmSubject.mockResolvedValue({
    kind: "REGISTRATION",
    id: "registration-1",
    name: "Ada Lovelace",
    email: "ada@example.test",
    organization: "Analytical Engines",
    roles: ["Attendee"],
    extra: {},
  });
});

describe("support case detail CRM subject boundary", () => {
  it("authorizes before querying and stops on denial", async () => {
    const denial = new Error("denied");
    mocks.requireAdminOrDemoEvent.mockRejectedValue(denial);

    await expect(
      SupportCaseDetailPage({ params: Promise.resolve({ slug: "summit", caseId: "case-1" }) }),
    ).rejects.toBe(denial);
    expect(mocks.requireAdminOrDemoEvent).toHaveBeenCalledWith("summit");
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.supportCaseFindFirst).not.toHaveBeenCalled();
    expect(mocks.resolveCrmSubject).not.toHaveBeenCalled();
  });

  it("keeps the case event-scoped and resolves the stored subject tuple", async () => {
    await SupportCaseDetailPage({
      params: Promise.resolve({ slug: "summit", caseId: "case-1" }),
    });

    expect(mocks.requireAdminOrDemoEvent).toHaveBeenCalledWith("summit");
    expect(mocks.eventFindUnique).toHaveBeenCalledWith({
      where: { slug: "summit" },
      select: { id: true, slug: true, name: true },
    });
    expect(mocks.supportCaseFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "case-1", eventId: "event-1" } }),
    );
    expect(mocks.resolveCrmSubject).toHaveBeenCalledWith(
      "event-1",
      "REGISTRATION",
      "registration-1",
    );
  });

  it.each([
    [{ subjectKind: null, subjectId: null }, "missing metadata"],
    [{ subjectKind: "NOT_A_KIND", subjectId: "subject-1" }, "invalid kind"],
    [{ subjectKind: "REGISTRATION", subjectId: "" }, "missing id"],
  ])("does not resolve CRM subject for %s (%s)", async (overrides, _label) => {
    mocks.supportCaseFindFirst.mockResolvedValue(supportCase(overrides));

    await SupportCaseDetailPage({
      params: Promise.resolve({ slug: "summit", caseId: "case-1" }),
    });

    expect(mocks.resolveCrmSubject).not.toHaveBeenCalled();
  });
});
