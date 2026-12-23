/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Generate SupportQueue slugs with pure helpers. */

/** Stable queue slug from display name (lowercase kebab). */
export function slugifySupportQueueName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replace(/['"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'queue';
}
