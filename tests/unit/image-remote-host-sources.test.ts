/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { imageRemoteHostSources } from '@/lib/security-headers';

/**
 * #1116. next/image `remotePatterns` and CSP `img-src` are independent
 * allowlists; widening only the first serves every image with HTTP 200 and
 * still renders none of them. These cases mirror next.config.ts so the two
 * cannot drift into that state again.
 */
describe('imageRemoteHostSources', () => {
  it('returns nothing when unset or empty', () => {
    expect(imageRemoteHostSources(undefined)).toEqual([]);
    expect(imageRemoteHostSources('')).toEqual([]);
    expect(imageRemoteHostSources('   ,  ,')).toEqual([]);
  });

  it('accepts hostnames and emits https origins', () => {
    expect(imageRemoteHostSources('allthingsai-org.vercel.app')).toEqual([
      'https://allthingsai-org.vercel.app',
    ]);
    expect(imageRemoteHostSources('a.example.org, b.example.org')).toEqual([
      'https://a.example.org',
      'https://b.example.org',
    ]);
  });

  it('lowercases, because CSP host matching is case-sensitive', () => {
    expect(imageRemoteHostSources('Example.COM')).toEqual(['https://example.com']);
  });

  it('drops malformed entries rather than emitting a broken directive', () => {
    for (const bad of [
      '*.evil.com',
      'https://x.com',
      'x.com/path',
      'x.com:8443',
      'localhost',
      'trailing.dot.',
      'under_score.com',
    ]) {
      expect(imageRemoteHostSources(bad), bad).toEqual([]);
    }
  });

  it('refuses bare IP literals', () => {
    for (const ip of [
      '169.254.169.254',
      '127.0.0.1',
      '0.0.0.0',
      '10.0.0.1',
      '255.255.255.255',
      '1.2.3.4',
      '01.02.03.04', // leading zeros — ambiguous octal/decimal, reject regardless
    ]) {
      expect(imageRemoteHostSources(ip), ip).toEqual([]);
    }
  });

  it('refuses IPv6 literals (rejected by the hostname regex, not the IPv4 check)', () => {
    for (const ip of ['::1', 'fe80::1', '2001:db8::1']) {
      expect(imageRemoteHostSources(ip), ip).toEqual([]);
    }
  });

  it('does not misclassify numeric-looking hostnames as IPv4', () => {
    // 4 dot-separated labels but an octet out of range, or too many labels —
    // must NOT be rejected as an IP (that would be an availability bug, not
    // a security one, but still wrong).
    expect(imageRemoteHostSources('999.example.org')).toEqual([
      'https://999.example.org',
    ]);
    expect(imageRemoteHostSources('1.2.3.4.example.org')).toEqual([
      'https://1.2.3.4.example.org',
    ]);
  });

  it('keeps valid entries when mixed with invalid ones', () => {
    expect(imageRemoteHostSources('good.example.org,*.bad,127.0.0.1,Other.Example.ORG')).toEqual([
      'https://good.example.org',
      'https://other.example.org',
    ]);
  });
});
