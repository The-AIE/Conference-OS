/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * update_event startDate/endDate. Proves partial dates validate against the
 * stored other date, the Event Details form's #1193 schedule gate applies
 * (shared planEventDateChange), sessions are never purged over MCP, and the
 * audit carries the previous dates. Every rejection happens before any write.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "@/lib/mcp-acl";
import { planEventDateChange } from "@/lib/event-date-change";

const STORED_START = new Date("2027-04-18T13:00:00.000Z");
const STORED_END = new Date("2027-04-20T21:00:00.000Z");

const { store, mocks } = vi.hoisted(() => ({
  store: { sessions: 0 },
  mocks: {
    eventFindUnique: vi.fn(),
    eventUpdate: vi.fn(),
    cfpUpdateMany: vi.fn(),
    sessionDeleteMany: vi.fn(),
    auditLogCreate: vi.fn(),
    revalidatePath: vi.fn(),
    invalidateCounts: vi.fn(),
  },
}));

vi.mock("@/lib/db", () => {
  const client = {
    event: { findUnique: mocks.eventFindUnique, update: mocks.eventUpdate },
    cfpSubmission: { updateMany: mocks.cfpUpdateMany },
    session: { deleteMany: mocks.sessionDeleteMany },
    auditLog: { create: mocks.auditLogCreate },
  };
  return { prisma: client };
});
vi.mock("@/lib/prisma-retry", async () => {
  const { prisma } = await import("@/lib/db");
  return {
    withSerializableRetry: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/public-ticket-remaining-cache", () => ({
  invalidatePublicTicketRemainingCounts: mocks.invalidateCounts,
}));

import { updateEvent } from "../../src/lib/mcp-tools/handlers";

const ctx: McpAuthContext = {
  keyId: "key_event_admin",
  eventId: "event-1",
  scopes: ["mcp"],
  role: "event_admin",
};

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  store.sessions = 0;
  mocks.eventFindUnique.mockImplementation(async () => ({
    startDate: STORED_START,
    endDate: STORED_END,
    _count: { sessions: store.sessions },
  }));
  mocks.eventUpdate.mockImplementation(async () => ({
    id: "event-1",
    name: "All Things AI 2027",
    slug: "all-things-ai-2027",
    status: "PUBLISHED",
    updatedAt: new Date("2026-09-11T12:00:00.000Z"),
  }));
});

function writtenData(): Record<string, unknown> {
  expect(mocks.eventUpdate).toHaveBeenCalledTimes(1);
  return mocks.eventUpdate.mock.calls[0][0].data;
}

function expectNoWrite() {
  expect(mocks.eventUpdate).not.toHaveBeenCalled();
  expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  expect(mocks.sessionDeleteMany).not.toHaveBeenCalled();
}

