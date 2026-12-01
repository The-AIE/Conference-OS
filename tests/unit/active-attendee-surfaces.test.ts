/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type * as DirectoryProfileModule from '@/lib/directory-profile';
import { RegistrationStatus } from '@prisma/client';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { attendeeStatusCases, matchesRegistrationWhere } from '../fixtures/active-attendee';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  listCards: vi.fn(),
  listThreads: vi.fn(),
  save: vi.fn(),
  send: vi.fn(),
  connect: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({
  requireAuth: async () => 'viewer',
  getCurrentUser: async () => null,
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); },
  notFound: () => { throw new Error('NOT_FOUND'); },
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/db', () => ({ prisma: {
  event: { findUnique: async () => ({ id: 'evt', slug: 'demo', name: 'Demo', features: { attendee_directory: true } }) },
  registration: { findFirst: mocks.findFirst },
} }));
vi.mock('@/lib/qr-svg', () => ({ qrCodeSvg: () => '<svg></svg>' }));
vi.mock('@/lib/rate-limit', () => ({ assertPublicActionRateLimit: async () => ({ ok: true }) }));
vi.mock('@/lib/directory-profile', async (original) => ({
  ...await original<typeof DirectoryProfileModule>(),
  getOrCreateDirectoryOwnerView: async () => ({ visible: true }),
  listPublicDirectoryCards: mocks.listCards,
  upsertDirectoryProfile: mocks.save,
}));
vi.mock('@/lib/directory-connect', () => ({
  getOrCreateDisplayableConnectToken: async () => ({ connectUrl: '/connect', token: 'synthetic' }),
  resolveDirectoryConnectToken: async () => ({ ok: true, ownerRegistrationId: 'peer' }),
  createDirectoryConnection: mocks.connect,
}));
vi.mock('@/lib/attendee-messages', () => ({
  assertNoContactLeak: vi.fn(),
  listThreadSummaries: mocks.listThreads,
  listThreadMessages: async () => [],
  sendPeerMessage: mocks.send,
}));
vi.mock('@/lib/message-safety', () => ({ isBlocked: async () => false }));
vi.mock('../../src/app/(public)/events/[eventSlug]/me/messages/compose-form', () => ({
  ComposeMessageForm: ({ toRegistrationId }: { toRegistrationId: string }) => toRegistrationId,
}));
vi.mock('../../src/app/(public)/events/[eventSlug]/me/messages/safety-controls', () => ({ SafetyControls: () => null }));
vi.mock('../../src/app/(public)/events/[eventSlug]/me/directory/directory-settings-client', () => ({ DirectorySettingsClient: () => 'Directory settings loaded' }));
vi.mock('../../src/app/(public)/events/[eventSlug]/me/directory/qr-card', () => ({ DirectoryQrCard: () => null }));

import SettingsPage from '../../src/app/(public)/events/[eventSlug]/me/directory/page';
import InboxPage from '../../src/app/(public)/events/[eventSlug]/me/messages/page';
import ThreadPage from '../../src/app/(public)/events/[eventSlug]/me/messages/[peerRegistrationId]/page';
import { saveDirectoryProfileAction, regenerateConnectQrAction } from '../../src/app/(public)/events/[eventSlug]/me/directory/actions';
import { sendAttendeeMessageAction } from '../../src/app/(public)/events/[eventSlug]/me/messages/actions';
import { connectViaQrAction } from '../../src/app/(public)/events/[eventSlug]/connect/[token]/actions';
import { browseDirectory } from '@/lib/directory';

const params = () => Promise.resolve({ eventSlug: 'demo', peerRegistrationId: 'peer' });
const profileInput = {
  eventSlug: 'demo', visible: true, contactPolicy: 'EVERYONE' as const,
  fieldVisibility: {}, bio: null, interests: [], photoUrl: null,
  xHandle: null, linkedinUrl: null, websiteUrl: null, githubUrl: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.save.mockResolvedValue({ ok: true });
  mocks.send.mockResolvedValue({ ok: true });
  mocks.listCards.mockResolvedValue([]);
  mocks.listThreads.mockResolvedValue([]);
  mocks.connect.mockResolvedValue({ ok: true, mutual: false, alreadyConnected: false });
});

function seed(status: string, peerStatus = status) {
  const rows = [
    { id: 'mine', clerkUserId: 'viewer', eventId: 'evt', status, firstName: 'Viewer', lastName: 'Attendee' },
    { id: 'peer', clerkUserId: 'someone-else', eventId: 'evt', status: peerStatus, firstName: 'Peer', lastName: 'Attendee' },
  ];
  mocks.findFirst.mockImplementation(async ({ where }) => rows.find(row => matchesRegistrationWhere(row, where)) ?? null);
}

