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
  txPipelineFindUnique: vi.fn(),
  txPipelineCreate: vi.fn(),
  txStageFindMany: vi.fn(),
  txStageCreate: vi.fn(),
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
  ORGANIZATION_IMAGE_URL_FIELDS,
  ORGANIZATION_TEXT_FIELDS,
  ORGANIZATION_URL_FIELDS,
  ORGANIZATION_URL_MAX_LENGTH,
  classifyMissingOrganization,
  getOrCreateOrganization,
  getOrganization,
  isValidEmail,
  isValidUrlOrPath,
  normalizeOrganizationInput,
  organizationUrlFieldError,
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

  it('accepts schemeless bare domains that normalize to https on save (#1115)', () => {
    // Issue table: operators paste social URLs the way a browser shows them.
    expect(isValidUrlOrPath('https://www.facebook.com/AllThingsAI')).toBe(true);
    expect(isValidUrlOrPath('www.facebook.com/AllThingsAI')).toBe(true);
    expect(isValidUrlOrPath('facebook.com/allthingsai')).toBe(true);
    expect(isValidUrlOrPath('example.com')).toBe(true);
  });

  it('rejects malformed values and non-http protocols', () => {
    expect(isValidUrlOrPath('not a url')).toBe(false);
    expect(isValidUrlOrPath('javascript:alert(1)')).toBe(false);
    // Protocol-relative is ambiguous and a common paste error.
    expect(isValidUrlOrPath('//example.com/logo.svg')).toBe(false);
  });

  it('rejects data: URIs — Organization image columns store URLs, not inlined files (#1209)', () => {
    // The live bug: Banner/Logo held data:image/webp;base64,… which is not a
    // URL column value. Shape check must fail closed for data: so a short
    // inlined blob cannot sneak past as "valid" just because URL() parses it.
    expect(
      isValidUrlOrPath('data:image/webp;base64,UklGRpzMAwBXRUJQVlA4IJDMAwCwq')
    ).toBe(false);
    expect(isValidUrlOrPath('data:image/png;base64,iVBORw0KGgo=')).toBe(false);
  });
});

