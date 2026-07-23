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

/**
 * Prefer a display-sized Dicebear URL so avatars don't download full-size PNGs.
 * Leaves non-Dicebear URLs untouched.
 */
export function withAvatarDisplaySize(
  url: string | null | undefined,
  sizePx: number
): string | null {
  const src = nonBlank(url);
  if (!src) return null;
  if (!Number.isFinite(sizePx) || sizePx <= 0) return src;

  try {
    const parsed = new URL(src);
    if (parsed.hostname !== "api.dicebear.com") return src;
    // Dicebear caps size; clamp to a sensible display range.
    const size = Math.min(512, Math.max(16, Math.round(sizePx)));
    parsed.searchParams.set("size", String(size));
    return parsed.toString();
  } catch {
    return src;
  }
}

/**
 * Infer intrinsic width/height from common Tailwind size classes (h-11 w-11,
 * size-10, etc.). Falls back to 48 when unknown so CLS still has a reserve.
 */
export function avatarIntrinsicSize(className?: string | null): number {
  if (!className) return 48;
  const sizeToken = className.match(/(?:^|\s)(?:size|h|w)-(\d+(?:\.\d+)?)(?:\s|$)/);
  if (!sizeToken) return 48;
  const n = Number(sizeToken[1]);
  if (!Number.isFinite(n)) return 48;
  // Tailwind spacing scale: 1 unit = 4px.
  return Math.round(n * 4);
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
