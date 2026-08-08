/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * HTTP route smoke tests for MCP OAuth discovery endpoints (#1190).
 */

import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { GET as getProtectedResource } from "@/app/.well-known/oauth-protected-resource/route";
import { GET as getProtectedResourcePath } from "@/app/.well-known/oauth-protected-resource/api/mcp/route";
import { GET as getAuthServer } from "@/app/.well-known/oauth-authorization-server/route";

describe("MCP OAuth well-known routes", () => {
  it("GET /.well-known/oauth-protected-resource returns RFC 9728 shape", async () => {
    const req = new NextRequest(
      "https://demo.conferenceos.io/.well-known/oauth-protected-resource"
    );
    const res = await getProtectedResource(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.resource).toBe("https://demo.conferenceos.io/api/mcp");
    expect(body.authorization_servers).toEqual([
      "https://demo.conferenceos.io",
    ]);
    expect(body.scopes_supported).toContain("mcp");
  });

  it("GET /.well-known/oauth-protected-resource/api/mcp returns same resource", async () => {
    const req = new NextRequest(
      "https://demo.conferenceos.io/.well-known/oauth-protected-resource/api/mcp"
    );
    const res = await getProtectedResourcePath(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.resource).toBe("https://demo.conferenceos.io/api/mcp");
  });

  it("GET /.well-known/oauth-authorization-server returns RFC 8414 shape", async () => {
    const req = new NextRequest(
      "https://demo.conferenceos.io/.well-known/oauth-authorization-server"
    );
    const res = await getAuthServer(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.issuer).toBe("https://demo.conferenceos.io");
    expect(body.authorization_endpoint).toBe(
      "https://demo.conferenceos.io/api/oauth/authorize"
    );
    expect(body.token_endpoint).toBe(
      "https://demo.conferenceos.io/api/oauth/token"
    );
    expect(body.registration_endpoint).toBe(
      "https://demo.conferenceos.io/api/oauth/register"
    );
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(body.grant_types_supported).toEqual(["authorization_code"]);
  });
});
