/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn(), audit: vi.fn(), event: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {
  apiKey: { create: mocks.create }, auditLog: { create: mocks.audit }, event: { findUnique: mocks.event },
} }));
import { authorizeToolCall, DEFAULT_SCOPES_FOR_ROLE, type McpAuthContext } from "@/lib/mcp-acl";
import { mintApiKey } from "@/lib/api-keys";
const context: McpAuthContext = { keyId: "key_one", eventId: "event_one", role: "cos_admin", scopes: ["mcp"] };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.event.mockResolvedValue({ id: "event_one" });
  mocks.create.mockImplementation(async ({ data }) => ({ id: "new_key", ...data }));
});
describe("MCP key scope confinement (#518)", () => {
  it.each([null, "event_one", "event_other"])("rejects system-tier access from an event-scoped key targeting %s", target => {
    expect(authorizeToolCall("system", context, target)).toMatchObject({ ok: false, code: -32003 });
  });
  it("retains system-tier access for system-wide cos_admin keys", () => {
    expect(authorizeToolCall("system", { ...context, eventId: null }, null)).toEqual({ ok: true, eventId: null });
  });
  it("refuses to mint cos_admin with an eventId", async () => {
    expect(await mintApiKey({ name: "Scoped admin", mcpRole: "cos_admin", eventId: "event_one", createdBy: "user_one" }))
      .toEqual({ ok: false, error: "cos_admin keys must be system-wide (no eventId)" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it.each(["made-up:write", "*", "MCP", "", " mcp"])("refuses unknown API scope %j before minting", async scope => {
    expect(await mintApiKey({ name: "Admin", mcpRole: "cos_admin", scopes: ["mcp", scope], createdBy: "user_one" }))
      .toEqual({ ok: false, error: "scopes must contain only supported API scopes" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
  it.each(["speaker_admin", "event_admin", "cos_admin"] as const)("preserves default grants for %s", async role => {
    const result = await mintApiKey({ name: "Valid key", mcpRole: role, eventId: role === "cos_admin" ? null : "event_one", createdBy: "user_one" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.key.scopes).toEqual(DEFAULT_SCOPES_FOR_ROLE[role]);
  });
  it("accepts the explicit sensitive MCP scopes already supported by tool authorization", async () => {
    const scopes = ["mcp", "expenses:write", "legal:write", "homepage:write"];
    const result = await mintApiKey({ name: "Explicit grant", mcpRole: "cos_admin", scopes, createdBy: "user_one" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.key.scopes).toEqual(scopes);
  });
});
