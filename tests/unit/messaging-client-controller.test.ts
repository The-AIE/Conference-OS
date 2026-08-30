// @vitest-environment jsdom
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  previewBroadcastAudience: vi.fn(),
  searchMessagingAttendees: vi.fn(),
  sendBroadcast: vi.fn(),
  sendTestBroadcast: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/messaging/actions',
  () => ({
    previewBroadcastAudience: mocks.previewBroadcastAudience,
    searchMessagingAttendees: mocks.searchMessagingAttendees,
    sendBroadcast: mocks.sendBroadcast,
    sendTestBroadcast: mocks.sendTestBroadcast,
  })
);

vi.mock('sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
  },
}));

import {
  hasMeaningfulMessageText,
  useMessagingClient,
} from '../../src/app/(admin)/organizer/events/[slug]/messaging/use-messaging-client';

const controllerInput = {
  event: { id: 'event-1', name: 'All Things AI', slug: 'all-things-ai' },
  ticketTypes: [
    {
      id: 'ga',
      name: 'General Admission',
      isVendor: false,
      isVirtual: false,
      roleKind: 'ATTENDEE',
      activeCount: 2,
    },
    {
      id: 'vendor',
      name: 'Exhibitor',
      isVendor: true,
      isVirtual: false,
      roleKind: 'VENDOR',
      activeCount: 1,
    },
  ],
  sponsorTiers: [
    { id: 'gold', name: 'Gold', contactCount: 2 },
  ],
  savedSegments: [
    {
      id: 'vip',
      name: 'VIP confirmed',
      recipientCount: 2,
      smsEligibleCount: 1,
      compileError: null,
    },
  ],
  emailEnabled: true,
  smsEnabled: true,
};

