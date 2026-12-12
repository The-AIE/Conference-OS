/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CFP_MAX_CO_PRESENTERS,
  CFP_URL_MAX_LENGTH,
  cfpEventIdSchema,
  cfpRequestIdSchema,
  cfpSubmissionSchema,
  createCfpRequestId,
  matchesCfpRequestId,
  parseCfpCoPresenters,
  serializeCfpCoPresenters,
} from '@/lib/cfp-validation';
import { RECORDING_RELEASE_REQUIRED_MESSAGE } from '@/lib/recording-release-consent';

const validProposal = {
  firstName: ' Ada ',
  lastName: ' Lovelace ',
  email: ' ada@example.com ',
  bio: 'B'.repeat(50),
  photoUrl: 'https://example.com/ada.jpg',
  organization: 'Analytical Engines',
  jobTitle: 'Mathematician',
  linkedinUrl: 'https://www.linkedin.com/in/ada',
  talkTitle: 'Computing beyond arithmetic',
  talkAbstract: 'A'.repeat(100),
  talkFormat: 'SESSION' as const,
  talkLevel: 'ALL_LEVELS' as const,
  trackPreference: 'track-ai',
  travelNeeds: false,
  recordingRelease: true as const,
};

describe('shared CFP validation', () => {
  it('trims and normalizes valid client/server input', () => {
    const parsed = cfpSubmissionSchema.parse({
      ...validProposal,
      organization: '  Analytical Engines  ',
      websiteUrl: ' https://example.com ',
    });

    expect(parsed).toEqual(
      expect.objectContaining({
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        organization: 'Analytical Engines',
        websiteUrl: 'https://example.com/',
        recordingRelease: true,
      })
    );
  });

  it.each(['photoUrl', 'organization', 'jobTitle', 'linkedinUrl'])(
    'requires the speaker detail %s',
    (field) => {
      expect(
        cfpSubmissionSchema.safeParse({ ...validProposal, [field]: '' }).success
      ).toBe(false);
      const without = { ...validProposal } as Record<string, unknown>;
      delete without[field];
      expect(cfpSubmissionSchema.safeParse(without).success).toBe(false);
    }
  );

  it('rejects missing or false recording/photo release (#795)', () => {
    expect(
      cfpSubmissionSchema.safeParse({ ...validProposal, recordingRelease: false }).success
    ).toBe(false);
    const without = { ...validProposal } as Record<string, unknown>;
    delete without.recordingRelease;
    const result = cfpSubmissionSchema.safeParse(without);
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message);
      expect(messages.some((m) => m.includes(RECORDING_RELEASE_REQUIRED_MESSAGE) || m.includes('recording'))).toBe(
        true
      );
    }
  });

  it.each([
    ['unknown key', { unexpectedAdminFlag: true }],
    ['short bio', { bio: 'too short' }],
    ['long first name', { firstName: 'x'.repeat(101) }],
    ['short title', { talkTitle: 'no' }],
    ['long abstract', { talkAbstract: 'x'.repeat(20_001) }],
    ['invalid format', { talkFormat: 'WEBINAR' }],
    ['invalid level', { talkLevel: 'EXPERT' }],
    ['invalid shirt size', { shirtSize: 'XXXL' }],
  ])('rejects bounded or enum-invalid data: %s', (_name, override) => {
    expect(cfpSubmissionSchema.safeParse({ ...validProposal, ...override }).success).toBe(false);
  });

  it.each([
    'ftp://example.com/file',
    'data:text/plain,hello',
    'javascript:alert(1)',
    '/relative/path',
    'https://',
    'https://user:password@example.com/watch',
  ])('rejects an unsafe or malformed URL without throwing: %s', (websiteUrl) => {
    expect(() => cfpSubmissionSchema.safeParse({ ...validProposal, websiteUrl })).not.toThrow();
    expect(cfpSubmissionSchema.safeParse({ ...validProposal, websiteUrl }).success).toBe(false);
  });

  it('bounds both URL input and canonical output', () => {
    const prefix = 'https://example.com/';
    const boundary = prefix + 'a'.repeat(CFP_URL_MAX_LENGTH - prefix.length);
    expect(cfpSubmissionSchema.safeParse({ ...validProposal, websiteUrl: boundary }).success).toBe(
      true
    );
    expect(
      cfpSubmissionSchema.safeParse({
        ...validProposal,
        websiteUrl: `${prefix}${'a'.repeat(CFP_URL_MAX_LENGTH)}`,
      }).success
    ).toBe(false);

    const canonicallyExpanded = `${prefix}${'é'.repeat(400)}`;
    expect(canonicallyExpanded.length).toBeLessThan(CFP_URL_MAX_LENGTH);
    expect(
      cfpSubmissionSchema.safeParse({ ...validProposal, websiteUrl: canonicallyExpanded }).success
    ).toBe(false);
    expect(
      cfpSubmissionSchema.safeParse({
        ...validProposal,
        websiteUrl: ' '.repeat(CFP_URL_MAX_LENGTH + 1),
      }).success
    ).toBe(false);
  });

  it('bounds and trims the event identifier', () => {
    expect(cfpEventIdSchema.parse(' event-1 ')).toBe('event-1');
    expect(cfpEventIdSchema.safeParse('').success).toBe(false);
    expect(cfpEventIdSchema.safeParse('x'.repeat(201)).success).toBe(false);
  });

  it('binds the full normalized payload to a nonce-backed request ID', async () => {
    const parsed = cfpSubmissionSchema.parse(validProposal);
    const requestId = await createCfpRequestId(
      'event-1',
      parsed,
      '9b3f3d92-e4ca-4f03-8a9a-2f8b7f489f22'
    );

    expect(cfpRequestIdSchema.parse(requestId)).toBe(requestId);
    await expect(matchesCfpRequestId(requestId, 'event-1', parsed)).resolves.toBe(true);
    await expect(
      matchesCfpRequestId(requestId, 'event-1', { ...parsed, firstName: 'Grace' })
    ).resolves.toBe(false);
    expect(cfpRequestIdSchema.safeParse('reused-or-guessable').success).toBe(false);
  });

  it('wires the same schema into the client form and server action', () => {
    const form = readFileSync(
      'src/app/(public)/events/[eventSlug]/cfp/cfp-form.tsx',
      'utf8'
    );
    const action = readFileSync(
      'src/app/(public)/events/[eventSlug]/cfp/actions.ts',
      'utf8'
    );

    expect(form).toContain("cfpSubmissionSchema");
    expect(form).toContain("from '@/lib/cfp-validation'");
    expect(form).toContain('const [requestNonce] = useState(() => crypto.randomUUID())');
    expect(form).toContain('createCfpRequestId(');
    expect(form).toContain('submitCfpProposal(event.id, requestId, data)');
    expect(form).not.toContain('const cfpFormSchema =');
    expect(form).toContain('recordingRelease');
    expect(form).toContain(
      'By submitting, you agree to receive speaker-program email about {event.name}.',
    );
    expect(action).toContain("cfpSubmissionSchema");
    expect(action).toContain("from '@/lib/cfp-validation'");
    expect(action).toContain('recordRecordingPhotoRelease');
  });
});

