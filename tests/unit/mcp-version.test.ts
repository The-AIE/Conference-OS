/**
 * Copyright (c) 2027 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET as getDocs } from "@/app/api/docs/route";
import { GET as getMcp } from "@/app/api/mcp/route";
import { handleMcpRequest, MCP_SERVER_VERSION } from "@/lib/mcp-server";

describe("MCP server version (#234)", () => {
  it("agrees with the static discovery file and capability manifest", async () => {
    expect(MCP_SERVER_VERSION).toBe("2.1.0");
    const discovery = JSON.parse(readFileSync("public/.well-known/mcp.json", "utf8"));
    expect(discovery.version).toBe(MCP_SERVER_VERSION);

    const docs = await getDocs(new NextRequest("http://localhost/api/docs?manifest=mcp"));
    expect(docs.status).toBe(200);
    expect((await docs.json()).version).toBe(MCP_SERVER_VERSION);
  });

  it("reports the same server version without changing the handshake or protocol", async () => {
    const reply = await handleMcpRequest(
      { jsonrpc: "2.0", id: 42, method: "initialize" },
      { keyId: "fixture", eventId: "expo", role: "event_admin", scopes: ["mcp"] },
    );
    expect(reply).toStrictEqual({
      jsonrpc: "2.0",
      id: 42,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "Conference OS MCP Server", version: MCP_SERVER_VERSION },
      },
    });
  });

  it("preserves all endpoint metadata alongside the shared version", async () => {
    const response = await getMcp(new NextRequest("http://localhost/api/mcp"));
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({
      name: "Conference OS MCP Server",
      version: MCP_SERVER_VERSION,
      description:
        "MCP endpoint for AI agent connectivity. JSON-RPC POST with dual auth: " +
        "API key Bearer (cos_…, scopes include mcp) or Clerk session/OAuth JWT " +
        "with publicMetadata.mcpAdmin=true (content-only event_admin tools). " +
        "Sensitive non-content tools are denylisted. " +
        "OAuth discovery (#1190): /.well-known/oauth-protected-resource and " +
        "/.well-known/oauth-authorization-server for one-click MCP connectors.",
      manifest: "/.well-known/mcp.json",
      auth: {
        apiKey: "Authorization: Bearer cos_<token> (ApiKey.mcpRole)",
        clerk:
          "Authorization: Bearer <clerk-jwt> or signed-in session; requires publicMetadata.mcpAdmin",
        oauthDiscovery: {
          protectedResource: "/.well-known/oauth-protected-resource",
          authorizationServer: "/.well-known/oauth-authorization-server",
        },
      },
    });
  });

  it.each(["src/lib/mcp-server.ts", "src/app/api/mcp/route.ts"])(
    "avoids independent server version literals in %s",
    (path) => {
      expect(readFileSync(path, "utf8")).not.toMatch(/\bversion\s*:\s*["'`]2\./);
    },
  );
});
