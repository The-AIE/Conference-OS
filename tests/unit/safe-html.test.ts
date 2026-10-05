/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
