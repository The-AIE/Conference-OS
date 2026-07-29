/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  renderNoteMarkdownLite,
  resolveMentionedClerkIds,
} from '@/lib/support/case-notifications-core';

describe('resolveMentionedClerkIds (#890)', () => {
  const members = [
    { userId: 'user_abc', email: 'alex@example.com' },
    { userId: 'user_def', email: 'blake@example.com' },
    { userId: null, email: 'nolink@example.com' },
  ];

  it('resolves @email and @user_ tokens only for known members', () => {
    const body =
      'Hey @alex@example.com and @user_def please check. Ignore @user_zzz and @ghost@x.com';
    expect(resolveMentionedClerkIds(body, members).sort()).toEqual([
      'user_abc',
      'user_def',
    ]);
  });

  it('returns empty when no members match', () => {
    expect(resolveMentionedClerkIds('plain note', members)).toEqual([]);
  });
});

describe('renderNoteMarkdownLite (#890)', () => {
  it('escapes raw HTML then applies markdown-lite', () => {
    const html = renderNoteMarkdownLite(
      'Hello <script>alert(1)</script> **bold** and `code`',
    );
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<code>code</code>');
  });

  it('only promotes https? links to anchors', () => {
    const html = renderNoteMarkdownLite(
      '[ok](https://example.com) [bad](javascript:alert(1))',
    );
    expect(html).toContain('href="https://example.com"');
    expect(html).not.toContain('href="javascript:');
  });
});
