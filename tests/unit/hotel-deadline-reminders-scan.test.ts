/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #9 — the daily hotel booking-deadline reminder scan. Covers:
 * - only hotels whose deadline matches today (via getHotelsDueForReminder)
 *   trigger any notify call at all;
 * - every non-cancelled registration for a matching event is notified once
 *   per due hotel;
 * - a CANCELLED registration is excluded from the DB query itself (asserted
 *   via the `where` the fake db receives) — the opted-in/CommPreference
 *   gate itself is covered by hotel-deadline-reminders-legs.test.ts, this
 *   test proves the SCAN wires that gate in via `notify` and respects its
 *   result in the sent/skipped counts;
 * - pagination across events and registrations.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

// The module under test wires real deps by default; tests always inject
// fakes via `runHotelDeadlineReminderScan`'s second argument, so keep the
// heavyweight imports inert.
vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/comm-preferences', () => ({
  canSend: vi.fn(async () => true),
}));
vi.mock('@/lib/resend', () => ({
  isResendConfigured: vi.fn(() => true),
  sendEmail: vi.fn(async () => ({ success: true })),
}));

import {
  REMINDER_EVENT_PAGE_SIZE,
  REMINDER_REGISTRATION_PAGE_SIZE,
  runHotelDeadlineReminderScan,
  type HotelReminderEventRow,
  type HotelReminderNotifier,
  type HotelReminderRegistrationRow,
  type HotelReminderScanDb,
} from '@/inngest/hotel-deadline-reminders';

const NOW = new Date('2026-08-27T13:00:00Z');

function makeEvent(
  overrides: Partial<HotelReminderEventRow> & { id: string }
): HotelReminderEventRow {
  return {
    slug: overrides.id,
    name: `Event ${overrides.id}`,
    pageConfig: null,
    ...overrides,
  };
}

function makeRegistration(
  overrides: Partial<HotelReminderRegistrationRow> & { id: string }
): HotelReminderRegistrationRow {
  return {
    email: `${overrides.id}@example.com`,
    firstName: 'Ada',
    lastName: 'Lovelace',
    ...overrides,
  };
}

function makeFakeDb(
  events: HotelReminderEventRow[],
  registrationsByEventId: Record<string, HotelReminderRegistrationRow[]>
): HotelReminderScanDb {
  return {
    event: {
      findMany: vi.fn(async ({ take, cursor }) => {
        const startIndex = cursor
          ? events.findIndex((e) => e.id === cursor.id) + 1
          : 0;
        return events.slice(startIndex, startIndex + take);
      }),
    },
    registration: {
      findMany: vi.fn(async ({ where, take, cursor }) => {
        const eventId = (where as { eventId: string }).eventId;
        const all = registrationsByEventId[eventId] ?? [];
        const startIndex = cursor
          ? all.findIndex((r) => r.id === cursor.id) + 1
          : 0;
        return all.slice(startIndex, startIndex + take);
      }),
    },
  };
}

// Deadline exactly 7 days (the default lead time) after NOW's calendar date.
const DUE_HOTEL_DEADLINE = '2026-09-03';
const NOT_DUE_HOTEL_DEADLINE = '2026-12-25';

