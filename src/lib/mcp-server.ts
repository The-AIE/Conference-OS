/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { authorizeToolCall, canUseSiteContentTool, describeMcpAcl, isContentOnlyPrincipal, isDeniedMcpTool, MCP_READ_ONLY_ACL, principalHasScopes, type McpAccessMode, type McpAuthContext, type McpPermission, type McpToolAcl } from "./mcp-acl";
import { str, audit, type McpInputSchema, type McpToolDefinition } from "./mcp-tools/_shared";
import { BY_NAME, MCP_TOOLS, toolsForPrincipal } from "./mcp-tools/registry";
import { serializeWriteResult } from "./mcp-tools/receipt";
import { mcpToolError } from "./mcp-tools/errors";
import { SessionSpeakerServiceError } from "./session-speaker-service";

export type { McpInputSchema } from "./mcp-tools/_shared";
export type { McpToolDefinition } from "./mcp-tools/_shared";
export { MCP_TOOLS } from "./mcp-tools/registry";
export { toolsForPrincipal, toolsForRole } from "./mcp-tools/registry";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  method: string;
  params?: Record<string, unknown>;
  id: string | number;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

// ─── Enum allowlists (mirror prisma/schema.prisma) ───────

export interface McpCapability {
  name: string;
  description: string;
  inputSchema: McpInputSchema;
  /** Output/behavior summary for operators and agents. */
  behaviorSummary: string;
  access: McpAccessMode;
  requiredPermission: McpPermission;
  /** Minimum role (enforced on tools/call via authorizeToolCall). */
  minRole: McpToolAcl["minRole"];
  /** Extra scopes (e.g. expenses:write) enforced at tools/call. */
  requiredScopes?: readonly string[];
  /** Single-line ACL summary suitable for UI. */
  aclSummary: string;
}

/**
 * Lists every MCP tool from the live registry with ACL and behavior metadata.
 * Single source of truth: derived from MCP_TOOLS, not a parallel hand list.
 */

export function listMcpCapabilities(
  tools: readonly McpToolDefinition[] = MCP_TOOLS
): McpCapability[] {
  return tools
    .filter((tool) => !isDeniedMcpTool(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      behaviorSummary: tool.behaviorSummary,
      access: tool.acl.access,
      requiredPermission: tool.acl.requiredPermission,
      minRole: tool.acl.minRole,
      ...(tool.acl.requiredScopes && tool.acl.requiredScopes.length > 0
        ? { requiredScopes: tool.acl.requiredScopes }
        : {}),
      aclSummary: describeMcpAcl(tool.acl),
    }));
}

/** Protocol-shaped tool list for MCP tools/list (no docs/ACL extras). */

export function toProtocolTools(
  tools: readonly McpToolDefinition[] = MCP_TOOLS
): Array<{ name: string; description: string; inputSchema: McpInputSchema }> {
  return tools
    .filter((tool) => !isDeniedMcpTool(tool.name))
    .map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));
}

/** Capabilities grouped for UI (read tools first, then write). */

export function groupMcpCapabilitiesByAccess(
  capabilities: McpCapability[] = listMcpCapabilities()
): { read: McpCapability[]; write: McpCapability[] } {
  const read: McpCapability[] = [];
  const write: McpCapability[] = [];
  for (const cap of capabilities) {
    if (cap.access === "write") write.push(cap);
    else read.push(cap);
  }
  return { read, write };
}

/** Machine-readable capability manifest for agents. */

export function getMcpCapabilityManifest() {
  const tools = listMcpCapabilities();
  const grouped = groupMcpCapabilitiesByAccess(tools);
  return {
    name: "Conference OS MCP Server",
    version: "2.1.0",
    endpoint: "/api/mcp",
    auth: {
      type: "bearer",
      requiredScope: "mcp" as const,
      modes: ["api_key", "clerk_oauth"] as const,
      notes:
        "Dual auth: (1) Authorization: Bearer cos_<api-key> with mcp scope; ApiKey.mcpRole filters tools; event-scoped keys force eventId. " +
        "(2) Clerk session cookie or Bearer Clerk JWT for humans with publicMetadata.mcpAdmin=true — content-only event_admin tools, attributed as HUMAN in AuditLog. " +
        "Denylist blocks shell/file/deploy/secret/schema/billing/role tools.",
    },
    accessModes: {
      read: grouped.read.length,
      write: grouped.write.length,
    },
    tools,
    generatedFrom: "MCP_TOOLS registry in src/lib/mcp-server.ts",
  };
}

