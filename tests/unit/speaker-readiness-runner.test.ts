/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IdentityProvider } from '@/lib/identity/types';
import { setIdentityProviderForTests } from '@/lib/identity/provider';

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    cfpSubmission: { findMany: mocks.findMany },
  },
}));

import runner from '@/lib/reports/definitions/speaker-readiness.runner';

function provider(emails: Record<string, string[]>): IdentityProvider {
  return {
    name: 'test',
    isConfigured: () => true,
    resolveActor: async () => ({ status: 'unauthenticated' }),
    getSubject: async () => null,
    getActor: async () => null,
    findUserIdsWithVerifiedEmail: async () => [],
    findVerifiedEmailsForUser: async (userId: string) => emails[userId] ?? [],
  };
}

const talk = {
  id: 'cfp-ada',
  eventId: 'event-a',
  clerkUserId: null,
  firstName: 'Ada',
  lastName: 'Lovelace',
  email: 'ada@example.com',
  talkTitle: 'Notes on the engine',
  trackPreference: null,
  status: 'CONFIRMED',
  bio: 'Mathematician',
  photoUrl: 'https://cdn.example/ada.jpg',
  slidesUrl: null,
  avNeeds: 'HDMI',
  sessionId: 'sess-ada',
  session: {
    id: 'sess-ada',
    eventId: 'event-a',
    title: 'Notes on the engine',
    speakerName: 'Ada L.',
    speakerClerkUserId: 'user-ada',
    slidesUrl: 'https://cdn.example/session.pdf',
    track: { name: 'Systems' },
  },
};

describe('speaker readiness report session binding', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setIdentityProviderForTests(provider({ 'user-ada': ['ada@example.com'] }));
  });

  afterEach(() => {
    setIdentityProviderForTests(null);
  });

  it('keeps track and slides for an unclaimed talk after a linked-account rename', async () => {
    mocks.findMany.mockResolvedValue([
      talk,
    ]);

    const result = await runner({
      eventId: 'event-a',
      timezone: 'UTC',
      filters: {},
    });
    expect(result.rows[0]).toMatchObject({
      slides: 'Yes',
      track: 'Systems',
    });
  });

  it('never falls back to a matching name when the linked account is not verified for this email', async () => {
    mocks.findMany.mockResolvedValue([{ ...talk, email: 'other@example.com',
      session: { ...talk.session, speakerName: 'Ada Lovelace' } }]);
    const { rows } = await runner({ eventId: 'event-a', timezone: 'UTC', filters: {} });
    expect(rows[0]).toMatchObject({ slides: 'Missing', track: '', ready: 'No' });
  });

  it('fails closed on unavailable identity data, looking up each linked account only once', async () => {
    const lookup = vi.fn().mockRejectedValue(new Error('unavailable'));
    setIdentityProviderForTests({ ...provider({}), findVerifiedEmailsForUser: lookup });
    const row = { ...talk, session: { ...talk.session, speakerName: 'Ada Lovelace' } };
    mocks.findMany.mockResolvedValue([row, { ...row, id: 'second' }]);
    const { rows } = await runner({ eventId: 'event-a', timezone: 'UTC', filters: {} });
    expect(rows.map(item => item.slides)).toEqual(['Missing', 'Missing']);
    expect(lookup).toHaveBeenCalledTimes(1);
  });
});
