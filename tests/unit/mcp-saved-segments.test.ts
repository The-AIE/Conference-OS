/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockSavedSegmentFindMany,
  mockSavedSegmentFindUnique,
  mockRegistrationCount,
  mockRegistrationFindMany,
  mockEventFindUnique,
  mockAuditLogCreate,
} = vi.hoisted(() => ({
  mockSavedSegmentFindMany: vi.fn(),
  mockSavedSegmentFindUnique: vi.fn(),
  mockRegistrationCount: vi.fn(),
  mockRegistrationFindMany: vi.fn(),
  mockEventFindUnique: vi.fn(),
  mockAuditLogCreate: vi.fn(),
}));

vi.mock("../../src/lib/db", () => ({
  prisma: {
    savedSegment: {
      findMany: mockSavedSegmentFindMany,
      findUnique: mockSavedSegmentFindUnique,
    },
    registration: {
      count: mockRegistrationCount,
      findMany: mockRegistrationFindMany,
    },
    event: {
      findUnique: mockEventFindUnique,
    },
    auditLog: {
      create: mockAuditLogCreate,
    },
  },
}));

import {
  handleMcpRequest,
  listMcpCapabilities,
  MCP_TOOLS,
  toProtocolTools,
  toolsForRole,
} from "../../src/lib/mcp-server";
import type { McpAuthContext } from "../../src/lib/mcp-acl";

function scopedKey(eventId = "evt_a"): McpAuthContext {
  return {
    keyId: "key_1",
    eventId,
    scopes: ["mcp"],
    role: null,
  };
}

function systemKey(): McpAuthContext {
  return {
    keyId: "key_sys",
    eventId: null,
    scopes: ["mcp"],
    role: "cos_admin",
  };
}

function parseResult(response: {
  result?: unknown;
  error?: { code: number; message: string };
}) {
  expect(response.error).toBeUndefined();
  const content = (
    response.result as { content: Array<{ type: string; text: string }> }
  ).content;
  return JSON.parse(content[0]!.text) as Record<string, unknown>;
}

describe("MCP SavedSegment tools registry", () => {
  it("registers list_saved_segments and evaluate_saved_segment as read-only", () => {
    const names = MCP_TOOLS.map((t) => t.name);
    expect(names).toContain("list_saved_segments");
    expect(names).toContain("evaluate_saved_segment");

    const list = MCP_TOOLS.find((t) => t.name === "list_saved_segments")!;
    const evaluate = MCP_TOOLS.find((t) => t.name === "evaluate_saved_segment")!;

    expect(list.acl.access).toBe("read");
    expect(list.acl.requiredPermission).toBe("mcp");
    expect(list.acl.minRole).toBe("read_only");
    expect(evaluate.acl.access).toBe("read");
    expect(evaluate.acl.requiredPermission).toBe("mcp");
    expect(evaluate.acl.minRole).toBe("read_only");

    const protocolNames = toProtocolTools().map((t) => t.name);
    expect(protocolNames).toContain("list_saved_segments");
    expect(protocolNames).toContain("evaluate_saved_segment");

    const caps = listMcpCapabilities();
    expect(
      caps.some((c) => c.name === "list_saved_segments" && c.access === "read")
    ).toBe(true);
    expect(
      caps.some((c) => c.name === "evaluate_saved_segment" && c.access === "read")
    ).toBe(true);
  });

  it("exposes both tools to read-only keys (no write mutation tools for segments)", () => {
    const readOnly = toolsForRole(null).map((t) => t.name);
    expect(readOnly).toContain("list_saved_segments");
    expect(readOnly).toContain("evaluate_saved_segment");
    expect(readOnly.some((n) => n.startsWith("create_saved_segment"))).toBe(false);
    expect(readOnly.some((n) => n.startsWith("delete_saved_segment"))).toBe(false);
  });
});

