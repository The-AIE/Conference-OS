/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  addEventTeamMember: vi.fn(),
  removeEventTeamMember: vi.fn(),
  changeEventTeamMemberRole: vi.fn(),
  requireAdmin: vi.fn(),
  requireAdminApi: vi.fn(),
  requireEventPermission: vi.fn(),
  requireSiteAdmin: vi.fn(),
  getCurrentUser: vi.fn(),
  eventFindUnique: vi.fn(),
  auditCreate: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/event-team", () => ({
  addEventTeamMember: mocks.addEventTeamMember,
  removeEventTeamMember: mocks.removeEventTeamMember,
  changeEventTeamMemberRole: mocks.changeEventTeamMemberRole,
}));
vi.mock("@/lib/auth", () => ({
  requireAdmin: mocks.requireAdmin,
  requireAdminApi: mocks.requireAdminApi,
  getCurrentUser: mocks.getCurrentUser,
}));
vi.mock("@/lib/event-permission", () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
  // users/actions.ts hoists requireSiteAdmin() before authorizeSiteAdmin().
  // Same promise requireAdmin returns, so a denial still stops the write.
  requireSiteAdmin: () => {
    mocks.requireSiteAdmin();
    return mocks.requireAdmin();
  },
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    auditLog: { create: mocks.auditCreate },
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath, updateTag: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: vi.fn(),
  notFound: vi.fn(),
}));
vi.mock("@/lib/activity-write-server", () => ({ recordActivity: vi.fn() }));
vi.mock("@/lib/project-task-notifications", () => ({
  notifyTaskAssigned: vi.fn(),
  notifyTaskBlocked: vi.fn(),
}));
vi.mock("@/lib/uploadthing-cleanup", () => ({ deleteUploadThingFiles: vi.fn() }));
vi.mock("@/lib/event-member", () => ({
  listEventMembers: vi.fn().mockResolvedValue([]),
  requireEventMemberAction: vi.fn(),
}));
vi.mock("@/lib/identity/provider", () => ({ findUserIdsWithVerifiedEmail: vi.fn() }));
vi.mock("@/lib/mcp-admin-users", () => ({
  getAccessAccount: vi.fn(),
  scanSiteAccessAccounts: vi.fn(),
  setUserMcpAdmin: vi.fn(),
  setUserSiteAdmin: vi.fn(),
}));
vi.mock("@/lib/access-directory-server", () => ({
  searchAccessDirectory: vi.fn(),
  invalidateSiteAccessCache: vi.fn(),
}));

import {
  addTeamMemberAction,
  removeTeamMemberAction,
} from "../../src/app/(admin)/organizer/events/[slug]/projects/actions";
import {
  addOrganizerAction,
  removeEventMembershipAction,
} from "../../src/app/(admin)/organizer/admin/users/actions";
import TeamManager from "../../src/app/(admin)/organizer/events/[slug]/projects/team/team-manager";

const EVENT = { id: "evt_example", name: "Example Conf 2027", slug: "example-conf-2027" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireAdmin.mockResolvedValue("user_admin");
  mocks.requireAdminApi.mockResolvedValue(null);
  mocks.getCurrentUser.mockResolvedValue({ id: "user_admin", role: "admin" });
  mocks.eventFindUnique.mockResolvedValue(EVENT);
  mocks.auditCreate.mockResolvedValue({ id: "audit_1" });
  mocks.addEventTeamMember.mockResolvedValue({
    ok: true,
    id: "mem_1",
    changed: true,
    event: EVENT,
    role: "ADMIN",
  });
  mocks.removeEventTeamMember.mockResolvedValue({
    ok: true,
    removed: true,
    memberId: "mem_1",
    previousRole: "ADMIN",
    event: EVENT,
  });
});

