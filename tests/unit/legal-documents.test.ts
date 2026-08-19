/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  LEGAL_DOC_META,
  LEGAL_DOC_TYPES,
  REQUIRED_GO_LIVE_LEGAL_DOC_TYPES,
  evaluateLegalDocumentReadiness,
  evaluateRequiredLegalDocumentsReadiness,
  findUnresolvedLegalPlaceholders,
  formatEffectiveDateIso,
  isLegalDocType,
  isPublishedLegalDocument,
  isUnmodifiedLegalFallbackTemplate,
  markdownToSafeLegalHtml,
  parseIsoDateOnly,
  resolveLegalDocumentSource,
  toLegalDocumentStateInputs,
  validateLegalDocumentInput,
} from '@/lib/legal-documents';

describe('legal docType inventory and lookup (#1108)', () => {
  it('lists every public legal route once, with a unique path', () => {
    expect(LEGAL_DOC_TYPES).toEqual([
      'TERMS',
      'PRIVACY',
      'COOKIE',
      'CODE_OF_CONDUCT',
      'ACCESSIBILITY',
      'REFUNDS',
    ]);

    const paths = LEGAL_DOC_TYPES.map((t) => LEGAL_DOC_META[t].path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths).toEqual([
      '/terms',
      '/privacy',
      '/cookies',
      '/code-of-conduct',
      '/accessibility',
      '/refunds',
    ]);
  });

  it('accepts only known docType enum values', () => {
    expect(isLegalDocType('TERMS')).toBe(true);
    expect(isLegalDocType('PRIVACY')).toBe(true);
    expect(isLegalDocType('terms')).toBe(false);
    expect(isLegalDocType('EULA')).toBe(false);
    expect(isLegalDocType('')).toBe(false);
  });
});

describe('resolveLegalDocumentSource — fallback vs override (#1108)', () => {
  const base = {
    title: 'All Things AI Terms',
    body: '## Agreement\n\nThese are the real terms for this install.',
    isPublished: true,
    effectiveDate: new Date(Date.UTC(2026, 7, 1)),
  };

  it('uses the real body when the document is present and published', () => {
    const source = resolveLegalDocumentSource(base);
    expect(source.kind).toBe('override');
    if (source.kind !== 'override') return;
    expect(source.title).toBe('All Things AI Terms');
    expect(source.body).toContain('These are the real terms for this install.');
    expect(source.body).not.toContain('[ORGANISATION NAME]');
    expect(source.body).not.toContain('These Terms are a template');
    expect(source.lastUpdated).toBe('2026-08-01');
  });

  it('falls back to the template when the document is absent', () => {
    expect(resolveLegalDocumentSource(null)).toEqual({ kind: 'template' });
  });

  it('falls back to the template when the document is unpublished', () => {
    const source = resolveLegalDocumentSource({
      ...base,
      isPublished: false,
    });
    expect(source).toEqual({ kind: 'template' });
  });

  it('falls back to the template when the body is empty or whitespace', () => {
    expect(
      resolveLegalDocumentSource({ ...base, body: '' })
    ).toEqual({ kind: 'template' });
    expect(
      resolveLegalDocumentSource({ ...base, body: '   \n\t  ' })
    ).toEqual({ kind: 'template' });
  });

  it('isPublishedLegalDocument matches the override gate', () => {
    expect(isPublishedLegalDocument(base)).toBe(true);
    expect(isPublishedLegalDocument(null)).toBe(false);
    expect(isPublishedLegalDocument({ ...base, isPublished: false })).toBe(false);
    expect(isPublishedLegalDocument({ ...base, body: '  ' })).toBe(false);
  });
});