const attendee = {
  id: 'registration-1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  smsEligible: true,
  status: 'CONFIRMED' as const,
  checkedIn: true,
  ticketTypeId: 'ga',
};

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('messaging client controller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mocks.previewBroadcastAudience.mockResolvedValue({
      success: true,
      total: 3,
      smsEligible: 2,
    });
    mocks.searchMessagingAttendees.mockResolvedValue({
      success: true,
      rows: [],
      hasMore: false,
      nextCursor: null,
      pageSize: 50,
    });
    mocks.sendBroadcast.mockResolvedValue({
      success: true,
      emailSent: 3,
      smsSent: 0,
      failed: 0,
    });
    mocks.sendTestBroadcast.mockResolvedValue({ success: true });
    vi.stubGlobal('confirm', vi.fn(() => true));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('preserves defaults, canonical group ordering, and exact preview selectors', async () => {
    const { result } = renderHook(() => useMessagingClient(controllerInput));

    expect(result.current.channel).toBe('EMAIL');
    expect(result.current.mode).toBe('segment');
    expect(result.current.groups).toEqual(['attendees']);
    expect(result.current.savedSegmentId).toBe('vip');

    await advance(150);
    expect(mocks.previewBroadcastAudience).toHaveBeenLastCalledWith({
      eventId: 'event-1',
      slug: 'all-things-ai',
      audience: {
        mode: 'segment',
        groups: ['attendees'],
        ticketTypeIds: [],
        statuses: [],
        checkedIn: 'all',
        individualIds: [],
        savedSegmentId: null,
        sponsorTierIds: [],
        volunteerStatuses: [],
      },
    });
    expect(result.current.recipientCount).toBe(3);
    expect(result.current.smsEligible).toBe(2);

    act(() => result.current.toggleGroup('attendees'));
    expect(result.current.groups).toEqual(['attendees']);

    act(() => {
      result.current.toggleTicketType('ga');
      result.current.toggleStatus('CONFIRMED');
      result.current.toggleSponsorTier('gold');
      result.current.toggleGroup('sponsors');
      result.current.toggleGroup('attendees');
    });
    expect(result.current.groups).toEqual(['sponsors']);
    await advance(150);
    expect(mocks.previewBroadcastAudience).toHaveBeenLastCalledWith(
      expect.objectContaining({
        audience: expect.objectContaining({
          groups: ['sponsors'],
          ticketTypeIds: [],
          statuses: [],
          checkedIn: 'all',
          sponsorTierIds: ['gold'],
        }),
      })
    );
  });

  it('debounces trimmed search, ignores stale pages, and preserves selected rows', async () => {
    let resolveInitial:
      | ((value: {
          success: true;
          rows: typeof attendee[];
          hasMore: boolean;
          nextCursor: string | null;
          pageSize: number;
        }) => void)
      | undefined;
    let resolveSearch:
      | ((value: {
          success: true;
          rows: typeof attendee[];
          hasMore: boolean;
          nextCursor: string | null;
          pageSize: number;
        }) => void)
      | undefined;
    mocks.searchMessagingAttendees
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveInitial = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSearch = resolve;
          })
      );

    const { result } = renderHook(() => useMessagingClient(controllerInput));
    act(() => {
      result.current.setMode('individual');
      result.current.setSearch('  Ada  ');
    });
    await advance(250);

    expect(mocks.searchMessagingAttendees).toHaveBeenNthCalledWith(1, {
      eventId: 'event-1',
      slug: 'all-things-ai',
      search: '',
      cursor: null,
      pageSize: 50,
    });
    expect(mocks.searchMessagingAttendees).toHaveBeenNthCalledWith(2, {
      eventId: 'event-1',
      slug: 'all-things-ai',
      search: 'Ada',
      cursor: null,
      pageSize: 50,
    });

    await act(async () => {
      resolveSearch?.({
        success: true,
        rows: [attendee],
        hasMore: false,
        nextCursor: null,
        pageSize: 50,
      });
      await Promise.resolve();
    });
    act(() => result.current.toggleIndividual(attendee));
    expect(result.current.recipientCount).toBe(1);
    expect(result.current.smsEligible).toBe(1);

    await act(async () => {
      resolveInitial?.({
        success: true,
        rows: [{ ...attendee, id: 'stale', name: 'Stale Result' }],
        hasMore: false,
        nextCursor: null,
        pageSize: 50,
      });
      await Promise.resolve();
    });
    expect(result.current.pickerRows).toEqual([attendee]);
    expect(result.current.individualIds.has(attendee.id)).toBe(true);
  });

  it('sends one exact request, reuses its UUID after transport failure, and clears on success', async () => {
    const requestId = '550e8400-e29b-41d4-a716-446655440000';
    const randomUuid = vi
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValue(requestId);
    mocks.sendBroadcast
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce({
        success: true,
        emailSent: 3,
        smsSent: 0,
        failed: 0,
      });
    const { result } = renderHook(() => useMessagingClient(controllerInput));
    await advance(150);
    act(() => {
      result.current.setSubject('  Event update  ');
      result.current.setEmailBody('<p>Hello team</p>', 'Hello team');
    });

    await act(async () => result.current.handleSend());
    expect(mocks.toastError).toHaveBeenCalledWith('Send failed');
    await act(async () => result.current.handleSend());

    expect(randomUuid).toHaveBeenCalledTimes(1);
    expect(mocks.sendBroadcast).toHaveBeenCalledTimes(2);
    expect(mocks.sendBroadcast).toHaveBeenLastCalledWith({
      requestId,
      eventId: 'event-1',
      slug: 'all-things-ai',
      channel: 'EMAIL',
      subject: 'Event update',
      body: '<p>Hello team</p>',
      bodyFormat: 'html',
      smsBody: undefined,
      audience: {
        mode: 'segment',
        groups: ['attendees'],
        ticketTypeIds: [],
        statuses: [],
        checkedIn: 'all',
        individualIds: undefined,
        savedSegmentId: undefined,
        sponsorTierIds: undefined,
        volunteerStatuses: undefined,
      },
    });
    expect(confirm).toHaveBeenLastCalledWith(
      'Email 3 recipient(s)?\n\nAudience: All classes'
    );
    expect(result.current.subject).toBe('');
    expect(result.current.emailBodyHtml).toBe('');
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'Sent — 3 email, 0 SMS'
    );
  });

  it('reuses requestId when sendBroadcast returns Could not queue (ambiguous enqueue)', async () => {
    const requestId = '550e8400-e29b-41d4-a716-446655440000';
    const randomUuid = vi
      .spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce(requestId)
      .mockReturnValueOnce('11111111-2222-4333-8444-555555555555');
    mocks.sendBroadcast
      .mockResolvedValueOnce({
        success: false,
        error: 'Could not queue this broadcast for delivery. Try again.',
        reuseRequestId: true,
        recipientCount: 3,
        emailSent: 0,
        smsSent: 0,
        failed: 0,
      })
      .mockResolvedValueOnce({
        success: true,
        queued: true,
        recipientCount: 3,
        emailSent: 0,
        smsSent: 0,
        failed: 0,
      });
    const { result } = renderHook(() => useMessagingClient(controllerInput));
    await advance(150);
    act(() => {
      result.current.setSubject('Event update');
      result.current.setEmailBody('<p>Hello team</p>', 'Hello team');
    });

    await act(async () => result.current.handleSend());
    expect(mocks.toastError).toHaveBeenCalledWith(
      'Could not queue this broadcast for delivery. Try again.'
    );
    await act(async () => result.current.handleSend());

    expect(randomUuid).toHaveBeenCalledTimes(1);
    expect(mocks.sendBroadcast).toHaveBeenCalledTimes(2);
    expect(mocks.sendBroadcast.mock.calls[0]?.[0].requestId).toBe(requestId);
    expect(mocks.sendBroadcast.mock.calls[1]?.[0].requestId).toBe(requestId);
  });

  it('mints a fresh requestId after a validation success:false that never created a broadcast', async () => {
    const firstId = '550e8400-e29b-41d4-a716-446655440000';
    const secondId = '11111111-2222-4333-8444-555555555555';
    vi.spyOn(globalThis.crypto, 'randomUUID')
      .mockReturnValueOnce(firstId)
      .mockReturnValueOnce(secondId);
    mocks.sendBroadcast
      .mockResolvedValueOnce({
        success: false,
        error: 'No recipients match this audience',
      })
      .mockResolvedValueOnce({
        success: true,
        queued: true,
        recipientCount: 3,
        emailSent: 0,
        smsSent: 0,
        failed: 0,
      });
    const { result } = renderHook(() => useMessagingClient(controllerInput));
    await advance(150);
    act(() => {
      result.current.setSubject('Event update');
      result.current.setEmailBody('<p>Hello team</p>', 'Hello team');
    });

    await act(async () => result.current.handleSend());
    await act(async () => result.current.handleSend());

    expect(mocks.sendBroadcast.mock.calls[0]?.[0].requestId).toBe(firstId);
    expect(mocks.sendBroadcast.mock.calls[1]?.[0].requestId).toBe(secondId);
  });

  it('toasts queued language when the action returns queued: true', async () => {
    mocks.sendBroadcast.mockResolvedValue({
      success: true,
      queued: true,
      recipientCount: 5,
      emailSent: 0,
      smsSent: 0,
      failed: 0,
    });
    const { result } = renderHook(() => useMessagingClient(controllerInput));
    await advance(150);
    act(() => {
      result.current.setSubject('Event update');
      result.current.setEmailBody('<p>Hello team</p>', 'Hello team');
    });

    await act(async () => result.current.handleSend());

    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'Queued — sending to 5 recipient(s)'
    );
    expect(result.current.subject).toBe('');
    expect(result.current.emailBodyHtml).toBe('');
  });

  it('keeps send and test delivery single-flight and validates empty content locally', async () => {
    let releaseSend:
      | ((value: { success: true; emailSent: number; smsSent: number }) => void)
      | undefined;
    let releaseTest: ((value: { success: true }) => void) | undefined;
    mocks.sendBroadcast.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseSend = resolve;
        })
    );
    mocks.sendTestBroadcast.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseTest = resolve;
        })
    );
    const { result } = renderHook(() => useMessagingClient(controllerInput));
    await advance(150);

    await act(async () => result.current.handleSend());
    expect(mocks.toastError).toHaveBeenLastCalledWith('Write a message first');

    act(() => {
      result.current.setSubject('Test');
      result.current.setEmailBody('<p>Body</p>', 'Body');
    });
    let firstSend!: Promise<void>;
    await act(async () => {
      firstSend = result.current.handleSend();
      await result.current.handleSend();
    });
    expect(mocks.sendBroadcast).toHaveBeenCalledTimes(1);

    await act(async () => {
      releaseSend?.({ success: true, emailSent: 1, smsSent: 0 });
      await firstSend;
    });

    act(() => {
      result.current.setSubject('Test subject');
      result.current.setEmailBody('<p>Preview</p>', 'Preview');
    });
    let firstTest!: Promise<void>;
    await act(async () => {
      firstTest = result.current.handleSendTest();
      await result.current.handleSendTest();
    });
    expect(mocks.sendTestBroadcast).toHaveBeenCalledTimes(1);
    expect(mocks.sendTestBroadcast).toHaveBeenCalledWith({
      eventId: 'event-1',
      slug: 'all-things-ai',
      subject: 'Test subject',
      body: '<p>Preview</p>',
      bodyFormat: 'html',
    });
    await act(async () => {
      releaseTest?.({ success: true });
      await firstTest;
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      'Test email sent to your account'
    );
  });

  it('treats whitespace and default-ignorable characters as empty', () => {
    expect(hasMeaningfulMessageText(' \n\t\u200B\uFEFF')).toBe(false);
    expect(hasMeaningfulMessageText(' \u200BHello')).toBe(true);
  });
});
