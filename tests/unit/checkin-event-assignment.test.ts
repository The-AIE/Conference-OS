/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const state = vi.hoisted(() => ({
  assignmentError: false, eventRead: vi.fn(), role: "checkin", assigned: "event-a" as string | null, active: true,
  read: vi.fn(), write: vi.fn(), grant: vi.fn(), revoke: vi.fn(),
  member: vi.fn(), batch: vi.fn(), single: vi.fn(), key: vi.fn(),
}));
vi.mock("@/lib/identity/provider", async (original) => ({
  ...await original<typeof import("@/lib/identity/provider")>(),
  isIdentityProviderConfigured: () => true,
  getIdentityProvider: () => ({ getSubject: async () => "staff-id", isConfigured: () => true, resolveActor: async () => ({
    status: "ok", subject: "staff-id", actor: { id: "staff-id", role: state.role },
  }) }),
}));
vi.mock("@/lib/db", () => ({ prisma: {
  event: { findUnique: async ({ where }: { where: { id?: string; slug?: string } }) =>
    (state.eventRead(where) ?? { id: where.id ?? where.slug, slug: where.slug ?? where.id }) },
  eventCheckinAssignment: {
    findUnique: async ({ where }: { where: { eventId_userId: { eventId: string; userId: string } } }) =>
      state.assignmentError ? Promise.reject(new Error("sensitive database detail")) : where.eventId_userId.eventId === state.assigned && where.eventId_userId.userId === "staff-id"
        ? { active: state.active } : null,
    upsert: state.grant, updateMany: state.revoke,
  },
  registration: { findMany: state.read, findFirst: state.read, count: state.read, updateMany: state.write },
} }));
vi.mock("@/lib/checkin-reconciliation", () => ({
  reconcileCheckInBatch: state.batch, reconcileCheckInScan: state.single,
}));
vi.mock("@/lib/api-auth", async (original) => ({
  ...await original<typeof import("@/lib/api-auth")>(), validateApiKey: state.key,
}));
vi.mock("@/lib/event-member", async (original) => ({
  ...await original<typeof import("@/lib/event-member")>(), requireEventMemberAction: state.member,
}));
import * as staff from "@/lib/checkin-staff-actions";
import { POST } from "@/app/api/v1/events/[slug]/checkin/route";

beforeEach(() => {
  vi.clearAllMocks();
  state.eventRead.mockReset(); state.assignmentError = false;
  state.role = "checkin"; state.assigned = "event-a"; state.active = true;
  state.read.mockResolvedValue([]);
  state.revoke.mockResolvedValue({ count: 1 });
  state.batch.mockResolvedValue([]);
  state.single.mockResolvedValue({ status: "checked_in", message: "Checked in" });
});

const actions = [
  () => staff.searchAttendees("event-b", "person"),
  () => staff.lookupByQrCode("event-b", "qr"),
  () => staff.getCheckInStats("event-b"),
  () => staff.checkInAttendee("event-b", "registration"),
  () => staff.undoCheckIn("event-b", "registration"),
];
it.each(actions)("each kiosk action denies cross-event use before attendee access (%#)", async (action) => {
  await expect(action()).rejects.toMatchObject({ digest: expect.stringContaining("/checkin?notAssigned=1") });
  expect(state.read).not.toHaveBeenCalled(); expect(state.write).not.toHaveBeenCalled();
  expect(state.single).not.toHaveBeenCalled();
});
it.each(["revoked", "upgraded"])("kiosk denies %s staff", async (reason) => {
  if (reason === "revoked") state.active = false; else state.assigned = null;
  await expect(staff.searchAttendees("event-a", "person")).rejects.toMatchObject({ digest: expect.stringContaining("notAssigned=1") });
  expect(state.read).not.toHaveBeenCalled();
});
it("assigned staff and global admins retain kiosk authority", async () => {
  await staff.checkInAttendee("event-a", "registration");
  expect(state.single).toHaveBeenCalledWith("event-a", expect.objectContaining({ registrationId: "registration" }));
  state.role = "admin"; state.assigned = null;
  await staff.checkInAttendee("event-b", "registration");
  expect(state.single).toHaveBeenCalledWith("event-b", expect.any(Object));
});
function post(event: string, body: object, bearer = false) {
  return POST(new NextRequest(`http://localhost/api/v1/events/${event}/checkin`, {
    method: "POST", headers: { origin: "http://localhost", "content-type": "application/json", ...(bearer ? { authorization: "Bearer fixture" } : {}) },
    body: JSON.stringify(body),
  }), { params: Promise.resolve({ slug: event }) });
}
it.each(["cross-event", "revoked", "upgraded"])("browser single and batch requests deny %s staff", async (reason) => {
  if (reason === "revoked") state.active = false;
  if (reason === "upgraded") state.assigned = null;
  for (const body of [{ registrationId: "registration" }, { scans: [{}] }]) {
    const response = await post(reason === "cross-event" ? "event-b" : "event-a", {
      ...body, eventId: "event-a", role: "admin", companyId: "company", email: "ignored@example.invalid",
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ message: "Not assigned to this event" });
  }
  expect(state.single).not.toHaveBeenCalled(); expect(state.batch).not.toHaveBeenCalled();
});
it("ignores a body event mismatch and uses the authorized route event", async () => {
  expect((await post("event-a", { scans: [{}], eventId: "event-b" })).status).toBe(200);
  expect(state.batch).toHaveBeenCalledWith("event-a", [{}]);
});
it("preserves global-admin and scoped API-key authority", async () => {
  state.assigned = null; state.role = "admin";
  expect((await post("event-b", { scans: [{}] })).status).toBe(200);
  state.role = "attendee";
  state.key.mockResolvedValue({ eventId: "event-b" });
  expect((await post("event-b", { scans: [{}] }, true)).status).toBe(200);
  state.key.mockResolvedValue({ eventId: "event-a" });
  expect((await post("event-b", { scans: [{}] }, true)).status).toBe(403);
  state.key.mockResolvedValue(NextResponse.json({}, { status: 401 }));
  expect((await post("event-b", { scans: [{}] }, true)).status).toBe(401);
});

