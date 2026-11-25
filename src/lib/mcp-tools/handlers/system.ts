/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { mintApiKey } from "../../api-keys";
import { isContentOnlyPrincipal, mcpAuditActor, type McpAuthContext } from "../../mcp-acl";
import { audit, EVENT_STATUSES, optDate, reqStr, str } from "../_shared";

// ═════════════════════════════════════════════════════════
//  CONFERENCE-OS-ADMIN TOOLS  (tier: system)
// ═════════════════════════════════════════════════════════

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export async function listAllEvents() {
  return prisma.event.findMany({
    select: {
      id: true,
      name: true,
      slug: true,
      status: true,
      startDate: true,
      endDate: true,
    },
    orderBy: { startDate: "desc" },
  });
}

export async function createEvent(params: Record<string, unknown>, ctx: McpAuthContext) {
  const name = reqStr(params, "name");
  const startDate = optDate(params.startDate);
  const endDate = optDate(params.endDate);
  if (!startDate || !endDate) throw new Error("startDate and endDate (ISO dates) are required");
  const slug = str(params.slug) || slugify(name);
  const status = str(params.status) || "DRAFT";
  if (!(EVENT_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`Invalid status. One of: ${EVENT_STATUSES.join(", ")}`);
  }

  const created = await prisma.event.create({
    data: {
      name,
      slug,
      description: str(params.description),
      startDate,
      endDate,
      timezone: str(params.timezone) || "America/New_York",
      status: status as (typeof EVENT_STATUSES)[number],
    },
    select: { id: true, name: true, slug: true, status: true },
  });
  await audit(ctx, "MCP_CREATE_EVENT", "event", created.id, { name, slug });
  return created;
}

export async function createApiKeyTool(params: Record<string, unknown>, ctx: McpAuthContext) {
  const scopes =
    Array.isArray(params.scopes) && params.scopes.every((s) => typeof s === "string")
      ? (params.scopes as string[])
      : undefined;

  // Content-only human principals never mint keys (belt-and-suspenders; ACL
  // already blocks system tier for event_admin / Clerk mcpAdmin).
  if (isContentOnlyPrincipal(ctx)) {
    throw new Error("create_api_key is not available on the Clerk MCP path.");
  }

  const actor = mcpAuditActor(ctx);
  const result = await mintApiKey({
    name: str(params.name) ?? "",
    mcpRole: str(params.mcpRole) ?? "",
    eventId: str(params.eventId) ?? null,
    scopes,
    expiresInDays: typeof params.expiresInDays === "number" ? params.expiresInDays : null,
    createdBy: actor.actorId,
    actorType: actor.actorType,
  });
  if (!result.ok) throw new Error(result.error);

  return {
    ...result.key,
    token: result.token,
    warning: "Store this token now — it is shown only once and cannot be retrieved again.",
  };
}