describe('markdownToSafeLegalHtml', () => {
  it('renders headings, lists, links, and emphasis without leaking script tags', () => {
    const html = markdownToSafeLegalHtml(
      [
        '## 1. Agreement',
        '',
        'These are the **real** terms for *this* install.',
        '',
        '- First bullet',
        '- Second with [Privacy](/privacy)',
        '',
        'Contact `legal@example.com`.',
        '',
        '<script>alert(1)</script>',
        '',
        '[Bad](javascript:alert(1))',
      ].join('\n')
    );

    expect(html).toContain('<h2>1. Agreement</h2>');
    expect(html).toContain('<strong>real</strong>');
    expect(html).toContain('<em>this</em>');
    expect(html).toContain('<ul>');
    expect(html).toContain('<li>First bullet</li>');
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('<code>legal@example.com</code>');
    expect(html).not.toContain('<script');
    expect(html).not.toContain('javascript:');
    // Escaped angle brackets from the raw script line must not reintroduce tags.
    expect(html).not.toMatch(/<script[\s>]/i);
  });

  it('never emits template-warning language from real override markdown', () => {
    const html = markdownToSafeLegalHtml(
      '## Agreement\n\nOur published policy for Acme Events.'
    );
    expect(html).toContain('Our published policy for Acme Events.');
    expect(html).not.toContain('Template — not legal advice');
    expect(html).not.toContain('[ORGANISATION NAME]');
    expect(html).not.toContain('have counsel adapt');
  });
});

describe('validateLegalDocumentInput', () => {
  it('requires a known docType, title, and body', () => {
    expect(validateLegalDocumentInput({
      docType: 'NOPE',
      title: '',
      body: '',
      effectiveDate: null,
      isPublished: true,
    })).toMatchObject({
      docType: expect.any(String),
      title: expect.any(String),
      body: expect.any(String),
    });

    expect(
      validateLegalDocumentInput({
        docType: 'TERMS',
        title: 'Terms',
        body: '## Hello',
        effectiveDate: '2026-08-01',
        isPublished: true,
      })
    ).toEqual({});
  });

  it('rejects malformed effective dates', () => {
    const errors = validateLegalDocumentInput({
      docType: 'PRIVACY',
      title: 'Privacy',
      body: 'text',
      effectiveDate: '08/01/2026',
      isPublished: true,
    });
    expect(errors.effectiveDate).toBeDefined();
  });
});

