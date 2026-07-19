/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export interface OAuthAvatarIdentity {
  id: string;
  imageUrl?: string | null;
}

function nonBlank(value?: string | null) {
  const normalized = value?.trim();
  return normalized || null;
}

export function resolveAvatarUrl(
  uploadedAvatarUrl?: string | null,
  oauthAvatarUrl?: string | null
) {
  return nonBlank(uploadedAvatarUrl) ?? nonBlank(oauthAvatarUrl);
}

export function personInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts.at(-1)?.[0] ?? ''}`.toUpperCase();
}

export function snapshotRegistrationIdentity(
  user: OAuthAvatarIdentity | null,
  anonymousClerkUserId: string
) {
  return {
    clerkUserId: user?.id ?? anonymousClerkUserId,
    avatarUrl: resolveAvatarUrl(null, user?.imageUrl),
  };
}
