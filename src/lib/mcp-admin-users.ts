/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * List / toggle Clerk publicMetadata.mcpAdmin for the organizer UI (#59).
 * No Prisma membership model — toggle lives entirely on Clerk metadata.
 */

import { createClerkClient } from "@clerk/backend";
import { asPublicMetadata, isMcpAdminEnabled } from "./mcp-admin-metadata";
import { isClerkConfigured } from "./auth";

export type McpAccessUserRow = {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  imageUrl: string | null;
  role: string | null;
  mcpAdmin: boolean;
};

function clerkClient() {
  return createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY!,
  });
}

function primaryEmail(user: {
  emailAddresses: { id: string; emailAddress: string }[];
  primaryEmailAddressId: string | null;
}): string | null {
  const primary = user.emailAddresses.find(
    (e) => e.id === user.primaryEmailAddressId
  );
  return primary?.emailAddress ?? user.emailAddresses[0]?.emailAddress ?? null;
}

function toRow(user: {
  id: string;
  firstName: string | null;
  lastName: string | null;
  imageUrl: string;
  emailAddresses: { id: string; emailAddress: string }[];
  primaryEmailAddressId: string | null;
  publicMetadata: unknown;
}): McpAccessUserRow {
  const meta = asPublicMetadata(user.publicMetadata);
  return {
    id: user.id,
    email: primaryEmail(user),
    firstName: user.firstName,
    lastName: user.lastName,
    imageUrl: user.imageUrl,
    role: typeof meta.role === "string" ? meta.role : null,
    mcpAdmin: isMcpAdminEnabled(meta),
  };
}

/**
 * List Clerk users for the MCP access admin page.
 * Caps at maxUsers to keep the organizer UI snappy (paginate later if needed).
 */
export async function listMcpAccessUsers(
  maxUsers = 200
): Promise<
  | { ok: true; users: McpAccessUserRow[] }
  | { ok: false; error: string }
> {
  if (!isClerkConfigured) {
    return { ok: false, error: "Clerk is not configured." };
  }

  try {
    const clerk = clerkClient();
    const users: McpAccessUserRow[] = [];
    let offset = 0;
    const limit = 100;

    while (users.length < maxUsers) {
      const pageLimit = Math.min(limit, maxUsers - users.length);
      const { data } = await clerk.users.getUserList({
        limit: pageLimit,
        offset,
        orderBy: "-created_at",
      });
      if (data.length === 0) break;
      for (const u of data) {
        users.push(toRow(u));
      }
      if (data.length < pageLimit) break;
      offset += data.length;
    }

    // mcpAdmin first, then admins, then email.
    users.sort((a, b) => {
      if (a.mcpAdmin !== b.mcpAdmin) return a.mcpAdmin ? -1 : 1;
      if ((a.role === "admin") !== (b.role === "admin")) {
        return a.role === "admin" ? -1 : 1;
      }
      return (a.email ?? "").localeCompare(b.email ?? "");
    });

    return { ok: true, users };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to list users";
    return { ok: false, error: message };
  }
}

export async function setUserMcpAdmin(
  userId: string,
  enabled: boolean
): Promise<{ ok: true; user: McpAccessUserRow } | { ok: false; error: string }> {
  if (!isClerkConfigured) {
    return { ok: false, error: "Clerk is not configured." };
  }
  if (!userId || typeof userId !== "string") {
    return { ok: false, error: "userId is required." };
  }

  try {
    const clerk = clerkClient();
    // Merge-only update: set true, or null to remove (Clerk treats null as delete).
    // Other publicMetadata keys (role, etc.) are preserved.
    await clerk.users.updateUserMetadata(userId, {
      publicMetadata: enabled ? { mcpAdmin: true } : { mcpAdmin: null },
    });
    const updated = await clerk.users.getUser(userId);
    return { ok: true, user: toRow(updated) };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to update mcpAdmin flag";
    return { ok: false, error: message };
  }
}
