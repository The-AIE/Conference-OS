/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminOrDemoEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  listCrmPeople: vi.fn(),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/auth", () => ({
  requireAdminOrDemoEvent: mocks.requireAdminOrDemoEvent,
}));
vi.mock("@/lib/db", () => ({
  prisma: { event: { findUnique: mocks.eventFindUnique } },
}));
vi.mock("@/lib/crm/people-read", () => ({
  listCrmPeople: mocks.listCrmPeople,
}));
vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));
vi.mock("../../src/app/(admin)/organizer/events/[slug]/crm/crm-nav", () => ({
  default: () => createElement("nav", null, "CRM nav"),
}));

import CrmPeoplePage from "../../src/app/(admin)/organizer/events/[slug]/crm/page";

describe("CRM people page fallback visibility (#1611)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdminOrDemoEvent.mockResolvedValue({ eventId: "evt-1" });
    mocks.eventFindUnique.mockResolvedValue({
      id: "evt-1",
      slug: "event-one",
      name: "Event One",
    });
    mocks.listCrmPeople.mockResolvedValue({
      people: [],
      nextCursor: null,
      pageSize: 50,
      truncated: false,
      legacyFallbackSources: [],
    });
  });

  it("renders page-local legacy sources without claiming rows were dropped", async () => {
    mocks.listCrmPeople.mockResolvedValue({
      people: [],
      nextCursor: null,
      pageSize: 50,
      truncated: false,
      legacyFallbackSources: ["registration", "vendor"],
    });

    const markup = renderToStaticMarkup(
      await CrmPeoplePage({
        params: Promise.resolve({ slug: "event-one" }),
        searchParams: Promise.resolve({}),
      }),
    );

    expect(markup).toContain("complete, pageable pre-contact-spine records");
    expect(markup).toContain("registration, vendor");
    expect(markup).not.toContain("were not shown");
    expect(mocks.listCrmPeople).toHaveBeenCalledWith("evt-1", "event-one", {
      q: "",
      kind: "all",
      cursor: undefined,
    });
  });

  it("does not render the fallback status for contact-only pages", async () => {
    const markup = renderToStaticMarkup(
      await CrmPeoplePage({
        params: Promise.resolve({ slug: "event-one" }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(markup).not.toContain("pre-contact-spine records from");
  });
});
