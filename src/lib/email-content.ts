/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import 'server-only';

import { convert } from 'html-to-text';
import sanitizeHtml from 'sanitize-html';
import { toEmailHtml } from '@/lib/broadcasts';

export const MAX_EMAIL_TEXT_LENGTH = 20_000;
// Keep a separate, bounded parser ceiling without making markup bytes the
// product-facing character limit. A valid 20,000-character TipTap document
// can contain hundreds of kilobytes of structural and formatting markup.
export const MAX_EMAIL_HTML_INPUT_LENGTH = 1_000_000;
export const MAX_EMAIL_LINK_LENGTH = 2_048;

const MAX_EMAIL_ELEMENT_COUNT = 50_000;
// An element can be separated from each adjacent element by a text node. With
// the element cap above, no parent can have more than 2N + 1 child nodes.
const MAX_EMAIL_CHILD_NODES = MAX_EMAIL_ELEMENT_COUNT * 2 + 2;

export type EmailBodyFormat = 'plain' | 'html';

export type PreparedEmailContent =
  | {
      ok: true;
      format: EmailBodyFormat;
      html: string;
      text: string;
      storageBody: string;
    }
  | { ok: false; error: string };

const EMAIL_CONTAINER_STYLE =
  'font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:#111;max-width:600px;margin:0 auto;padding:8px';

const ALLOWED_TAGS = [
  'p',
  'br',
  'strong',
  'em',
  'h1',
  'h2',
  'h3',
  'ul',
  'ol',
  'li',
  'blockquote',
  'a',
  'hr',
] as const;

function safeLinkHref(value: string | undefined): string | null {
  if (!value) return null;
  const href = value.trim();
  if (
    !href ||
    href.length > MAX_EMAIL_LINK_LENGTH ||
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
    if (parsed.protocol === 'mailto:' && !parsed.pathname) return null;
    return href;
  } catch {
    return null;
  }
}

function sanitizeRichHtml(value: string): string {
  return sanitizeHtml(value, {
    allowedTags: [...ALLOWED_TAGS],
    allowedAttributes: { a: ['href', 'rel', 'target'] },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { a: ['http', 'https', 'mailto'] },
    allowedSchemesAppliedToAttributes: ['href'],
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    enforceHtmlBoundary: true,
    nestingLimit: 20,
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
    ],
    parseStyleAttributes: false,
    transformTags: {
      a: (_tagName, attributes) => {
        const href = safeLinkHref(attributes.href);
        if (!href) return { tagName: 'a', attribs: {} };
        const isWebLink = href.startsWith('http://') || href.startsWith('https://');
        return {
          tagName: 'a',
          attribs: {
            href,
            rel: 'noopener noreferrer',
            ...(isWebLink ? { target: '_blank' } : {}),
          },
        };
      },
    },
  }).trim();
}

function countHtmlElements(value: string): number {
  return value.match(/<(?!\/)[a-z][^>]*>/giu)?.length ?? 0;
}

function normalizeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function hasMeaningfulText(value: string): boolean {
  return value.replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '').length > 0;
}

function textFromRichHtml(html: string): string {
  return normalizeText(
    convert(html, {
      decodeEntities: true,
      preserveNewlines: false,
      wordwrap: false,
      limits: {
        maxInputLength: MAX_EMAIL_HTML_INPUT_LENGTH,
        maxDepth: 25,
        maxChildNodes: MAX_EMAIL_CHILD_NODES,
      },
      selectors: [
        { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
        { selector: 'h1', options: { uppercase: false } },
        { selector: 'h2', options: { uppercase: false } },
        { selector: 'h3', options: { uppercase: false } },
        { selector: 'hr', options: { length: 24 } },
      ],
    })
  );
}

function visibleTextFromRichHtml(html: string): string {
  return normalizeText(
    convert(html, {
      decodeEntities: true,
      preserveNewlines: false,
      wordwrap: false,
      limits: {
        maxInputLength: MAX_EMAIL_HTML_INPUT_LENGTH,
        maxDepth: 25,
        maxChildNodes: MAX_EMAIL_CHILD_NODES,
      },
      selectors: [
        { selector: 'a', options: { ignoreHref: true } },
        { selector: 'p', format: 'inline' },
        { selector: 'h1', format: 'inline' },
        { selector: 'h2', format: 'inline' },
        { selector: 'h3', format: 'inline' },
        { selector: 'blockquote', format: 'inline' },
        { selector: 'br', format: 'skip' },
        { selector: 'hr', format: 'skip' },
        { selector: 'ul', format: 'inline' },
        { selector: 'ol', format: 'inline' },
        { selector: 'li', format: 'inline' },
      ],
    })
  );
}

function wrapRichEmailHtml(innerHtml: string): string {
  return `<div style="${EMAIL_CONTAINER_STYLE}">${innerHtml}</div>`;
}

export function prepareEmailContent(
  value: unknown,
  format: EmailBodyFormat = 'plain'
): PreparedEmailContent {
  if (typeof value !== 'string') {
    return { ok: false, error: 'Message body must be text' };
  }
  if (format !== 'plain' && format !== 'html') {
    return { ok: false, error: 'Choose a valid email body format' };
  }
  if (value.length > MAX_EMAIL_HTML_INPUT_LENGTH) {
    return { ok: false, error: 'Message markup is too large' };
  }

  if (format === 'plain') {
    const text = normalizeText(value);
    if (!hasMeaningfulText(text) || text.length > MAX_EMAIL_TEXT_LENGTH) {
      return {
        ok: false,
        error: 'Message body must be 1 to 20,000 text characters',
      };
    }
    return {
      ok: true,
      format,
      html: toEmailHtml(text),
      text,
      storageBody: text,
    };
  }

  const storageBody = sanitizeRichHtml(value);
  if (storageBody.length > MAX_EMAIL_HTML_INPUT_LENGTH) {
    return { ok: false, error: 'Sanitized message markup is too large' };
  }
  if (countHtmlElements(storageBody) > MAX_EMAIL_ELEMENT_COUNT) {
    return { ok: false, error: 'Message structure is too complex' };
  }
  const visibleText = visibleTextFromRichHtml(storageBody);
  const text = textFromRichHtml(storageBody);
  if (
    !hasMeaningfulText(visibleText) ||
    visibleText.length > MAX_EMAIL_TEXT_LENGTH
  ) {
    return {
      ok: false,
      error: 'Message body must be 1 to 20,000 text characters',
    };
  }

  return {
    ok: true,
    format,
    html: wrapRichEmailHtml(storageBody),
    text,
    storageBody,
  };
}

export function normalizeEmailSubject(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
