/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it } from 'vitest';
import {
  URL_FIELD_MAX_LENGTH,
  isSchemelessBareDomain,
  isServerActionBodySizeError,
  isValidUrlOrPath,
  normalizeSchemelessBareDomain,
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

  it('accepts schemeless bare domains (#1115)', () => {
    expect(isValidUrlOrPath('https://www.facebook.com/ExampleConf')).toBe(true);
    expect(isValidUrlOrPath('www.facebook.com/ExampleConf')).toBe(true);
    expect(isValidUrlOrPath('facebook.com/exampleconf')).toBe(true);
    expect(isValidUrlOrPath('example.com')).toBe(true);
  });

  it('rejects data:, javascript:, protocol-relative, and free text', () => {
    expect(isValidUrlOrPath('data:image/webp;base64,UklGRpzMAwBXRUJQVlA4')).toBe(
      false
    );
    expect(isValidUrlOrPath('javascript:alert(1)')).toBe(false);
    expect(isValidUrlOrPath('//example.com/logo.svg')).toBe(false);
    expect(isValidUrlOrPath('not a url')).toBe(false);
  });

  it.each([
    ['/\\evil.example/logo.svg', 'https://evil.example/logo.svg', false],
    ['/\\\\evil.example/logo.svg', 'https://evil.example/logo.svg', false],
    ['/brand\\logo.svg', 'https://site.test/brand/logo.svg', false],
    ['\\\\evil.example/logo.svg', 'https://evil.example/logo.svg', false],
    ['/%5cevil.example/logo.svg', 'https://site.test/%5cevil.example/logo.svg', true],
    ['/%5C%5Cevil.example/logo.svg', 'https://site.test/%5C%5Cevil.example/logo.svg', true],
    ['/%2F%2Fevil.example/logo.svg', 'https://site.test/%2F%2Fevil.example/logo.svg', true],
  ])(
    'matches browser authority handling for %s',
    (value, resolvedUrl, expected) => {
      expect(new URL(value, 'https://site.test/page').href).toBe(resolvedUrl);
      expect(isValidUrlOrPath(value)).toBe(expected);
    }
  );

  it('rejects literal backslashes in absolute and schemeless URLs', () => {
    expect(isValidUrlOrPath('https:\\\\evil.example/logo.svg')).toBe(false);
    expect(isValidUrlOrPath('example.com\\logo.svg')).toBe(false);
    expect(isSchemelessBareDomain('example.com\\logo.svg')).toBe(false);
    expect(normalizeSchemelessBareDomain('example.com\\logo.svg')).toBe(
      'example.com\\logo.svg'
    );
  });

  it.each([
    ['/\t/evil.example/logo.svg', 'https://evil.example/logo.svg', false],
    ['/\n/evil.example/logo.svg', 'https://evil.example/logo.svg', false],
    ['/\r/evil.example/logo.svg', 'https://evil.example/logo.svg', false],
    ['/brand\nlogo.svg', 'https://site.test/brandlogo.svg', false],
    ['/%09evil.example/logo.svg', 'https://site.test/%09evil.example/logo.svg', true],
    ['/%0Aevil.example/logo.svg', 'https://site.test/%0Aevil.example/logo.svg', true],
    ['/%0Devil.example/logo.svg', 'https://site.test/%0Devil.example/logo.svg', true],
  ])(
    'rejects stripped URL controls without rejecting encoded path data for %s',
    (value, resolvedUrl, expected) => {
      expect(new URL(value, 'https://site.test/page').href).toBe(resolvedUrl);
      expect(isValidUrlOrPath(value)).toBe(expected);
    }
  );

  it('keeps schemeless normalization closed to embedded URL controls', () => {
    const value = 'example.com/\nevil';
    expect(isSchemelessBareDomain(value)).toBe(false);
    expect(normalizeSchemelessBareDomain(value)).toBe(value);
    expect(isValidUrlOrPath('https://example.com/\npath')).toBe(false);
  });
});

