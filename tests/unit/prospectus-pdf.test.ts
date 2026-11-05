/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  PDF_MAX_LINE_CHARS,
  renderProspectusPdf,
  wrapLine,
  type ProspectusPdfInput,
} from '@/lib/prospectus-pdf';

describe('wrapLine', () => {
  it('leaves a short line untouched', () => {
    expect(wrapLine('Gold — $25,000')).toEqual(['Gold — $25,000']);
  });

  it('wraps a long description so every line fits the page width', () => {
    const long = 'word '.repeat(200).trim(); // ~999 chars
    const out = wrapLine(long);
    expect(out.length).toBeGreaterThan(1);
    for (const line of out) expect(line.length).toBeLessThanOrEqual(PDF_MAX_LINE_CHARS);
    // No content is dropped.
    expect(out.join(' ').replace(/\s+/g, ' ')).toBe(long);
  });

  it('hard-breaks a single over-long token (e.g. a URL)', () => {
    const url = `https://example.com/${'a'.repeat(300)}`;
    const out = wrapLine(url);
    for (const line of out) expect(line.length).toBeLessThanOrEqual(PDF_MAX_LINE_CHARS);
    expect(out.join('')).toContain('example.com');
  });

  it('preserves bullet indentation on continuation lines', () => {
    const bullet = `  - Opt-in leads: ${'lead '.repeat(60).trim()}`;
    const out = wrapLine(bullet);
    expect(out.length).toBeGreaterThan(1);
    expect(out[0].startsWith('  - ')).toBe(true);
    for (const line of out.slice(1)) expect(line.startsWith('    ')).toBe(true);
    for (const line of out) expect(line.length).toBeLessThanOrEqual(PDF_MAX_LINE_CHARS);
  });
});

describe('renderProspectusPdf', () => {
  const longDescription = 'sponsorship benefit detail '.repeat(80).trim(); // ~2100 chars, no special chars

  const input: ProspectusPdfInput = {
    eventName: 'Example Conf 2027',
    brandColor: '#3a6ea5',
    supportEmail: 'sponsors@example.com',
    showAvailability: true,
    tiers: [
      {
        name: 'Platinum',
        priceCents: 50_000_00,
        description: longDescription,
        maxSponsors: 1,
        soldCount: 0,
        benefits: [
          { name: 'Opt-in leads', quantity: null, description: longDescription },
        ],
      },
    ],
    addOns: [
      { name: 'Workshop Track', priceCents: 12_000_00, description: longDescription, inventory: 4, soldCount: 0 },
    ],
    benefitNames: ['Opt-in leads'],
    matrix: { Platinum: { 'Opt-in leads': 'planned' } },
  };

  it('emits a valid PDF', () => {
    const buf = renderProspectusPdf(input);
    expect(buf.subarray(0, 5).toString('binary')).toBe('%PDF-');
    expect(buf.toString('binary')).toContain('%%EOF');
  });

  it('never emits a text line wider than the page (no clipped content)', () => {
    const pdf = renderProspectusPdf(input).toString('binary');
    // Operands are plain ASCII here (no escaped parens), so operand length
    // equals the rendered line length.
    const operands = [...pdf.matchAll(/\(([^()]*)\) Tj/g)].map((m) => m[1]);
    expect(operands.length).toBeGreaterThan(0);
    for (const op of operands) {
      expect(op.length).toBeLessThanOrEqual(PDF_MAX_LINE_CHARS);
    }
  });
});