describe('CFP co-presenters (#723)', () => {
  const grace = {
    name: '  Grace Hopper ',
    jobTitle: ' Rear Admiral ',
    organization: 'US Navy',
    linkedinUrl: ' https://www.linkedin.com/in/grace ',
  };

  it('accepts and normalizes named co-presenters, with only a name required', () => {
    const parsed = cfpSubmissionSchema.parse({
      ...validProposal,
      coPresenters: [grace, { name: 'Katherine Johnson', jobTitle: '', linkedinUrl: '' }],
    });

    expect(parsed.coPresenters).toEqual([
      {
        name: 'Grace Hopper',
        jobTitle: 'Rear Admiral',
        organization: 'US Navy',
        linkedinUrl: 'https://www.linkedin.com/in/grace',
      },
      { name: 'Katherine Johnson' },
    ]);
  });

  it('keeps a solo proposal byte-identical so existing request IDs still match', async () => {
    const solo = cfpSubmissionSchema.parse(validProposal);
    const emptyList = cfpSubmissionSchema.parse({ ...validProposal, coPresenters: [] });
    const nonce = '4e7f6f0e-7d7b-4f0f-9d43-1f0a5a1f6a11';

    expect(emptyList).toEqual(solo);
    expect('coPresenters' in solo && solo.coPresenters !== undefined).toBe(false);
    expect(await createCfpRequestId('event-1', emptyList, nonce)).toBe(
      await createCfpRequestId('event-1', solo, nonce)
    );
  });

  it('binds the request ID to the co-presenter list', async () => {
    const withGrace = cfpSubmissionSchema.parse({ ...validProposal, coPresenters: [grace] });
    const requestId = await createCfpRequestId('event-1', withGrace);

    expect(await matchesCfpRequestId(requestId, 'event-1', withGrace)).toBe(true);
    expect(
      await matchesCfpRequestId(requestId, 'event-1', cfpSubmissionSchema.parse(validProposal))
    ).toBe(false);
  });

  it.each([
    ['a missing name', [{ name: '   ' }], ['coPresenters', 0, 'name']],
    ['a non-http LinkedIn URL', [{ name: 'Grace Hopper', linkedinUrl: 'javascript:alert(1)' }], ['coPresenters', 0, 'linkedinUrl']],
    ['the submitter listed as their own co-presenter', [{ name: 'ada  LOVELACE' }], ['coPresenters', 0, 'name']],
    ['the same person listed twice', [{ name: 'Grace Hopper' }, { name: 'grace hopper' }], ['coPresenters', 1, 'name']],
    ['an unknown field such as an email', [{ name: 'Grace Hopper', email: 'grace@example.com' }], ['coPresenters', 0]],
  ])('rejects %s', (_label, coPresenters, path) => {
    const result = cfpSubmissionSchema.safeParse({ ...validProposal, coPresenters });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path)).toContainEqual(path);
  });

  it(`rejects more than ${CFP_MAX_CO_PRESENTERS} co-presenters`, () => {
    const coPresenters = Array.from({ length: CFP_MAX_CO_PRESENTERS + 1 }, (_, index) => ({
      name: `Presenter ${index}`,
    }));

    expect(cfpSubmissionSchema.safeParse({ ...validProposal, coPresenters }).success).toBe(false);
  });

  it('round-trips the stored list and reads empty, erased or damaged values as none', () => {
    const list = cfpSubmissionSchema.parse({ ...validProposal, coPresenters: [grace] }).coPresenters;

    expect(parseCfpCoPresenters(serializeCfpCoPresenters(list))).toEqual(list);
    expect(serializeCfpCoPresenters(undefined)).toBeNull();
    expect(serializeCfpCoPresenters([])).toBeNull();
    expect(parseCfpCoPresenters(null)).toEqual([]);
    expect(parseCfpCoPresenters('{not json')).toEqual([]);
    expect(parseCfpCoPresenters('[{"jobTitle":"no name"}]')).toEqual([]);
  });
});
