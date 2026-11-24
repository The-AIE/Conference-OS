/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getCurrentUser: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindFirst: vi.fn(),
  consentFindMany: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireAuth: mocks.requireAuth, getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/auth-redirect", () => ({ buildSignInUrl: (path: string) => `/sign-in?next=${path}` }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  createLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));
vi.mock("../../src/app/(public)/events/[eventSlug]/privacy/privacy-controls", () => ({
  PrivacyControls: () => null,
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: {
      findFirst: mocks.registrationFindFirst,
      // The account match lists up to two; this test's rows come from findFirst.
      findMany: async (args: unknown) => {
        const rows = await mocks.registrationFindFirst(args);
        return Array.isArray(rows) ? rows : rows ? [rows] : [];
      },
    },
    attendeeConsent: { findMany: mocks.consentFindMany },
    // findIdsByEmail's literal email match.
    $queryRaw: mocks.queryRaw,
  },
}));

import EventPrivacyPage from "../../src/app/(public)/events/[eventSlug]/privacy/page";

const STATUSES = ["CONFIRMED", "PENDING", "GROUP_RESERVED", "CHECKED_IN"];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAuth.mockResolvedValue(undefined);
  mocks.getCurrentUser.mockResolvedValue({ id: "user_ada", email: "ada@example.com" });
  mocks.eventFindUnique.mockResolvedValue({ id: "event_1", name: "Example", slug: "example" });
  mocks.queryRaw.mockResolvedValue([{ id: "reg_1" }]);
  mocks.registrationFindFirst.mockResolvedValue(null);
  mocks.consentFindMany.mockResolvedValue([]);
});

describe("privacy page registration lookup", () => {
  it("applies the same status rule as the actions, to the email match and the account match", async () => {
    await EventPrivacyPage({ params: Promise.resolve({ eventSlug: "example" }) });

    // A registration the actions would refuse (say, cancelled) is never shown.
    expect(mocks.registrationFindFirst).toHaveBeenCalledTimes(2);
    for (const [args] of mocks.registrationFindFirst.mock.calls) {
      expect(args.where.status).toEqual({ in: STATUSES });
    }
    expect(mocks.registrationFindFirst.mock.calls[1][0].where).toMatchObject({
      eventId: "event_1",
      clerkUserId: "user_ada",
    });
    // With no registration, consent isn't read for anyone.
    expect(mocks.consentFindMany).not.toHaveBeenCalled();
  });
});
