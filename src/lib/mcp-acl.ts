/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * MCP access-control metadata for the capability reference and (later)
 * role-filtered tools/list. Current production surface is read-only tools
 * gated by the ApiKey `mcp` scope; write tools and finer roles land with F-25/B17.
 */

/** Whether a tool mutates event data. */
export type McpAccessMode = "read" | "write";

/**
 * Permission string required on the authenticating principal.
 * Today every MCP call needs the ApiKey scope `"mcp"`. Finer roles
 * (`read_only` → `cos_admin`) are reserved for the RBAC upgrade.
 */
export type McpPermission = "mcp";

/** Capability tiers planned for ApiKey.mcpRole / EventMember (B17). */
export type McpRole = "read_only" | "speaker_admin" | "event_admin" | "cos_admin";

export interface McpToolAcl {
  /** Read vs write (and future dry-run annotations live here). */
  access: McpAccessMode;
  /** ApiKey scope (or future membership capability) required to call the tool. */
  requiredPermission: McpPermission;
  /**
   * Minimum planned role when role-filtered tools/list ships.
   * Documented for agents; not enforced until B17.
   */
  minRole: McpRole;
}

/** Default ACL for today's production read-only MCP tools. */
export const MCP_READ_ONLY_ACL: McpToolAcl = {
  access: "read",
  requiredPermission: "mcp",
  minRole: "read_only",
};

export function isWriteAccess(access: McpAccessMode): boolean {
  return access === "write";
}

export function isReadAccess(access: McpAccessMode): boolean {
  return access === "read";
}

/** Human- and agent-readable ACL line for docs and the capability manifest. */
export function describeMcpAcl(acl: McpToolAcl): string {
  const mode = acl.access === "write" ? "write" : "read-only";
  return `API key scope \`${acl.requiredPermission}\` (${mode}; min role ${acl.minRole})`;
}

/**
 * Tools whose names appear here must never be exposed via MCP, even if
 * someone registers a handler. Content-admin surface only (FEATURE-BACKLOG B17).
 */
export const MCP_TOOL_DENYLIST = [
  "run_shell",
  "write_file",
  "deploy",
  "migrate_schema",
  "manage_secrets",
  "manage_api_keys",
  "change_user_roles",
] as const;

export type McpDeniedTool = (typeof MCP_TOOL_DENYLIST)[number];

export function isDeniedMcpTool(name: string): boolean {
  return (MCP_TOOL_DENYLIST as readonly string[]).includes(name);
}