describe('legal go-live readiness (#1131)', () => {
  it('requires Terms, Privacy, and Refunds — the documents that gate taking money', () => {
    expect(REQUIRED_GO_LIVE_LEGAL_DOC_TYPES).toEqual([
      'TERMS',
      'PRIVACY',
      'REFUNDS',
    ]);
  });

  it('finds unreplaced [PLACEHOLDER] tokens and ignores mixed-case markdown links', () => {
    const tokens = findUnresolvedLegalPlaceholders(
      'Operated by [ORGANISATION NAME] in [JURISDICTION]. See [Privacy Policy](/privacy).'
    );
    expect(tokens).toEqual(['[ORGANISATION NAME]', '[JURISDICTION]']);
  });

  it('does not treat an ALL-CAPS inline-link label as an unresolved placeholder (#1401)', () => {
    expect(
      findUnresolvedLegalPlaceholders('See our [FAQ](/faq) for details.')
    ).toEqual([]);
    expect(
      findUnresolvedLegalPlaceholders(
        'Rights under [CCPA](/ccpa) and [GDPR](/gdpr) apply.'
      )
    ).toEqual([]);
  });

  it('still flags genuine ALL-CAPS legal placeholders (#1401)', () => {
    expect(findUnresolvedLegalPlaceholders('[ORGANISATION NAME]')).toEqual([
      '[ORGANISATION NAME]',
    ]);
    expect(findUnresolvedLegalPlaceholders('[JURISDICTION]')).toEqual([
      '[JURISDICTION]',
    ]);
    expect(
      findUnresolvedLegalPlaceholders(
        '[EVENT NAME] is operated by [ORGANISATION NAME]'
      )
    ).toEqual(['[EVENT NAME]', '[ORGANISATION NAME]']);
  });

  it('flags placeholders next to ALL-CAPS markdown links (#1401)', () => {
    expect(
      findUnresolvedLegalPlaceholders(
        '[ORGANISATION NAME] complies with [GDPR](/gdpr).'
      )
    ).toEqual(['[ORGANISATION NAME]']);
  });

  it('does not treat reference-link labels or link definitions as placeholders (#1401)', () => {
    expect(
      findUnresolvedLegalPlaceholders('Rights under [GDPR][gdpr-ref] apply.')
    ).toEqual([]);
    expect(
      findUnresolvedLegalPlaceholders('[GDPR]: https://gdpr.eu/')
    ).toEqual([]);
  });

  it('flags a mid-sentence generic [TOKEN]: as an unresolved placeholder (#1410)', () => {
    // Vacuity: [WIDGET SKU] is not in KNOWN_LEGAL_PLACEHOLDERS. Known tokens
    // used as markdown link labels are still flagged; this token as a link is
    // clean, so the colon case exercises LEGAL_BRACKET_PLACEHOLDER_RE only.
    expect(findUnresolvedLegalPlaceholders('[WIDGET SKU](/x)')).toEqual([]);
    expect(
      findUnresolvedLegalPlaceholders(
        'The Service is operated by [WIDGET SKU]: the operator of record.'
      )
    ).toEqual(['[WIDGET SKU]']);
  });

  it('still ignores a CommonMark link definition at line start (#1410)', () => {
    expect(
      findUnresolvedLegalPlaceholders('[WIDGET SKU]: https://example.com')
    ).toEqual([]);
    expect(
      findUnresolvedLegalPlaceholders('   [WIDGET SKU]: https://example.com')
    ).toEqual([]);
  });

  it('flags a line-start [TOKEN]: with no destination as unresolved (#1419)', () => {
    // Vacuity: [INVOICE PREFIX] is not in KNOWN_LEGAL_PLACEHOLDERS. Known
    // tokens are caught by the first pass even when the colon lookahead is
    // wrong; this token as a markdown link is clean, so a bare `[TOKEN]:`
    // exercises LEGAL_BRACKET_PLACEHOLDER_RE only.
    expect(findUnresolvedLegalPlaceholders('[INVOICE PREFIX](/x)')).toEqual([]);
    expect(findUnresolvedLegalPlaceholders('[INVOICE PREFIX]:')).toEqual([
      '[INVOICE PREFIX]',
    ]);
    expect(findUnresolvedLegalPlaceholders('[INVOICE PREFIX]:   ')).toEqual([
      '[INVOICE PREFIX]',
    ]);
    expect(
      findUnresolvedLegalPlaceholders('[INVOICE PREFIX]:\nSee the invoice.')
    ).toEqual(['[INVOICE PREFIX]']);
  });

  it('still ignores a line-start [TOKEN]: that has a destination (#1419)', () => {
    expect(
      findUnresolvedLegalPlaceholders('[INVOICE PREFIX]: https://example.com')
    ).toEqual([]);
    expect(
      findUnresolvedLegalPlaceholders('   [INVOICE PREFIX]: https://example.com')
    ).toEqual([]);
    expect(
      findUnresolvedLegalPlaceholders('[INVOICE PREFIX]: <https://example.com>')
    ).toEqual([]);
  });

  it('flags known placeholders used as markdown link labels (#1401)', () => {
    expect(
      findUnresolvedLegalPlaceholders('[ORGANISATION NAME](/about)')
    ).toEqual(['[ORGANISATION NAME]']);
    expect(
      findUnresolvedLegalPlaceholders('[JURISDICTION][law]')
    ).toEqual(['[JURISDICTION]']);
    expect(
      findUnresolvedLegalPlaceholders('[TBD]: text')
    ).toEqual(['[TBD]']);
  });

  it('does not treat unrelated ALL-CAPS acronym links as known placeholders (#1401)', () => {
    expect(findUnresolvedLegalPlaceholders('[GDPR](/gdpr)')).toEqual([]);
    expect(findUnresolvedLegalPlaceholders('[CCPA][ref]')).toEqual([]);
  });

  it('unions known linked tokens with generic placeholders in first-seen order (#1401)', () => {
    expect(
      findUnresolvedLegalPlaceholders(
        '[CUSTOM FIELD] then [ORGANISATION NAME](/about) then [CUSTOM FIELD] and [TBD]: later'
      )
    ).toEqual(['[CUSTOM FIELD]', '[ORGANISATION NAME]', '[TBD]']);
  });

  it('detects the unmodified ConferenceOS fallback template', () => {
    expect(
      isUnmodifiedLegalFallbackTemplate(
        'These Terms are a template. Have counsel adapt this document for your install.'
      )
    ).toBe(true);
    expect(
      isUnmodifiedLegalFallbackTemplate(
        'All Things AI Terms of Service for registered attendees.'
      )
    ).toBe(false);
  });

  it('classifies missing, unpublished, empty, fallback, placeholder, and ready', () => {
    expect(evaluateLegalDocumentReadiness('TERMS', null).reason).toBe('missing');
    expect(
      evaluateLegalDocumentReadiness('PRIVACY', {
        isPublished: false,
        body: 'Draft privacy text.',
      }).reason
    ).toBe('unpublished');
    expect(
      evaluateLegalDocumentReadiness('REFUNDS', {
        isPublished: true,
        body: '   ',
      }).reason
    ).toBe('empty');
    expect(
      evaluateLegalDocumentReadiness('PRIVACY', {
        isPublished: true,
        body: 'Policy for [ORGANISATION NAME].',
      })
    ).toMatchObject({
      ready: false,
      reason: 'placeholder',
      unresolvedPlaceholders: ['[ORGANISATION NAME]'],
    });
    expect(
      evaluateLegalDocumentReadiness('TERMS', {
        isPublished: true,
        body: 'These Terms are a template. Have counsel adapt this document.',
      }).reason
    ).toBe('fallback');
    expect(
      evaluateLegalDocumentReadiness('TERMS', {
        isPublished: true,
        body: 'All Things AI Terms of Service.',
      })
    ).toMatchObject({ ready: true, reason: 'ready' });
  });

  it('aggregates required types: all missing, placeholder, and complete', () => {
    const none = evaluateRequiredLegalDocumentsReadiness([]);
    expect(none.done).toBe(false);
    expect(none.description).toMatch(/Terms of Service/);
    expect(none.description).toMatch(/Privacy Policy/);
    expect(none.description).toMatch(/Refunds/);

    const placeholder = evaluateRequiredLegalDocumentsReadiness([
      { docType: 'TERMS', isPublished: true, body: 'ATA terms.' },
      {
        docType: 'PRIVACY',
        isPublished: true,
        body: 'Policy for [ORGANISATION NAME].',
      },
      { docType: 'REFUNDS', isPublished: true, body: 'Full refunds until 30 days out.' },
    ]);
    expect(placeholder.done).toBe(false);
    expect(placeholder.description).toContain('[ORGANISATION NAME]');
    expect(placeholder.description).toContain('Privacy Policy');

    const ready = evaluateRequiredLegalDocumentsReadiness([
      { docType: 'TERMS', isPublished: true, body: 'ATA terms.' },
      { docType: 'PRIVACY', isPublished: true, body: 'ATA privacy policy.' },
      { docType: 'REFUNDS', isPublished: true, body: 'Full refunds until 30 days out.' },
    ]);
    expect(ready.done).toBe(true);
    expect(ready.description).toMatch(/without unreplaced placeholders/);
  });

  it('maps admin list rows to state inputs, dropping unset types', () => {
    expect(
      toLegalDocumentStateInputs([
        {
          docType: 'TERMS',
          document: { isPublished: true, body: 'ATA terms.' },
        },
        { docType: 'PRIVACY', document: null },
      ])
    ).toEqual([{ docType: 'TERMS', isPublished: true, body: 'ATA terms.' }]);
  });
});

