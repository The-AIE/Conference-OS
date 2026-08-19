/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1408 — the Terms of Service a buyer reads at checkout and the Terms of
 * Service stored as their acceptance evidence must be the same document.
 *
 * Headings below are the independent sensor: they are not imported from the
 * snapshot source. Deleting a heading from TERMS_TEMPLATE_SECTIONS must turn
 * this file red.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TermsTemplateFallback } from '@/app/(public)/terms/terms-template-fallback';
import {
  TERMS_OF_SERVICE_TEMPLATE_TEXT,
  TERMS_TEMPLATE_DOCUMENT_UPDATED_AT,
  TERMS_TEMPLATE_LAST_UPDATED,
} from '@/lib/terms-template-content';

const TERMS_PAGE_PATH = join(
  process.cwd(),
  'src/app/(public)/terms/page.tsx'
);

/**
 * Independent expected headings — the public page as of 2026-08-10, including
 * the three clauses that previously existed only on the rendered page.
 * Do not derive this list from TERMS_TEMPLATE_SECTIONS.
 */
const REQUIRED_PUBLIC_HEADINGS = [
  '1. Agreement',
  '2. Eligibility and accounts',
  '3. Ticket purchase and registration',
  '4. Event changes by the organiser',
  '5. Cancellation by the organiser (individual registrations)',
  '6. Force majeure',
  '7. Assumption of risk',
  '8. Acceptable use',
  '9. Photography, audio, and video',
  '10. Intellectual property',
  '11. Third-party services',
  '12. Disclaimers',
  '13. Limitation of liability',
  '14. Indemnity',
  '15. Changes to these Terms',
  '16. Dispute resolution; arbitration and class-action waiver',
  '17. Governing law and contact',
] as const;

function headingsFromHtml(html: string): string[] {
  return [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((match) => match[1]);
}

function pageFallbackLastUpdated(source: string): string | null {
  const literal = source.match(
    /fallbackLastUpdated=["'](\d{4}-\d{2}-\d{2})["']/
  );
  if (literal) return literal[1];
  if (/fallbackLastUpdated=\{TERMS_TEMPLATE_LAST_UPDATED\}/.test(source)) {
    return TERMS_TEMPLATE_LAST_UPDATED;
  }
  return null;
}

describe('terms template snapshot parity (#1408)', () => {
  it('snapshot text contains every section heading the public page renders', () => {
    const html = renderToStaticMarkup(
      createElement(TermsTemplateFallback, {})
    );
    const pageHeadings = headingsFromHtml(html);

    expect(pageHeadings).toEqual([...REQUIRED_PUBLIC_HEADINGS]);
    expect(pageHeadings).toHaveLength(17);
    expect(pageHeadings).toContain('6. Force majeure');
    expect(pageHeadings).toContain('7. Assumption of risk');
    expect(pageHeadings).toContain(
      '16. Dispute resolution; arbitration and class-action waiver'
    );

    for (const heading of pageHeadings) {
      expect(TERMS_OF_SERVICE_TEMPLATE_TEXT).toContain(heading);
    }
  });

  it('TERMS_TEMPLATE_DOCUMENT_UPDATED_AT agrees with the page fallbackLastUpdated', () => {
    const pageSource = readFileSync(TERMS_PAGE_PATH, 'utf8');
    const pageDate = pageFallbackLastUpdated(pageSource);

    expect(pageDate).toBeTruthy();
    expect(pageDate).toBe(TERMS_TEMPLATE_LAST_UPDATED);
    expect(TERMS_TEMPLATE_DOCUMENT_UPDATED_AT.toISOString()).toBe(
      `${TERMS_TEMPLATE_LAST_UPDATED}T00:00:00.000Z`
    );
    expect(TERMS_TEMPLATE_DOCUMENT_UPDATED_AT.toISOString().slice(0, 10)).toBe(
      pageDate
    );
  });
});
