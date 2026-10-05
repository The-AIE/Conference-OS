/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { cn } from '@/lib/utils';
import {
  avatarIntrinsicSize,
  personInitials,
  resolveAvatarUrl,
  withAvatarDisplaySize,
} from '@/lib/person-avatar';

interface PersonAvatarProps {
  name: string;
  uploadedAvatarUrl?: string | null;
  oauthAvatarUrl?: string | null;
  className?: string;
  imageClassName?: string;
  initialsClassName?: string;
  loading?: 'eager' | 'lazy';
  /** Override intrinsic pixel size (defaults from className). */
  size?: number;
}

export function PersonAvatar({
  name,
  uploadedAvatarUrl,
  oauthAvatarUrl,
  className,
  imageClassName,
  initialsClassName,
  loading = 'lazy',
  size,
}: PersonAvatarProps) {
  const resolved = resolveAvatarUrl(uploadedAvatarUrl, oauthAvatarUrl);
  const px = size ?? avatarIntrinsicSize(className);
  const avatarUrl = withAvatarDisplaySize(resolved, px * 2); // 2x for retina

  if (avatarUrl) {
    return (
      // Event-managed and OAuth photos can use arbitrary provider domains.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={avatarUrl}
        alt={name}
        width={px}
        height={px}
        loading={loading}
        decoding="async"
        referrerPolicy="no-referrer"
        className={cn('shrink-0 rounded-full object-cover', className, imageClassName)}
      />
    );
  }

  return (
    <div
      role="img"
      aria-label={`${name} avatar`}
      style={{ width: px, height: px }}
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-muted font-bold text-muted-foreground',
        className,
        initialsClassName
      )}
    >
      {personInitials(name)}
    </div>
  );
}
