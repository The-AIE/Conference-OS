/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  resolveOrganisationNameDisplay,
  TermsTemplateFallback,
} from '@/app/(public)/terms/terms-template-fallback';

describe('resolveOrganisationNameDisplay (#20 legal entity)', () => {
  it('returns the placeholder when legalEntityName is unset or blank', () => {
    expect(resolveOrganisationNameDisplay(undefined)).toEqual({
      kind: 'placeholder',
    });
    expect(resolveOrganisationNameDisplay(null)).toEqual({
      kind: 'placeholder',
    });
    expect(resolveOrganisationNameDisplay('')).toEqual({ kind: 'placeholder' });
    expect(resolveOrganisationNameDisplay('   \t  ')).toEqual({
      kind: 'placeholder',
    });
  });

  it('returns the trimmed value when legalEntityName is set', () => {
    expect(resolveOrganisationNameDisplay('Acme Events LLC')).toEqual({
      kind: 'value',
      value: 'Acme Events LLC',
    });
    expect(resolveOrganisationNameDisplay('  Acme Events LLC  ')).toEqual({
      kind: 'value',
      value: 'Acme Events LLC',
    });
  });
});

describe('TermsTemplateFallback — legalEntityName substitution (#20)', () => {
  it('keeps the [ORGANISATION NAME] placeholder when legalEntityName is unset', () => {
    const html = renderToStaticMarkup(
      createElement(TermsTemplateFallback, {})
    );
    expect(html).toContain('[ORGANISATION NAME]');
    // Three occurrences in the template (agreement, liability, indemnity).
    expect(html.split('[ORGANISATION NAME]').length - 1).toBe(3);
    expect(html).toContain('<code>[ORGANISATION NAME]</code>');
  });

  it('substitutes the actual legalEntityName for every organisation placeholder', () => {
    // Generic test value only — not a real seller-of-record for any install.
    const name = 'Example Legal Entity Name';
    const html = renderToStaticMarkup(
      createElement(TermsTemplateFallback, { legalEntityName: name })
    );
    expect(html).not.toContain('[ORGANISATION NAME]');
    expect(html.split(name).length - 1).toBe(3);
    expect(html).toContain(
      `operated by ${name} (&quot;we&quot;, &quot;us&quot;, or`
    );
  });

  it('treats whitespace-only legalEntityName as unset (placeholder stays)', () => {
    const html = renderToStaticMarkup(
      createElement(TermsTemplateFallback, { legalEntityName: '   ' })
    );
    expect(html).toContain('<code>[ORGANISATION NAME]</code>');
  });

  it('includes the three added clauses with renumbered subsequent sections', () => {
    const html = renderToStaticMarkup(
      createElement(TermsTemplateFallback, {})
    );
    expect(html).toContain('<h2>6. Force majeure</h2>');
    expect(html).toContain('<h2>7. Assumption of risk</h2>');
    expect(html).toContain(
      '<h2>16. Dispute resolution; arbitration and class-action waiver</h2>'
    );
    expect(html).toContain('<h2>17. Governing law and contact</h2>');
    // Former §6–§14 shifted by +2 for force majeure + assumption of risk;
    // governing law shifted by +3 after arbitration insert.
    expect(html).toContain('<h2>8. Acceptable use</h2>');
    expect(html).toContain('<h2>13. Limitation of liability</h2>');
    expect(html).toContain('<h2>15. Changes to these Terms</h2>');
    // Counsel-disclaimer tone for arbitration — not a drop-in clause.
    expect(html).toContain('not a drop-in enforceable clause');
    expect(html).toContain('[ARBITRATION PROVIDER]');
    expect(html).toContain('[ARBITRATION SEAT]');
  });
});
