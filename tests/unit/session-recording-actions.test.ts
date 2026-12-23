/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  sessionCreate: vi.fn(),
  sessionUpdateMany: vi.fn(),
  sessionFindFirst: vi.fn(),
  sessionFindFirstOrThrow: vi.fn(),
  eventFindUnique: vi.fn(),
  trackFindFirst: vi.fn(),
  roomFindUnique: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/db', () => {
  const client = {
    $queryRaw: vi.fn(async () => []),
    $executeRaw: vi.fn(async () => 0),
    session: {
      create: mocks.sessionCreate,
      updateMany: mocks.sessionUpdateMany,
      findUnique: mocks.sessionFindFirst,
      findFirst: mocks.sessionFindFirst,
      findFirstOrThrow: mocks.sessionFindFirstOrThrow,
    },
    sessionSpeaker: { findMany: vi.fn(async () => []) },
    event: { findUnique: mocks.eventFindUnique },
    track: { findFirst: mocks.trackFindFirst },
    room: { findUnique: mocks.roomFindUnique },
  };
  return { prisma: { ...client, $transaction: async (write: (tx: typeof client) => Promise<unknown>) => write(client) } };
});
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
// Placement guard talks to the DB; unit tests here only cover recording URL wiring.
vi.mock('@/lib/schedule-service', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- #1322: import() type in test mock
  const actual = await vi.importActual<typeof import('@/lib/schedule-service')>(
    '@/lib/schedule-service'
  );
  return {
    ...actual,
    assertSessionRoomPlacement: vi.fn().mockResolvedValue([]),
  };
});

import {
  createSession,
  updateSession,
} from '../../src/app/(admin)/organizer/events/[slug]/schedule/actions';
import { MAX_SPEAKER_BLURB_LENGTH } from '@/lib/speaker-blurb';

const createInput = {
  title: 'Opening keynote',
  startTime: '2027-04-08T14:00:00.000Z',
  endTime: '2027-04-08T15:00:00.000Z',
  sessionType: 'KEYNOTE' as const,
  recordingUrl: ' https://example.com/opening ',
};

