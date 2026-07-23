/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Per-person MCP admin toggle stored on Clerk publicMetadata (issue #59 / B17).
 * No Prisma model — flipping the flag off instantly revokes OAuth MCP write
 * access while leaving the user's normal login intact.
 */

export const MCP_ADMIN_METADATA_KEY = "mcpAdmin" as const;

export type ClerkPublicMetadataLike = {
  role?: string;
  mcpAdmin?: unknown;
  [key: string]: unknown;
};

/** True only when publicMetadata.mcpAdmin is the boolean true. */
export function isMcpAdminEnabled(
  metadata: ClerkPublicMetadataLike | null | undefined
): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  return metadata.mcpAdmin === true;
}

/** Normalize unknown metadata into a plain object for merges. */
export function asPublicMetadata(
  value: unknown
): ClerkPublicMetadataLike {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as ClerkPublicMetadataLike;
  }
  return {};
}

/**
 * Build the next publicMetadata object when toggling mcpAdmin.
 * Preserves existing keys (role, etc.); sets mcpAdmin only when true
 * so off-by-default stays sparse in Clerk.
 */
export function withMcpAdminFlag(
  existing: ClerkPublicMetadataLike | null | undefined,
  enabled: boolean
): ClerkPublicMetadataLike {
  const next: ClerkPublicMetadataLike = { ...asPublicMetadata(existing) };
  if (enabled) {
    next.mcpAdmin = true;
  } else {
    delete next.mcpAdmin;
  }
  return next;
}
