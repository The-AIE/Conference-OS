/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { attendeeStatusCases, matchesRegistrationWhere } from '../fixtures/active-attendee';
import type * as EventMemberModule from '@/lib/event-member';
import {
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IdentityProvider } from '@/lib/identity/types';
import { setIdentityProviderForTests } from '@/lib/identity/provider';
import { buildSignInUrl } from '@/lib/auth-redirect';

const PROFILE_NAME = 'Quorra Canary';
const PROFILE_COMPANY = 'Canary Analytical Engines';
const PROFILE_BIO = 'Unique canary bio for directory leak tests';
const TOTAL_VISIBLE = 7;

const mocks = vi.hoisted(() => ({
  browseDirectory: vi.fn(),
  getEventMemberAccess: vi.fn(async () => null),
  eventFindUnique: vi.fn(),
  registrationFindFirst: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

vi.mock('@/lib/event-member', async (importOriginal) => ({
  ...await importOriginal<typeof EventMemberModule>(),
  getEventMemberAccess: mocks.getEventMemberAccess,
}));

vi.mock('next/navigation', () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
}));

vi.mock('next/headers', () => ({
  headers: async () => ({ get: () => null }),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { findFirst: mocks.registrationFindFirst },
  },
}));

vi.mock('@/lib/directory', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, browseDirectory: mocks.browseDirectory };
});

import AttendeeDirectoryBrowsePage, {
  generateMetadata,
} from '../../src/app/(public)/events/[eventSlug]/directory/page';

function findDirectoryClient(
  node: unknown
): ReactElement<{
  cards: Array<{ displayName: string | null }>;
  totalVisible: number;
  viewerIsRegistrant: boolean;
}> | null {
  if (!isValidElement(node)) return null;
  const props = node.props as {
    cards?: unknown;
    totalVisible?: unknown;
    children?: ReactNode;
  };
  if (Array.isArray(props.cards) && typeof props.totalVisible === 'number') {
    return node as ReactElement<{
      cards: Array<{ displayName: string | null }>;
      totalVisible: number;
      viewerIsRegistrant: boolean;
    }>;
  }
  const children = props.children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findDirectoryClient(child);
      if (found) return found;
    }
  } else if (children) {
    return findDirectoryClient(children);
  }
  return null;
}

function testProvider(
  options: {
    configured?: boolean;
    subject?: string | null;
    throwOnSubject?: boolean;
  } = {}
): IdentityProvider {
  const configured = options.configured ?? true;
  return {
    name: 'unit-test',
    isConfigured: () => configured,
    resolveActor: async () => {
      if (!configured) return { status: 'unconfigured' };
      if (options.throwOnSubject) return { status: 'transient_error' };
      const subject = options.subject ?? null;
      return subject
        ? { status: 'ok', subject, actor: null }
        : { status: 'unauthenticated' };
    },
    getSubject: async () => {
      if (options.throwOnSubject) throw new Error('identity outage');
      return options.subject ?? null;
    },
    getActor: async () => null,
    findUserIdsWithVerifiedEmail: async () => [],
  };
}

const enabledEvent = {
  id: 'evt_1',
  name: 'Nebula Summit',
  slug: 'nebula-summit',
  features: { attendee_directory: true },
};

function pageProps(q?: string | string[]) {
  return {
    params: Promise.resolve({ eventSlug: 'nebula-summit' }),
    searchParams: Promise.resolve(q === undefined ? {} : { q }),
  };
}

