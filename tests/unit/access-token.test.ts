/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ACCESS_TOKEN_HEX_LENGTH,
  generateAccessToken,
  isCryptoAccessTokenShape,
} from '@/lib/access-token';

const root = path.resolve(__dirname, '../..');

describe('generateAccessToken (#507)', () => {
  it('returns 64-char lowercase hex (256-bit crypto secret)', () => {
    const token = generateAccessToken();
    expect(token).toHaveLength(ACCESS_TOKEN_HEX_LENGTH);
    expect(isCryptoAccessTokenShape(token)).toBe(true);
    // cuid() tokens start with "c" and mix alphanumerics of variable length —
    // crypto tokens must not look like that shape.
    expect(token).not.toMatch(/^c[a-z0-9]{20,28}$/i);
  });

  it('produces unique values across many samples (unpredictable)', () => {
    const n = 200;
    const set = new Set<string>();
    for (let i = 0; i < n; i += 1) {
      set.add(generateAccessToken());
    }
    expect(set.size).toBe(n);
  });

  it('rejects cuid-shaped and short tokens as crypto shape', () => {
    expect(isCryptoAccessTokenShape('clxyz0123456789abcdefgh')).toBe(false);
    expect(isCryptoAccessTokenShape('')).toBe(false);
    expect(isCryptoAccessTokenShape('deadbeef')).toBe(false);
    expect(
      isCryptoAccessTokenShape('g'.repeat(ACCESS_TOKEN_HEX_LENGTH))
    ).toBe(false);
  });
});

describe('invoice/group create sites set crypto accessToken (#507)', () => {
  const groupActions = readFileSync(
    path.join(
      root,
      'src/app/(public)/events/[eventSlug]/register/group/actions.ts'
    ),
    'utf8'
  );
  const registerActions = readFileSync(
    path.join(
      root,
      'src/app/(public)/events/[eventSlug]/register/actions.ts'
    ),
    'utf8'
  );

  it('group order create sets accessToken via generateAccessToken()', () => {
    expect(groupActions).toMatch(/import\s*\{\s*generateAccessToken\s*\}/);
    expect(groupActions).toMatch(/accessToken:\s*generateAccessToken\(\)/);
  });

  it('group invoice nested create sets accessToken via generateAccessToken()', () => {
    // Nested invoice create under group checkout
    expect(groupActions).toMatch(
      /invoice:\s*\{[\s\S]*create:\s*\{[\s\S]*accessToken:\s*generateAccessToken\(\)/
    );
  });

  it('individual registration invoice create sets accessToken', () => {
    expect(registerActions).toMatch(/import\s*\{\s*generateAccessToken\s*\}/);
    expect(registerActions).toMatch(
      /invoice:\s*\{[\s\S]*create:\s*\{[\s\S]*accessToken:\s*generateAccessToken\(\)/
    );
  });

  it('lookups still use accessToken field (no primary-key swap)', () => {
    const pdfRoute = readFileSync(
      path.join(root, 'src/app/api/invoices/[token]/pdf/route.ts'),
      'utf8'
    );
    const checkout = readFileSync(
      path.join(root, 'src/app/api/checkout/group/route.ts'),
      'utf8'
    );
    expect(pdfRoute).toMatch(/where:\s*\{\s*accessToken:\s*token\s*\}/);
    expect(checkout).toMatch(/where:\s*\{\s*accessToken\s*\}/);
    // Primary keys remain cuid()-backed ids in schema
    const schema = readFileSync(
      path.join(root, 'prisma/schema.prisma'),
      'utf8'
    );
    expect(schema).toMatch(
      /model TicketInvoice \{[\s\S]*?id\s+String\s+@id\s+@default\(cuid\(\)\)/
    );
    expect(schema).toMatch(
      /model GroupOrder \{[\s\S]*?id\s+String\s+@id\s+@default\(cuid\(\)\)/
    );
    expect(schema).toMatch(
      /model TicketInvoice \{[\s\S]*?accessToken\s+String\s+@unique/
    );
    expect(schema).toMatch(
      /model GroupOrder \{[\s\S]*?accessToken\s+String\s+@unique/
    );
  });
});
