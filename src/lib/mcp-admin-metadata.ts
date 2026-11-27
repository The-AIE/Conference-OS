/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Store the per-person MCP access flag in Clerk publicMetadata independently of normal login.
 * Connector calls enforce revocation through their current-access check and short cache.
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