it('classifies every registration enum value explicitly', () => {
  expect(Object.keys(attendeeStatusCases).sort()).toEqual(Object.values(RegistrationStatus).sort());
});

it.each(Object.entries(attendeeStatusCases))('%s controls settings, inbox and thread access (%s)', async (status, allowed) => {
  seed(status);
  for (const render of [
    () => SettingsPage({ params: params() }),
    () => InboxPage({ params: params(), searchParams: Promise.resolve({ to: 'peer' }) }),
    () => ThreadPage({ params: params() }),
  ]) {
    if (allowed) {
      expect(renderToStaticMarkup(await render())).toContain('<main');
    } else {
      await expect(render()).rejects.toThrow('REDIRECT:/events/demo/register');
    }
  }
});

it.each(Object.entries(attendeeStatusCases))('%s controls compose and thread recipients (%s)', async (status, allowed) => {
  seed('CONFIRMED', status);
  const inbox = renderToStaticMarkup(await InboxPage({ params: params(), searchParams: Promise.resolve({ to: 'peer' }) }));
  expect(inbox.includes('New message')).toBe(allowed);
  if (allowed) {
    expect(renderToStaticMarkup(await ThreadPage({ params: params() }))).toContain('Peer Attendee');
  } else {
    await expect(ThreadPage({ params: params() })).rejects.toThrow('NOT_FOUND');
  }
});

it.each(Object.entries(attendeeStatusCases))('%s controls directory and messaging actions (%s)', async (status, allowed) => {
  seed(status);
  const saved = await saveDirectoryProfileAction(profileInput);
  const qr = await regenerateConnectQrAction({ eventSlug: 'demo' });
  const sent = await sendAttendeeMessageAction({ eventSlug: 'demo', toRegistrationId: 'peer', body: 'Hello there' });
  const connected = await connectViaQrAction({ eventSlug: 'demo', token: 'synthetic' });
  if (allowed) {
    expect(saved).toEqual({ success: true });
    expect(qr).toEqual({ success: true, connectUrl: '/connect', qrSvg: '<svg></svg>' });
    expect(sent).toEqual({ ok: true });
    expect(connected).toEqual({ success: true, mutual: false, alreadyConnected: false });
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.connect).toHaveBeenCalledOnce();
  } else {
    expect(saved).toEqual({ success: false, error: 'No confirmed or checked-in registration for this event' });
    expect(qr).toEqual({ success: false, error: 'No confirmed or checked-in registration for this event' });
    expect(sent).toEqual({ ok: false, code: 'auth', error: 'No confirmed or checked-in registration found for this event under your account.' });
    expect(connected).toEqual({ success: false, error: 'You need a confirmed or checked-in registration for this event to connect.' });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.connect).not.toHaveBeenCalled();
  }
});

it('uses the same newest active registration for directory browse, message send, and inbox', async () => {
  const registrations = [
    {
      id: 'older-active', clerkUserId: 'viewer', eventId: 'evt', status: 'CONFIRMED',
      createdAt: new Date('2026-01-01T00:00:00Z'), firstName: 'Older', lastName: 'Registration',
    },
    {
      id: 'newer-active', clerkUserId: 'viewer', eventId: 'evt', status: 'CHECKED_IN',
      createdAt: new Date('2026-02-01T00:00:00Z'), firstName: 'Newer', lastName: 'Registration',
    },
  ];
  mocks.findFirst.mockImplementation(async ({ where, orderBy }) => {
    const matches = registrations.filter((row) => matchesRegistrationWhere(row, where));
    if (orderBy) {
      matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }
    return matches[0] ?? null;
  });

  await browseDirectory(
    'evt',
    {
      registration: { findFirst: mocks.findFirst },
      directoryProfile: {
        findUnique: vi.fn(),
        findMany: vi.fn(),
        upsert: vi.fn(),
      },
    },
    { viewer: { subjectId: 'viewer' } }
  );
  await sendAttendeeMessageAction({
    eventSlug: 'demo',
    toRegistrationId: 'peer',
    body: 'Hello there',
  });
  await InboxPage({ params: params(), searchParams: Promise.resolve({}) });

  expect(mocks.listCards).toHaveBeenCalledWith(
    'evt',
    expect.anything(),
    expect.objectContaining({ viewerRegistrationId: 'newer-active' })
  );
  expect(mocks.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ fromRegistrationId: 'newer-active' }),
    expect.anything()
  );
  expect(mocks.listThreads).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ registrationId: 'newer-active' })
  );
  expect(mocks.findFirst).toHaveBeenCalledTimes(3);
  for (const [query] of mocks.findFirst.mock.calls) {
    expect(query.orderBy).toEqual([{ createdAt: 'desc' }, { id: 'desc' }]);
  }
});
