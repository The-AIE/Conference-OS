/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpAuthContext } from "../../src/lib/mcp-acl";

const mocks = vi.hoisted(() => ({
  getInstallUpdateStatus: vi.fn(),
  promoteInstall: vi.fn(),
}));

vi.mock("@/lib/install-updates", () => ({
  getInstallUpdateStatus: mocks.getInstallUpdateStatus,
  promoteInstall: mocks.promoteInstall,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    auditLog: { create: vi.fn().mockResolvedValue({ id: "aud_1" }) },
  },
}));

import { handleMcpRequest } from "../../src/lib/mcp-server";
import { MCP_INSTALL_TOOLS } from "../../src/lib/mcp-install-updates";
import { toolsForRole } from "../../src/lib/mcp-server";
import { CLERK_MCP_ADMIN_ROLE } from "../../src/lib/mcp-acl";

const statusTool = MCP_INSTALL_TOOLS.find((t) => t.name === "install_status");
const promoteTool = MCP_INSTALL_TOOLS.find((t) => t.name === "promote_install");

const cosAdmin: McpAuthContext = {
  keyId: "key_cos",
  eventId: null,
  scopes: ["mcp"],
  role: "cos_admin",
  principalType: "API_KEY",
};

const eventAdmin: McpAuthContext = {
  keyId: "key_evt",
  eventId: "evt_1",
  scopes: ["mcp"],
  role: "event_admin",
  principalType: "API_KEY",
};

const clerkCtx: McpAuthContext = {
  keyId: "user_abc",
  eventId: null,
  scopes: ["mcp"],
  role: CLERK_MCP_ADMIN_ROLE,
  principalType: "CLERK",
  clerkUserId: "user_abc",
};

describe("MCP install_status / promote_install (#1096)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getInstallUpdateStatus.mockResolvedValue({
      state: "update_available",
      running: { shortSha: "aaaaaaa" },
      available: { shortSha: "bbbbbbb" },
    });
    mocks.promoteInstall.mockResolvedValue({
      ok: true,
      state: "building",
      pinBranch: "ata/release",
      targetSha: "bbb",
      previousSha: "aaa",
      promotionSha: "ccc",
      message: "started",
    });
  });

  it("registers install_status as read-only system and promote_install as write system", () => {
    expect(statusTool).toBeDefined();
    expect(statusTool?.write).toBe(false);
    expect(statusTool?.tier).toBe("system");
    expect(promoteTool).toBeDefined();
    expect(promoteTool?.write).toBe(true);
    expect(promoteTool?.tier).toBe("system");
  });

  it("toolsForRole: only cos_admin sees the tools; event_admin and Clerk do not", () => {
    const cos = toolsForRole("cos_admin").map((t) => t.name);
    expect(cos).toContain("install_status");
    expect(cos).toContain("promote_install");

    const event = toolsForRole("event_admin").map((t) => t.name);
    expect(event).not.toContain("install_status");
    expect(event).not.toContain("promote_install");

    const clerk = toolsForRole(CLERK_MCP_ADMIN_ROLE).map((t) => t.name);
    expect(clerk).not.toContain("install_status");
    expect(clerk).not.toContain("promote_install");

    const readOnly = toolsForRole(null).map((t) => t.name);
    expect(readOnly).not.toContain("install_status");
    expect(readOnly).not.toContain("promote_install");
  });

  it("install_status is read-only: calling it never promotes", async () => {
    await statusTool!.handler({}, cosAdmin, null);
    expect(mocks.getInstallUpdateStatus).toHaveBeenCalled();
    expect(mocks.promoteInstall).not.toHaveBeenCalled();
  });

  it("promote_install without confirm is a dry-run (safe-ish mistaken call)", async () => {
    await promoteTool!.handler({}, cosAdmin, null);
    expect(mocks.promoteInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        confirm: false,
        actor: { actorType: "API_KEY", actorId: "key_cos" },
      }),
    );
  });

  it("promote_install with confirm=true uses the same gates as the UI (not a shortcut)", async () => {
    await promoteTool!.handler({ confirm: true, target: "bbbbbbb" }, cosAdmin, null);
    expect(mocks.promoteInstall).toHaveBeenCalledWith(
      expect.objectContaining({
        confirm: true,
        target: "bbbbbbb",
        actor: { actorType: "API_KEY", actorId: "key_cos" },
      }),
    );
  });

  it("promote_install does not forward freezeOverride or authorizer (no self-authorization)", async () => {
    await promoteTool!.handler(
      {
        confirm: true,
        freezeOverride: true,
        authorizer: "Mark",
      },
      cosAdmin,
      null,
    );
    expect(mocks.promoteInstall).toHaveBeenCalledTimes(1);
    const payload = mocks.promoteInstall.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.freezeOverride).toBeUndefined();
    expect(payload.authorizer).toBeUndefined();
    expect(promoteTool?.inputSchema.properties.freezeOverride).toBeUndefined();
    expect(promoteTool?.inputSchema.properties.authorizer).toBeUndefined();
  });

  it("handleMcpRequest rejects event_admin (organizer-without-admin-role) for both tools", async () => {
    const statusRes = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "install_status", arguments: {} },
      },
      eventAdmin,
    );
    expect(statusRes.error).toBeDefined();
    expect(statusRes.error?.code).toBe(-32003);
    expect(statusRes.error?.message).toMatch(/Conference OS Administrator/i);
    expect(mocks.getInstallUpdateStatus).not.toHaveBeenCalled();

    const promoteRes = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "promote_install", arguments: { confirm: true } },
      },
      eventAdmin,
    );
    expect(promoteRes.error?.code).toBe(-32003);
    expect(mocks.promoteInstall).not.toHaveBeenCalled();
  });

  it("handleMcpRequest blocks Clerk content-only principals from both tools", async () => {
    const res = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "promote_install", arguments: { confirm: true } },
      },
      clerkCtx,
    );
    expect(res.error?.code).toBe(-32003);
    expect(res.error?.message).toMatch(/content administration/i);
    expect(mocks.promoteInstall).not.toHaveBeenCalled();
  });

  it("cos_admin can call install_status", async () => {
    const res = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "install_status", arguments: {} },
      },
      cosAdmin,
    );
    expect(res.error).toBeUndefined();
    expect(mocks.getInstallUpdateStatus).toHaveBeenCalled();
  });
});
