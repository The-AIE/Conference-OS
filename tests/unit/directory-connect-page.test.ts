/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { attendeeStatusCases, matchesRegistrationWhere } from '../fixtures/active-attendee';
import {
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { issueDirectoryConnectToken } from '@/lib/directory-connect';
import { IdentityUnknownError } from '@/lib/auth';
import { ConnectClient } from '../../src/app/(public)/events/[eventSlug]/connect/[token]/connect-client';

const PROFILE_NAME = 'Ada Lovelace';
const PROFILE_COMPANY = 'Analytical Engines';
const PROFILE_BIO = 'Builder of the difference engine.';
const PROFILE_INTEREST = 'analytical-engines';
const OWNER_REG_ID = 'reg_owner_canary';

const mocks = vi.hoisted(() => ({
  getCurrentSubject: vi.fn(),
  eventFindUnique: vi.fn(),
  registrationFindFirst: vi.fn(),
  tokenFindFirst: vi.fn(),
  profileFindUnique: vi.fn(),
  connectionFindUnique: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
}));

vi.mock('next/navigation', () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
}));

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    getCurrentSubject: mocks.getCurrentSubject,
  };
});

vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    registration: { findFirst: mocks.registrationFindFirst },
    directoryConnectToken: { findFirst: mocks.tokenFindFirst },
    directoryProfile: { findUnique: mocks.profileFindUnique },
    directoryConnection: { findUnique: mocks.connectionFindUnique },
  },
}));

import ConnectPage from '../../src/app/(public)/events/[eventSlug]/connect/[token]/page';

const TOKEN = issueDirectoryConnectToken();

const enabledEvent = {
  id: 'evt_1',
  name: 'Nebula Summit',
  slug: 'nebula-summit',
  features: { attendee_directory: true },
};

const ownerRegistration = {
  id: OWNER_REG_ID,
  eventId: 'evt_1',
  firstName: 'Ada',
  lastName: 'Lovelace',
  organization: PROFILE_COMPANY,
  jobTitle: 'Mathematician',
  avatarUrl: null,
  xHandle: null,
  linkedinUrl: null,
};

const visibleProfile = {
  id: 'dp_1',
  registrationId: OWNER_REG_ID,
  eventId: 'evt_1',
  visible: true,
  fieldVisibility: {
    name: true,
    photo: false,
    company: true,
    title: false,
    bio: true,
    interests: true,
    socials: false,
  },
  contactPolicy: 'EVERYONE',
  bio: PROFILE_BIO,
  interests: [PROFILE_INTEREST],
  photoUrl: null,
  xHandle: null,
  linkedinUrl: null,
  websiteUrl: null,
  githubUrl: null,
};

function pageProps(token = TOKEN) {
  return {
    params: Promise.resolve({
      eventSlug: 'nebula-summit',
      token,
    }),
  };
}

function findByType(
  node: unknown,
  type: unknown
): ReactElement<{ [key: string]: unknown }> | null {
  if (!isValidElement(node)) return null;
  if (node.type === type) {
    return node as ReactElement<{ [key: string]: unknown }>;
  }
  const children = (node.props as { children?: ReactNode }).children;
  if (Array.isArray(children)) {
    for (const child of children) {
      const found = findByType(child, type);
      if (found) return found;
    }
  } else if (children) {
    return findByType(children, type);
  }
  return null;
}

function assertNoProfileLeak(text: string) {
  expect(text).not.toContain(PROFILE_NAME);
  expect(text).not.toContain(PROFILE_COMPANY);
  expect(text).not.toContain(PROFILE_BIO);
  expect(text).not.toContain(PROFILE_INTEREST);
  expect(text).not.toContain(OWNER_REG_ID);
}