describe('attendee directory page sign-in gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue(enabledEvent);
    mocks.registrationFindFirst.mockResolvedValue(null);
    mocks.browseDirectory.mockResolvedValue({
      cards: [
        {
          profileId: 'dp_canary',
          displayName: PROFILE_NAME,
          photoUrl: null,
          company: PROFILE_COMPANY,
          title: null,
          bio: PROFILE_BIO,
          interests: ['canary-directory-interest'],
          socials: null,
          contactAllowed: false,
        },
      ],
      totalVisible: TOTAL_VISIBLE,
      query: '',
    });
  });

  afterEach(() => {
    setIdentityProviderForTests(null);
  });

  it('redirects confirmed anonymous to sign-in with the directory return path and never browses', async () => {
    setIdentityProviderForTests(testProvider({ subject: null }));

    await expect(
      AttendeeDirectoryBrowsePage(pageProps('  navy  '))
    ).rejects.toThrow(
      `REDIRECT:${buildSignInUrl('/events/nebula-summit/directory?q=navy')}`
    );
    expect(mocks.browseDirectory).not.toHaveBeenCalled();
    expect(mocks.redirect).toHaveBeenCalledWith(
      buildSignInUrl('/events/nebula-summit/directory?q=navy')
    );
  });

  it('redirects unconfigured identity to /setup-required and never browses', async () => {
    setIdentityProviderForTests(testProvider({ configured: false }));

    await expect(
      AttendeeDirectoryBrowsePage(pageProps())
    ).rejects.toThrow('REDIRECT:/setup-required');
    expect(mocks.browseDirectory).not.toHaveBeenCalled();
  });

  it('redirects transient identity failure to /auth-retry and never browses', async () => {
    setIdentityProviderForTests(
      testProvider({ throwOnSubject: true, subject: null })
    );

    await expect(
      AttendeeDirectoryBrowsePage(pageProps('navy'))
    ).rejects.toThrow(
      `REDIRECT:/auth-retry?returnPath=${encodeURIComponent('/events/nebula-summit/directory?q=navy')}`
    );
    expect(mocks.browseDirectory).not.toHaveBeenCalled();
  });

  it('denies a signed-in account without an event registration before browsing', async () => {
    setIdentityProviderForTests(testProvider({ subject: 'user_viewer' }));
    await expect(AttendeeDirectoryBrowsePage(pageProps())).rejects.toThrow('NOT_FOUND');
    expect(mocks.browseDirectory).not.toHaveBeenCalled();
  });

  it.each(Object.entries(attendeeStatusCases))('%s page eligibility is %s', async (status, allowed) => {
    setIdentityProviderForTests(testProvider({ subject: 'user_viewer' }));
    const row = { id: 'reg_viewer', eventId: 'evt_1', clerkUserId: 'user_viewer', status };
    mocks.registrationFindFirst.mockImplementation(async ({ where }) =>
      matchesRegistrationWhere(row, where) ? row : null);
    if (allowed) {
      const client = findDirectoryClient(await AttendeeDirectoryBrowsePage(pageProps()));
      expect(client?.props.viewerIsRegistrant).toBe(true);
      expect(client?.props.cards[0]?.displayName).toBe(PROFILE_NAME);
    } else {
      await expect(AttendeeDirectoryBrowsePage(pageProps())).rejects.toThrow('NOT_FOUND');
      expect(mocks.browseDirectory).not.toHaveBeenCalled();
    }
  });

  it('generateMetadata contains no profile value or count', async () => {
    const metadata = await generateMetadata(pageProps());
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain(PROFILE_NAME);
    expect(serialized).not.toContain(PROFILE_COMPANY);
    expect(serialized).not.toContain(PROFILE_BIO);
    expect(serialized).not.toContain(String(TOTAL_VISIBLE));
    expect(serialized).not.toMatch(/totalVisible/i);
    expect(metadata).toMatchObject({
      title: 'Attendee directory · Nebula Summit',
      robots: { index: false, follow: false },
    });
    expect(mocks.browseDirectory).not.toHaveBeenCalled();
  });

  it('browses for a signed-in viewer with the subject id', async () => {
    setIdentityProviderForTests(testProvider({ subject: 'user_viewer' }));
    mocks.registrationFindFirst.mockResolvedValue({ id: 'reg_viewer' });

    const element = await AttendeeDirectoryBrowsePage(pageProps());
    expect(mocks.browseDirectory).toHaveBeenCalledWith(
      'evt_1',
      expect.anything(),
      { q: '', viewer: { subjectId: 'user_viewer' } }
    );
    const client = findDirectoryClient(element);
    expect(client).not.toBeNull();
    expect(client!.props.totalVisible).toBe(TOTAL_VISIBLE);
    expect(client!.props.cards[0]?.displayName).toBe(PROFILE_NAME);
    expect(client!.props.viewerIsRegistrant).toBe(true);
    expect((element as ReactElement).type).toBe('main');
  });

  it('404s when the flag is off without browsing or requiring auth', async () => {
    setIdentityProviderForTests(testProvider({ subject: 'user_viewer' }));
    mocks.eventFindUnique.mockResolvedValue({
      ...enabledEvent,
      features: {},
    });

    await expect(AttendeeDirectoryBrowsePage(pageProps())).rejects.toThrow(
      'NOT_FOUND'
    );
    expect(mocks.browseDirectory).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
