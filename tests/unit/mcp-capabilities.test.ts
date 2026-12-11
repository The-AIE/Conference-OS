/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from "vitest";
import {
  authorizeToolCall,
  describeMcpAcl,
  isDeniedMcpTool,
  isMcpRole,
  isReadAccess,
  isWriteAccess,
  MCP_READ_ONLY_ACL,
  MCP_ROLES,
  MCP_ROLE_LABELS,
  MCP_TOOL_DENYLIST,
  DEFAULT_SCOPES_FOR_ROLE,
  roleCanReach,
  type McpAuthContext,
} from "../../src/lib/mcp-acl";
import {
  getMcpCapabilityManifest,
  groupMcpCapabilitiesByAccess,
  listMcpCapabilities,
  MCP_TOOLS,
  toProtocolTools,
  toolsForRole,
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

  it("exports mintable roles, labels, scopes, and isMcpRole", () => {
    expect(MCP_ROLES).toEqual(["speaker_admin", "event_admin", "cos_admin"]);
    expect(MCP_ROLE_LABELS.cos_admin).toContain("Administrator");
    expect(isMcpRole("event_admin")).toBe(true);
    expect(isMcpRole("read_only")).toBe(false);
    expect(isMcpRole(null)).toBe(false);
    expect(DEFAULT_SCOPES_FOR_ROLE.speaker_admin).toContain("mcp");
    expect(DEFAULT_SCOPES_FOR_ROLE.event_admin).toContain("sessions:write");
  });

  it("roleCanReach is cumulative and fail-closed for null role", () => {
    expect(roleCanReach(null, "read")).toBe(true);
    expect(roleCanReach(null, "speaker")).toBe(false);
    expect(roleCanReach("speaker_admin", "speaker")).toBe(true);
    expect(roleCanReach("speaker_admin", "event")).toBe(false);
    expect(roleCanReach("event_admin", "speaker")).toBe(true);
    expect(roleCanReach("cos_admin", "system")).toBe(true);
  });

  it("authorizeToolCall enforces role + event scope", () => {
    const scoped: McpAuthContext = {
      keyId: "k1",
      eventId: "evt_a",
      scopes: ["mcp"],
      role: "event_admin",
    };
    expect(authorizeToolCall("event", scoped, null).ok).toBe(true);
    const mismatch = authorizeToolCall("event", scoped, "evt_b");
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.code).toBe(-32602);

    const readOnly: McpAuthContext = { ...scoped, role: null };
    const denied = authorizeToolCall("speaker", readOnly, "evt_a");
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.code).toBe(-32003);

    const system: McpAuthContext = {
      keyId: "k2",
      eventId: null,
      scopes: ["mcp"],
      role: "cos_admin",
    };
    expect(authorizeToolCall("system", system, null).ok).toBe(true);
    const needsEvent = authorizeToolCall("event", system, null);
    expect(needsEvent.ok).toBe(false);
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
    expect(write.length).toBeGreaterThan(0);
    expect(read.every((c) => c.access === "read")).toBe(true);
    expect(write.every((c) => c.access === "write")).toBe(true);
    expect(write.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        "update_speaker",
        "set_cfp_status",
        "create_speaker",
        "unlink_speaker_from_session",
        "update_event",
        "create_session",
        "update_session",
        "update_track",
        "create_track",
        "upsert_faq",
        "update_event_page_config",
        "upload_event_image",
        "update_event_travel_content",
        "create_event",
        "create_api_key",
        "update_organization_homepage",
        "add_homepage_section",
        "set_homepage_order",
        "update_homepage_section_config",
        "update_site_footer",
      ])
    );
  });

  it("speaker-tier CFP tools declare eventId so system-wide keys can discover it (#2116)", () => {
    // authorizeToolCall rejects a system-wide key on speaker/event-tier tools
    // without an explicit eventId, so the schema must advertise the parameter.
    for (const name of ["list_cfp_submissions", "set_cfp_status", "create_speaker", "unlink_speaker_from_session"]) {
      const tool = MCP_TOOLS.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      const props = tool!.inputSchema.properties as Record<string, { description?: string }>;
      expect(props.eventId, `${name}.eventId`).toBeDefined();
      expect(props.eventId.description).toMatch(/system-wide key/i);
    }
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
    expect(manifest.accessModes.read).toBeGreaterThan(0);
    expect(manifest.accessModes.write).toBeGreaterThan(0);
    expect(manifest.accessModes.read + manifest.accessModes.write).toBe(MCP_TOOLS.length);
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

  it("toolsForRole filters by cumulative MCP role", () => {
    const readOnly = toolsForRole(null).map((t) => t.name);
    expect(readOnly).toContain("get_event_info");
    expect(readOnly).toContain("list_tracks");
    expect(readOnly).not.toContain("update_track");
    expect(readOnly).not.toContain("create_track");
    expect(readOnly).not.toContain("update_speaker");
    expect(readOnly).not.toContain("create_event");
    expect(readOnly).not.toContain("get_site_footer");
    expect(readOnly).not.toContain("update_site_footer");

    const speaker = toolsForRole("speaker_admin").map((t) => t.name);
    expect(speaker).toContain("update_speaker");
    expect(speaker).toContain("set_cfp_status");
    expect(speaker).not.toContain("create_session");
    expect(speaker).not.toContain("update_track");
    expect(speaker).not.toContain("create_track");
    expect(speaker).not.toContain("update_event_page_config");
    expect(speaker).not.toContain("upload_event_image");
    expect(speaker).not.toContain("update_event_travel_content");
    expect(speaker).not.toContain("update_event");

    const event = toolsForRole("event_admin").map((t) => t.name);
    expect(event).toContain("list_projects");
    expect(event).toContain("get_project");
    expect(event).toContain("list_project_templates");
    expect(event).toContain("get_event_plan");
    // update_event (now with startDate/endDate) stays event tier.
    expect(event).toContain("update_event");
    expect(
      MCP_TOOLS.find((t) => t.name === "update_event")!.inputSchema.properties
    ).toEqual(
      expect.objectContaining({
        startDate: expect.objectContaining({ type: "string" }),
        endDate: expect.objectContaining({ type: "string" }),
        scheduleOnDateChange: expect.objectContaining({ type: "string" }),
      })
    );
    expect(event).toContain("create_session");
    expect(event).toContain("update_track");
    expect(event).toContain("create_track");
    expect(event).toContain("update_event_page_config");
    expect(event).toContain("upload_event_image");
    expect(event).toContain("update_event_travel_content");
    expect(event).not.toContain("create_api_key");
    // #1970: the Organization is a per-deployment singleton; an event-scoped
    // key (and a Clerk mcpAdmin human, capped at event_admin) must not write it.
    expect(event).not.toContain("update_organization_homepage");
    expect(event).not.toContain("add_homepage_section");
    expect(event).not.toContain("set_homepage_order");
    expect(event).not.toContain("update_homepage_section_config");
    // #2283: the site footer is SITE scope. event_admin never sees it.
    expect(event).not.toContain("get_site_footer");
    expect(event).not.toContain("update_site_footer");

    const cos = toolsForRole("cos_admin").map((t) => t.name);
    expect(cos).toContain("create_api_key");
    expect(cos).toContain("update_organization_homepage");
    expect(cos).toContain("add_homepage_section");
    expect(cos).toContain("set_homepage_order");
    expect(cos).toContain("update_homepage_section_config");
    expect(cos).toContain("get_site_footer");
    expect(cos).toContain("update_site_footer");
    expect(cos.length).toBe(MCP_TOOLS.length);
  });

  it("EventPageConfig tools advertise null for every clearable field (#1956 r3)", () => {
    // A schema-validating client must be able to send the documented
    // null-to-clear inputs; `type: "string"` alone rejects them.
    const byName = new Map(MCP_TOOLS.map((t) => [t.name, t]));
    const page = byName.get("update_event_page_config");
    expect(page).toBeDefined();
    for (const key of [
      "heroHeadline",
      "heroSubhead",
      "heroCtaLabel",
      "heroCtaHref",
      "aboutBody",
      "logoUrl",
      "heroImageUrl",
      "heroVideoUrl",
      "heroPosterUrl",
      "accentColor",
      "sizzleVideoUrl",
      "sizzlePosterUrl",
      "expectedUpdatedAt",
    ]) {
      expect(page!.inputSchema.properties[key]?.type, key).toEqual(["string", "null"]);
    }
    expect(page!.inputSchema.properties.sections?.type).toBe("array");

    const travel = byName.get("update_event_travel_content");
    expect(travel).toBeDefined();
    expect(travel!.inputSchema.properties.transitInfo?.type).toEqual(["string", "null"]);
    expect(travel!.inputSchema.properties.expectedUpdatedAt?.type).toEqual(["string", "null"]);
    expect(travel!.inputSchema.properties.hotels?.type).toBe("array");

    // #1970: same contract for the Organization homepage writer.
    const org = byName.get("update_organization_homepage");
    expect(org).toBeDefined();
    for (const key of [
      "heroHeadline",
      "heroSubhead",
      "sizzleVideoUrl",
      "sizzlePosterUrl",
      "heroBackgroundImageUrl",
      "heroBackgroundVideoUrl",
      "heroBackgroundPosterUrl",
      "featuredEventId",
    ]) {
      expect(org!.inputSchema.properties[key]?.type, key).toEqual(["string", "null"]);
    }
    expect(org!.inputSchema.properties.featuredSpeakerNames?.type).toEqual(["array", "null"]);

    expect(byName.get("update_homepage_section_config")!.inputSchema.properties.expectedUpdatedAt?.type).toEqual(["string", "null"]);
  });
});

