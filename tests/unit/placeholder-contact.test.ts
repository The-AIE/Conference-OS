/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isPlaceholderEmail,
  isPlaceholderUrl,
  publicContactEmail,
  publicWebsiteUrl,
} from '@/lib/placeholder-contact';

describe('placeholder-contact', () => {
  it('flags RFC 2606 and demo@…example emails', () => {
    expect(isPlaceholderEmail('demo@ai-space-jam.example')).toBe(true);
    expect(isPlaceholderEmail('sponsors@example.com')).toBe(true);
    expect(isPlaceholderEmail('a@example.org')).toBe(true);
    expect(isPlaceholderEmail('demo@foo.test')).toBe(true);
    expect(isPlaceholderEmail(null)).toBe(true);
    expect(isPlaceholderEmail('')).toBe(true);
  });

  it('allows plausible non-placeholder emails', () => {
    expect(isPlaceholderEmail('sponsors@ai-space-jam.demo')).toBe(false);
    expect(isPlaceholderEmail('hello@theaienterprise.io')).toBe(false);
  });

  it('flags example.com websites and allows non-reserved hosts', () => {
    expect(isPlaceholderUrl('https://example.com')).toBe(true);
    expect(isPlaceholderUrl('https://example.com/mars')).toBe(true);
    expect(isPlaceholderUrl('https://mars-colonization.demo')).toBe(false);
    expect(isPlaceholderUrl(null)).toBe(true);
  });

  it('returns null for public helpers when placeholder', () => {
    expect(publicContactEmail('demo@ai-space-jam.example')).toBeNull();
    expect(publicContactEmail('sponsors@ai-space-jam.demo')).toBe(
      'sponsors@ai-space-jam.demo'
    );
    expect(publicWebsiteUrl('https://example.com/x')).toBeNull();
    expect(publicWebsiteUrl('mars-colonization.demo')).toBe(
      'https://mars-colonization.demo'
    );
  });
});

it('intentionally omits the reserved Orbital Summit contact from public prospectus and PDF CTAs', () => {
  const source = readFileSync('scripts/seed-orbital-summit-2026.ts', 'utf8');
  const contact = source.match(/supportEmail: "([^"]+)"/)?.[1];
  expect(contact).toBe('sponsors@orbital-summit.example.invalid');
  expect(publicContactEmail(contact)).toBeNull();
  expect(readFileSync('docs/user/event-setup-how-to.md', 'utf8')).toContain('Orbital Summit uses a reserved fictional support email. Public prospectus pages and PDFs intentionally omit its contact email and contact CTA; configure a real organizer contact before using these surfaces for a live event.');
});