describe('schemeless bare domain helpers (#1115)', () => {
  it('detects and normalizes host/path pastes without a scheme', () => {
    expect(isSchemelessBareDomain('www.facebook.com/ExampleConf')).toBe(true);
    expect(isSchemelessBareDomain('facebook.com/exampleconf')).toBe(true);
    expect(normalizeSchemelessBareDomain('www.facebook.com/ExampleConf')).toBe(
      'https://www.facebook.com/ExampleConf'
    );
    expect(normalizeSchemelessBareDomain('facebook.com/exampleconf')).toBe(
      'https://facebook.com/exampleconf'
    );
  });

  it('does not rewrite already-schemed or site-relative values', () => {
    expect(isSchemelessBareDomain('https://www.facebook.com/ExampleConf')).toBe(
      false
    );
    expect(isSchemelessBareDomain('/brand/logo.svg')).toBe(false);
    expect(
      normalizeSchemelessBareDomain('https://www.facebook.com/ExampleConf')
    ).toBe('https://www.facebook.com/ExampleConf');
    expect(normalizeSchemelessBareDomain('/brand/logo.svg')).toBe(
      '/brand/logo.svg'
    );
  });

  it('rejects userinfo-shaped values (email-like strings are not bare domains)', () => {
    expect(isSchemelessBareDomain('person@example.com')).toBe(false);
    expect(isSchemelessBareDomain('person:secret@example.com')).toBe(false);
    expect(normalizeSchemelessBareDomain('person@example.com')).toBe(
      'person@example.com'
    );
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

  it('rejects a short URL padded with whitespace past the max (raw length is what the wire sees)', () => {
    // Guard used to trim first, so ~1.1 MB of padding + a short https URL
    // returned undefined while the raw form field still exceeded the body limit.
    const shortUrl = 'https://cdn.example.com/logo.webp';
    const padded = shortUrl + ' '.repeat(1_100_000);
    expect(padded.length).toBeGreaterThan(1_100_000);
    expect(padded.trim().length).toBeLessThanOrEqual(URL_FIELD_MAX_LENGTH);
    const error = urlFieldError(padded, { label: 'Logo URL' });
    expect(error).toBeDefined();
    expect(error).toMatch(/URL|characters|inlined/i);
  });

  it('prefers the data: diagnosis over the length diagnosis for huge inlined images', () => {
    const hugeDataUri = `data:image/webp;base64,${'A'.repeat(50_000)}`;
    const error = urlFieldError(hugeDataUri, { label: 'Banner URL' });
    expect(error).toMatch(/inlined|data:/i);
  });

  it('rejects a data: CTA href even when site-relative paths are allowed (public page heroCtaHref)', () => {
    // Public page CTA accepts /events/…/register paths but must still block
    // multi-MB data: values that recreate the transport failure (#1209).
    const error = urlFieldError(
      `data:text/html;base64,${'A'.repeat(4_000)}`,
      { label: 'Primary CTA link', allowSiteRelativePath: true }
    );
    expect(error).toBeDefined();
    expect(error).toMatch(/inlined|data:/i);
  });

  it('accepts a site-relative CTA path when allowSiteRelativePath is true', () => {
    expect(
      urlFieldError('/events/demo/register', {
        label: 'Primary CTA link',
        allowSiteRelativePath: true,
      })
    ).toBeUndefined();
  });

  it.each([
    ['http', 'http://tickets.example.org/event', true],
    ['https', 'https://tickets.example.org/event', false],
    ['site-relative', '/events/demo/register', false],
    ['malformed', 'not a URL', true],
    ['unsafe scheme', 'javascript:alert(1)', true],
  ])('enforces the primary CTA HTTPS-or-site-relative editor contract for %s', (_case, value, hasError) => {
    const error = urlFieldError(value, {
      label: 'Primary CTA link',
      allowSiteRelativePath: true,
      requireHttps: true,
    });
    expect(Boolean(error)).toBe(hasError);
    if (hasError) expect(error).toMatch(/HTTPS|https:\/\//i);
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

describe('isServerActionBodySizeError (#1209 shared matcher)', () => {
  it('matches genuine body-size / 413 transport signals', () => {
    expect(isServerActionBodySizeError('Body exceeded 1 MB limit')).toBe(true);
    expect(isServerActionBodySizeError('HTTP 413 Payload Too Large')).toBe(true);
    expect(isServerActionBodySizeError('Request body too large')).toBe(true);
    expect(isServerActionBodySizeError('payload is too large for this action')).toBe(
      true
    );
  });

  it('does not treat stale-deployment "Failed to find Server Action" as an image error', () => {
    // Event Details previously used a broad /body|…|Failed to find Server Action/
    // matcher and told organizers to fix an image field that was fine.
    expect(
      isServerActionBodySizeError('Failed to find Server Action "abc123".')
    ).toBe(false);
    expect(
      isServerActionBodySizeError('Failed to find Server Action for this form.')
    ).toBe(false);
  });

  it('does not match unrelated errors that merely contain the word body', () => {
    expect(isServerActionBodySizeError('Invalid request body shape')).toBe(false);
    expect(isServerActionBodySizeError('Could not save. Please try again.')).toBe(
      false
    );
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
