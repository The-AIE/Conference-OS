/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { stringifyJsonLd } from '@/lib/json-ld';

/**
 * Shared JSON-LD `<script>` tag. Skips the tag entirely when `data` is
 * null/undefined rather than emitting an empty or `null` block.
 */
export function JsonLdScript({ data }: { data: unknown }) {
  if (data == null) return null;
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: stringifyJsonLd(data) }}
    />
  );
}