describe('runHotelDeadlineReminderScan', () => {
  let notify: ReturnType<typeof vi.fn> & HotelReminderNotifier;

  beforeEach(() => {
    notify = vi.fn(async () => ({ sent: true, reason: 'ok' as const }));
  });

  it('does nothing for an event whose hotels have no deadline due today', async () => {
    const events = [
      makeEvent({
        id: 'evt-1',
        pageConfig: {
          travelContent: {
            hotels: [{ name: 'A', bookingDeadline: NOT_DUE_HOTEL_DEADLINE }],
          },
        },
      }),
    ];
    const db = makeFakeDb(events, { 'evt-1': [makeRegistration({ id: 'reg-1' })] });

    const result = await runHotelDeadlineReminderScan(NOW, { db, notify });

    expect(notify).not.toHaveBeenCalled();
    expect(result).toEqual({
      eventsScanned: 1,
      recipientsScanned: 0,
      sent: 0,
      skipped: 0,
    });
  });

  it('does nothing for an event with no travel content at all', async () => {
    const events = [makeEvent({ id: 'evt-1', pageConfig: { travelContent: null } })];
    const db = makeFakeDb(events, { 'evt-1': [makeRegistration({ id: 'reg-1' })] });

    await runHotelDeadlineReminderScan(NOW, { db, notify });

    expect(notify).not.toHaveBeenCalled();
  });

  it('notifies every non-cancelled registration once for a hotel due today', async () => {
    const events = [
      makeEvent({
        id: 'evt-1',
        name: 'DevConf',
        slug: 'devconf',
        pageConfig: {
          travelContent: {
            hotels: [
              {
                id: 'hotel-1',
                name: 'Marriott',
                bookingDeadline: DUE_HOTEL_DEADLINE,
              },
            ],
          },
        },
      }),
    ];
    const registrations = [
      makeRegistration({ id: 'reg-1' }),
      makeRegistration({ id: 'reg-2' }),
    ];
    const db = makeFakeDb(events, { 'evt-1': registrations });

    const result = await runHotelDeadlineReminderScan(NOW, { db, notify });

    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'evt-1',
        eventSlug: 'devconf',
        eventName: 'DevConf',
        hotelId: 'hotel-1',
        hotelName: 'Marriott',
        bookingDeadline: DUE_HOTEL_DEADLINE,
        registrationId: 'reg-1',
        email: 'reg-1@example.com',
      })
    );
    expect(result).toEqual({
      eventsScanned: 1,
      recipientsScanned: 2,
      sent: 2,
      skipped: 0,
    });
  });

  it('excludes CANCELLED registrations from the query itself', async () => {
    const events = [
      makeEvent({
        id: 'evt-1',
        pageConfig: {
          travelContent: { hotels: [{ name: 'A', bookingDeadline: DUE_HOTEL_DEADLINE }] },
        },
      }),
    ];
    const db = makeFakeDb(events, { 'evt-1': [] });

    await runHotelDeadlineReminderScan(NOW, { db, notify });

    const findManyMock = db.registration.findMany as ReturnType<typeof vi.fn>;
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          eventId: 'evt-1',
          status: { not: 'CANCELLED' },
        }),
      })
    );
  });

  it('counts a notify result of sent:false as skipped (e.g. opted-out) without throwing', async () => {
    notify = vi.fn(async () => ({ sent: false, reason: 'opted_out' as const }));
    const events = [
      makeEvent({
        id: 'evt-1',
        pageConfig: {
          travelContent: { hotels: [{ name: 'A', bookingDeadline: DUE_HOTEL_DEADLINE }] },
        },
      }),
    ];
    const db = makeFakeDb(events, { 'evt-1': [makeRegistration({ id: 'reg-1' })] });

    const result = await runHotelDeadlineReminderScan(NOW, { db, notify });

    expect(result.sent).toBe(0);
    expect(result.skipped).toBe(1);
  });

  it('keeps scanning the rest of the page when one notify call throws, then surfaces the transient failure by throwing (so Inngest retries)', async () => {
    notify = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ sent: true, reason: 'ok' as const });
    const events = [
      makeEvent({
        id: 'evt-1',
        pageConfig: {
          travelContent: { hotels: [{ name: 'A', bookingDeadline: DUE_HOTEL_DEADLINE }] },
        },
      }),
    ];
    const registrations = [
      makeRegistration({ id: 'reg-1' }),
      makeRegistration({ id: 'reg-2' }),
    ];
    const db = makeFakeDb(events, { 'evt-1': registrations });

    // A thrown/transient notify failure ('notify_threw') is NOT a terminal
    // skip reason (unlike 'opted_out' above) — eligibility matches exactly
    // one calendar day, so swallowing it would lose the reminder forever.
    // The scan still processes every recipient before surfacing this.
    await expect(runHotelDeadlineReminderScan(NOW, { db, notify })).rejects.toThrow(
      /1 reminder send\(s\) failed transiently/
    );
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it('does not throw when every skip is for a terminal reason (opted-out, no-email, etc.)', async () => {
    notify = vi.fn(async () => ({ sent: false, reason: 'no_email' as const }));
    const events = [
      makeEvent({
        id: 'evt-1',
        pageConfig: {
          travelContent: { hotels: [{ name: 'A', bookingDeadline: DUE_HOTEL_DEADLINE }] },
        },
      }),
    ];
    const db = makeFakeDb(events, { 'evt-1': [makeRegistration({ id: 'reg-1' })] });

    const result = await runHotelDeadlineReminderScan(NOW, { db, notify });
    expect(result.skipped).toBe(1);
    expect(result.sent).toBe(0);
  });

  it('pages through every event, not just the first page', async () => {
    const events = Array.from({ length: REMINDER_EVENT_PAGE_SIZE + 5 }, (_, i) =>
      makeEvent({
        id: `evt-${i}`,
        pageConfig: {
          travelContent: { hotels: [{ name: 'A', bookingDeadline: DUE_HOTEL_DEADLINE }] },
        },
      })
    );
    const registrationsByEventId = Object.fromEntries(
      events.map((e) => [e.id, [makeRegistration({ id: `reg-${e.id}` })]])
    );
    const db = makeFakeDb(events, registrationsByEventId);

    const result = await runHotelDeadlineReminderScan(NOW, { db, notify });

    expect(result.eventsScanned).toBe(events.length);
    expect(notify).toHaveBeenCalledTimes(events.length);
  });

  it('pages through every registration for one event, not just the first page', async () => {
    const events = [
      makeEvent({
        id: 'evt-1',
        pageConfig: {
          travelContent: { hotels: [{ name: 'A', bookingDeadline: DUE_HOTEL_DEADLINE }] },
        },
      }),
    ];
    const registrations = Array.from(
      { length: REMINDER_REGISTRATION_PAGE_SIZE + 5 },
      (_, i) => makeRegistration({ id: `reg-${i}` })
    );
    const db = makeFakeDb(events, { 'evt-1': registrations });

    const result = await runHotelDeadlineReminderScan(NOW, { db, notify });

    expect(result.recipientsScanned).toBe(registrations.length);
    expect(notify).toHaveBeenCalledTimes(registrations.length);
  });
});