describe('organizationUrlFieldError (#1209)', () => {
  it('accepts empty, https, and site-relative paths', () => {
    expect(organizationUrlFieldError('')).toBeUndefined();
    expect(organizationUrlFieldError('   ')).toBeUndefined();
    expect(organizationUrlFieldError('https://cdn.example.com/logo.webp')).toBeUndefined();
    expect(organizationUrlFieldError('/brand/space-jam-lockup.svg')).toBeUndefined();
  });

  it('names inlined data: images specifically so the organizer knows what to do', () => {
    // Generic "enter a URL" is true but useless when the field already looks
    // like a URL and the real problem is base64 payload. Message must say
    // data:/inlined and point at hosting + https/path.
    const error = organizationUrlFieldError(
      'data:image/webp;base64,UklGRpzMAwBXRUJQVlA4IJDMAwCwq'
    );
    expect(error).toBeDefined();
    expect(error).toMatch(/inlined|data:/i);
    expect(error).toMatch(/https:\/\/|host/i);
  });

  it('rejects values longer than ORGANIZATION_URL_MAX_LENGTH before they can blow the server-action body', () => {
    // Next server actions default to a 1MB body limit. A multi-MB data URI
    // never reaches validateOrganizationInput on the server. Cap URL fields
    // well below that (2_048 chars — same as url-validation) so the pure
    // client pre-check can flag the field without posting.
    const oversized = `https://cdn.example.com/${'a'.repeat(ORGANIZATION_URL_MAX_LENGTH)}`;
    expect(oversized.length).toBeGreaterThan(ORGANIZATION_URL_MAX_LENGTH);
    const error = organizationUrlFieldError(oversized);
    expect(error).toBeDefined();
    expect(error).toMatch(/URL|characters|inlined/i);
  });

  it('prefers the data: diagnosis over the length diagnosis for huge inlined images', () => {
    // A realistic pasted WebP banner is both data: AND multi-MB. The recovery
    // step is "host it", not "shorten the string".
    const hugeDataUri = `data:image/webp;base64,${'A'.repeat(50_000)}`;
    const error = organizationUrlFieldError(hugeDataUri);
    expect(error).toMatch(/inlined|data:/i);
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
  it('includes markSvgUrl in the editable, URL, and image-URL contracts', () => {
    expect(ORGANIZATION_TEXT_FIELDS).toContain('markSvgUrl');
    expect(ORGANIZATION_URL_FIELDS).toContain('markSvgUrl');
    expect(ORGANIZATION_IMAGE_URL_FIELDS).toContain('markSvgUrl');
  });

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
        markSvgUrl: '/brand/space-jam-mark.svg',
        contactEmail: 'hello@example.com',
        xUrl: 'https://x.com/example',
      })
    ).toEqual({});
  });

  it('rejects backslash authority confusion in an organization image field', () => {
    const errors = validateOrganizationInput({
      name: 'Valid',
      logoUrl: '/\\evil.example/brand.svg',
    });

    expect(errors.logoUrl).toBeDefined();
  });

  it.each(['/\t/evil.example/brand.svg', '/\n/evil.example/brand.svg', '/\r/evil.example/brand.svg'])(
    'rejects stripped URL controls in an organization image field',
    (logoUrl) => {
      const errors = validateOrganizationInput({
        name: 'Valid',
        logoUrl,
      });

      expect(errors.logoUrl).toBeDefined();
    }
  );

  it('flags each bad URL field individually rather than failing wholesale', () => {
    const errors = validateOrganizationInput({
      name: 'Valid',
      linkedinUrl: 'nope not a url',
      youtubeUrl: 'https://youtube.com/@ok',
    });
    expect(errors.linkedinUrl).toBeDefined();
    expect(errors.youtubeUrl).toBeUndefined();
  });

  it('accepts schemeless bare-domain social URLs that will normalize on save (#1115)', () => {
    expect(
      validateOrganizationInput({
        name: 'Valid',
        facebookUrl: 'www.facebook.com/AllThingsAI',
        linkedinUrl: 'linkedin.com/company/example',
      })
    ).toEqual({});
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

  it('rejects inlined data: images on every image URL field with an actionable message (#1209)', () => {
    // logoUrl / faviconUrl / sizzlePosterUrl are URL columns. Pasting a
    // data:image/… base64 blob is the shape that made save fail silently
    // when the payload exceeded the 1MB server-action body limit.
    const dataUri = 'data:image/webp;base64,UklGRpzMAwBXRUJQVlA4IJDMAwCwq';
    for (const field of ORGANIZATION_IMAGE_URL_FIELDS) {
      const errors = validateOrganizationInput({ name: 'Valid', [field]: dataUri });
      expect(errors[field], `${field} must reject data: URIs`).toBeDefined();
      expect(errors[field]).toMatch(/inlined|data:/i);
    }
  });

  it('still accepts a realistic short https logo so a correct save is not blocked (#1209)', () => {
    expect(
      validateOrganizationInput({
        name: 'AI Space Jam',
        logoUrl: 'https://cdn.example.com/brand/banner.webp',
        markSvgUrl: '/brand/space-jam-mark.svg',
        faviconUrl: '/brand/space-jam-mark.svg',
        sizzlePosterUrl: 'https://cdn.example.com/poster.jpg',
      })
    ).toEqual({});
  });

  it('rejects an inlined data: sizzle video with an actionable message (#1212)', () => {
    const errors = validateOrganizationInput({
      name: 'Valid',
      sizzleVideoUrl: 'data:video/mp4;base64,AAAAIGZ0eXBpc29t',
    });
    expect(errors.sizzleVideoUrl).toBeDefined();
    expect(errors.sizzleVideoUrl).toMatch(/inlined|data:/i);
  });

  it('accepts hosted https sizzle URLs so a correct upload can be saved (#1212)', () => {
    expect(
      validateOrganizationInput({
        name: 'AI Space Jam',
        sizzleVideoUrl: 'https://utfs.io/f/sizzle-ok',
        sizzlePosterUrl: 'https://utfs.io/f/poster-ok',
      })
    ).toEqual({});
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

  it('promotes schemeless bare-domain social URLs to https:// on save (#1115)', () => {
    // Exact table from #1115.
    expect(
      normalizeOrganizationInput({
        name: 'AI Space Jam',
        facebookUrl: 'https://www.facebook.com/AllThingsAI',
      }).facebookUrl
    ).toBe('https://www.facebook.com/AllThingsAI');

    expect(
      normalizeOrganizationInput({
        name: 'AI Space Jam',
        facebookUrl: 'www.facebook.com/AllThingsAI',
      }).facebookUrl
    ).toBe('https://www.facebook.com/AllThingsAI');

    expect(
      normalizeOrganizationInput({
        name: 'AI Space Jam',
        facebookUrl: 'facebook.com/allthingsai',
      }).facebookUrl
    ).toBe('https://facebook.com/allthingsai');
  });

  it('leaves site-relative brand paths and already-schemed URLs alone', () => {
    const out = normalizeOrganizationInput({
      name: 'AI Space Jam',
      logoUrl: '/brand/space-jam-lockup.svg',
      markSvgUrl: ' marks.example.com/vector.svg ',
      linkedinUrl: 'https://linkedin.com/company/example',
    });
    expect(out.logoUrl).toBe('/brand/space-jam-lockup.svg');
    expect(out.markSvgUrl).toBe('https://marks.example.com/vector.svg');
    expect(out.linkedinUrl).toBe('https://linkedin.com/company/example');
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

  it('returns null when a column is missing (P2022 schema drift), instead of throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.organizationFindFirst.mockRejectedValue({ code: 'P2022' });
    await expect(getOrganization()).resolves.toBeNull();
    expect(warn).toHaveBeenCalled();
    expect(warn.mock.calls[0][0]).toContain('column');
    warn.mockRestore();
  });

  it('rethrows P2002 unique-constraint errors', async () => {
    mocks.organizationFindFirst.mockRejectedValue({ code: 'P2002' });
    await expect(getOrganization()).rejects.toMatchObject({ code: 'P2002' });
  });

  it('rethrows errors that have no code property', async () => {
    mocks.organizationFindFirst.mockRejectedValue({ message: 'unclassified failure' });
    await expect(getOrganization()).rejects.toMatchObject({ message: 'unclassified failure' });
  });

  it('rethrows errors that are neither a missing table nor a missing column', async () => {
    // A connection failure must not be silently swallowed as "no branding".
    mocks.organizationFindFirst.mockRejectedValue({ code: 'P1001' });
    await expect(getOrganization()).rejects.toMatchObject({ code: 'P1001' });
  });
});

describe('classifyMissingOrganization', () => {
  beforeEach(() => vi.clearAllMocks());

  it('resolves no-row when the probe finds nothing and does not throw', async () => {
    mocks.organizationFindFirst.mockResolvedValue(null);
    await expect(classifyMissingOrganization()).resolves.toBe('no-row');
  });

  it('resolves schema-mismatch when the probe throws P2021', async () => {
    mocks.organizationFindFirst.mockRejectedValue({ code: 'P2021' });
    await expect(classifyMissingOrganization()).resolves.toBe('schema-mismatch');
  });

  it('resolves schema-mismatch when the id-only probe finds a live row', async () => {
    // Simulates P2022: the caller's bare findFirst() already failed, but
    // select: { id: true } succeeds because id is never the missing column.
    mocks.organizationFindFirst.mockResolvedValue({ id: 'org-1' });
    await expect(classifyMissingOrganization()).resolves.toBe('schema-mismatch');
  });

  it('resolves schema-mismatch when the probe throws P2022', async () => {
    mocks.organizationFindFirst.mockRejectedValue({ code: 'P2022' });
    await expect(classifyMissingOrganization()).resolves.toBe('schema-mismatch');
  });

  it('rethrows unrelated probe errors such as P1001', async () => {
    mocks.organizationFindFirst.mockRejectedValue({ code: 'P1001' });
    await expect(classifyMissingOrganization()).rejects.toMatchObject({ code: 'P1001' });
  });
});

describe('getOrCreateOrganization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.txPipelineFindUnique.mockResolvedValue(null);
    mocks.txPipelineCreate.mockResolvedValue({ id: 'pipe-new' });
    mocks.txStageFindMany.mockResolvedValue([]);
    mocks.txStageCreate.mockImplementation(
      async ({ data }: { data: { key: string } }) => ({
        id: `stage-${data.key}`,
        key: data.key,
      })
    );
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) =>
      fn({
        organization: {
          findFirst: mocks.txFindFirst,
          create: mocks.txCreate,
        },
        crmPipeline: {
          findUnique: mocks.txPipelineFindUnique,
          create: mocks.txPipelineCreate,
        },
        crmPipelineStageDef: {
          findMany: mocks.txStageFindMany,
          create: mocks.txStageCreate,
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

  it('provisions the sponsor_deal pipeline when creating the organization', async () => {
    mocks.txFindFirst.mockResolvedValue(null);
    mocks.txCreate.mockResolvedValue({ id: 'org-new', name: 'ConferenceOS' });

    await getOrCreateOrganization();

    expect(mocks.txPipelineCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: 'org-new',
          key: 'sponsor_deal',
        }),
      })
    );
    expect(mocks.txStageCreate).toHaveBeenCalledTimes(7);
    const pipelineIds = mocks.txStageCreate.mock.calls.map(
      (call: Array<{ data: { pipelineId: string } }>) => call[0].data.pipelineId
    );
    expect(new Set(pipelineIds)).toEqual(new Set(['pipe-new']));
  });
});
