/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  EMAIL_TRIM_CHARACTERS,
  callerHasVerifiedEmail,
  normalizeEmail,
  normalizePersonName,
  personNameKey,
} from '@/lib/people/normalize';

describe('callerHasVerifiedEmail (#2001)', () => {
  const ada = {
    email: 'ada@personal.example',
    verifiedEmails: ['ada@personal.example', 'ada@work.example'],
  };

  it('accepts the verified primary and any verified secondary email', () => {
    expect(callerHasVerifiedEmail(ada, 'ada@personal.example')).toBe(true);
    expect(callerHasVerifiedEmail(ada, '  Ada@Work.EXAMPLE ')).toBe(true);
  });

  it('rejects an address the account has not verified', () => {
    // Unverified addresses never reach verifiedEmails (identity/clerk.ts).
    const primaryOnly = { email: 'ada@personal.example', verifiedEmails: ['ada@personal.example'] };
    expect(callerHasVerifiedEmail(primaryOnly, 'ada@work.example')).toBe(false);
    expect(callerHasVerifiedEmail(ada, 'grace@example.com')).toBe(false);
  });

  it('rejects a match on the unverified primary slot', () => {
    // The adapter leaves email undefined when the primary is unverified.
    expect(
      callerHasVerifiedEmail({ email: undefined, verifiedEmails: ['ada@work.example'] }, 'ada@personal.example')
    ).toBe(false);
  });

  it('is false with no actor, no submitted email, or no verified emails', () => {
    expect(callerHasVerifiedEmail(null, 'ada@work.example')).toBe(false);
    expect(callerHasVerifiedEmail(undefined, 'ada@work.example')).toBe(false);
    expect(callerHasVerifiedEmail(ada, null)).toBe(false);
    expect(callerHasVerifiedEmail(ada, '   ')).toBe(false);
    expect(callerHasVerifiedEmail({ email: null, verifiedEmails: [] }, 'ada@work.example')).toBe(false);
    expect(callerHasVerifiedEmail({}, 'ada@work.example')).toBe(false);
  });
});

describe('EMAIL_TRIM_CHARACTERS (#2001)', () => {
  it('is exactly the set String.prototype.trim removes, for every BMP code point', () => {
    const trimSet = new Set(EMAIL_TRIM_CHARACTERS);
    expect(trimSet.size).toBe(EMAIL_TRIM_CHARACTERS.length);
    const mismatches: string[] = [];
    for (let cp = 0; cp <= 0xffff; cp += 1) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue; // lone surrogates
      const character = String.fromCharCode(cp);
      if ((character.trim() === '') !== trimSet.has(character)) {
        mismatches.push(`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
      }
    }
    expect(mismatches).toEqual([]);
  });
});

describe('normalizeEmail (#2001)', () => {
  it('trims and lowercases', () => {
    expect(normalizeEmail('  Mark@Example.COM ')).toBe('mark@example.com');
  });

  it('trims tabs, line breaks, NBSP and BOM but keeps an interior space', () => {
    expect(normalizeEmail('\tJane@Example.com\r\n')).toBe('jane@example.com');
    expect(normalizeEmail(' jane@example.com\uFEFF')).toBe('jane@example.com');
    expect(normalizeEmail('jane @example.com')).toBe('jane @example.com');
  });

  it.each(['', '   ', null, undefined])('returns null for %j', (value) => {
    expect(normalizeEmail(value)).toBeNull();
  });
});

describe('normalizePersonName (#2001)', () => {
  it('treats "Mark R. Hinkle" and "Mark Hinkle" as the same person', () => {
    expect(normalizePersonName('Mark R. Hinkle')).toBe('mark hinkle');
    expect(normalizePersonName('Mark R. Hinkle')).toBe(normalizePersonName('Mark Hinkle'));
    expect(normalizePersonName('mark r hinkle')).toBe('mark hinkle');
  });

  it('collapses whitespace and case', () => {
    expect(normalizePersonName('  MARK \t  hinkle ')).toBe('mark hinkle');
  });

  it('keeps real middle names and two-token names', () => {
    expect(normalizePersonName('Mary Ann Smith')).toBe('mary ann smith');
    expect(normalizePersonName('J. Smith')).toBe('j. smith');
  });

  it.each(['', '  ', null, undefined])('returns null for %j', (value) => {
    expect(normalizePersonName(value)).toBeNull();
  });

  it('builds the same key from split first/last fields', () => {
    expect(personNameKey('Mark R.', 'Hinkle')).toBe('mark hinkle');
    expect(personNameKey(null, 'Hinkle')).toBe('hinkle');
    expect(personNameKey(' ', null)).toBeNull();
  });
});
