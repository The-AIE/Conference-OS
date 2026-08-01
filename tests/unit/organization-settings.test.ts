/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  organizationFindFirst: vi.fn(),
  txFindFirst: vi.fn(),
  txCreate: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    organization: { findFirst: mocks.organizationFindFirst },
    // getOrCreateOrganization (#994) routes its find-then-create through
    // withSerializableRetry; the tx client here uses its OWN spies so a
    // test can assert the un-transacted root `organizationFindFirst`
    // above is never used by that path.
    $transaction: mocks.transaction,
  },
}));

import {
  ORGANIZATION_URL_FIELDS,
  getOrCreateOrganization,
  getOrganization,
  isValidEmail,
  isValidUrlOrPath,
  normalizeOrganizationInput,
  validateOrganizationInput,
} from '@/lib/organization';

describe('isValidUrlOrPath', () => {
  it('accepts absolute http(s) URLs', () => {
    expect(isValidUrlOrPath('https://example.com/logo.svg')).toBe(true);
    expect(isValidUrlOrPath('http://example.com')).toBe(true);
  });

  it('accepts site-relative paths, which is how the seeded defaults are stored', () => {
    // The seeder writes /brand/space-jam-lockup.svg. If the form rejected
    // that, the shipped defaults would be un-saveable through the UI.
    expect(isValidUrlOrPath('/brand/space-jam-lockup.svg')).toBe(true);
    expect(isValidUrlOrPath('/brand/space-jam-mark.svg')).toBe(true);
  });

  it('accepts empty, because every URL field is optional', () => {
    expect(isValidUrlOrPath('')).toBe(true);
    expect(isValidUrlOrPath('   ')).toBe(true);
  });

  it('rejects malformed values and non-http protocols', () => {
    expect(isValidUrlOrPath('not a url')).toBe(false);
    expect(isValidUrlOrPath('example.com')).toBe(false);
    expect(isValidUrlOrPath('javascript:alert(1)')).toBe(false);
    // Protocol-relative is ambiguous and a common paste error.
    expect(isValidUrlOrPath('//example.com/logo.svg')).toBe(false);
  });
});

describe('isValidEmail', () => {
  it('accepts a plausible address and an empty value', () => {
    expect(isValidEmail('hello@example.com')).toBe(true);
    expect(isValidEmail('')).toBe(true);
  });

  it('rejects obvious nonsense', () => {
    expect(isValidEmail('hello')).toBe(false);
    expect(isValidEmail('hello@')).toBe(false);
    expect(isValidEmail('hello@example')).toBe(false);
    expect(isValidEmail('a b@example.com')).toBe(false);
  });
});

describe('validateOrganizationInput', () => {
  it('requires a name', () => {
    expect(validateOrganizationInput({}).name).toBeDefined();
    expect(validateOrganizationInput({ name: '   ' }).name).toBeDefined();
    expect(validateOrganizationInput({ name: 'AI Space Jam' }).name).toBeUndefined();
  });

  it('returns no errors for a fully valid submission', () => {
    expect(
      validateOrganizationInput({
        name: 'AI Space Jam',
        logoUrl: '/brand/space-jam-lockup.svg',
        contactEmail: 'hello@example.com',
        xUrl: 'https://x.com/example',
      })
    ).toEqual({});
  });

  it('flags each bad URL field individually rather than failing wholesale', () => {
    const errors = validateOrganizationInput({
      name: 'Valid',
      linkedinUrl: 'nope',
      youtubeUrl: 'https://youtube.com/@ok',
    });
    expect(errors.linkedinUrl).toBeDefined();
    expect(errors.youtubeUrl).toBeUndefined();
  });

  it('validates every declared URL field', () => {
    for (const field of ORGANIZATION_URL_FIELDS) {
      const errors = validateOrganizationInput({ name: 'Valid', [field]: 'not a url' });
      expect(errors[field], `${field} should be validated`).toBeDefined();
    }
  });

  it('flags a bad email', () => {
    expect(validateOrganizationInput({ name: 'Valid', contactEmail: 'bad' }).contactEmail).toBeDefined();
  });
});

describe('normalizeOrganizationInput', () => {
  it('trims values and stores blanks as null', () => {
    const out = normalizeOrganizationInput({ name: '  AI Space Jam  ', tagline: '   ' });
    expect(out.name).toBe('AI Space Jam');
    expect(out.tagline).toBeNull();
  });

  it('never nulls the required name', () => {
    // name is required, so a blank must not be written as null — it would
    // violate the column and blow up at the database instead of in validation.
    expect('name' in normalizeOrganizationInput({ name: '   ' })).toBe(false);
  });

  it('ignores fields that were not submitted', () => {
    expect(normalizeOrganizationInput({ name: 'X' })).toEqual({ name: 'X' });
  });
});

describe('getOrganization', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns the row when one exists', async () => {
    mocks.organizationFindFirst.mockResolvedValue({ id: 'org-1', name: 'AI Space Jam' });
    await expect(getOrganization()).resolves.toMatchObject({ name: 'AI Space Jam' });
  });

  it('returns null when the table does not exist yet, instead of throwing', async () => {
    // The migration may not be applied. A fresh install has to render.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.organizationFindFirst.mockRejectedValue({ code: 'P2021' });
    await expect(getOrganization()).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('rethrows errors that are not a missing table', async () => {
    // A connection failure must not be silently swallowed as "no branding".
    mocks.organizationFindFirst.mockRejectedValue({ code: 'P1001' });
    await expect(getOrganization()).rejects.toMatchObject({ code: 'P1001' });
  });
});

describe('getOrCreateOrganization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        organization: {
          findFirst: mocks.txFindFirst,
          create: mocks.txCreate,
        },
      })
    );
  });

  it('returns the row when one exists, without ever calling create', async () => {
    mocks.txFindFirst.mockResolvedValue({ id: 'org-1', name: 'AI Space Jam' });

    await expect(getOrCreateOrganization()).resolves.toMatchObject({ name: 'AI Space Jam' });
    expect(mocks.txCreate).not.toHaveBeenCalled();
  });

  it('creates a default row when none exists', async () => {
    mocks.txFindFirst.mockResolvedValue(null);
    mocks.txCreate.mockResolvedValue({ id: 'org-new', name: 'ConferenceOS' });

    await expect(getOrCreateOrganization()).resolves.toMatchObject({ name: 'ConferenceOS' });
    expect(mocks.txCreate).toHaveBeenCalledWith({ data: { name: 'ConferenceOS' } });
  });

  it('routes the find-then-create through a SERIALIZABLE transaction, never the un-transacted root client (#994)', async () => {
    // getOrCreateOrganization has no production caller today (confirmed by
    // grep), but it is an exported accessor with the exact same singleton
    // race #994 describes for saveOrganization — a future caller must not
    // silently inherit the unguarded shape.
    mocks.txFindFirst.mockResolvedValue(null);
    mocks.txCreate.mockResolvedValue({ id: 'org-new', name: 'ConferenceOS' });

    await getOrCreateOrganization();

    expect(mocks.transaction).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ isolationLevel: expect.anything() })
    );
    expect(mocks.organizationFindFirst).not.toHaveBeenCalled();
  });
});