describe("one shared event-team write path", () => {
  it("the Team page and Users & roles add people through the same shared function", async () => {
    const team = await addTeamMemberAction("example-conf-2027", "evt_example", "Todd@Example.com", "ADMIN");
    const users = await addOrganizerAction({
      email: "Todd@Example.com",
      access: "event:evt_example:ADMIN",
    });

    expect(team).toEqual({ success: true, data: { id: "mem_1" } });
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventId: "evt_example",
    });
    expect(users.success).toBe(true);
    expect(mocks.requireSiteAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.requireSiteAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.addEventTeamMember.mock.invocationCallOrder[1]!,
    );
    expect(mocks.addEventTeamMember).toHaveBeenCalledTimes(2);
    expect(mocks.addEventTeamMember.mock.calls[0][0]).toMatchObject({
      eventId: "evt_example",
      email: "Todd@Example.com",
      role: "ADMIN",
      actorId: "user_admin",
    });
    expect(mocks.addEventTeamMember.mock.calls[1][0]).toMatchObject({
      eventId: "evt_example",
      email: "todd@example.com",
      role: "ADMIN",
      actorId: "user_admin",
    });
  });

  it("both surfaces remove people through the same shared function", async () => {
    await removeTeamMemberAction("example-conf-2027", "evt_example", "todd@example.com");
    await removeEventMembershipAction({
      eventId: "evt_example",
      email: "todd@example.com",
      confirmed: true,
    });

    expect(mocks.requireSiteAdmin).toHaveBeenCalledTimes(1);
    expect(mocks.requireSiteAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.removeEventTeamMember.mock.invocationCallOrder[1]!,
    );
    expect(mocks.removeEventTeamMember).toHaveBeenCalledTimes(2);
    for (const [params] of mocks.removeEventTeamMember.mock.calls) {
      expect(params).toMatchObject({ eventId: "evt_example", email: "todd@example.com" });
    }
  });

  it("both surfaces pass the row id the page showed, so the exact row is removed", async () => {
    // One call per surface, checked right after each, so a surface that
    // returns before forwarding fails here (CodeRabbit r4696390832). The
    // helper is mocked; its own row removal is tested in mcp-admin-users and
    // the Users & roles suite.
    await removeTeamMemberAction("example-conf-2027", "evt_example", "Todd@example.com", "mem_todd");
    expect(mocks.removeEventTeamMember).toHaveBeenCalledTimes(1);
    expect(mocks.removeEventTeamMember.mock.calls[0][0]).toMatchObject({ eventId: "evt_example", memberId: "mem_todd" });

    await removeEventMembershipAction({
      eventId: "evt_example",
      email: "Todd@example.com",
      memberId: "mem_todd",
      confirmed: true,
    });
    expect(mocks.removeEventTeamMember).toHaveBeenCalledTimes(2);
    expect(mocks.removeEventTeamMember.mock.calls[1][0]).toMatchObject({ eventId: "evt_example", memberId: "mem_todd" });
  });

  it("does not read or write when requireEventPermission denies addTeamMemberAction", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));
    const result = await addTeamMemberAction(
      "example-conf-2027",
      "evt_example",
      "todd@example.com",
      "ADMIN",
    );
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventId: "evt_example",
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.addEventTeamMember).not.toHaveBeenCalled();
  });

  it("does not read or write when requireEventPermission denies removeTeamMemberAction", async () => {
    mocks.requireAdmin.mockRejectedValue(new Error("Unauthorized"));
    const result = await removeTeamMemberAction(
      "example-conf-2027",
      "evt_example",
      "todd@example.com",
    );
    expect(result.success).toBe(false);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith("event:manage", {
      eventId: "evt_example",
    });
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.removeEventTeamMember).not.toHaveBeenCalled();
  });

  it("the Team page still refuses a slug that doesn't match the event id", async () => {
    mocks.eventFindUnique.mockResolvedValue({ ...EVENT, id: "evt_other" });

    const result = await addTeamMemberAction("example-conf-2027", "evt_example", "todd@example.com", "ADMIN");

    expect(result).toEqual({ success: false, error: "Event not found" });
    expect(mocks.addEventTeamMember).not.toHaveBeenCalled();
  });

  it("neither action file writes EventMember rows directly", async () => {
    const sources = await Promise.all([
      readFile("src/app/(admin)/organizer/events/[slug]/projects/actions.ts", "utf8"),
      readFile("src/app/(admin)/organizer/admin/users/actions.ts", "utf8"),
    ]);
    for (const source of sources) {
      expect(source).toMatch(/from ['"]@\/lib\/event-team['"]/);
      expect(source).not.toMatch(/\bupsertEventMember\b/);
      expect(source).not.toMatch(/\bsoftRemoveEventMember\b/);
    }
  });
});

describe("event Team page", () => {
  it("links to Users & roles for editors and hides the link in read-only demo mode", () => {
    const props = {
      eventId: "evt_example",
      slug: "example-conf-2027",
      members: [],
      roles: ["OWNER", "ADMIN", "REVIEWER"] as const,
    };

    const editable = renderToStaticMarkup(createElement(TeamManager, { ...props, readOnly: false }));
    expect(editable).toContain('href="/organizer/admin/users"');
    expect(editable).toContain("Manage all organizers in Users &amp; roles");

    const readOnly = renderToStaticMarkup(createElement(TeamManager, { ...props, readOnly: true }));
    expect(readOnly).not.toContain('href="/organizer/admin/users"');
  });
});
