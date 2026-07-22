/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "../../src/app/api/docs/route";
import { MCP_TOOLS } from "../../src/lib/mcp-server";

describe("GET /api/docs?manifest=mcp", () => {
  it("returns the capability manifest as JSON", async () => {
    const request = new NextRequest("http://localhost/api/docs?manifest=mcp");
    const response = await GET(request);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.endpoint).toBe("/api/mcp");
    expect(body.auth.requiredScope).toBe("mcp");
    expect(Array.isArray(body.tools)).toBe(true);
    expect(body.tools.length).toBe(MCP_TOOLS.length);

    const first = body.tools[0];
    expect(first).toMatchObject({
      name: expect.any(String),
      description: expect.any(String),
      behaviorSummary: expect.any(String),
      access: expect.stringMatching(/^(read|write)$/),
      requiredPermission: "mcp",
    });
    expect(first.inputSchema).toBeDefined();
  });

  it("indexes the MCP manifest from the guides listing", async () => {
    const request = new NextRequest("http://localhost/api/docs");
    const response = await GET(request);
    const body = await response.json();
    expect(body.mcpCapabilities?.apiHref).toBe("/api/docs?manifest=mcp");
  });
});
