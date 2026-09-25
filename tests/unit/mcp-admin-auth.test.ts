/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  authorizeToolCall,
  CLERK_MCP_ADMIN_ROLE,
  isContentOnlyPrincipal,
  isDeniedMcpTool,
  mcpAuditActor,
  MCP_SCOPE_EXPENSES_WRITE,
  MCP_SCOPE_LEGAL_WRITE,
  MCP_TOOL_DENYLIST,
  roleCanReach,
  type McpAuthContext,
} from "../../src/lib/mcp-acl";
import {
  asPublicMetadata,
  isMcpAdminEnabled,
  withMcpAdminFlag,
} from "../../src/lib/mcp-admin-metadata";
import {
  toolsForRole,
  handleMcpRequest,
} from "../../src/lib/mcp-server";

describe("mcpAdmin publicMetadata helpers", () => {
  it("is off by default and only true for boolean true", () => {
    expect(isMcpAdminEnabled(undefined)).toBe(false);
    expect(isMcpAdminEnabled(null)).toBe(false);
    expect(isMcpAdminEnabled({})).toBe(false);
    expect(isMcpAdminEnabled({ mcpAdmin: false })).toBe(false);
    expect(isMcpAdminEnabled({ mcpAdmin: "true" })).toBe(false);
    expect(isMcpAdminEnabled({ mcpAdmin: 1 })).toBe(false);
    expect(isMcpAdminEnabled({ mcpAdmin: true })).toBe(true);
  });

  it("withMcpAdminFlag preserves role and removes flag when disabled", () => {
    const on = withMcpAdminFlag({ role: "admin" }, true);
    expect(on.role).toBe("admin");
    expect(on.mcpAdmin).toBe(true);

    const off = withMcpAdminFlag({ role: "admin", mcpAdmin: true }, false);
    expect(off.role).toBe("admin");
    expect(off.mcpAdmin).toBeUndefined();
    expect("mcpAdmin" in off).toBe(false);
  });

  it("asPublicMetadata coerces non-objects", () => {
    expect(asPublicMetadata(null)).toEqual({});
    expect(asPublicMetadata("x")).toEqual({});
    expect(asPublicMetadata({ role: "admin" }).role).toBe("admin");
  });
});

describe("Clerk content-only MCP principal", () => {
  const clerkCtx: McpAuthContext = {
    keyId: "user_abc",
    eventId: null,
    // Mirrors resolveMcpAuth Clerk admin scopes (#1188 expenses:write,
    // #2084 legal:write). The live equality pins are in
    // mcp-auth-resolver.test.ts and mcp-oauth-discovery.test.ts.
    scopes: ["mcp", MCP_SCOPE_EXPENSES_WRITE, MCP_SCOPE_LEGAL_WRITE],
    role: CLERK_MCP_ADMIN_ROLE,
    principalType: "CLERK",
    clerkUserId: "user_abc",
  };

  it("maps mcpAdmin humans to event_admin, not cos_admin", () => {
    expect(CLERK_MCP_ADMIN_ROLE).toBe("event_admin");
    expect(roleCanReach(CLERK_MCP_ADMIN_ROLE, "event")).toBe(true);
    expect(roleCanReach(CLERK_MCP_ADMIN_ROLE, "system")).toBe(false);
    expect(isContentOnlyPrincipal(clerkCtx)).toBe(true);
    expect(isContentOnlyPrincipal({ ...clerkCtx, principalType: "API_KEY" })).toBe(
      false
    );
  });

  it("audits Clerk principals as HUMAN", () => {
    expect(mcpAuditActor(clerkCtx)).toEqual({
      actorType: "HUMAN",
      actorId: "user_abc",
    });
    expect(
      mcpAuditActor({
        keyId: "key_1",
        eventId: null,
        scopes: ["mcp"],
        role: "cos_admin",
        principalType: "API_KEY",
      })
    ).toEqual({ actorType: "API_KEY", actorId: "key_1" });
  });

  it("tools/list for Clerk mcpAdmin excludes system tools", () => {
    const names = toolsForRole(CLERK_MCP_ADMIN_ROLE).map((t) => t.name);
    expect(names).toContain("update_session");
    expect(names).toContain("update_speaker");
    expect(names).not.toContain("create_api_key");
    expect(names).not.toContain("create_event");
    expect(names).not.toContain("list_all_events");
    expect(names).not.toContain("install_status");
    expect(names).not.toContain("promote_install");
  });

  it("requires eventId for content writes when system-wide (Clerk)", () => {
    const needEvent = authorizeToolCall("event", clerkCtx, null);
    expect(needEvent.ok).toBe(false);
    const ok = authorizeToolCall("event", clerkCtx, "evt_1");
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.eventId).toBe("evt_1");
  });

  it("handleMcpRequest blocks system tools for content-only principal", async () => {
    const res = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "create_api_key",
          arguments: { name: "x", mcpRole: "event_admin", eventId: "e1" },
        },
      },
      clerkCtx
    );
    expect(res.error).toBeDefined();
    expect(res.error?.code).toBe(-32003);
    expect(res.error?.message).toMatch(/content administration/i);
  });
});

describe("MCP denylist expansion", () => {
  it("blocks shell, secrets, schema, billing, and role tools", () => {
    for (const name of [
      "run_shell",
      "write_file",
      "deploy",
      "migrate_schema",
      "manage_secrets",
      "set_env",
      "manage_api_keys",
      "change_user_roles",
      "manage_billing",
    ]) {
      expect(isDeniedMcpTool(name)).toBe(true);
    }
    expect(MCP_TOOL_DENYLIST.length).toBeGreaterThanOrEqual(10);
    expect(isDeniedMcpTool("update_session")).toBe(false);
  });
});