describe('legal mustache tokens (#1129)', () => {
  it('does not treat a resolved {{REFUND_DEADLINE}} as an unpublished placeholder', async () => {
    const { unpublishedLegalTemplateTokenError } = await import(
      '@/lib/ticket-refund-deadline'
    );
    const body = 'Transfers close on {{REFUND_DEADLINE}}.';
    expect(
      unpublishedLegalTemplateTokenError(body, {
        REFUND_DEADLINE: 'February 15, 2026',
      })
    ).toBeUndefined();
  });

  it('blocks publish when {{REFUND_DEADLINE}} cannot resolve', async () => {
    const { unpublishedLegalTemplateTokenError } = await import(
      '@/lib/ticket-refund-deadline'
    );
    const error = unpublishedLegalTemplateTokenError(
      'Transfers close on {{REFUND_DEADLINE}}.',
      { REFUND_DEADLINE: null }
    );
    expect(error).toMatch(/Unsubstituted template tokens cannot be published/);
    expect(error).toMatch(/\{\{REFUND_DEADLINE\}\}/);
  });
});

describe('date helpers', () => {
  it('parseIsoDateOnly and formatEffectiveDateIso round-trip UTC calendar days', () => {
    const parsed = parseIsoDateOnly('2026-08-06');
    expect(parsed).not.toBeNull();
    expect(formatEffectiveDateIso(parsed)).toBe('2026-08-06');
    expect(parseIsoDateOnly('2026-02-30')).toBeNull();
    expect(parseIsoDateOnly('not-a-date')).toBeNull();
  });
});
