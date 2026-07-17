/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * slugify: shared URL-anchor-safe slug generator. Used to build matching
 * DOM ids/hrefs between pages that need to deep-link to a specific
 * speaker (schedule -> speaker directory, sessions gallery -> directory)
 * without a normalized Speaker table/slug column in the schema.
 */
export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