// ─── Request Validation ──────────────────────────────────

/** A JSON-RPC notification: a method with no `id`. It takes no response body. */
export interface JsonRpcNotification {
  notification: string;
}

export function validateJsonRpc(
  body: unknown
): JsonRpcRequest | JsonRpcNotification | { error: JsonRpcResponse } {
  if (!body || typeof body !== "object") {
    return {
      error: {
        jsonrpc: "2.0",
        id: 0,
        error: { code: -32700, message: "Parse error" },
      },
    };
  }

  const req = body as Record<string, unknown>;
  // JSON-RPC 2.0 allows any string or number id, including 0, and MCP clients
  // number their first request 0. A message without an id is a notification.
  const hasId = Object.prototype.hasOwnProperty.call(req, "id");
  const idIsValid =
    typeof req.id === "string" ||
    (typeof req.id === "number" && Number.isFinite(req.id));

  if (
    req.jsonrpc !== "2.0" ||
    typeof req.method !== "string" ||
    (hasId && !idIsValid)
  ) {
    return {
      error: {
        jsonrpc: "2.0",
        id: idIsValid ? (req.id as string | number) : 0,
        error: { code: -32600, message: "Invalid Request" },
      },
    };
  }

  if (!hasId) return { notification: req.method };

  return req as unknown as JsonRpcRequest;
}

// ─── Router ──────────────────────────────────────────────

export async function handleMcpRequest(
  request: JsonRpcRequest,
  ctx: McpAuthContext
): Promise<JsonRpcResponse> {
  const { method, params, id } = request;

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "Conference OS MCP Server", version: "2.0.0" },
      },
    };
  }

  if (method === "tools/list") {
    // Advertise only tools allowed by the principal's role tier or an authorized site-content scope.
    return {
      jsonrpc: "2.0",
      id,
      result: { tools: toProtocolTools(toolsForPrincipal(ctx)) },
    };
  }

  if (method === "tools/call") {
    const toolName = str(params?.name) || "";
    const toolParams = (params?.arguments as Record<string, unknown>) || {};

    if (isDeniedMcpTool(toolName)) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    }

    const tool = BY_NAME.get(toolName);
    if (!tool) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Unknown tool: ${toolName}` },
      };
    }

    // Treat site-content tools as organization-wide event-tier operations for system-wide principals
    // holding the required scope. Other principals must meet the tool's declared tier.
    const asSiteContent =
      tool.tier === "system" && canUseSiteContentTool(ctx, tool.siteContentScope);

    // Reject system-tier tools for content-only Clerk principals unless an authorized site-content
    // scope permits the call.
    if (isContentOnlyPrincipal(ctx) && tool.tier === "system" && !asSiteContent) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32003,
          message:
            "This tool is not available on the Clerk/OAuth MCP path (content administration only).",
        },
      };
    }

    // ── ACL: role tier + event scoping ──
    // noEventTarget is per tool. It does not relax step 4 for other tools.
    const targetEventId = str(toolParams.eventId) ?? null;
    const authz = authorizeToolCall(asSiteContent ? "event" : tool.tier, ctx, targetEventId, {
      noEventTarget: asSiteContent || tool.noEventTarget === true,
    });
    if (!authz.ok) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: authz.code, message: authz.message },
      };
    }

    // ── ACL: additional scopes (e.g. expenses:write for budget tools) ──
    // Fail closed: missing scopes deny the call even when role tier is high.
    if (!principalHasScopes(ctx, tool.requiredScopes)) {
      const need = (tool.requiredScopes ?? []).join(", ");
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32003,
          message: `This tool requires the ${need} scope in addition to role authorization.`,
        },
      };
    }

    try {
      const result = await tool.handler(toolParams, ctx, authz.eventId);

      // Read calls are audited lightly; writes carry their own detailed audit
      // rows inside each handler.
      if (!tool.write) {
        await audit(ctx, "MCP_TOOL_CALL", "mcp_tool", toolName, {
          eventId: authz.eventId,
          params: toolParams,
        });
      }

      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(serializeWriteResult(result, toolName)) }] },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: tool.auditedErrors || err instanceof SessionSpeakerServiceError ? mcpToolError(err, toolName) : { code: -32000, message: err instanceof Error ? err.message : "Internal error" },
      };
    }
  }

  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

// Re-export for callers that still import the default ACL shape.
export { MCP_READ_ONLY_ACL };
