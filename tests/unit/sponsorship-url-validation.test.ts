/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  assetInputSchema,
  offerInputSchema,
  sponsorSignupSchema,
  virtualBoothInputSchema,
} from '@/lib/services/sponsorship';

describe('sponsorship URL schemas', () => {
  it('normalizes sponsor and virtual-booth links', () => {
    expect(
      sponsorSignupSchema.parse({
        companyName: 'Acme',
        website: ' https://acmecorp.io ',
        contactName: 'Ada',
        contactEmail: 'ada@acmecorp.io',
        logoUrl: 'https://cdn.acmecorp.io/acme.svg',
        tierId: 'tier-1',
      })
    ).toEqual(
      expect.objectContaining({
        website: 'https://acmecorp.io/',
        logoUrl: 'https://cdn.acmecorp.io/acme.svg',
      })
    );
    expect(
      virtualBoothInputSchema.parse({ videoUrl: ' https://video.acmecorp.io/demo ' })
        .videoUrl
    ).toBe('https://video.acmecorp.io/demo');
  });

  it.each([
    ['sponsor website', () => sponsorSignupSchema.safeParse({
      companyName: 'Acme',
      website: 'javascript:alert(1)',
      contactName: 'Ada',
      contactEmail: 'ada@acme.example',
      tierId: 'tier-1',
    })],
    ['offer', () => offerInputSchema.safeParse({ title: 'Deal', url: 'ftp://example.com' })],
    ['asset', () => assetInputSchema.safeParse({ url: 'data:text/plain,unsafe' })],
    ['sponsor logo', () => sponsorSignupSchema.safeParse({
      companyName: 'Acme',
      contactName: 'Ada',
      contactEmail: 'ada@acmecorp.io',
      logoUrl: 'data:image/png;base64,abc',
      tierId: 'tier-1',
    })],
  ])('rejects an unsafe %s URL', (_name, parse) => {
    expect(parse().success).toBe(false);
  });

  it('requires HTTPS for image assets but permits HTTP navigation assets', () => {
    expect(
      assetInputSchema.safeParse({
        kind: 'IMAGE',
        url: 'http://cdn.example.com/photo.png',
      }).success
    ).toBe(false);
    expect(
      assetInputSchema.parse({
        kind: 'LINK',
        url: 'http://downloads.example.com/guide',
      }).url
    ).toBe('http://downloads.example.com/guide');
  });

  it('rejects an overlong whitespace-only optional URL', () => {
    expect(
      virtualBoothInputSchema.safeParse({ videoUrl: ' '.repeat(2_049) }).success
    ).toBe(false);
  });
});
