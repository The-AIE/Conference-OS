/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #24: MCP connector sign-in lifetime setting, per-call access re-check,
 * and revocation from the MCP access page.
 */

import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAccessAccount: vi.fn(),
  validateApiKey: vi.fn(),
  checkAccess: vi.fn(),
  requireAdminApi: vi.fn(),
  requireSiteAdmin: vi.fn(),
  getCurrentUser: vi.fn(),
  revalidatePath: vi.fn(),
  orgFindFirst: vi.fn(),
  orgUpdate: vi.fn(),
  orgUpdateMany: vi.fn(),
  apiKeyUpdateMany: vi.fn(),
  auditLogCreate: vi.fn(),
}));

vi.mock("@/lib/mcp-admin-users", () => ({
  getAccessAccount: mocks.getAccessAccount,
  lookupAccessAccountsByIds: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/api-auth", () => ({ validateApiKey: mocks.validateApiKey }));
vi.mock("@/lib/auth", () => ({
  isClerkConfigured: true,
  requireAdminApi: mocks.requireAdminApi,
  getCurrentUser: mocks.getCurrentUser,
}));
vi.mock("@/lib/event-permission", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/event-permission")>();
  return { ...actual, requireSiteAdmin: mocks.requireSiteAdmin };
});
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/lib/db", () => {
  const prisma: Record<string, unknown> = {
    organization: {
      findFirst: mocks.orgFindFirst,
      update: mocks.orgUpdate,
      updateMany: mocks.orgUpdateMany,
    },
    apiKey: { updateMany: mocks.apiKeyUpdateMany },
    auditLog: { create: mocks.auditLogCreate },
  };
  prisma.$transaction = (fn: (tx: unknown) => unknown) => fn(prisma);
  return { prisma };
});

import {
  MCP_OAUTH_ACCESS_TOKEN_TTL_MS,
  effectiveAccessTokenTtl,
  isValidTtlSettingHours,
} from "@/lib/mcp-oauth-ttl";
import {
  MCP_CONNECTOR_ACCESS_CACHE_MS,
  checkMcpConnectorAccess,
  forgetMcpConnectorAccess,
} from "@/lib/mcp-connector-access";
import { MCP_OAUTH_KEY_NAME_PREFIX, MCP_SCOPE_HOMEPAGE_WRITE } from "@/lib/mcp-acl";
import {
  isUnusedConnection,
  revokeMcpOAuthConnection,
  revokeMcpOAuthConnectionsForPerson,
} from "@/lib/mcp-oauth-connections";
import { currentMcpOAuthAccessTokenTtl } from "@/lib/mcp-oauth";
import {
  revokeMcpConnectionAction,
  saveMcpSignInLifetimeAction,
  signOutMcpEverywhereAction,
} from "@/app/(admin)/organizer/admin/mcp-access/actions";

const H = 3600_000;

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
  forgetMcpConnectorAccess();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/lib/mcp-connector-access");
});

describe("effective sign-in lifetime", () => {
  it("prefers a valid site setting over the environment", () => {
    expect(effectiveAccessTokenTtl(72, "48")).toEqual({ ms: 72 * H, source: "setting" });
  });

  it("uses the environment when the setting is unset", () => {
    expect(effectiveAccessTokenTtl(null, "48")).toEqual({ ms: 48 * H, source: "environment" });
  });

  it("falls back to the 365-day default", () => {
    expect(effectiveAccessTokenTtl(null, undefined)).toEqual({
      ms: MCP_OAUTH_ACCESS_TOKEN_TTL_MS,
      source: "default",
    });
    expect(MCP_OAUTH_ACCESS_TOKEN_TTL_MS).toBe(365 * 24 * H);
  });

  it("ignores an out-of-range or fractional stored setting instead of clamping it", () => {
    for (const bad of [0, -1, 8761, 1.5, Number.NaN]) {
      expect(isValidTtlSettingHours(bad)).toBe(false);
      expect(effectiveAccessTokenTtl(bad, undefined).source).toBe("default");
    }
  });

  it("reads the setting from the organization at mint time", async () => {
    mocks.orgFindFirst.mockResolvedValue({ mcpOAuthTokenTtlHours: 7 * 24 });
    const ttl = await currentMcpOAuthAccessTokenTtl();
    expect(ttl).toEqual({ ms: 7 * 24 * H, source: "setting", settingHours: 168 });
  });

  it("uses the environment when the setting is confirmed absent", async () => {
    mocks.orgFindFirst.mockResolvedValue({ mcpOAuthTokenTtlHours: null });
    vi.stubEnv("MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS", "12");
    const ttl = await currentMcpOAuthAccessTokenTtl();
    expect(ttl.ms).toBe(12 * H);
    expect(ttl.source).toBe("environment");
  });

  it("refuses to guess a lifetime when the setting cannot be read", async () => {
    mocks.orgFindFirst.mockRejectedValue(new Error("db down"));
    vi.stubEnv("MCP_OAUTH_ACCESS_TOKEN_TTL_HOURS", "12");
    await expect(currentMcpOAuthAccessTokenTtl()).rejects.toThrow("db down");
  });
});

