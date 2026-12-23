/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Treat inbound support HTML as an untrusted security boundary: sanitize before both persistence in
 * bodyHtmlSanitized and every organizer render, and never render or store the raw body. Permit only
 * a small presentation subset while stripping scripts, handlers, remote trackers, SVG and MathML
 * XSS, javascript URLs, refreshes, and forms; attachments remain out-of-band UploadThing URLs and
 * data images are discarded.
 */

import sanitizeHtml from 'sanitize-html';

export const MAX_INBOUND_HTML_LENGTH = 500_000;
export const MAX_INBOUND_TEXT_LENGTH = 200_000;

const ALLOWED_TAGS = [
  'p',
  'br',
  'div',
  'span',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'a',
  'hr',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
] as const;

function safeHref(value: string | undefined): string | null {
  if (!value) return null;
  const href = value.trim();
  if (
    !href ||
    href.length > 2048 ||
    /[\u0000-\u001f\u007f]/u.test(href) ||
    /%0[ad]/iu.test(href)
  ) {
    return null;
  }
  try {
    const parsed = new URL(href);
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.hostname
    ) {
      return null;
    }
    return href;
  } catch {
    return null;
  }
}

/**
 * Sanitize untrusted inbound email HTML for admin display + storage.
 * Returns empty string for null/empty input.
 */
export function sanitizeInboundEmailHtml(
  html: string | null | undefined
): string {
  if (html == null) return '';
  const input =
    html.length > MAX_INBOUND_HTML_LENGTH
      ? html.slice(0, MAX_INBOUND_HTML_LENGTH)
      : html;
  if (!input.trim()) return '';

  return sanitizeHtml(input, {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: {
      a: ['href', 'rel', 'target'],
      td: ['colspan', 'rowspan'],
      th: ['colspan', 'rowspan'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { a: ['http', 'https', 'mailto'] },
    allowedSchemesAppliedToAttributes: ['href'],
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    enforceHtmlBoundary: true,
    nestingLimit: 24,
    nonTextTags: [
      'style',
      'script',
      'textarea',
      'option',
      'noscript',
      'svg',
      'math',
      'iframe',
      'object',
      'embed',
      'template',
      'form',
    ],
    parseStyleAttributes: false,
    transformTags: {
      a: (_tagName, attribs) => {
        const href = safeHref(attribs.href);
        if (!href) return { tagName: 'a', attribs: {} };
        const isWeb =
          href.startsWith('http://') || href.startsWith('https://');
        return {
          tagName: 'a',
          attribs: {
            href,
            rel: 'noopener noreferrer',
            ...(isWeb ? { target: '_blank' } : {}),
          },
        };
      },
    },
  });
}

/** Bound plain-text body for storage. */
export function clampInboundText(
  text: string | null | undefined
): string | null {
  if (text == null) return null;
  const t = text.trimEnd();
  if (!t) return null;
  return t.length > MAX_INBOUND_TEXT_LENGTH
    ? t.slice(0, MAX_INBOUND_TEXT_LENGTH)
    : t;
}
