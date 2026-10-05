/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