describe("update_event startDate / endDate", () => {
  it("writes only the date sent, validated against the stored other date", async () => {
    await updateEvent({ startDate: "2027-04-19T13:00:00.000Z" }, ctx, "event-1");
    expect(writtenData()).toEqual({ startDate: new Date("2027-04-19T13:00:00.000Z") });

    mocks.eventUpdate.mockClear();
    await updateEvent({ startDate: "2027-04-17", endDate: "2027-04-17" }, ctx, "event-1");
    expect(writtenData()).toEqual({
      startDate: new Date("2027-04-17T00:00:00.000Z"),
      endDate: new Date("2027-04-17T00:00:00.000Z"),
    });
  });

  it.each([
    ["an endDate before the stored startDate", { endDate: "2027-04-17T00:00:00.000Z" }, "endDate (sent 2027-04-17T00:00:00.000Z) must not be before startDate (stored"],
    ["a startDate after the stored endDate", { startDate: "2027-04-21T00:00:00.000Z" }, "(stored 2027-04-20T21:00:00.000Z) must not be before startDate (sent"],
    ["both dates reversed", { startDate: "2027-05-02", endDate: "2027-05-01" }, "must not be before startDate"],
  ])("rejects %s before any write", async (_label, params, message) => {
    await expect(updateEvent(params, ctx, "event-1")).rejects.toThrow(message);
    expectNoWrite();
  });

  it.each([
    ["an unparseable date", { startDate: "next spring" }, "startDate must be an ISO date"],
    ["a non-string date", { endDate: 20270420 }, "endDate must be an ISO date"],
    ["a null date", { startDate: null }, "startDate must be an ISO date"],
    ["a clear request", { startDate: "2028-04-18", scheduleOnDateChange: "clear" }, 'accepts only "keep"'],
    ["a nonexistent calendar day", { endDate: "2027-04-31" }, "endDate is not a real calendar date: 2027-04-31"],
    ["February 29 in a common year", { startDate: "2027-02-29T13:00:00Z" }, "startDate is not a real calendar date"],
    ["a date-time without an offset", { startDate: "2027-04-19T13:00:00" }, "startDate must be an ISO date"],
    ["a loosely formatted date", { endDate: "April 21, 2027" }, "endDate must be an ISO date"],
  ])("rejects %s before reading the event", async (_label, params, message) => {
    await expect(updateEvent(params, ctx, "event-1")).rejects.toThrow(message);
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expectNoWrite();
  });

  it("applies the Event Details form's schedule gate and never purges sessions", async () => {
    store.sessions = 12;
    const params = { startDate: "2028-04-18", endDate: "2028-04-20" };
    // Parity: the handler refuses exactly when the shared plan asks the form to confirm.
    const next = { startDate: new Date(params.startDate), endDate: new Date(params.endDate) };
    expect(
      planEventDateChange({ startDate: STORED_START, endDate: STORED_END, sessionCount: 12 }, next, undefined)
        .needsScheduleConfirmation
    ).toBe(true);

    await expect(updateEvent(params, ctx, "event-1")).rejects.toThrow(
      'This event has 12 sessions and the new dates move to different calendar days (UTC)'
    );
    expectNoWrite();

    await updateEvent({ ...params, scheduleOnDateChange: "keep" }, ctx, "event-1");
    expect(writtenData()).toEqual({ startDate: next.startDate, endDate: next.endDate });
    expect(mocks.sessionDeleteMany).not.toHaveBeenCalled();
    expect(mocks.cfpUpdateMany).not.toHaveBeenCalled();
  });

  it("accepts a real leap day and an explicit offset", async () => {
    await updateEvent({ endDate: "2028-02-29" }, ctx, "event-1").catch(() => undefined);
    expect(mocks.eventFindUnique).toHaveBeenCalled();

    mocks.eventUpdate.mockClear();
    await updateEvent({ endDate: "2027-04-21T18:00:00-04:00" }, ctx, "event-1");
    expect(writtenData()).toEqual({ endDate: new Date("2027-04-21T22:00:00.000Z") });
  });

  it("needs no confirmation when only the time of day changes", async () => {
    store.sessions = 12;
    await updateEvent({ startDate: "2027-04-18T09:00:00.000Z" }, ctx, "event-1");
    expect(writtenData()).toEqual({ startDate: new Date("2027-04-18T09:00:00.000Z") });
  });

  it("audits previous dates, revalidates the event page, and invalidates ticket counts", async () => {
    await updateEvent({ name: "ATA 2027", endDate: "2027-04-21T21:00:00.000Z" }, ctx, "event-1");

    expect(mocks.auditLogCreate.mock.calls[0][0].data).toMatchObject({
      action: "MCP_UPDATE_EVENT",
      entityType: "event",
      entityId: "event-1",
      diff: expect.objectContaining({
        patch: { name: "ATA 2027", endDate: "2027-04-21T21:00:00.000Z" },
        previousStartDate: STORED_START.toISOString(),
        previousEndDate: STORED_END.toISOString(),
      }),
    });
    expect(mocks.revalidatePath.mock.calls.map((call) => call[0])).toEqual([
      "/events/all-things-ai-2027",
      "/organizer/events/all-things-ai-2027/settings",
    ]);
    expect(mocks.invalidateCounts).toHaveBeenCalledTimes(1);
  });

  it("keeps a date-free patch as before: no date read, no previous dates", async () => {
    await updateEvent({ name: "ATA 2027" }, ctx, "event-1");

    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(writtenData()).toEqual({ name: "ATA 2027" });
    const { diff } = mocks.auditLogCreate.mock.calls[0][0].data;
    expect(diff).not.toHaveProperty("previousStartDate");
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a missing event", async () => {
    mocks.eventFindUnique.mockResolvedValueOnce(null);
    await expect(updateEvent({ startDate: "2027-04-19" }, ctx, "event-1")).rejects.toThrow(
      "Event not found"
    );
    expectNoWrite();
  });
});
