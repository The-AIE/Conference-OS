/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany, logError, prisma } = vi.hoisted(() => {
  const findMany = vi.fn();
  return {
    findMany,
    logError: vi.fn(),
    prisma: { supportCase: { findMany } as unknown },
  };
});

vi.mock("@/lib/db", () => ({ prisma }));
vi.mock("@/lib/logger", () => ({ logError }));

import { listSupportCases } from "@/lib/crm/support-case-read";

describe("listSupportCases", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    prisma.supportCase = { findMany };
    findMany.mockResolvedValue([]);
  });

  it.each([
    ["slug", "sponsors", "sponsors"],
    ["id", "queue-1", "queue-1"],
    ["trimmed slug", " \tsponsors\n", "sponsors"],
    ["trimmed id", " queue-1 ", "queue-1"],
  ])("filters by %s in one event-scoped query", async (_label, queue, value) => {
    const cases = [{ id: "case-1", eventId: "event-1", queueId: "queue-1" }];
    findMany.mockResolvedValue(cases);

    expect(await listSupportCases({ eventId: "event-1", queue })).toEqual({
      available: true,
      cases,
    });
    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        eventId: "event-1",
        OR: [{ queueId: value }, { queue: { slug: value, eventId: "event-1" } }],
      },
      take: 50,
      orderBy: { updatedAt: "desc" },
    });
  });

  it.each([undefined, null, "", " \t\n "])(
    "treats queue %j as unfiltered",
    async (queue) => {
      const cases = [{ id: "case-1" }, { id: "case-2" }];
      findMany.mockResolvedValue(cases);

      expect(await listSupportCases({ eventId: "event-1", queue })).toEqual({
        available: true,
        cases,
      });
      expect(findMany).toHaveBeenCalledExactlyOnceWith({
        where: { eventId: "event-1" },
        take: 50,
        orderBy: { updatedAt: "desc" },
      });
    },
  );

  it("returns a case matching both queue id and slug once via a single query", async () => {
    const supportCase = {
      id: "case-1",
      eventId: "event-1",
      queueId: "sponsors",
      queue: { id: "sponsors", slug: "sponsors", eventId: "event-1" },
    };
    findMany.mockResolvedValue([supportCase]);

    expect(await listSupportCases({ eventId: "event-1", queue: "sponsors" })).toEqual({
      available: true,
      cases: [supportCase],
    });
    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      where: {
        eventId: "event-1",
        OR: [{ queueId: "sponsors" }, { queue: { slug: "sponsors", eventId: "event-1" } }],
      },
      take: 50,
      orderBy: { updatedAt: "desc" },
    });
  });

  it.each(["unknown-queue", "other-event-queue-id"])(
    "returns empty success for %s",
    async (queue) => {
      expect(await listSupportCases({ eventId: "event-1", queue })).toEqual({
        available: true,
        cases: [],
      });
      expect(findMany).toHaveBeenCalledExactlyOnceWith({
        where: {
          eventId: "event-1",
          OR: [{ queueId: queue }, { queue: { slug: queue, eventId: "event-1" } }],
        },
        take: 50,
        orderBy: { updatedAt: "desc" },
      });
      expect(logError).not.toHaveBeenCalled();
    },
  );

  it.each(["OPEN", "not-a-status", " OPEN "])(
    "preserves status %j alongside the queue filter",
    async (status) => {
      expect(await listSupportCases({ eventId: "event-1", queue: "sponsors", status })).toEqual({
        available: true,
        cases: [],
      });
      expect(findMany).toHaveBeenCalledExactlyOnceWith({
        where: {
          eventId: "event-1",
          OR: [{ queueId: "sponsors" }, { queue: { slug: "sponsors", eventId: "event-1" } }],
          status,
        },
        take: 50,
        orderBy: { updatedAt: "desc" },
      });
    },
  );

  it.each([undefined, null, "", "OPEN", "not-a-status", " OPEN "])(
    "preserves status %j without a queue filter",
    async (status) => {
      await listSupportCases({ eventId: "event-1", status });
      expect(findMany).toHaveBeenCalledExactlyOnceWith({
        where: status ? { eventId: "event-1", status } : { eventId: "event-1" },
        take: 50,
        orderBy: { updatedAt: "desc" },
      });
    },
  );

  it.each([undefined, {}, { eventId: null }, { eventId: "", queue: "sponsors" }])(
    "refuses a missing event before querying: %j",
    async (input) => {
      expect(await listSupportCases(input)).toEqual({
        available: false,
        cases: [],
        reason: "eventId is required to list support cases",
      });
      expect(findMany).not.toHaveBeenCalled();
      expect(logError).not.toHaveBeenCalled();
    },
  );

  it.each([new Error("Invalid `prisma` query invocation"), "internal query failure"])(
    "sanitizes query failures and logs the original error",
    async (error) => {
      findMany.mockRejectedValue(error);

      expect(await listSupportCases({ eventId: "event-1" })).toEqual({
        available: false,
        cases: [],
        reason: "Support desk query failed",
      });
      expect(logError).toHaveBeenCalledExactlyOnceWith(
        "Support desk query failed",
        error,
        { scope: "support-case-read" },
      );
    },
  );

  it.each([
    [undefined, 50], [null, 50], [-5, 1], [0, 1], [1, 1], [25, 25], [100, 100], [101, 100],
  ])("clamps limit %j to %i and orders by latest update", async (limit, take) => {
    await listSupportCases({ eventId: "event-1", limit });
    expect(findMany).toHaveBeenCalledExactlyOnceWith({
      where: { eventId: "event-1" },
      take,
      orderBy: { updatedAt: "desc" },
    });
  });

  it.each([undefined, {}, { findMany: null }])("degrades when the model is absent: %j", async (model) => {
    prisma.supportCase = model;

    expect(await listSupportCases({ eventId: "event-1" })).toEqual({
      available: false,
      cases: [],
      reason: "SupportCase models are not available in this deployment (await Phase 2 / #877).",
    });
    expect(findMany).not.toHaveBeenCalled();
    expect(logError).not.toHaveBeenCalled();
  });
});
