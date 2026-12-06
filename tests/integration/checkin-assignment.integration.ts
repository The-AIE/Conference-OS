/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeAll, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { describeWithPostgres } from "../helpers/postgres-harness";
const state = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined, role: "admin", subject: "organizer-id" }));
vi.mock("@/lib/db", () => ({ get prisma() { return state.client; } }));
vi.mock("@/lib/identity/provider", async (original) => ({
  ...await original<typeof import("@/lib/identity/provider")>(),
  isIdentityProviderConfigured: () => true,
  getIdentityProvider: () => ({ getSubject: async () => state.subject, isConfigured: () => true, resolveActor: async () => ({
    status: "ok", subject: state.subject, actor: { id: state.subject, role: state.role },
  }) }),
}));
import { setCheckinAssignment } from "@/app/(admin)/organizer/events/[slug]/checkin/assignment-actions";
import { requireCheckinOrAdminApi } from "@/lib/auth";

describeWithPostgres("event check-in assignments", (getDb) => {
  beforeAll(() => { state.client = getDb().client; });
  it("persists assign/revoke, enforces uniqueness, and rejects other events and unauthorized organizers", async () => {
    const db = getDb().client;
    const event = await db.event.create({ data: {
      name: "Assignment proof", slug: "assignment-proof", startDate: new Date(), endDate: new Date(), timezone: "UTC",
    } });
    const other = await db.event.create({ data: {
      name: "Other event", slug: "assignment-other", startDate: new Date(), endDate: new Date(), timezone: "UTC",
    } });
    const form = new FormData(); form.set("userId", "staff-id"); form.set("operation", "assign");
    expect(await setCheckinAssignment(event.slug, "", form)).toBe("Check-in assignment saved");
    const assignment = await db.eventCheckinAssignment.findUniqueOrThrow({ where: { eventId_userId: { eventId: event.id, userId: "staff-id" } } });
    expect(assignment).toMatchObject({ active: true, createdBy: "organizer-id", revokedBy: null, revokedAt: null });
    expect(assignment.createdAt).toBeInstanceOf(Date);
    await expect(db.eventCheckinAssignment.create({ data: { eventId: event.id, userId: "staff-id", createdBy: "organizer-id" } })).rejects.toMatchObject({ code: "P2002" });
    state.role = "checkin"; state.subject = "staff-id";
    expect(await requireCheckinOrAdminApi(event.id)).toBeNull();
    expect((await requireCheckinOrAdminApi(other.id))?.status).toBe(403);
    form.set("operation", "revoke");
    expect(await setCheckinAssignment(event.slug, "", form)).toBe("Not authorized to manage this event");
    expect(await db.eventCheckinAssignment.findUnique({ where: { id: assignment.id } })).toMatchObject({ active: true });
    state.role = "admin"; state.subject = "organizer-id";
    expect(await setCheckinAssignment(event.slug, "", form)).toBe("Check-in assignment revoked");
    expect(await db.eventCheckinAssignment.findUnique({ where: { id: assignment.id } })).toMatchObject({ eventId: event.id, userId: "staff-id", active: false, revokedBy: "organizer-id", revokedAt: expect.any(Date) });
    state.role = "checkin"; state.subject = "staff-id";
    expect((await requireCheckinOrAdminApi(event.id))?.status).toBe(403);
    state.role = "admin"; state.subject = "organizer-id"; form.set("operation", "assign");
    expect(await setCheckinAssignment(event.slug, "", form)).toBe("Check-in assignment saved");
    state.role = "attendee"; state.subject = "event-organizer";
    const member = await db.eventMember.create({ data: { eventId: event.id, userId: state.subject, email: "organizer@example.invalid", role: "ADMIN", status: "ACTIVE" } });
    expect(await setCheckinAssignment(event.slug, "", form)).toBe("Check-in assignment saved");
    expect(await setCheckinAssignment(other.slug, "", form)).toBe("Not authorized to manage this event");
    expect(await db.eventCheckinAssignment.count({ where: { eventId: other.id } })).toBe(0);
    await db.eventMember.update({ where: { id: member.id }, data: { role: "REVIEWER" } });
    form.set("operation", "revoke");
    expect(await setCheckinAssignment(event.slug, "", form)).toBe("Not authorized to manage this event");
    expect(await db.eventCheckinAssignment.count()).toBe(1);
    expect(await db.eventCheckinAssignment.findUnique({ where: { id: assignment.id } })).toMatchObject({ active: true, revokedAt: null, revokedBy: null });
  });
});