describe("connector access check", () => {
  const t0 = 1_000_000;

  it("allows an MCP-enabled person and reports site admin", async () => {
    mocks.getAccessAccount.mockResolvedValue({ mcpAdmin: true, role: "admin" });
    expect(await checkMcpConnectorAccess("user_1", t0)).toEqual({ ok: true, siteAdmin: true });
  });

  it("denies when MCP access is off or the account is gone", async () => {
    mocks.getAccessAccount.mockResolvedValueOnce({ mcpAdmin: false, role: "admin" });
    expect(await checkMcpConnectorAccess("user_off", t0)).toEqual({ ok: false, reason: "mcp_off" });
    mocks.getAccessAccount.mockResolvedValueOnce(null);
    expect(await checkMcpConnectorAccess("user_gone", t0)).toEqual({ ok: false, reason: "not_found" });
  });

  it("reuses a result inside the cache window and looks up again after it", async () => {
    mocks.getAccessAccount.mockResolvedValue({ mcpAdmin: true, role: null });
    await checkMcpConnectorAccess("user_1", t0);
    await checkMcpConnectorAccess("user_1", t0 + MCP_CONNECTOR_ACCESS_CACHE_MS - 1);
    expect(mocks.getAccessAccount).toHaveBeenCalledTimes(1);

    mocks.getAccessAccount.mockResolvedValue({ mcpAdmin: false, role: null });
    const later = await checkMcpConnectorAccess("user_1", t0 + MCP_CONNECTOR_ACCESS_CACHE_MS);
    expect(later).toEqual({ ok: false, reason: "mcp_off" });
    expect(mocks.getAccessAccount).toHaveBeenCalledTimes(2);
  });

  it("fails closed on a lookup error and does not cache the failure", async () => {
    mocks.getAccessAccount.mockRejectedValueOnce(new Error("clerk down"));
    expect(await checkMcpConnectorAccess("user_1", t0)).toEqual({ ok: false, reason: "lookup_failed" });
    mocks.getAccessAccount.mockResolvedValueOnce({ mcpAdmin: true, role: null });
    expect(await checkMcpConnectorAccess("user_1", t0 + 1)).toEqual({ ok: true, siteAdmin: false });
  });

  it("forgetting a person forces a fresh lookup", async () => {
    mocks.getAccessAccount.mockResolvedValue({ mcpAdmin: true, role: null });
    await checkMcpConnectorAccess("user_1", t0);
    forgetMcpConnectorAccess("user_1");
    await checkMcpConnectorAccess("user_1", t0 + 1);
    expect(mocks.getAccessAccount).toHaveBeenCalledTimes(2);
  });
});

describe("resolveMcpAuth re-checks connector sign-ins", () => {
  function request(): NextRequest {
    return new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: { authorization: "Bearer cos_test_value_for_this_test" },
    });
  }

  async function resolveWith(access: unknown, key: Record<string, unknown>) {
    vi.resetModules();
    vi.doMock("@/lib/mcp-connector-access", () => ({
      checkMcpConnectorAccess: mocks.checkAccess,
    }));
    mocks.checkAccess.mockResolvedValue(access);
    mocks.validateApiKey.mockResolvedValue({
      keyId: "key_1",
      eventId: null,
      scopes: ["mcp", MCP_SCOPE_HOMEPAGE_WRITE],
      mcpRole: "event_admin",
      ...key,
    });
    const { resolveMcpAuth } = await import("@/lib/mcp-auth");
    return resolveMcpAuth(request());
  }

  const connectorKey = {
    name: `${MCP_OAUTH_KEY_NAME_PREFIX}mcp_oauth_x`,
    createdBy: "user_1",
  };

  it("refuses a connector sign-in once MCP access is off", async () => {
    const result = await resolveWith({ ok: false, reason: "mcp_off" }, connectorKey);
    expect(result).toBeInstanceOf(NextResponse);
    expect((result as NextResponse).status).toBe(403);
    expect(mocks.checkAccess).toHaveBeenCalledWith("user_1");
  });

  it("answers 503 when access cannot be confirmed", async () => {
    const result = await resolveWith({ ok: false, reason: "lookup_failed" }, connectorKey);
    expect((result as NextResponse).status).toBe(503);
  });

  it("drops homepage:write when the person is no longer a site admin", async () => {
    const result = await resolveWith({ ok: true, siteAdmin: false }, connectorKey);
    expect(result).not.toBeInstanceOf(NextResponse);
    expect((result as { scopes: string[] }).scopes).toEqual(["mcp"]);
  });

  it("keeps homepage:write for a current site admin", async () => {
    const result = await resolveWith({ ok: true, siteAdmin: true }, connectorKey);
    expect((result as { scopes: string[] }).scopes).toEqual(["mcp", MCP_SCOPE_HOMEPAGE_WRITE]);
  });

  it("refuses a connector-named key with no creator", async () => {
    const result = await resolveWith({ ok: true, siteAdmin: true }, { ...connectorKey, createdBy: "" });
    expect((result as NextResponse).status).toBe(403);
    expect(mocks.checkAccess).not.toHaveBeenCalled();
  });

  it("leaves machine API keys alone", async () => {
    const result = await resolveWith(
      { ok: false, reason: "mcp_off" },
      { name: "CI deploy key", createdBy: "user_1" }
    );
    expect(result).not.toBeInstanceOf(NextResponse);
    expect(mocks.checkAccess).not.toHaveBeenCalled();
  });
});

