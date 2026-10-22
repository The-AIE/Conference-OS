/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  buildMcpWwwAuthenticate,
  MCP_OAUTH_PATHS,
} from "@/lib/mcp-oauth-metadata";

describe("buildMcpWwwAuthenticate", () => {
  it("advertises the protected-resource metadata via resource_metadata (RFC 9728)", () => {
    const header = buildMcpWwwAuthenticate("https://events.example.org");
    expect(header).toBe(
      `Bearer resource_metadata="https://events.example.org${MCP_OAUTH_PATHS.protectedResource}", scope="mcp"`,
    );
  });
});