describe('session recording actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.sessionCreate.mockResolvedValue({ id: 'session-1' });
    mocks.sessionUpdateMany.mockResolvedValue({ count: 1 });
    mocks.sessionFindFirst.mockResolvedValue({
      id: 'session-1',
      title: 'Opening keynote',
      roomId: null,
      startTime: new Date('2027-04-08T14:00:00.000Z'),
      endTime: new Date('2027-04-08T15:00:00.000Z'),
      speakerName: null,
      sessionType: 'KEYNOTE',
      capacityOverride: null,
    });
    mocks.sessionFindFirstOrThrow.mockResolvedValue({ id: 'session-1' });
    mocks.eventFindUnique.mockImplementation(
      ({ select }: { select: Record<string, boolean> }) =>
        Promise.resolve('venueId' in select ? { venueId: 'venue-1' } : { slug: 'cosmic-2027' })
    );
    mocks.trackFindFirst.mockResolvedValue({ id: 'track-1' });
    mocks.roomFindUnique.mockResolvedValue({ venueId: 'venue-1' });
  });

  it('authenticates before creating and stores a normalized recording URL', async () => {
    await createSession('event-1', {
      ...createInput,
      speakerTitle: 'Founder',
      speakerCompany: 'Analytical Engines',
      speakerPhoto: ' https://images.example.com/ada.jpg ',
      speakerLinkedin: 'https://linkedin.example/ada',
      slidesUrl: ' https://slides.example/opening ',
    });

    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.sessionCreate.mock.invocationCallOrder[0]
    );
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          eventId: 'event-1',
          recordingUrl: 'https://example.com/opening',
          speakerTitle: 'Founder',
          speakerCompany: 'Analytical Engines',
          speakerPhoto: 'https://images.example.com/ada.jpg',
          speakerLinkedin: 'https://linkedin.example/ada',
          slidesUrl: 'https://slides.example/opening',
        }),
      })
    );
  });

  it.each([
    ['speaker photo', { speakerPhoto: 'data:image/png;base64,abc' }],
    ['speaker LinkedIn', { speakerLinkedin: 'javascript:alert(1)' }],
    ['slides', { slidesUrl: 'file:///tmp/slides.pdf' }],
  ])('rejects an unsafe %s before updating the session', async (_name, data) => {
    await expect(updateSession('event-1', 'session-1', data)).rejects.toThrow();
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sessionFindFirstOrThrow).not.toHaveBeenCalled();
  });

  it.each([
    ['attach', ' https://example.com/new ', 'https://example.com/new'],
    ['replace', 'http://media.example.com/replacement', 'http://media.example.com/replacement'],
    ['clear blank', '', null],
    ['clear null', null, null],
  ])('%s binds the update to its event and stores the expected value', async (_name, value, expected) => {
    await updateSession('event-1', 'session-1', { recordingUrl: value });

    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', eventId: 'event-1' },
      data: { recordingUrl: expected },
    });
    expect(mocks.sessionFindFirstOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'session-1', eventId: 'event-1' } })
    );
  });

  it('uses an explicit update allowlist and ignores injected identity fields', async () => {
    const runtimeData = {
      title: 'Updated title',
      speakerTitle: 'CTO',
      speakerCompany: 'ConferenceOS',
      eventId: 'event-other',
      id: 'session-other',
      createdAt: new Date(0),
    } as Parameters<typeof updateSession>[2] & Record<string, unknown>;

    await updateSession('event-1', 'session-1', runtimeData);

    const update = mocks.sessionUpdateMany.mock.calls[0][0];
    expect(update.where).toEqual({ id: 'session-1', eventId: 'event-1' });
    expect(update.data).toEqual({
      title: 'Updated title',
      speakerTitle: 'CTO',
      speakerCompany: 'ConferenceOS',
    });
    expect(update.data).not.toHaveProperty('eventId');
    expect(update.data).not.toHaveProperty('id');
    expect(update.data).not.toHaveProperty('createdAt');
  });

  it('accepts only track and room relations owned by the selected event', async () => {
    await updateSession('event-1', 'session-1', {
      trackId: 'track-1',
      roomId: 'room-1',
    });

    expect(mocks.trackFindFirst).toHaveBeenCalledWith({
      where: { id: 'track-1', eventId: 'event-1' },
      select: { id: true },
    });
    expect(mocks.roomFindUnique).toHaveBeenCalledWith({
      where: { id: 'room-1' },
      select: { venueId: true },
    });
    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', eventId: 'event-1' },
      data: { trackId: 'track-1', roomId: 'room-1' },
    });
  });

  it.each([
    [
      'create',
      () => createSession('event-1', { ...createInput, trackId: 'track-foreign' }),
    ],
    [
      'update',
      () => updateSession('event-1', 'session-1', { trackId: 'track-foreign' }),
    ],
  ])('rejects a foreign track on %s before any session write', async (_name, action) => {
    mocks.trackFindFirst.mockResolvedValue(null);

    await expect(action()).rejects.toThrow('track does not belong to this event');
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
  });

  it.each([
    [
      'create',
      () => createSession('event-1', { ...createInput, roomId: 'room-foreign' }),
    ],
    [
      'update',
      () => updateSession('event-1', 'session-1', { roomId: 'room-foreign' }),
    ],
  ])('rejects a foreign room on %s before any session write', async (_name, action) => {
    mocks.roomFindUnique.mockResolvedValue({ venueId: 'venue-other' });

    await expect(action()).rejects.toThrow('room does not belong to this event venue');
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['create', () => createSession('event-1', { ...createInput, recordingUrl: 'javascript:alert(1)' })],
    ['update', () => updateSession('event-1', 'session-1', { recordingUrl: 'ftp://example.com' })],
    ['bad event ID', () => updateSession('', 'session-1', { recordingUrl: null })],
    ['bad session ID', () => updateSession('event-1', 'x'.repeat(201), { recordingUrl: null })],
  ])('rejects %s before any session write', async (_name, action) => {
    await expect(action()).rejects.toThrow();
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sessionFindFirstOrThrow).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('does not fetch or revalidate when the session is outside the event', async () => {
    mocks.sessionFindFirst.mockResolvedValue(null);
    mocks.sessionUpdateMany.mockResolvedValue({ count: 0 });

    await expect(
      updateSession('event-1', 'session-other', { recordingUrl: 'https://example.com/watch' })
    ).rejects.toThrow('Session not found for this event.');

    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sessionFindFirstOrThrow).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('authenticates before updates and revalidates every recording consumer', async () => {
    await updateSession('event-1', 'session-1', { recordingUrl: null });

    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.sessionUpdateMany.mock.invocationCallOrder[0]
    );
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path)).toEqual([
      '/organizer/events/cosmic-2027/schedule',
      '/events/cosmic-2027/schedule',
      '/events/cosmic-2027/sessions',
      '/events/cosmic-2027/recap',
      '/events/cosmic-2027/tracks',
      '/api/v1/events/cosmic-2027',
    ]);
  });

  it('does not write when authentication fails', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));

    await expect(
      updateSession('event-1', 'session-1', { recordingUrl: 'https://example.com/watch' })
    ).rejects.toThrow('Unauthorized');

    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sessionFindFirstOrThrow).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('authenticates and preserves organizer-authored speaker blurb copy on create', async () => {
    const speakerBlurb = '  Makes responsible AI operational.  ';

    await createSession('event-1', { ...createInput, speakerBlurb });

    expect(mocks.requireAdmin.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.sessionCreate.mock.invocationCallOrder[0]
    );
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ speakerBlurb }),
      })
    );
  });

  it('keeps speaker blurb absent instead of deriving it from speaker bio', async () => {
    const speakerBio = 'A deliberately longer biography that is not card copy.';

    await createSession('event-1', { ...createInput, speakerBio });

    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          speakerBio,
          speakerBlurb: null,
        }),
      })
    );
  });

  it.each([
    ['blank string', '', null],
    ['whitespace', '   ', null],
    ['explicit null', null, null],
    ['verbatim copy', '  Ships trustworthy systems.  ', '  Ships trustworthy systems.  '],
  ])('stores %s through the event-scoped update path', async (_name, value, expected) => {
    await updateSession('event-1', 'session-1', { speakerBlurb: value });

    expect(mocks.sessionFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'session-1', eventId: 'event-1' } })
    );
    expect(mocks.sessionUpdateMany).toHaveBeenCalledWith({
      where: { id: 'session-1', eventId: 'event-1' },
      data: { speakerBlurb: expected },
    });
  });

  it.each([
    ['multiline', 'first\nsecond'],
    ['over cap', 'x'.repeat(MAX_SPEAKER_BLURB_LENGTH + 1)],
    ['non-string', { text: 'hostile packet' }],
  ])('rejects %s speaker blurb input before any session write', async (_name, value) => {
    await expect(
      updateSession('event-1', 'session-1', {
        speakerBlurb: value,
      } as Parameters<typeof updateSession>[2])
    ).rejects.toThrow();

    expect(mocks.sessionFindFirst).not.toHaveBeenCalled();
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sessionFindFirstOrThrow).not.toHaveBeenCalled();
  });

  it('does not write a speaker blurb when authentication fails', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));

    await expect(
      updateSession('event-1', 'session-1', {
        speakerBlurb: 'Organizer-only copy',
      })
    ).rejects.toThrow('Unauthorized');

    expect(mocks.sessionFindFirst).not.toHaveBeenCalled();
    expect(mocks.sessionUpdateMany).not.toHaveBeenCalled();
    expect(mocks.sessionFindFirstOrThrow).not.toHaveBeenCalled();
  });
});
