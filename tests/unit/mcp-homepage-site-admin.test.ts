/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #21: a site admin with MCP access manages the home page over MCP without a
 * cos_admin key, and no other principal or tool gains access.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  addHomepageSectionByKey: vi.fn(),
  auditLogCreate: vi.fn(),
  organizationFindFirst: vi.fn(),
  revalidatePath: vi.fn(),
  requireAuthorized: vi.fn(),
  getAccessAccount: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    auditLog: { create: mocks.auditLogCreate },
    organization: { findFirst: mocks.organizationFindFirst },
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/authz", () => ({ requireAuthorized: mocks.requireAuthorized }));
vi.mock("@/lib/homepage-write", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addHomepageSectionByKey: mocks.addHomepageSectionByKey,
}));
vi.mock("@/lib/mcp-admin-users", () => ({ getAccessAccount: mocks.getAccessAccount }));

import {
  canUseSiteContentTool,
  CLERK_MCP_ADMIN_SCOPES,
  clerkMcpAdminScopes,
  MCP_SCOPE_EXPENSES_WRITE,
  MCP_SCOPE_HOMEPAGE_WRITE,
  MCP_SCOPE_LEGAL_WRITE,
  type McpAuthContext,
} from "@/lib/mcp-acl";
import { handleMcpRequest, toolsForPrincipal, toolsForRole } from "@/lib/mcp-server";
import { oauthGrantScopes } from "@/lib/mcp-oauth";
import { HomepageWriteFailure } from "@/lib/homepage-write";
import { addHomepageSection } from "@/app/(admin)/organizer/organization/homepage/actions";

const HOMEPAGE_TOOLS = [
  "update_organization_homepage",
  "add_homepage_section",
  "set_homepage_order",
  "update_homepage_section_config",
];
const OTHER_SYSTEM_TOOLS = [
  "create_api_key",
  "create_event",
  "list_all_events",
  "update_site_footer",
  "update_site_announcement",
  "install_status",
  "promote_install",
];
const BASE_SCOPES = ["mcp", MCP_SCOPE_EXPENSES_WRITE, MCP_SCOPE_LEGAL_WRITE];

const siteAdminHuman: McpAuthContext = {
  keyId: "user_site_admin",
  eventId: null,
  scopes: [...BASE_SCOPES, MCP_SCOPE_HOMEPAGE_WRITE],
  role: "event_admin",
  principalType: "CLERK",
  clerkUserId: "user_site_admin",
};
const mcpOnlyHuman: McpAuthContext = {
  ...siteAdminHuman,
  keyId: "user_mcp_only",
  clerkUserId: "user_mcp_only",
  scopes: [...BASE_SCOPES],
};
// An OAuth connector token minted for a site admin arrives as an API key.
const siteAdminOAuthKey: McpAuthContext = {
  keyId: "key_oauth_admin",
  eventId: null,
  scopes: [...BASE_SCOPES, MCP_SCOPE_HOMEPAGE_WRITE],
  role: "event_admin",
  principalType: "API_KEY",
  clerkUserId: null,
};
const eventScopedKeyWithScope: McpAuthContext = {
  ...siteAdminOAuthKey,
  keyId: "key_event_scoped",
  eventId: "evt_1",
};
const systemWideEventAdminKey: McpAuthContext = {
  ...siteAdminOAuthKey,
  keyId: "key_event_admin",
  scopes: ["mcp"],
};
const cosAdminKey: McpAuthContext = {
  keyId: "key_cos_admin",
  eventId: null,
  scopes: ["mcp"],
  role: "cos_admin",
  principalType: "API_KEY",
  clerkUserId: null,
};

async function call(ctx: McpAuthContext, name: string, args: Record<string, unknown> = {}) {
  return handleMcpRequest(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    ctx
  );
}

async function listed(ctx: McpAuthContext): Promise<string[]> {
  const res = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, ctx);
  return (res.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.auditLogCreate.mockResolvedValue({});
  mocks.organizationFindFirst.mockResolvedValue(null);
  mocks.addHomepageSectionByKey.mockResolvedValue({
    created: true,
    organizationId: "org_1",
    row: {
      id: "s_new",
      key: "home-next-up",
      type: "NEXT_UP",
      orderIndex: 30,
      isVisible: false,
      updatedAt: "2026-11-12T03:00:00.000Z",
    },
  });
});

describe("clerkMcpAdminScopes", () => {
  it("adds homepage:write only for the exact site admin role", () => {
    expect(clerkMcpAdminScopes("admin")).toEqual([...BASE_SCOPES, MCP_SCOPE_HOMEPAGE_WRITE]);
    for (const role of [undefined, null, "", "Admin", "admin ", "speaker", "attendee", true]) {
      expect(clerkMcpAdminScopes(role)).toEqual(BASE_SCOPES);
    }
  });

  it("never adds homepage:write to the shared base scope list", () => {
    expect([...CLERK_MCP_ADMIN_SCOPES]).toEqual(BASE_SCOPES);
    clerkMcpAdminScopes("admin");
    expect([...CLERK_MCP_ADMIN_SCOPES]).toEqual(BASE_SCOPES);
  });
});

