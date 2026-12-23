/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it } from "vitest";
import { nextWithCsp, withCspHeader } from "@/lib/middleware/request-id";

function policies(path: string) {
  const request = new NextRequest(`https://conference.example${path}`);
  return [nextWithCsp(request), withCspHeader(NextResponse.redirect("https://client.example/callback"), request)]
    .map(response => response.headers.get("content-security-policy")!);
}
describe("MCP consent middleware CSP (#518)", () => {
  it("keeps the exact consent route unframeable and script-free while allowing the validated callback redirect", () => {
    for (const policy of policies("/api/oauth/authorize?client_id=example")) {
      expect(policy).toBe("default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'");
      expect(policy).not.toContain("form-action");
    }
  });
  it.each(["/api/oauth/authorize/extra", "/api/oauth/authorize-other", "/api/oauth/token", "/organizer"])("does not widen the policy on %s", path => {
    for (const policy of policies(path)) {
      expect(policy).toContain("form-action 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).toContain("default-src 'self'");
    }
  });
});