it("organizer control validates input, denies outsiders and records only ids", async () => {
  const { setCheckinAssignment } = await import("@/app/(admin)/organizer/events/[slug]/checkin/assignment-actions");
  const form = new FormData(); form.set("userId", "staff-id"); form.set("operation", "assign");
  state.member.mockResolvedValue(null);
  expect(await setCheckinAssignment("event-a", "", form)).toBe("Not authorized to manage this event");
  expect(state.grant).not.toHaveBeenCalled();
  state.member.mockResolvedValue({ clerkUserId: "organizer-id" });
  expect(await setCheckinAssignment("event-a", "", form)).toBe("Check-in assignment saved");
  expect(state.member).toHaveBeenLastCalledWith("event-a", "event:manage");
  expect(state.grant).toHaveBeenCalledWith({
    where: { eventId_userId: { eventId: "event-a", userId: "staff-id" } },
    create: { eventId: "event-a", userId: "staff-id", active: true, createdAt: expect.any(Date), createdBy: "organizer-id", revokedAt: null, revokedBy: null },
    update: { active: true, createdAt: expect.any(Date), createdBy: "organizer-id", revokedAt: null, revokedBy: null },
  });
  form.set("operation", "revoke");
  expect(await setCheckinAssignment("event-a", "", form)).toBe("Check-in assignment revoked");
  expect(state.revoke).toHaveBeenCalledWith({ where: { eventId: "event-a", userId: "staff-id", active: true }, data: { active: false, revokedAt: expect.any(Date), revokedBy: "organizer-id" } });
  form.set("userId", "");
  expect(await setCheckinAssignment("event-a", "", form)).toBe("Enter a user ID and choose assign or revoke");
  expect(state.grant).toHaveBeenCalledOnce(); expect(state.revoke).toHaveBeenCalledOnce();
  form.set("userId", "staff-id"); form.set("operation", "assign");
  state.grant.mockRejectedValueOnce(new Error("database unavailable"));
  expect(await setCheckinAssignment("event-a", "", form)).toBe("Could not save check-in assignment");
});

it("missing client event scope cannot downgrade a kiosk call to a role-only check", async () => {
  await expect(staff.searchAttendees(undefined as unknown as string, "person")).rejects.toMatchObject({ digest: expect.stringContaining("notAssigned=1") });
  expect(state.read).not.toHaveBeenCalled();
});

it("rejects an unrelated browser role before reading event data", async () => {
  state.role = "attendee";
  expect((await post("event-a", { scans: [{}] })).status).toBe(403);
  expect(state.eventRead).not.toHaveBeenCalled();
});

it("does not claim a revocation happened when no active assignment exists", async () => {
  const { setCheckinAssignment } = await import("@/app/(admin)/organizer/events/[slug]/checkin/assignment-actions");
  state.member.mockResolvedValue({ clerkUserId: "organizer-id" });
  state.revoke.mockResolvedValueOnce({ count: 0 });
  const form = new FormData(); form.set("userId", "staff-id"); form.set("operation", "revoke");
  expect(await setCheckinAssignment("event-a", "", form)).toBe("No active check-in assignment");
});

it("uses one resolved event even if the slug is reassigned during the request", async () => {
  let reads = 0;
  state.eventRead.mockImplementation(({ id }: { id?: string }) => ({ id: id ?? (++reads === 1 ? "event-a" : "event-b") }));
  expect((await post("event-a", { scans: [{}] })).status).toBe(200);
  expect(state.batch).toHaveBeenCalledWith("event-a", [{}]);
});
it("does not expose identity-bearing database errors from assignment lookup", async () => {
  state.assignmentError = true;
  await expect(staff.searchAttendees("event-a", "person")).rejects.toThrow("Unable to verify check-in assignment");
  expect(state.read).not.toHaveBeenCalled();
});