describe("canUseSiteContentTool", () => {
  it("allows a system-wide event-tier principal holding the scope", () => {
    expect(canUseSiteContentTool(siteAdminHuman, MCP_SCOPE_HOMEPAGE_WRITE)).toBe(true);
    expect(canUseSiteContentTool(siteAdminOAuthKey, MCP_SCOPE_HOMEPAGE_WRITE)).toBe(true);
  });

  it("refuses without the scope, with an event scope, below event tier, or for an undeclared tool", () => {
    expect(canUseSiteContentTool(mcpOnlyHuman, MCP_SCOPE_HOMEPAGE_WRITE)).toBe(false);
    expect(canUseSiteContentTool(eventScopedKeyWithScope, MCP_SCOPE_HOMEPAGE_WRITE)).toBe(false);
    expect(canUseSiteContentTool({ ...siteAdminOAuthKey, role: "speaker_admin" }, MCP_SCOPE_HOMEPAGE_WRITE)).toBe(false);
    expect(canUseSiteContentTool({ ...siteAdminOAuthKey, role: null }, MCP_SCOPE_HOMEPAGE_WRITE)).toBe(false);
    expect(canUseSiteContentTool(siteAdminHuman, undefined)).toBe(false);
  });
});

describe("tools/list", () => {
  it("shows a site admin the home page tools and no other system tool", async () => {
    for (const ctx of [siteAdminHuman, siteAdminOAuthKey]) {
      const names = await listed(ctx);
      for (const name of HOMEPAGE_TOOLS) expect(names).toContain(name);
      for (const name of OTHER_SYSTEM_TOOLS) expect(names).not.toContain(name);
      expect(names).toContain("update_session");
    }
  });

  it("shows no home page tools to principals without the scope or with an event scope", async () => {
    for (const ctx of [mcpOnlyHuman, eventScopedKeyWithScope, systemWideEventAdminKey]) {
      const names = await listed(ctx);
      for (const name of HOMEPAGE_TOOLS) expect(names).not.toContain(name);
    }
  });

  it("keeps the cos_admin list identical to the role-only list", () => {
    expect(toolsForPrincipal(cosAdminKey).map((tool) => tool.name)).toEqual(
      toolsForRole("cos_admin").map((tool) => tool.name)
    );
  });
});

describe("tools/call", () => {
  it("lets a site admin signed in through Clerk add a section, audited as a person", async () => {
    const res = await call(siteAdminHuman, "add_homepage_section", { key: "home-next-up", type: "NEXT_UP" });
    expect(res.error).toBeUndefined();
    expect(mocks.addHomepageSectionByKey).toHaveBeenCalledWith({ key: "home-next-up", type: "NEXT_UP" });
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: "HUMAN",
        actorId: "user_site_admin",
        action: "MCP_ADD_HOMEPAGE_SECTION",
      }),
    });
  });

  it("lets a site admin's OAuth token add a section, even when it passes an eventId", async () => {
    const res = await call(siteAdminOAuthKey, "add_homepage_section", {
      key: "home-next-up",
      type: "NEXT_UP",
      eventId: "evt_ignored",
    });
    expect(res.error).toBeUndefined();
    expect(mocks.addHomepageSectionByKey).toHaveBeenCalledTimes(1);
  });

  it("keeps the content-only refusal for an MCP admin who is not a site admin", async () => {
    const res = await call(mcpOnlyHuman, "add_homepage_section", { key: "home-next-up", type: "NEXT_UP" });
    expect(res.error?.code).toBe(-32003);
    expect(res.error?.message).toMatch(/content administration/i);
    expect(mocks.addHomepageSectionByKey).not.toHaveBeenCalled();
  });

  it("refuses event-scoped keys and system-wide event_admin keys without the scope", async () => {
    for (const ctx of [eventScopedKeyWithScope, systemWideEventAdminKey]) {
      const res = await call(ctx, "add_homepage_section", { key: "home-next-up", type: "NEXT_UP" });
      expect(res.error?.code).toBe(-32003);
    }
    expect(mocks.addHomepageSectionByKey).not.toHaveBeenCalled();
  });

  it("still refuses every other system tool for a site admin", async () => {
    for (const ctx of [siteAdminHuman, siteAdminOAuthKey]) {
      for (const name of OTHER_SYSTEM_TOOLS) {
        const res = await call(ctx, name, { name: "x", mcpRole: "cos_admin" });
        expect(res.error?.code, `${name} for ${ctx.keyId}`).toBe(-32003);
      }
    }
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it("leaves cos_admin keys working exactly as before", async () => {
    const res = await call(cosAdminKey, "add_homepage_section", { key: "home-next-up", type: "NEXT_UP" });
    expect(res.error).toBeUndefined();
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ actorType: "API_KEY", actorId: "key_cos_admin" }),
    });
  });
});