describe('directory connect page viewer states', () => {
  it.each(Object.entries(attendeeStatusCases))('%s QR viewer eligibility is %s', async (status, allowed) => {
    mocks.getCurrentSubject.mockResolvedValue('viewer');
    const rows = [
      { ...ownerRegistration, status: 'CONFIRMED' },
      { id: 'viewer-reg', eventId: 'evt_1', clerkUserId: 'viewer', status },
    ];
    mocks.registrationFindFirst.mockImplementation(async ({ where }) =>
      rows.find(row => matchesRegistrationWhere(row, where)) ?? null);
    const client = findByType(await ConnectPage(pageProps()), ConnectClient);
    expect(client?.props.viewer).toMatchObject({ kind: allowed ? 'registered' : 'no_registration' });
  });

  it.each(Object.entries(attendeeStatusCases))('%s QR owner eligibility is %s', async (status, allowed) => {
    mocks.getCurrentSubject.mockResolvedValue('viewer');
    const rows = [
      { ...ownerRegistration, status },
      { id: 'viewer-reg', eventId: 'evt_1', clerkUserId: 'viewer', status: 'CONFIRMED' },
    ];
    mocks.registrationFindFirst.mockImplementation(async ({ where }) =>
      rows.find(row => matchesRegistrationWhere(row, where)) ?? null);
    if (allowed) {
      const client = findByType(await ConnectPage(pageProps()), ConnectClient);
      expect(client?.props.card).toMatchObject({ displayName: PROFILE_NAME });
    } else {
      const tree = await ConnectPage(pageProps());
      expect(findByType(tree, ConnectClient)).toBeNull();
      expect(renderToStaticMarkup(tree)).toContain('Connect link unavailable');
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.eventFindUnique.mockResolvedValue(enabledEvent);
    mocks.tokenFindFirst.mockResolvedValue({
      id: 'tok_1',
      eventId: 'evt_1',
      registrationId: OWNER_REG_ID,
      token: TOKEN,
      active: true,
      revokedAt: null,
      createdAt: new Date('2026-07-01T00:00:00Z'),
    });
    mocks.profileFindUnique.mockResolvedValue(visibleProfile);
    mocks.connectionFindUnique.mockResolvedValue(null);
  });

  it('anonymous: sign-in prompt, card null, no profile values serialized', async () => {
    mocks.getCurrentSubject.mockResolvedValue(null);
    mocks.registrationFindFirst.mockImplementation(
      async (args: { where?: { clerkUserId?: string; id?: string } }) => {
        if (args.where?.id === OWNER_REG_ID) return ownerRegistration;
        return null;
      }
    );

    const tree = await ConnectPage(pageProps());
    const client = findByType(tree, ConnectClient);
    expect(client).not.toBeNull();
    expect(client!.props.card).toBeNull();
    expect(client!.props.profileVisible).toBeUndefined();
    expect(client!.props.ownerRegistrationId).toBeUndefined();
    expect(client!.props.viewer).toEqual({
      kind: 'anonymous',
      signInUrl: `/sign-in?redirect_url=${encodeURIComponent(`/events/nebula-summit/connect/${TOKEN}`)}`,
    });
    expect(mocks.profileFindUnique).not.toHaveBeenCalled();

    const html = renderToStaticMarkup(tree);
    assertNoProfileLeak(html);
    expect(html).toContain('Sign in to connect');
    expect(html).toContain('Nebula Summit');
  });

  it('signed-in without registration: register prompt, card null', async () => {
    mocks.getCurrentSubject.mockResolvedValue('user_unregistered');
    mocks.registrationFindFirst.mockImplementation(
      async (args: { where?: { clerkUserId?: string; id?: string } }) => {
        if (args.where?.clerkUserId === 'user_unregistered') return null;
        if (args.where?.id === OWNER_REG_ID) return ownerRegistration;
        return null;
      }
    );

    const tree = await ConnectPage(pageProps());
    expect(renderToStaticMarkup(tree)).toContain('You need a confirmed or checked-in ticket for this event before connecting.');
    const client = findByType(tree, ConnectClient);
    expect(client).not.toBeNull();
    expect(client!.props.card).toBeNull();
    expect(client!.props.profileVisible).toBeUndefined();
    expect(client!.props.viewer).toEqual({
      kind: 'no_registration',
      registerUrl: '/events/nebula-summit/register',
    });
    expect(mocks.profileFindUnique).not.toHaveBeenCalled();

    const html = renderToStaticMarkup(tree);
    assertNoProfileLeak(html);
    expect(html).toContain('Register for Nebula Summit');
  });

  it('registered viewer: projects the enabled card fields', async () => {
    mocks.getCurrentSubject.mockResolvedValue('user_registered');
    mocks.registrationFindFirst.mockImplementation(
      async (args: { where?: { clerkUserId?: string; id?: string } }) => {
        if (args.where?.clerkUserId === 'user_registered') {
          return { id: 'reg_viewer' };
        }
        if (args.where?.id === OWNER_REG_ID) return ownerRegistration;
        return null;
      }
    );

    const tree = await ConnectPage(pageProps());
    const client = findByType(tree, ConnectClient);
    expect(client).not.toBeNull();
    expect(client!.props.card).toMatchObject({
      displayName: PROFILE_NAME,
      company: PROFILE_COMPANY,
      bio: PROFILE_BIO,
      interests: [PROFILE_INTEREST],
    });
    expect(client!.props.profileVisible).toBe(true);
    expect(client!.props.ownerRegistrationId).toBe(OWNER_REG_ID);
    expect(client!.props.viewer).toMatchObject({
      kind: 'registered',
      isSelf: false,
    });
    expect(mocks.profileFindUnique).toHaveBeenCalled();

    const html = renderToStaticMarkup(tree);
    expect(html).toContain(PROFILE_NAME);
    expect(html).toContain(PROFILE_COMPANY);
    expect(html).toContain(PROFILE_BIO);
  });

  it('invalid token: Connect link unavailable with no card for every viewer', async () => {
    mocks.tokenFindFirst.mockResolvedValue(null);

    for (const subject of [null, 'user_unregistered', 'user_registered']) {
      mocks.getCurrentSubject.mockResolvedValue(subject);
      mocks.registrationFindFirst.mockResolvedValue(
        subject === 'user_registered' ? { id: 'reg_viewer' } : null
      );

      const tree = await ConnectPage(pageProps());
      const html = renderToStaticMarkup(tree);
      expect(findByType(tree, ConnectClient)).toBeNull();
      expect(html).toContain('Connect link unavailable');
      assertNoProfileLeak(html);
      expect(mocks.profileFindUnique).not.toHaveBeenCalled();
    }
  });

  it('owner registration unavailable: Connect link unavailable with no card', async () => {
    mocks.getCurrentSubject.mockResolvedValue(null);
    mocks.registrationFindFirst.mockResolvedValue(null);

    const tree = await ConnectPage(pageProps());
    const html = renderToStaticMarkup(tree);
    expect(findByType(tree, ConnectClient)).toBeNull();
    expect(html).toContain('Connect link unavailable');
    expect(html).toContain('This attendee is not available.');
    assertNoProfileLeak(html);
  });

  it('transient identity failure redirects to /auth-retry', async () => {
    mocks.getCurrentSubject.mockRejectedValue(new IdentityUnknownError());

    await expect(ConnectPage(pageProps())).rejects.toThrow(
      `REDIRECT:/auth-retry?returnPath=${encodeURIComponent(`/events/nebula-summit/connect/${encodeURIComponent(TOKEN)}`)}`
    );
    expect(mocks.tokenFindFirst).not.toHaveBeenCalled();
    expect(mocks.profileFindUnique).not.toHaveBeenCalled();
  });

  it('flag off 404s without resolving a card', async () => {
    mocks.getCurrentSubject.mockResolvedValue(null);
    mocks.eventFindUnique.mockResolvedValue({
      ...enabledEvent,
      features: {},
    });

    await expect(ConnectPage(pageProps())).rejects.toThrow('NOT_FOUND');
    expect(mocks.tokenFindFirst).not.toHaveBeenCalled();
    expect(mocks.profileFindUnique).not.toHaveBeenCalled();
  });

it('a mutual QR connection alone does not advertise messaging access (#530)', async () => {
  mocks.getCurrentSubject.mockResolvedValue('viewer');
  mocks.registrationFindFirst.mockImplementation(async ({ where }: { where: { id?: string } }) =>
    where.id ? ownerRegistration : { id: 'reg_viewer' });
  mocks.profileFindUnique.mockResolvedValue({ ...visibleProfile, contactPolicy: 'MUTUAL_ONLY' });
  mocks.connectionFindUnique.mockResolvedValue({ id: 'connection' });
  const tree = await ConnectPage({ params: Promise.resolve({ eventSlug: 'nebula-summit', token: TOKEN }) });
  const html = renderToStaticMarkup(tree);
  expect(html).not.toContain('Send message');
  expect(html).toContain('Messaging requires their contact policy to allow it. A saved connection alone does not grant access.');
});


it('renders message access for a visible MUTUAL_ONLY recipient after a two-way exchange (#530)', async () => {
  mocks.getCurrentSubject.mockResolvedValue('viewer');
  mocks.registrationFindFirst.mockImplementation(async ({ where, select }) => {
    if (!where.id) return { id: 'reg_viewer' };
    const history = select?.messagesSent && select?.messagesReceived
      ? { messagesSent: [{ id: 'sent' }], messagesReceived: [{ id: 'received' }] } : {};
    return { ...ownerRegistration, ...history };
  });
  mocks.profileFindUnique.mockResolvedValue({ ...visibleProfile, contactPolicy: 'MUTUAL_ONLY' });
  const html = renderToStaticMarkup(await ConnectPage(pageProps()));
  expect(html).toContain('Send message');
});

it('never offers a message link for a hidden profile even with mutual QR state (#530)', () => {
  const html = renderToStaticMarkup(createElement(ConnectClient, {
    eventSlug: 'nebula-summit', eventName: 'Nebula Summit', token: TOKEN,
    card: null, profileVisible: false,
    viewer: { kind: 'registered', isSelf: false, alreadyConnected: true,
      mutual: true, contactAllowed: false, messageUrl: '/messages' },
  }));
  expect(html).not.toContain('Send message');
});

});