describe("revoking sign-ins", () => {
  it("revokes one active connector sign-in and audits it", async () => {
    mocks.apiKeyUpdateMany.mockResolvedValue({ count: 1 });
    expect(await revokeMcpOAuthConnection("key_1", "admin_1")).toBe(true);
    expect(mocks.apiKeyUpdateMany).toHaveBeenCalledWith({
      where: {
        id: "key_1",
        isActive: true,
        name: { startsWith: MCP_OAUTH_KEY_NAME_PREFIX },
      },
      data: { isActive: false },
    });
    expect(mocks.auditLogCreate.mock.calls[0][0].data).toMatchObject({
      actorId: "admin_1",
      action: "REVOKE_API_KEY",
      entityId: "key_1",
    });
  });

  it("fails the revocation when its audit row cannot be written", async () => {
    mocks.apiKeyUpdateMany.mockResolvedValue({ count: 1 });
    mocks.auditLogCreate.mockRejectedValue(new Error("audit down"));
    await expect(revokeMcpOAuthConnection("key_1", "admin_1")).rejects.toThrow("audit down");
  });

  it("does not audit when nothing matched", async () => {
    mocks.apiKeyUpdateMany.mockResolvedValue({ count: 0 });
    expect(await revokeMcpOAuthConnection("key_machine", "admin_1")).toBe(false);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("signs a person out of every connector sign-in, never machine keys", async () => {
    mocks.apiKeyUpdateMany.mockResolvedValue({ count: 3 });
    expect(await revokeMcpOAuthConnectionsForPerson("user_1", "admin_1")).toBe(3);
    expect(mocks.apiKeyUpdateMany.mock.calls[0][0].where).toEqual({
      createdBy: "user_1",
      isActive: true,
      name: { startsWith: MCP_OAUTH_KEY_NAME_PREFIX },
    });
    expect(mocks.auditLogCreate.mock.calls[0][0].data).toMatchObject({
      action: "MCP_SIGN_OUT_EVERYWHERE",
      entityId: "user_1",
      diff: { revoked: 3, source: "mcp_oauth" },
    });
  });

  it("reserves the connector name prefix so a machine key cannot pose as a sign-in", async () => {
    const { mintApiKey } = await import("@/lib/api-keys");
    const result = await mintApiKey({
      name: `${MCP_OAUTH_KEY_NAME_PREFIX}handmade`,
      mcpRole: "cos_admin",
    } as Parameters<typeof mintApiKey>[0]);
    expect(result.ok).toBe(false);
    expect(mocks.apiKeyUpdateMany).not.toHaveBeenCalled();
  });

  it("flags active sign-ins unused for 30 days", () => {
    const now = Date.parse("2026-11-11T00:00:00Z");
    const day = 24 * H;
    expect(isUnusedConnection({ lastUsedAt: new Date(now - 31 * day), createdAt: new Date(0) }, now)).toBe(true);
    expect(isUnusedConnection({ lastUsedAt: new Date(now - 2 * day), createdAt: new Date(0) }, now)).toBe(false);
    expect(isUnusedConnection({ lastUsedAt: null, createdAt: new Date(now - 40 * day) }, now)).toBe(true);
  });
});

describe("MCP access page actions", () => {
  function signedInAdmin() {
    mocks.requireSiteAdmin.mockResolvedValue("admin_1");
    mocks.requireAdminApi.mockResolvedValue(null);
    mocks.getCurrentUser.mockResolvedValue({ id: "admin_1" });
    mocks.orgUpdateMany.mockResolvedValue({ count: 1 });
  }

  it("refuses non-admins before touching the database", async () => {
    mocks.requireSiteAdmin.mockResolvedValue(null);
    expect(await saveMcpSignInLifetimeAction({ days: 30 })).toEqual({ success: false, error: "Forbidden" });
    expect(await revokeMcpConnectionAction({ id: "key_1" })).toEqual({ success: false, error: "Forbidden" });
    expect(await signOutMcpEverywhereAction({ userId: "user_1" })).toEqual({ success: false, error: "Forbidden" });
    expect(mocks.requireSiteAdmin).toHaveBeenCalledTimes(3);
    expect(mocks.requireAdminApi).not.toHaveBeenCalled();
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
    expect(mocks.orgUpdateMany).not.toHaveBeenCalled();
    expect(mocks.apiKeyUpdateMany).not.toHaveBeenCalled();
  });

  it("stores the lifetime in hours and audits the change", async () => {
    signedInAdmin();
    mocks.orgFindFirst.mockResolvedValue({ id: "org_1", mcpOAuthTokenTtlHours: null });
    const result = await saveMcpSignInLifetimeAction({ days: 90 });
    expect(result.success).toBe(true);
    expect(mocks.orgUpdateMany).toHaveBeenCalledWith({
      where: { id: "org_1", mcpOAuthTokenTtlHours: null },
      data: { mcpOAuthTokenTtlHours: 90 * 24 },
    });
    expect(mocks.auditLogCreate.mock.calls[0][0].data).toMatchObject({
      action: "MCP_SIGN_IN_LIFETIME_SET",
      diff: { from: null, to: 2160 },
    });
  });

  it("reports a failure and keeps nothing when the audit write fails", async () => {
    signedInAdmin();
    mocks.orgFindFirst.mockResolvedValue({ id: "org_1", mcpOAuthTokenTtlHours: null });
    mocks.auditLogCreate.mockRejectedValue(new Error("audit down"));
    const result = await saveMcpSignInLifetimeAction({ days: 7 });
    expect(result.success).toBe(false);
  });

  it("refuses a save that lost a race, so the audit never records a stale previous value", async () => {
    signedInAdmin();
    mocks.orgFindFirst.mockResolvedValue({ id: "org_1", mcpOAuthTokenTtlHours: null });
    mocks.orgUpdateMany.mockResolvedValue({ count: 0 });
    const result = await saveMcpSignInLifetimeAction({ days: 30 });
    expect(result).toMatchObject({ success: false });
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("clears the setting back to the default", async () => {
    signedInAdmin();
    mocks.orgFindFirst.mockResolvedValue({ id: "org_1", mcpOAuthTokenTtlHours: 48 });
    await saveMcpSignInLifetimeAction({ days: null });
    expect(mocks.orgUpdateMany.mock.calls[0][0]).toEqual({
      where: { id: "org_1", mcpOAuthTokenTtlHours: 48 },
      data: { mcpOAuthTokenTtlHours: null },
    });
  });

  it("refuses when the signed-in admin cannot be identified for the audit", async () => {
    mocks.requireSiteAdmin.mockResolvedValue("admin_1");
    mocks.requireAdminApi.mockResolvedValue(null);
    mocks.getCurrentUser.mockResolvedValue(null);
    expect(await saveMcpSignInLifetimeAction({ days: 30 })).toEqual({ success: false, error: "Forbidden" });
    expect(mocks.orgUpdateMany).not.toHaveBeenCalled();
  });

  it("treats a missing days value as an error, not a reset", async () => {
    signedInAdmin();
    mocks.orgFindFirst.mockResolvedValue({ id: "org_1", mcpOAuthTokenTtlHours: 24 });
    const result = await saveMcpSignInLifetimeAction({} as { days: number | null });
    expect(result.success).toBe(false);
    expect(mocks.orgUpdateMany).not.toHaveBeenCalled();
  });

  it("rejects lifetimes outside 1-365 whole days", async () => {
    signedInAdmin();
    for (const days of [0, 366, 2.5, -3]) {
      const result = await saveMcpSignInLifetimeAction({ days });
      expect(result.success).toBe(false);
    }
    expect(mocks.orgUpdateMany).not.toHaveBeenCalled();
  });

  it("revokes and signs out with the signed-in admin as actor", async () => {
    signedInAdmin();
    mocks.apiKeyUpdateMany.mockResolvedValue({ count: 2 });
    expect((await signOutMcpEverywhereAction({ userId: "user_1" })).success).toBe(true);
    expect(mocks.auditLogCreate.mock.calls[0][0].data.actorId).toBe("admin_1");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/admin/mcp-access");
  });
});