describe("oauthGrantScopes", () => {
  const original = process.env.CLERK_SECRET_KEY;
  beforeEach(() => {
    process.env.CLERK_SECRET_KEY = "configured-for-this-test";
  });
  afterEach(() => {
    if (original === undefined) delete process.env.CLERK_SECRET_KEY;
    else process.env.CLERK_SECRET_KEY = original;
  });

  it("adds homepage:write for a site admin at exchange time", async () => {
    mocks.getAccessAccount.mockResolvedValue({ id: "user_site_admin", role: "admin", mcpAdmin: true });
    await expect(oauthGrantScopes("user_site_admin")).resolves.toEqual([...BASE_SCOPES, MCP_SCOPE_HOMEPAGE_WRITE]);
    expect(mocks.getAccessAccount).toHaveBeenCalledWith("user_site_admin");
  });

  it("grants the base set to anyone else, and fails closed when the lookup fails", async () => {
    mocks.getAccessAccount.mockResolvedValueOnce({ id: "user_mcp_only", role: null, mcpAdmin: true });
    await expect(oauthGrantScopes("user_mcp_only")).resolves.toEqual(BASE_SCOPES);
    mocks.getAccessAccount.mockResolvedValueOnce(null);
    await expect(oauthGrantScopes("user_deleted")).resolves.toEqual(BASE_SCOPES);
    mocks.getAccessAccount.mockRejectedValueOnce(new Error("clerk down"));
    await expect(oauthGrantScopes("user_site_admin")).resolves.toEqual(BASE_SCOPES);
  });

  it("withholds homepage:write from a site admin whose MCP access was turned off", async () => {
    mocks.getAccessAccount.mockResolvedValueOnce({ id: "user_site_admin", role: "admin", mcpAdmin: false });
    await expect(oauthGrantScopes("user_site_admin")).resolves.toEqual(BASE_SCOPES);
  });

  it("does not call Clerk when it is not configured", async () => {
    delete process.env.CLERK_SECRET_KEY;
    await expect(oauthGrantScopes("user_site_admin")).resolves.toEqual(BASE_SCOPES);
    expect(mocks.getAccessAccount).not.toHaveBeenCalled();
  });
});

describe("organizer addHomepageSection action", () => {
  it("authorizes before any write and refuses non-admins without writing", async () => {
    mocks.requireAuthorized.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));
    await expect(addHomepageSection({ key: "home-next-up", type: "NEXT_UP" })).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:admin", "/organizer/organization/homepage");
    expect(mocks.addHomepageSectionByKey).not.toHaveBeenCalled();
  });

  it("adds through the shared writer and revalidates the editor", async () => {
    await expect(addHomepageSection({ key: "home-next-up", type: "NEXT_UP" })).resolves.toEqual({
      ok: true,
      created: true,
      key: "home-next-up",
      type: "NEXT_UP",
    });
    expect(mocks.addHomepageSectionByKey).toHaveBeenCalledWith({ key: "home-next-up", type: "NEXT_UP" });
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/organizer/organization/homepage");
  });

  it("reports an existing same-type key without revalidating", async () => {
    mocks.addHomepageSectionByKey.mockResolvedValueOnce({
      created: false,
      organizationId: "org_1",
      row: { id: "s_old", key: "home-next-up", type: "NEXT_UP", orderIndex: 3, isVisible: true, updatedAt: "x" },
    });
    await expect(addHomepageSection({ key: "home-next-up", type: "NEXT_UP" })).resolves.toMatchObject({
      ok: true,
      created: false,
    });
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("shows deliberate refusals and hides unexpected errors", async () => {
    mocks.addHomepageSectionByKey.mockRejectedValueOnce(new HomepageWriteFailure('Section key "hero" already exists as a HERO section.'));
    await expect(addHomepageSection({ key: "hero", type: "NEXT_UP" })).resolves.toEqual({
      ok: false,
      message: 'Section key "hero" already exists as a HERO section.',
    });
    mocks.addHomepageSectionByKey.mockRejectedValueOnce(new Error("connect ECONNREFUSED db.internal:5432"));
    const result = await addHomepageSection({ key: "home-next-up", type: "NEXT_UP" });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("ECONNREFUSED");
  });

  it("passes non-object input through as missing fields for the writer to refuse", async () => {
    await addHomepageSection("home-next-up");
    expect(mocks.addHomepageSectionByKey).toHaveBeenCalledWith({ key: undefined, type: undefined });
  });
});
