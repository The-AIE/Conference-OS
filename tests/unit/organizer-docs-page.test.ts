/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuthorized: vi.fn(),
}));

// Page gates via requireAuthorized("organizer:docs") from the authz spine (#419).
vi.mock("@/lib/authz", () => ({
  requireAuthorized: mocks.requireAuthorized,
}));

import OrganizerDocsPage from "../../src/app/(admin)/organizer/docs/page";
import { listMcpCapabilities } from "../../src/lib/mcp-server";

describe("organizer docs page (MCP capability reference)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuthorized.mockResolvedValue("admin-1");
  });

  it("requires organizer:docs before rendering", async () => {
    await OrganizerDocsPage();
    expect(mocks.requireAuthorized).toHaveBeenCalledTimes(1);
    expect(mocks.requireAuthorized).toHaveBeenCalledWith("organizer:docs");
  });

  it("renders MCP tools from the registry (not a redirect)", async () => {
    const element = await OrganizerDocsPage();
    const html = renderToStaticMarkup(element);
    // React escapes apostrophes etc. in text nodes — compare decoded markup.
    const decoded = html
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");

    expect(decoded).toContain("MCP capability reference");
    expect(decoded).not.toMatch(/redirect\(/);

    const caps = listMcpCapabilities();
    expect(caps.length).toBeGreaterThan(0);

    for (const cap of caps) {
      expect(decoded).toContain(cap.name);
      expect(decoded).toContain(cap.description);
      expect(decoded).toContain(cap.behaviorSummary);
      expect(decoded).toContain(cap.requiredPermission);
    }

    expect(decoded).toContain("Read tools");
    expect(decoded).toContain("Write tools");
    expect(decoded).toContain("/api/docs?manifest=mcp");
  });
});
