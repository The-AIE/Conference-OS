/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { escapeHtml } from '@/lib/safe-html';

describe('HTML text escaping', () => {
  it('escapes every HTML-significant character without altering ordinary text', () => {
    expect(escapeHtml(`<script data-x="'">Tom & Jerry</script>`)).toBe(
      '&lt;script data-x=&quot;&#39;&quot;&gt;Tom &amp; Jerry&lt;/script&gt;'
    );
    expect(escapeHtml('ConferenceOS 2027')).toBe('ConferenceOS 2027');
  });
});
