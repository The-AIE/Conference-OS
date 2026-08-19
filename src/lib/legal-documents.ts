/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Site-wide legal documents (#1108).
 *
 * OrganizationLegalDocument rows override the in-repo template pages at
 * /terms, /privacy, /cookies, /code-of-conduct, /accessibility, and /refunds.
 * Pure helpers live here so unit tests cover the fallback-vs-override branch
 * and docType uniqueness/lookup without a database.
 */

import type { OrganizationLegalDocument } from '@prisma/client';
import sanitizeHtml from 'sanitize-html';

/**
 * All document types the platform knows about, in admin display order.
 * Values match the Prisma `LegalDocType` enum (kept as a string union here so
 * this module stays free of Prisma runtime imports and is safe for client
 * components that only need labels/validation).
 */
export const LEGAL_DOC_TYPES = [
  'TERMS',
  'PRIVACY',
  'COOKIE',
  'CODE_OF_CONDUCT',
  'ACCESSIBILITY',
  'REFUNDS',
] as const;

export type LegalDocTypeValue = (typeof LEGAL_DOC_TYPES)[number];

export const LEGAL_DOC_META: Record<
  LegalDocTypeValue,
  { path: string; defaultTitle: string; shortLabel: string }
> = {
  TERMS: {
    path: '/terms',
    defaultTitle: 'Terms of Service',
    shortLabel: 'Terms of Service',
  },
  PRIVACY: {
    path: '/privacy',
    defaultTitle: 'Privacy Policy',
    shortLabel: 'Privacy Policy',
  },
  COOKIE: {
    path: '/cookies',
    defaultTitle: 'Cookie Policy',
    shortLabel: 'Cookie Policy',
  },
  CODE_OF_CONDUCT: {
    path: '/code-of-conduct',
    defaultTitle: 'Code of Conduct',
    shortLabel: 'Code of Conduct',
  },
  ACCESSIBILITY: {
    path: '/accessibility',
    defaultTitle: 'Accessibility Statement',
    shortLabel: 'Accessibility',
  },
  REFUNDS: {
    path: '/refunds',
    defaultTitle: 'Refunds & Transfers',
    shortLabel: 'Refunds & Transfers',
  },
};

export function isLegalDocType(value: string): value is LegalDocTypeValue {
  return (LEGAL_DOC_TYPES as readonly string[]).includes(value);
}

/**
 * A published override is usable only when body is non-empty after trim.
 * Unpublished or empty rows intentionally fall through to the template.
 */
export function isPublishedLegalDocument(
  doc: Pick<OrganizationLegalDocument, 'isPublished' | 'body'> | null | undefined
): boolean {
  if (!doc) return false;
  if (!doc.isPublished) return false;
  return doc.body.trim().length > 0;
}

/**
 * Document types that must be published and placeholder-free before an
 * organizer takes real registrations or payments (#1131).
 *
 * Required (gates taking money / collecting registrant PII):
 * - TERMS — clickwrap contract on every paid/free registration path
 * - PRIVACY — PII collection disclosure at signup
 * - REFUNDS — cancellation/refund disclosure when taking payment
 *
 * Recommended, not required: CODE_OF_CONDUCT, COOKIE, ACCESSIBILITY.
 */
export const REQUIRED_GO_LIVE_LEGAL_DOC_TYPES = [
  'TERMS',
  'PRIVACY',
  'REFUNDS',
] as const;

export type RequiredGoLiveLegalDocType =
  (typeof REQUIRED_GO_LIVE_LEGAL_DOC_TYPES)[number];

export type LegalDocumentStateInput = {
  docType: LegalDocTypeValue;
  isPublished: boolean;
  body: string;
};

export type LegalDocumentReadinessReason =
  | 'missing'
  | 'unpublished'
  | 'empty'
  | 'fallback'
  | 'placeholder'
  | 'ready';

export type LegalDocumentReadiness = {
  docType: LegalDocTypeValue;
  ready: boolean;
  reason: LegalDocumentReadinessReason;
  unresolvedPlaceholders: string[];
};

/**
 * Unreplaced legal tokens: `[ORGANISATION NAME]`, `[JURISDICTION]`, etc.
 *
 * Two passes, unioned in first-appearance order:
 * 1. Known starter-template tokens, matched even when used as a markdown
 *    link label (`[ORGANISATION NAME](/about)`), reference (`[JURISDICTION][law]`),
 *    or definition (`[TBD]: …`).
 * 2. Generic ALL-CAPS bracket tokens, excluding markdown inline-link labels
 *    (`[GDPR](/gdpr)`, `[FAQ](/faq)`), reference links (`[GDPR][ref]`), and
 *    CommonMark link definitions at line start with up to three leading
 *    spaces *and a destination* (`[GDPR]: https://...`). A bare `[TOKEN]:`
 *    with only whitespace after it on that line is not a definition and is
 *    still a placeholder (#1419). Mid-sentence `[TOKEN]:` is still a
 *    placeholder — CommonMark does not recognise a definition there (#1410).
 *
 * Stricter than CommonMark, deliberately: a 4-space-indented definition
 * (indented code), a definition inside a fenced code block, and a
 * destination that starts on the next line are all reported. Flagging a
 * placeholder that turns out to be code costs an operator one glance;
 * missing a real one ships it.
 */
const LEGAL_BRACKET_PLACEHOLDER_RE =
  /\[([A-Z][A-Z0-9]+(?:[ _-][A-Z0-9]+)*)\](?!\(|\[|(?<=(?:^|\n) {0,3}\[[A-Z][A-Z0-9]+(?:[ _-][A-Z0-9]+)*\]):(?=[ \t]*\S))/g;

/**
 * Fill-ins from the in-repo legal starter templates
 * (`terms-template-content.ts` and the public legal fallback pages), plus
 * `[EVENT NAME]` and `[TBD]`. Scanned without the markdown-link exemption.
 */
const KNOWN_LEGAL_PLACEHOLDERS = [
  '[ORGANISATION NAME]',
  '[JURISDICTION]',
  '[CONTACT EMAIL]',
  '[LIABILITY CAP AMOUNT]',
  '[ARBITRATION PROVIDER]',
  '[ARBITRATION SEAT]',
  '[POSTAL ADDRESS]',
  '[DPO OR REPRESENTATIVE DETAILS]',
  '[LIST OF KEY PROCESSORS]',
  '[TRANSFER SAFEGUARDS SUMMARY]',
  '[RETENTION \u2014 REGISTRATIONS]',
  '[RETENTION \u2014 MARKETING]',
  '[RETENTION \u2014 LOGS]',
  '[RETENTION \u2014 MEDIA]',
  '[SUPERVISORY AUTHORITY]',
  '[MINIMUM AGE]',
  '[ANALYTICS PROVIDER(S)]',
  '[COOKIE PREFERENCE URL OR UI LOCATION]',
  '[GPC / SIGNAL HANDLING]',
  '[ANALYTICS COOKIE MAX AGE]',
  '[LIST KEY VENDORS]',
  '[CONDUCT REPORT EMAIL]',
  '[LOCAL EMERGENCY NUMBER]',
  '[APPEALS PROCESS SUMMARY]',
  '[KNOWN ACCESSIBILITY LIMITATIONS]',
  '[SUPPORTED BROWSERS / AT]',
  '[VENUE ACCESSIBILITY SUMMARY]',
  '[PARKING / DROPOFF INFO]',
  '[ONSITE MOBILITY SUPPORT]',
  '[LIVE CAPTIONING DEFAULT \u2014 YES/NO/PARTIAL]',
  '[RECORDING / CAPTION TIMELINE]',
  '[ACCOMMODATION REQUEST DEADLINE]',
  '[RESPONSE TIMEFRAME]',
  '[ESCALATION CONTACT]',
  '[RELEVANT REGULATOR OR ADR]',
  '[REFUND WINDOW]',
  '[REFUND PROCESSING TIME]',
  '[FEE REFUND RULES]',
  '[NAME CHANGE DEADLINE]',
  '[NAME CHANGE FEE]',
  '[POSTPONEMENT OPT-OUT WINDOW]',
  '[POSTPONEMENT THRESHOLD]',
  '[EVENT NAME]',
  '[TBD]',
] as const;

const KNOWN_LEGAL_PLACEHOLDER_RE = new RegExp(
  [...KNOWN_LEGAL_PLACEHOLDERS]
    .sort((a, b) => b.length - a.length)
    .map((token) => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|'),
  'g'
);

/**
 * Distinctive phrases from the in-repo starter templates. A published body
 * that still contains these is the unmodified fallback, not a real policy.
 */
const UNMODIFIED_FALLBACK_MARKERS: readonly RegExp[] = [
  /these terms are a template/i,
  /this page is a starter template/i,
  /template\s+[—–-]\s+not legal advice/i,
  /have counsel adapt this document/i,
  /should not be treated as a finished, enforceable legal document/i,
];

/** Unique `[PLACEHOLDER]` tokens still sitting in `text`, in first-seen order. */
export function findUnresolvedLegalPlaceholders(text: string): string[] {
  const hits: Array<{ index: number; token: string }> = [];
  for (const pattern of [
    KNOWN_LEGAL_PLACEHOLDER_RE,
    LEGAL_BRACKET_PLACEHOLDER_RE,
  ]) {
    const re = new RegExp(pattern.source, 'g');
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      hits.push({ index: match.index, token: match[0] });
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const seen = new Set<string>();
  const found: string[] = [];
  for (const hit of hits) {
    if (!seen.has(hit.token)) {
      seen.add(hit.token);
      found.push(hit.token);
    }
  }
  return found;
}

export function isUnmodifiedLegalFallbackTemplate(body: string): boolean {
  return UNMODIFIED_FALLBACK_MARKERS.some((marker) => marker.test(body));
}

export function evaluateLegalDocumentReadiness(
  docType: LegalDocTypeValue,
  doc: Pick<LegalDocumentStateInput, 'isPublished' | 'body'> | null | undefined
): LegalDocumentReadiness {
  if (!doc) {
    return {
      docType,
      ready: false,
      reason: 'missing',
      unresolvedPlaceholders: [],
    };
  }
  if (!doc.isPublished) {
    return {
      docType,
      ready: false,
      reason: 'unpublished',
      unresolvedPlaceholders: findUnresolvedLegalPlaceholders(doc.body),
    };
  }
  if (doc.body.trim().length === 0) {
    return {
      docType,
      ready: false,
      reason: 'empty',
      unresolvedPlaceholders: [],
    };
  }
  const unresolvedPlaceholders = findUnresolvedLegalPlaceholders(doc.body);
  if (unresolvedPlaceholders.length > 0) {
    return {
      docType,
      ready: false,
      reason: 'placeholder',
      unresolvedPlaceholders,
    };
  }
  if (isUnmodifiedLegalFallbackTemplate(doc.body)) {
    return {
      docType,
      ready: false,
      reason: 'fallback',
      unresolvedPlaceholders: [],
    };
  }
  return {
    docType,
    ready: true,
    reason: 'ready',
    unresolvedPlaceholders: [],
  };
}

export function toLegalDocumentStateInputs(
  items: ReadonlyArray<{
    docType: LegalDocTypeValue;
    document: { isPublished: boolean; body: string } | null;
  }>
): LegalDocumentStateInput[] {
  const inputs: LegalDocumentStateInput[] = [];
  for (const item of items) {
    if (!item.document) continue;
    inputs.push({
      docType: item.docType,
      isPublished: item.document.isPublished,
      body: item.document.body,
    });
  }
  return inputs;
}

function joinEnglishList(items: readonly string[]): string {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function describeOneLegalReadiness(result: LegalDocumentReadiness): string {
  const label = LEGAL_DOC_META[result.docType].shortLabel;
  switch (result.reason) {
    case 'placeholder': {
      const token = result.unresolvedPlaceholders[0] ?? '[PLACEHOLDER]';
      return `Replace ${token} in ${label} before taking registrations.`;
    }
    case 'fallback':
      return `Replace the ConferenceOS template for ${label} — the published text is still the unmodified starter.`;
    case 'unpublished':
    case 'empty':
      return `Publish ${label} — a draft or empty page is not shown on the public site.`;
    case 'missing':
      return `Publish ${label} — the public page still shows the ConferenceOS template.`;
    case 'ready':
      return `${label} is published without unreplaced placeholders.`;
  }
}

/**
 * Aggregate readiness for the required go-live set. `done` is true only when
 * every required type exists, is published, is not the starter template, and
 * contains no `[PLACEHOLDER]` tokens.
 */
export function evaluateRequiredLegalDocumentsReadiness(
  documents: readonly LegalDocumentStateInput[]
): {
  done: boolean;
  description: string;
  results: LegalDocumentReadiness[];
} {
  const byType = new Map(documents.map((doc) => [doc.docType, doc]));
  const results = REQUIRED_GO_LIVE_LEGAL_DOC_TYPES.map((docType) =>
    evaluateLegalDocumentReadiness(docType, byType.get(docType))
  );
  const labels = results.map((r) => LEGAL_DOC_META[r.docType].shortLabel);
  const done = results.every((r) => r.ready);
  if (done) {
    return {
      done: true,
      description: `${joinEnglishList(labels)} are published without unreplaced placeholders.`,
      results,
    };
  }
  const allMissing = results.every((r) => r.reason === 'missing');
  if (allMissing) {
    return {
      done: false,
      description: `Publish ${joinEnglishList(labels)} so attendees are not sent to placeholder legal pages.`,
      results,
    };
  }
  return {
    done: false,
    description: results
      .filter((r) => !r.ready)
      .map(describeOneLegalReadiness)
      .join(' '),
    results,
  };
}

export type LegalDocumentSource =
  | {
      kind: 'override';
      title: string;
      body: string;
      /** ISO date (YYYY-MM-DD) for the shell "Last updated" line, if known. */
      lastUpdated: string | null;
    }
  | { kind: 'template' };

/**
 * Decide override vs template from a loaded row (or null).
 * Pure: no I/O. Template warning must appear only for `kind: 'template'`.
 */
export function resolveLegalDocumentSource(
  doc: Pick<
    OrganizationLegalDocument,
    'title' | 'body' | 'isPublished' | 'effectiveDate'
  > | null
): LegalDocumentSource {
  if (!isPublishedLegalDocument(doc) || !doc) {
    return { kind: 'template' };
  }
  return {
    kind: 'override',
    title: doc.title.trim() || 'Legal document',
    body: doc.body,
    lastUpdated: formatEffectiveDateIso(doc.effectiveDate),
  };
}

/** Format a Date as YYYY-MM-DD in UTC for the public shell. */
export function formatEffectiveDateIso(date: Date | null | undefined): string | null {
  if (!date) return null;
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface LegalDocumentFormInput {
  docType: string;
  title: string;
  body: string;
  effectiveDate: string | null;
  isPublished: boolean;
}

export type LegalDocumentFieldErrors = Partial<{
  docType: string;
  title: string;
  body: string;
  effectiveDate: string;
}>;

export function validateLegalDocumentInput(
  input: LegalDocumentFormInput
): LegalDocumentFieldErrors {
  const errors: LegalDocumentFieldErrors = {};

  if (!isLegalDocType(input.docType)) {
    errors.docType = 'Unknown document type.';
  }

  if (!input.title || input.title.trim() === '') {
    errors.title = 'A title is required.';
  } else if (input.title.trim().length > 200) {
    errors.title = 'Title must be 200 characters or fewer.';
  }

  if (!input.body || input.body.trim() === '') {
    errors.body = 'Body markdown is required.';
  } else if (input.body.length > 200_000) {
    errors.body = 'Body is too long (200,000 character limit).';
  }

  if (input.effectiveDate !== null && input.effectiveDate !== '') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveDate)) {
      errors.effectiveDate = 'Use YYYY-MM-DD for the effective date.';
    } else {
      const parsed = parseIsoDateOnly(input.effectiveDate);
      if (!parsed) {
        errors.effectiveDate = 'That date is not valid.';
      }
    }
  }

  return errors;
}

/** Parse YYYY-MM-DD as a UTC Date at midnight, or null if invalid. */
export function parseIsoDateOnly(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d
  ) {
    return null;
  }
  return date;
}

/**
 * Convert markdown to sanitized HTML for public legal pages.
 *
 * No markdown package is a project dependency. Escape first, apply a small
 * safe subset of CommonMark-style transforms, then sanitize-html. The public
 * page may only set innerHTML from this function's return value.
 */
export function markdownToSafeLegalHtml(markdown: string): string {
  const escaped = escapeHtml(markdown.replace(/\r\n/g, '\n'));
  const withBlocks = renderMarkdownBlocks(escaped);
  return sanitizeHtml(withBlocks, {
    allowedTags: [
      'p',
      'br',
      'strong',
      'em',
      'h2',
      'h3',
      'ul',
      'ol',
      'li',
      'a',
      'code',
      'blockquote',
      'hr',
    ],
    allowedAttributes: {
      a: ['href', 'rel', 'target'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { a: ['http', 'https', 'mailto'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', {
        rel: 'noopener noreferrer',
      }),
    },
  });
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Minimal block + inline markdown on already-escaped text.
 * Order: fenced code out, then headings/lists/paragraphs, then inline.
 */
function renderMarkdownBlocks(escaped: string): string {
  const lines = escaped.split('\n');
  const out: string[] = [];
  let i = 0;
  let inUl = false;
  let inOl = false;

  const closeLists = () => {
    if (inUl) {
      out.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      out.push('</ol>');
      inOl = false;
    }
  };

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (trimmed === '') {
      closeLists();
      i += 1;
      continue;
    }

    if (trimmed === '---' || trimmed === '***' || trimmed === '___') {
      closeLists();
      out.push('<hr />');
      i += 1;
      continue;
    }

    const h2 = /^##\s+(.+)$/.exec(trimmed);
    if (h2) {
      closeLists();
      out.push(`<h2>${renderInline(h2[1] ?? '')}</h2>`);
      i += 1;
      continue;
    }

    const h3 = /^###\s+(.+)$/.exec(trimmed);
    if (h3) {
      closeLists();
      out.push(`<h3>${renderInline(h3[1] ?? '')}</h3>`);
      i += 1;
      continue;
    }

    const ul = /^[-*]\s+(.+)$/.exec(trimmed);
    if (ul) {
      if (inOl) {
        out.push('</ol>');
        inOl = false;
      }
      if (!inUl) {
        out.push('<ul>');
        inUl = true;
      }
      out.push(`<li>${renderInline(ul[1] ?? '')}</li>`);
      i += 1;
      continue;
    }

    const ol = /^\d+\.\s+(.+)$/.exec(trimmed);
    if (ol) {
      if (inUl) {
        out.push('</ul>');
        inUl = false;
      }
      if (!inOl) {
        out.push('<ol>');
        inOl = true;
      }
      out.push(`<li>${renderInline(ol[1] ?? '')}</li>`);
      i += 1;
      continue;
    }

    closeLists();
    // Collect consecutive paragraph lines.
    const para: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const next = (lines[i] ?? '').trim();
      if (
        next === '' ||
        /^##\s+/.test(next) ||
        /^###\s+/.test(next) ||
        /^[-*]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        next === '---' ||
        next === '***' ||
        next === '___'
      ) {
        break;
      }
      para.push(next);
      i += 1;
    }
    out.push(`<p>${renderInline(para.join(' '))}</p>`);
  }

  closeLists();
  return out.join('\n');
}

/** Inline markdown on already-escaped text: code, bold, italic, links. */
function renderInline(text: string): string {
  let s = text;
  // Inline code first so markup inside code is not reinterpreted.
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Links: [label](url) — only http(s)/mailto after decode of entities in url.
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, url: string) => {
    const href = decodeBasicEntities(url).trim();
    if (!isSafeHref(href)) return label;
    return `<a href="${escapeHtmlAttr(href)}">${label}</a>`;
  });
  // Bold then italic (non-greedy).
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return s;
}

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isSafeHref(href: string): boolean {
  if (!href || href.length > 2048) return false;
  if (/[\u0000-\u001f\u007f]/.test(href)) return false;
  try {
    const parsed = new URL(href);
    return ['http:', 'https:', 'mailto:'].includes(parsed.protocol);
  } catch {
    // Allow same-origin relative paths for policy cross-links.
    return href.startsWith('/') && !href.startsWith('//');
  }
}
