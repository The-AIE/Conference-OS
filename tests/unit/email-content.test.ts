/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  MAX_EMAIL_HTML_INPUT_LENGTH,
  MAX_EMAIL_TEXT_LENGTH,
  normalizeEmailSubject,
  prepareEmailContent,
} from '@/lib/email-content';

describe('email content preparation', () => {
  it('keeps legacy plain text escaped and newline-formatted', () => {
    const result = prepareEmailContent('Hello <Mark>\nWelcome');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.format).toBe('plain');
    expect(result.text).toBe('Hello <Mark>\nWelcome');
    expect(result.storageBody).toBe('Hello <Mark>\nWelcome');
    expect(result.html).toContain('Hello &lt;Mark&gt;<br />Welcome');
  });

  it('preserves the editor allowlist and derives semantic plain text', () => {
    const result = prepareEmailContent(
      '<h2>Doors open</h2><p>Hello <strong>Mark</strong> &amp; team.</p>' +
        '<ul><li>Badge</li><li>Schedule</li></ul><hr>' +
        '<p><a href="https://conferenceos.com/help" target="_self" rel="opener">Read the guide</a></p>',
      'html'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.storageBody).toContain('<h2>Doors open</h2>');
    expect(result.storageBody).toContain('<strong>Mark</strong>');
    expect(result.storageBody).toContain('<ul><li>Badge</li><li>Schedule</li></ul>');
    expect(result.storageBody).toContain('<hr />');
    expect(result.storageBody).toContain(
      'href="https://conferenceos.com/help" rel="noopener noreferrer" target="_blank"'
    );
    expect(result.text).toContain('Doors open');
    expect(result.text).toContain('Hello Mark & team.');
    expect(result.text).toContain('Badge');
    expect(result.text).toContain('Read the guide');
    expect(result.html).toContain(result.storageBody);
  });

  it('strips active content, unsafe attributes, and unsafe URL schemes', () => {
    const result = prepareEmailContent(
      '<script>alert(1)</script><style>body{display:none}</style>' +
        '<p class="x" style="color:red" onclick="alert(1)">Safe</p>' +
        '<img src="data:text/html,bad" onerror="alert(1)">' +
        '<svg><a href="https://evil.example">svg</a></svg>' +
        '<a href="java&#x73;cript:alert(1)">bad one</a>' +
        '<a href="data:text/html,bad">bad two</a>' +
        '<a href="//evil.example/path">bad three</a>' +
        '<a href="/relative">bad four</a>',
      'html'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.storageBody).toBe(
      '<p>Safe</p><a>bad one</a><a>bad two</a><a>bad three</a><a>bad four</a>'
    );
    expect(result.storageBody).not.toMatch(
      /script|style=|onclick|onerror|javascript:|data:|href=|<img|<svg/iu
    );
    expect(result.text).toContain('Safe');
    expect(result.text).toContain('bad four');
  });

  it('allows HTTPS, HTTP, and mail links but rejects credentials and controls', () => {
    const result = prepareEmailContent(
      '<p><a href="https://example.com/path?q=1">https</a>' +
        '<a href="http://example.com">http</a>' +
        '<a href="mailto:hello@example.com">email</a>' +
        '<a href="https://user:pass@example.com">credentials</a>' +
        '<a href="https://example.com/%0d%0aevil">controls</a></p>',
      'html'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.storageBody).toContain('href="https://example.com/path?q=1"');
    expect(result.storageBody).toContain('href="http://example.com"');
    expect(result.storageBody).toContain('href="mailto:hello@example.com"');
    expect(result.storageBody).toContain('<a>credentials</a>');
    expect(result.storageBody).toContain('<a>controls</a>');
  });

  it('enforces raw-input and derived-text limits independently', () => {
    const maximum = prepareEmailContent(
      `<p>${'a'.repeat(MAX_EMAIL_TEXT_LENGTH)}</p>`,
      'html'
    );
    expect(maximum.ok).toBe(true);

    expect(
      prepareEmailContent(
        `<p>${'a'.repeat(MAX_EMAIL_TEXT_LENGTH + 1)}</p>`,
        'html'
      )
    ).toEqual({
      ok: false,
      error: 'Message body must be 1 to 20,000 text characters',
    });
    expect(
      prepareEmailContent('x'.repeat(MAX_EMAIL_HTML_INPUT_LENGTH + 1), 'html')
    ).toEqual({ ok: false, error: 'Message markup is too large' });
  });

  it('accepts formatting-heavy TipTap markup up to the visible-text limit', () => {
    const result = prepareEmailContent(
      '<p><strong>a</strong></p>'.repeat(MAX_EMAIL_TEXT_LENGTH),
      'html'
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.storageBody).toContain('<strong>a</strong>');
    expect(result.text.replace(/\s/gu, '')).toHaveLength(MAX_EMAIL_TEXT_LENGTH);
  });

  it('does not let structural padding truncate visible-text validation', () => {
    expect(
      prepareEmailContent(
        '<hr>'.repeat(6_000) + '<p>a</p>'.repeat(MAX_EMAIL_TEXT_LENGTH + 1),
        'html'
      )
    ).toEqual({
      ok: false,
      error: 'Message body must be 1 to 20,000 text characters',
    });
  });

  it('rejects structures above the complete-conversion node budget', () => {
    expect(
      prepareEmailContent('<hr>'.repeat(50_001) + '<p>a</p>', 'html')
    ).toEqual({ ok: false, error: 'Message structure is too complex' });
  });

  it('counts interleaved text nodes without converter truncation', () => {
    expect(
      prepareEmailContent(
        '<hr> '.repeat(10_001) +
          '<hr>a'.repeat(MAX_EMAIL_TEXT_LENGTH + 1),
        'html'
      )
    ).toEqual({
      ok: false,
      error: 'Message body must be 1 to 20,000 text characters',
    });
  });

  it('counts visible text rather than link, list, or rule formatting', () => {
    const visibleText = 'a'.repeat(MAX_EMAIL_TEXT_LENGTH - 10);
    const result = prepareEmailContent(
      `<ul><li><a href="https://example.com/a-long-destination">${visibleText}</a></li></ul><hr>`,
      'html'
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text.length).toBeGreaterThan(visibleText.length);
  });

  it('counts document text content without structural block separators', () => {
    const boundary = prepareEmailContent(
      `<p>${'a'.repeat(10_000)}</p><p>${'b'.repeat(10_000)}</p>`,
      'html'
    );
    expect(boundary.ok).toBe(true);

    expect(
      prepareEmailContent(
        `<p>${'a'.repeat(10_000)}</p><p>${'b'.repeat(10_001)}</p>`,
        'html'
      ).ok
    ).toBe(false);
  });

  it('does not count plain-text blockquote decoration as editor content', () => {
    expect(
      prepareEmailContent(
        `<blockquote><p>${'a'.repeat(20_000)}</p></blockquote>`,
        'html'
      ).ok
    ).toBe(true);
    expect(
      prepareEmailContent(
        `<blockquote><p>${'a'.repeat(20_001)}</p></blockquote>`,
        'html'
      ).ok
    ).toBe(false);
  });

  it('rejects empty, markup-only, and zero-width-only messages', () => {
    expect(prepareEmailContent('<p><br></p>', 'html').ok).toBe(false);
    expect(prepareEmailContent('<script>not content</script>', 'html').ok).toBe(
      false
    );
    expect(prepareEmailContent('<p>\u200b\u2060</p>', 'html').ok).toBe(false);
    expect(prepareEmailContent('<p>\u200e\u200f\u00ad\u180e</p>', 'html').ok).toBe(
      false
    );
  });

  it('normalizes control characters out of email subjects', () => {
    expect(normalizeEmailSubject('  Update\r\nBcc: bad\u0000  ')).toBe(
      'Update Bcc: bad'
    );
  });
});