describe("fixed feedback capabilities (#176)", () => {
  const lists = [
    "session_reviews",
    "event_reviews",
    "testimonials",
    "pull_quotes",
  ];
  const names = [
    ...lists.map((n) => `list_${n}`),
    ...lists.map((n) => `list_${n}_for_moderation`),
    "moderate_session_review",
    "moderate_event_review",
    "moderate_testimonial",
  ];
  it("enumerates eleven strict schemas and fixed public/event role boundaries", () => {
    for (const name of names) {
      const tool = MCP_TOOLS.find((t) => t.name === name);
      if (process.env.EXPECT_MCP_FEEDBACK_ABSENT === "1") {
        expect(tool).toBeUndefined();
        continue;
      }
      expect(tool, name).toBeDefined();
      const listDescription = name.endsWith("_for_moderation") ? "List moderation feedback for an authorized event." : "List public feedback for an authorized event.";
      expect(tool!.description).toBe(name.startsWith("moderate_") ? "Moderate feedback in the authorized event." : listDescription);
      expect(tool!.behaviorSummary).toBe(name.startsWith("moderate_")
        ? "Defaults to preview. Commit requires expectedStatus and expectedIsHighlighted; returns {applied,code,row}. Conflicts and no_change do not write or audit."
        : "Returns {items,nextCursor}; fixed visibility, newest first, untrusted narrative envelopes. Unknown arguments are rejected.");
      const write = name.startsWith("moderate_"),
        protectedView = write || name.endsWith("_for_moderation");
      expect(tool!.acl).toMatchObject({
        access: write ? "write" : "read",
        minRole: protectedView ? "event_admin" : "read_only",
      });
      expect(tool!.inputSchema).toMatchObject({
        additionalProperties: false,
        properties: { eventId: { type: "string" } },
      });
      expect(tool!.inputSchema.required ?? []).not.toContain("eventId");
      expect(tool!.inputSchema.properties).not.toHaveProperty("view");
      for (const role of [null, "speaker_admin"] as const)
        expect(toolsForRole(role).some((t) => t.name === name)).toBe(
          !protectedView,
        );
      expect(toolsForRole("event_admin").some((t) => t.name === name)).toBe(
        true,
      );
      if (write)
        expect(tool!.inputSchema.properties).toMatchObject({
          status: { type: "string" },
          isHighlighted: { type: "boolean" },
          expectedStatus: { type: "string" },
          expectedIsHighlighted: { type: "boolean" },
          dryRun: { type: "boolean" },
          confirm: { type: "boolean" },
        });
      else
        expect(tool!.inputSchema.properties).toMatchObject({
          cursor: { type: "string" },
          pageSize: { type: "integer" },
          status: { type: "string" },
        });
    }
  });
});
