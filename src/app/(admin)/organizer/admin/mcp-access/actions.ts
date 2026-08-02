"use server";

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { requireAdminApi } from "@/lib/auth";
import {
  listMcpAccessUsers,
  setUserMcpAdmin,
  type McpAccessUserRow,
} from "@/lib/mcp-admin-users";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { logError } from "@/lib/logger";

export type ToggleMcpAdminResult =
  | { success: true; user: McpAccessUserRow }
  | { success: false; error: string };

export type ListMcpAccessResult =
  | { success: true; users: McpAccessUserRow[] }
  | { success: false; error: string };

export async function listMcpAccessAction(): Promise<ListMcpAccessResult> {
  const denied = await requireAdminApi();
  if (denied) {
    return { success: false, error: "Forbidden" };
  }
  const result = await listMcpAccessUsers();
  if (!result.ok) return { success: false, error: result.error };
  return { success: true, users: result.users };
}

/**
 * Toggle publicMetadata.mcpAdmin for a Clerk user. Instantly grants or
 * revokes OAuth MCP content-admin tools for that person (#59).
 */
export async function toggleMcpAdminAction(
  userId: string,
  enabled: boolean
): Promise<ToggleMcpAdminResult> {
  const denied = await requireAdminApi();
  if (denied) {
    return { success: false, error: "Forbidden" };
  }

  const actor = await getCurrentUser();
  const result = await setUserMcpAdmin(userId, enabled);
  if (!result.ok) return { success: false, error: result.error };

  try {
    await prisma.auditLog.create({
      data: {
        actorType: "HUMAN",
        actorId: actor?.id ?? "unknown",
        action: enabled ? "MCP_ADMIN_ENABLED" : "MCP_ADMIN_DISABLED",
        entityType: "clerk_user",
        entityId: userId,
        diff: {
          mcpAdmin: enabled,
          targetEmail: result.user.email,
        },
      },
    });
  } catch (error) {
    // Audit failure must not block the toggle — flag is already written to
    // Clerk — but a dropped audit write must stay observable in telemetry.
    logError("MCP admin audit-log write failed", error, {
      scope: "mcp-access",
      targetUserId: userId,
      actorId: actor?.id ?? "unknown",
      enabled,
    });
  }

  return { success: true, user: result.user };
}
