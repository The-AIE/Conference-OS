/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import {
  describeMcpAcl,
  isDeniedMcpTool,
  isReadAccess,
  isWriteAccess,
  MCP_READ_ONLY_ACL,
  MCP_TOOL_DENYLIST,
} from "../../src/lib/mcp-acl";
import {
  getMcpCapabilityManifest,
  groupMcpCapabilitiesByAccess,
  listMcpCapabilities,
  MCP_TOOLS,
  toProtocolTools,
  type McpToolDefinition,
} from "../../src/lib/mcp-server";

describe("mcp-acl", () => {
  it("describes read-only ACL with mcp scope", () => {
    expect(MCP_READ_ONLY_ACL.access).toBe("read");
    expect(MCP_READ_ONLY_ACL.requiredPermission).toBe("mcp");
    expect(describeMcpAcl(MCP_READ_ONLY_ACL)).toContain("mcp");
    expect(describeMcpAcl(MCP_READ_ONLY_ACL)).toContain("read-only");
    expect(isReadAccess("read")).toBe(true);
    expect(isWriteAccess("write")).toBe(true);
    expect(isWriteAccess("read")).toBe(false);
  });

  it("denies reserved non-content tool names", () => {
    expect(MCP_TOOL_DENYLIST.length).toBeGreaterThan(0);
    expect(isDeniedMcpTool("run_shell")).toBe(true);
    expect(isDeniedMcpTool("get_event_info")).toBe(false);
  });
});

describe("listMcpCapabilities", () => {
  it("returns tools from the live MCP_TOOLS registry with required fields", () => {
    const caps = listMcpCapabilities();
    expect(caps.length).toBe(MCP_TOOLS.length);
    expect(caps.length).toBeGreaterThanOrEqual(7);

    for (const cap of caps) {
      expect(typeof cap.name).toBe("string");
      expect(cap.name.length).toBeGreaterThan(0);
      expect(typeof cap.description).toBe("string");
      expect(cap.description.length).toBeGreaterThan(0);
      expect(cap.inputSchema).toBeDefined();
      expect(cap.inputSchema.type).toBe("object");
      expect(typeof cap.behaviorSummary).toBe("string");
      expect(cap.behaviorSummary.length).toBeGreaterThan(0);
      expect(["read", "write"]).toContain(cap.access);
      expect(cap.requiredPermission).toBe("mcp");
      expect(typeof cap.aclSummary).toBe("string");
      expect(cap.aclSummary.length).toBeGreaterThan(0);
    }
  });

  it("includes every registry tool by name (single source of truth)", () => {
    const names = listMcpCapabilities().map((c) => c.name).sort();
    const registryNames = MCP_TOOLS.map((t) => t.name).sort();
    expect(names).toEqual(registryNames);
  });

  it("groups read vs write without dropping tools", () => {
    const caps = listMcpCapabilities();
    const { read, write } = groupMcpCapabilitiesByAccess(caps);
    expect(read.length + write.length).toBe(caps.length);
    expect(write.length).toBe(0);
    expect(read.every((c) => c.access === "read")).toBe(true);
  });

  it("filters denylisted tools if they were ever registered", () => {
    const rogue: McpToolDefinition = {
      name: "run_shell",
      description: "must never ship",
      inputSchema: { type: "object", properties: {} },
      behaviorSummary: "denied",
      acl: MCP_READ_ONLY_ACL,
    };
    const caps = listMcpCapabilities([...MCP_TOOLS, rogue]);
    expect(caps.some((c) => c.name === "run_shell")).toBe(false);
    expect(toProtocolTools([...MCP_TOOLS, rogue]).some((t) => t.name === "run_shell")).toBe(
      false
    );
  });

  it("exposes a machine-readable manifest for agents", () => {
    const manifest = getMcpCapabilityManifest();
    expect(manifest.name).toContain("MCP");
    expect(manifest.endpoint).toBe("/api/mcp");
    expect(manifest.auth.requiredScope).toBe("mcp");
    expect(manifest.tools.length).toBe(MCP_TOOLS.length);
    expect(manifest.accessModes.read).toBe(MCP_TOOLS.length);
    expect(manifest.accessModes.write).toBe(0);
    expect(manifest.generatedFrom).toContain("MCP_TOOLS");
  });

  it("protocol tools strip docs/ACL extras", () => {
    const protocol = toProtocolTools();
    expect(protocol.length).toBe(MCP_TOOLS.length);
    for (const tool of protocol) {
      expect(Object.keys(tool).sort()).toEqual(
        ["description", "inputSchema", "name"].sort()
      );
    }
  });
});
