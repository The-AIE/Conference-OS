/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ updateMany: vi.fn(), invalidate: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { registration: { updateMany: mocks.updateMany } } }));
vi.mock("next/cache", () => ({ revalidateTag: mocks.invalidate }));
import { expiredTicketHolds } from "@/inngest/expired-ticket-holds";
import { UNPAID_ORDER_HOLD_MINUTES, UNPAID_ORDER_HOLD_NOTICE } from "@/app/(public)/events/[eventSlug]/register/inventory-policy";

// Exercise the registered handler with real cleanup and cache invalidation.
type Sweep = { fn: (context: { step: { run: (id: string, work: () => Promise<unknown>) => Promise<unknown> } }) => Promise<unknown> };
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });
it("schedules bounded pending cleanup every five minutes and invalidates only released seats", async () => {
  const now = new Date("2026-12-01T12:00:00Z");
  vi.useFakeTimers();
  vi.setSystemTime(now);
  expect(expiredTicketHolds.opts).toMatchObject({
    id: "expired-ticket-holds", triggers: [{ cron: "*/5 * * * *" }], concurrency: { limit: 1 }, retries: 3,
  });
  const step = { run: async (_id: string, work: () => Promise<unknown>) => work() };
  mocks.updateMany.mockResolvedValueOnce({ count: 2 }).mockResolvedValueOnce({ count: 0 });
  expect(await (expiredTicketHolds as unknown as Sweep).fn({ step })).toEqual({ released: 2 });
  expect(await (expiredTicketHolds as unknown as Sweep).fn({ step })).toEqual({ released: 0 });
  expect(mocks.updateMany).toHaveBeenCalledWith({
    where: { status: "PENDING", OR: [
      { inventoryExpiresAt: { lte: now } },
      { createdAt: { lte: new Date("2026-12-01T11:00:00Z") } },
      { inventoryExpiresAt: null, createdAt: { lte: new Date("2026-12-01T11:15:00Z") } },
    ] },
    data: { status: "CANCELLED" },
  });
  expect(mocks.invalidate).toHaveBeenCalledTimes(1);
});
it("pins the full purchaser and organizer hold notice to the policy", () => {
  expect(UNPAID_ORDER_HOLD_MINUTES).toBe(60);
  expect(UNPAID_ORDER_HOLD_NOTICE).toBe("Unpaid invoice and group orders hold seats for up to 60 minutes. Invoice payment terms do not extend the hold. After it expires, ticket confirmation depends on availability.");
});
