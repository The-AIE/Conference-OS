/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  CFP_INTEREST_PREFIX,
  emailFromInterestEntry,
  encodeInterestEntry,
  hasInterestEntry,
  interestEntryKind,
  isValidInterestEmail,
  normalizeInterestEmail,
  parseInterestKind,
} from '../../src/lib/event-interest';

describe('event-interest encoding (#26)', () => {
  it('normalizes and validates emails', () => {
    expect(normalizeInterestEmail('  Ada@Example.COM ')).toBe('ada@example.com');
    expect(isValidInterestEmail('ada@example.com')).toBe(true);
    expect(isValidInterestEmail('not-an-email')).toBe(false);
  });

  it('encodes save-the-date as plain email and CFP interest with prefix', () => {
    expect(encodeInterestEntry('save_the_date', 'Ada@Example.COM')).toBe(
      'ada@example.com'
    );
    expect(encodeInterestEntry('cfp_interest', 'Ada@Example.COM')).toBe(
      `${CFP_INTEREST_PREFIX}ada@example.com`
    );
  });

  it('detects kind and extracts email from entries', () => {
    expect(interestEntryKind('ada@example.com')).toBe('save_the_date');
    expect(interestEntryKind('cfp:ada@example.com')).toBe('cfp_interest');
    expect(emailFromInterestEntry('cfp:ada@example.com')).toBe('ada@example.com');
    expect(emailFromInterestEntry('ada@example.com')).toBe('ada@example.com');
  });

  it('checks presence per kind without cross-matching', () => {
    const entries = ['ada@example.com', 'cfp:bob@example.com'];
    expect(hasInterestEntry(entries, 'save_the_date', 'ada@example.com')).toBe(
      true
    );
    expect(hasInterestEntry(entries, 'cfp_interest', 'ada@example.com')).toBe(
      false
    );
    expect(hasInterestEntry(entries, 'cfp_interest', 'bob@example.com')).toBe(
      true
    );
    expect(hasInterestEntry(entries, 'save_the_date', 'bob@example.com')).toBe(
      false
    );
  });

  it('parses interest kind aliases from request body', () => {
    expect(parseInterestKind('cfp_interest')).toBe('cfp_interest');
    expect(parseInterestKind('cfp')).toBe('cfp_interest');
    expect(parseInterestKind('speaker')).toBe('cfp_interest');
    expect(parseInterestKind('save_the_date')).toBe('save_the_date');
    expect(parseInterestKind(undefined)).toBe('save_the_date');
  });
});