describe("MCP SavedSegment access control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuditLogCreate.mockResolvedValue({});
    mockEventFindUnique.mockResolvedValue({ id: "evt_a" });
  });

  it("denies list_saved_segments when eventId is outside the API key scope", async () => {
    const response = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "list_saved_segments",
          arguments: { eventId: "evt_b" },
        },
      },
      scopedKey("evt_a")
    );

    expect(response.error?.code).toBe(-32602);
    expect(response.error?.message).toMatch(/does not match/i);
    expect(mockSavedSegmentFindMany).not.toHaveBeenCalled();
  });

  it("denies evaluate_saved_segment for a segment owned by another event", async () => {
    mockSavedSegmentFindUnique.mockResolvedValue({
      id: "seg_other",
      name: "Other",
      eventId: "evt_b",
      definition: {
        op: "and",
        conditions: [{ field: "status", op: "eq", value: "CONFIRMED" }],
      },
    });

    const response = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "evaluate_saved_segment",
          arguments: { segmentId: "seg_other" },
        },
      },
      scopedKey("evt_a")
    );

    expect(response.error).toBeDefined();
    expect(response.error!.message).toMatch(/outside this API key's event scope|does not belong/i);
    expect(mockRegistrationCount).not.toHaveBeenCalled();
  });

  it("lists segments when the key is scoped to the same event", async () => {
    mockSavedSegmentFindMany.mockResolvedValue([
      {
        id: "seg_1",
        name: "Checked in",
        updatedAt: new Date("2026-07-01T00:00:00.000Z"),
      },
    ]);

    const response = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "list_saved_segments",
          arguments: {},
        },
      },
      scopedKey("evt_a")
    );

    const payload = parseResult(response);
    expect(payload.eventId).toBe("evt_a");
    expect(payload.segments).toEqual([
      {
        id: "seg_1",
        name: "Checked in",
        updatedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    expect(mockSavedSegmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { eventId: "evt_a" } })
    );
    expect(mockAuditLogCreate).toHaveBeenCalled();
  });

  it("evaluates a segment with count + bounded sample via compileSegmentFilter", async () => {
    mockSavedSegmentFindUnique.mockResolvedValue({
      id: "seg_1",
      name: "Confirmed",
      eventId: "evt_a",
      definition: {
        op: "and",
        conditions: [{ field: "status", op: "eq", value: "CONFIRMED" }],
      },
    });
    mockRegistrationCount.mockResolvedValue(3);
    mockRegistrationFindMany.mockResolvedValue([
      { id: "r1", email: "a@example.com" },
      { id: "r2", email: "b@example.com" },
    ]);

    const response = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "evaluate_saved_segment",
          arguments: { segmentId: "seg_1", sampleSize: 2 },
        },
      },
      scopedKey("evt_a")
    );

    const payload = parseResult(response);
    expect(payload.count).toBe(3);
    expect(payload.sample).toEqual([
      { id: "r1", email: "a@example.com" },
      { id: "r2", email: "b@example.com" },
    ]);
    expect(payload.sampleMax).toBe(50);
    expect(payload.segmentId).toBe("seg_1");
    expect(payload.segmentName).toBe("Confirmed");
    expect(mockRegistrationCount).toHaveBeenCalledWith({
      where: {
        AND: [{ eventId: "evt_a" }, { status: "CONFIRMED" }],
      },
    });
    expect(mockRegistrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2 })
    );
  });

  it("clamps sampleSize so agents cannot dump large PII sets", async () => {
    mockSavedSegmentFindUnique.mockResolvedValue({
      id: "seg_1",
      name: "All",
      eventId: "evt_a",
      definition: {
        op: "and",
        conditions: [{ field: "status", op: "eq", value: "CONFIRMED" }],
      },
    });
    mockRegistrationCount.mockResolvedValue(10_000);
    mockRegistrationFindMany.mockResolvedValue([]);

    await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "evaluate_saved_segment",
          arguments: { segmentId: "seg_1", sampleSize: 10_000 },
        },
      },
      scopedKey("evt_a")
    );

    expect(mockRegistrationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 50 })
    );
  });

  it("evaluates an inline definition dry-run for a system-wide key", async () => {
    mockRegistrationCount.mockResolvedValue(1);
    mockRegistrationFindMany.mockResolvedValue([
      { id: "r9", email: "dry@example.com" },
    ]);

    const response = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: {
          name: "evaluate_saved_segment",
          arguments: {
            eventId: "evt_z",
            definition: {
              op: "and",
              conditions: [{ field: "isScholarship", op: "eq", value: true }],
            },
            sampleSize: 1,
          },
        },
      },
      systemKey()
    );

    const payload = parseResult(response);
    expect(payload.eventId).toBe("evt_z");
    expect(payload.segmentId).toBeNull();
    expect(payload.count).toBe(1);
    expect(mockRegistrationCount).toHaveBeenCalledWith({
      where: {
        AND: [{ eventId: "evt_z" }, { isScholarship: true }],
      },
    });
  });
});
