/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  URL_FIELD_MAX_LENGTH,
  isValidUrlOrPath,
  urlFieldError,
  validateUrlFields,
} from '@/lib/url-field-guard';

describe('isValidUrlOrPath', () => {
  it('accepts absolute http(s) URLs', () => {
    expect(isValidUrlOrPath('https://example.com/logo.svg')).toBe(true);
    expect(isValidUrlOrPath('http://example.com')).toBe(true);
  });

  it('accepts site-relative paths by default', () => {
    expect(isValidUrlOrPath('/brand/space-jam-lockup.svg')).toBe(true);
  });

  it('rejects site-relative paths when allowSiteRelativePath is false', () => {
    expect(
      isValidUrlOrPath('/events/demo/logo.svg', { allowSiteRelativePath: false })
    ).toBe(false);
  });

  it('accepts empty (optional fields)', () => {
    expect(isValidUrlOrPath('')).toBe(true);
    expect(isValidUrlOrPath('   ')).toBe(true);
  });

  it('rejects data:, javascript:, protocol-relative, and bare hosts', () => {
    expect(isValidUrlOrPath('data:image/webp;base64,UklGRpzMAwBXRUJQVlA4')).toBe(
      false
    );
    expect(isValidUrlOrPath('javascript:alert(1)')).toBe(false);
    expect(isValidUrlOrPath('//example.com/logo.svg')).toBe(false);
    expect(isValidUrlOrPath('example.com')).toBe(false);
    expect(isValidUrlOrPath('not a url')).toBe(false);
  });
});

describe('urlFieldError (#1209 shared guard)', () => {
  it('accepts empty, https, and (by default) site-relative paths', () => {
    expect(urlFieldError('')).toBeUndefined();
    expect(urlFieldError('   ')).toBeUndefined();
    expect(urlFieldError('https://cdn.example.com/logo.webp')).toBeUndefined();
    expect(urlFieldError('/brand/logo.svg')).toBeUndefined();
  });

  it('names inlined data: images specifically so the organizer knows what to do', () => {
    const error = urlFieldError(
      'data:image/webp;base64,UklGRpzMAwBXRUJQVlA4IJDMAwCwq',
      { label: 'Banner URL', allowSiteRelativePath: false }
    );
    expect(error).toBeDefined();
    expect(error).toMatch(/inlined|data:/i);
    expect(error).toMatch(/Banner URL|https:\/\/|host/i);
  });

  it('rejects values longer than URL_FIELD_MAX_LENGTH before they can blow the server-action body', () => {
    const oversized = `https://cdn.example.com/${'a'.repeat(URL_FIELD_MAX_LENGTH)}`;
    expect(oversized.length).toBeGreaterThan(URL_FIELD_MAX_LENGTH);
    const error = urlFieldError(oversized, { label: 'Logo URL' });
    expect(error).toBeDefined();
    expect(error).toMatch(/URL|characters|inlined/i);
  });

  it('prefers the data: diagnosis over the length diagnosis for huge inlined images', () => {
    const hugeDataUri = `data:image/webp;base64,${'A'.repeat(50_000)}`;
    const error = urlFieldError(hugeDataUri, { label: 'Banner URL' });
    expect(error).toMatch(/inlined|data:/i);
  });

  it('rejects non-http schemes when site-relative paths are disallowed', () => {
    const error = urlFieldError('ftp://files.example.com/x', {
      label: 'Website URL',
      allowSiteRelativePath: false,
    });
    expect(error).toBeDefined();
    expect(error).toMatch(/https:\/\//i);
  });
});

describe('validateUrlFields', () => {
  it('returns only the bad keys with field-named messages', () => {
    const errors = validateUrlFields(
      {
        bannerUrl: 'data:image/png;base64,iVBORw0KGgo=',
        websiteUrl: 'https://example.com',
        linkedinUrl: 'not-a-url',
      },
      [
        { key: 'bannerUrl', label: 'Banner URL', allowSiteRelativePath: false },
        {
          key: 'websiteUrl',
          label: 'Website URL',
          allowSiteRelativePath: false,
        },
        {
          key: 'linkedinUrl',
          label: 'LinkedIn URL',
          allowSiteRelativePath: false,
        },
      ]
    );
    expect(errors.bannerUrl).toMatch(/inlined|data:/i);
    expect(errors.websiteUrl).toBeUndefined();
    expect(errors.linkedinUrl).toBeDefined();
  });

  it('returns an empty object for a fully valid bag', () => {
    expect(
      validateUrlFields(
        {
          bannerUrl: 'https://cdn.example.com/banner.webp',
          websiteUrl: '',
        },
        [
          {
            key: 'bannerUrl',
            label: 'Banner URL',
            allowSiteRelativePath: false,
          },
          {
            key: 'websiteUrl',
            label: 'Website URL',
            allowSiteRelativePath: false,
          },
        ]
      )
    ).toEqual({});
  });
});
