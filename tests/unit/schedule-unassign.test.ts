/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement, Fragment, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ScheduleBuilder from '../../src/app/(admin)/organizer/events/[slug]/schedule/schedule-builder';
import { SLOT_HEIGHT } from '../../src/app/(admin)/organizer/events/[slug]/schedule/components/schedule-board-dnd';

const actionMocks = vi.hoisted(() => ({
  createSession: vi.fn(),
  updateSession: vi.fn(),
  deleteSession: vi.fn(),
  createTrack: vi.fn(),
  updateTrack: vi.fn(),
  deleteTrack: vi.fn(),
  togglePublishSession: vi.fn(),
  toggleFeaturedSession: vi.fn(),
  moveFeaturedSession: vi.fn(),
  bulkPublishSessions: vi.fn(),
  moveSessionOnSchedule: vi.fn(),
  scheduleAcceptedTalkOnSchedule: vi.fn(),
  setScheduleVisibility: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock('../../src/app/(admin)/organizer/events/[slug]/schedule/actions', () => actionMocks);
vi.mock('sonner', () => ({ toast: toastMocks }));
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  DragOverlay: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  KeyboardSensor: function KeyboardSensor() {},
  PointerSensor: function PointerSensor() {},
  closestCenter: vi.fn(),
  useSensor: vi.fn(() => ({})),
  useSensors: vi.fn((...sensors: unknown[]) => sensors),
  useDraggable: vi.fn(() => ({
    attributes: { role: 'button', 'aria-roledescription': 'draggable' },
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    isDragging: false,
  })),
  useDroppable: vi.fn(() => ({
    setNodeRef: vi.fn(),
    isOver: false,
  })),
}));

const room = {
  id: 'room_main',
  venueId: 'venue_one',
  name: 'Main Hall',
  capacity: 200,
  softCapacity: null,
  roomType: 'MAIN_STAGE' as const,
  floor: null,
  building: null,
  avEquipment: null,
  accessibleEntrance: true,
  notes: null,
  isActive: true,
  createdAt: new Date('2027-04-08T00:00:00.000Z'),
};

const sessionBase = {
  eventId: 'event_one',
  trackId: null,
  slug: null,
  description: null,
  speakerName: 'Ada Lovelace',
  speakerTitle: null,
  speakerCompany: null,
  speakerBio: null,
  speakerPhoto: null,
  speakerXHandle: null,
  speakerLinkedin: null,
  startTime: '2027-04-08T14:00:00.000Z',
  endTime: '2027-04-08T14:15:00.000Z',
  capacityOverride: null,
  signupsEnabled: null,
  sessionType: 'TALK' as const,
  tags: [],
  slideCount: 0,
  slidesBaseUrl: null,
  slidesUrl: null,
  recordingUrl: null,
  highlightVideoUrl: null,
  isPublished: false,
  isFeatured: false,
  featuredOrder: null,
  recapSummary: null,
  newsletterSummary: null,
  recapAiGeneratedAt: null,
  recapPublished: false,
  createdAt: '2027-01-01T00:00:00.000Z',
  track: null,
};

const assignedSession = {
  ...sessionBase,
  id: 'session_assigned',
  title: 'Assigned session',
  roomId: room.id,
  room,
};

const secondAssignedSession = {
  ...sessionBase,
  id: 'session_second',
  title: 'Second assigned session',
  startTime: '2027-04-08T14:15:00.000Z',
  endTime: '2027-04-08T14:30:00.000Z',
  roomId: room.id,
  room,
};

const unassignedSession = {
  ...sessionBase,
  id: 'session_unassigned',
  title: 'Already unassigned',
  startTime: '2027-04-08T16:00:00.000Z',
  endTime: '2027-04-08T17:00:00.000Z',
  roomId: null,
  room: null,
};

function builderProps(sessions = [assignedSession, secondAssignedSession, unassignedSession]) {
  return {
    event: {
      id: 'event_one',
      slug: 'demo',
      name: 'Demo Conference',
      startDate: '2027-04-08T00:00:00.000Z',
      endDate: '2027-04-08T23:59:59.000Z',
      timezone: 'UTC',
      scheduleStatus: 'DRAFT' as const,
      schedulePublishedAt: null,
      tracks: [],
      sessions,
      venue: { rooms: [room] },
    },
    trackPopularity: {
      available: true,
      lookbackDays: 90,
      uniqueVisitorsByTrackId: {},
    },
    allSessions: sessions,
    acceptedTalks: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function button(container: HTMLElement, label: string) {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}

function trayContains(container: HTMLElement, title: string) {
  const trayButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('aside button'));
  return trayButtons.some((item) => item.textContent?.includes(title));
}

describe('schedule unassign action', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (
      globalThis as typeof globalThis & {
        IS_REACT_ACT_ENVIRONMENT: boolean;
      }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.clearAllMocks();
  });

  it('uses the existing optimistic move and undo path from an assigned-only control', async () => {
    const firstMove = deferred<{
      ok: true;
      session: typeof unassignedSession;
      warnings: string[];
      propagationEvents: string[];
    }>();
    actionMocks.moveSessionOnSchedule
      .mockImplementationOnce(() => firstMove.promise)
      .mockResolvedValueOnce({
        ok: true,
        session: assignedSession,
        warnings: [],
        propagationEvents: [],
      });

    await act(async () => {
      root.render(createElement(ScheduleBuilder, builderProps()));
    });

    const remove = button(container, 'Remove Assigned session from schedule');
    expect(remove).not.toBeNull();
    expect(remove?.textContent).toContain('Remove');
    expect(remove?.className).toContain('min-h-11');
    expect(remove?.className).toContain('min-w-11');
    expect(remove?.getAttribute('aria-roledescription')).toBeNull();
    expect(button(container, 'Remove Already unassigned from schedule')).toBeNull();
    expect(button(container, 'Move Assigned session, 2:00 PM to 2:15 PM')).not.toBe(remove);

    const firstCard = remove?.closest<HTMLElement>('article');
    const secondCard = button(container, 'Remove Second assigned session from schedule')?.closest<HTMLElement>(
      'article'
    );
    expect(SLOT_HEIGHT).toBeGreaterThanOrEqual(44);
    expect(Number.parseFloat(firstCard?.style.height ?? '0')).toBeGreaterThanOrEqual(44);
    expect(
      Number.parseFloat(firstCard?.style.top ?? '0') +
        Number.parseFloat(firstCard?.style.height ?? '0')
    ).toBeLessThanOrEqual(Number.parseFloat(secondCard?.style.top ?? '0'));

    act(() => {
      remove?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(actionMocks.moveSessionOnSchedule).toHaveBeenCalledWith({
      eventId: 'event_one',
      sessionId: assignedSession.id,
      expected: {
        roomId: room.id,
        startTime: assignedSession.startTime,
        endTime: assignedSession.endTime,
      },
      target: {
        roomId: null,
        startTime: assignedSession.startTime,
        endTime: assignedSession.endTime,
      },
    });
    expect(button(container, 'Remove Assigned session from schedule')).toBeNull();
    expect(trayContains(container, assignedSession.title)).toBe(true);
    expect(button(container, 'Remove Second assigned session from schedule')?.disabled).toBe(true);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

    await act(async () => {
      firstMove.resolve({
        ok: true,
        session: { ...assignedSession, roomId: null, room: null },
        warnings: [],
        propagationEvents: [],
      });
      await firstMove.promise;
    });

    const undo = Array.from(container.querySelectorAll('button')).find(
      (item) => item.textContent === 'Undo last draft change'
    );
    expect(undo).toBeDefined();
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();

    await act(async () => {
      undo?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(actionMocks.moveSessionOnSchedule).toHaveBeenNthCalledWith(2, {
      eventId: 'event_one',
      sessionId: assignedSession.id,
      expected: {
        roomId: null,
        startTime: assignedSession.startTime,
        endTime: assignedSession.endTime,
      },
      target: {
        roomId: room.id,
        startTime: assignedSession.startTime,
        endTime: assignedSession.endTime,
      },
    });
    expect(button(container, 'Remove Assigned session from schedule')).not.toBeNull();
    expect(trayContains(container, assignedSession.title)).toBe(false);
  });

  it('rolls the card back out of the tray when the move is rejected', async () => {
    const rejectedMove = deferred<{
      ok: false;
      code: 'CONFLICT';
      error: string;
    }>();
    actionMocks.moveSessionOnSchedule.mockImplementationOnce(() => rejectedMove.promise);

    await act(async () => {
      root.render(createElement(ScheduleBuilder, builderProps([assignedSession])));
    });

    act(() => {
      button(container, 'Remove Assigned session from schedule')?.dispatchEvent(
        new MouseEvent('click', { bubbles: true })
      );
    });
    expect(trayContains(container, assignedSession.title)).toBe(true);

    await act(async () => {
      rejectedMove.resolve({
        ok: false,
        code: 'CONFLICT',
        error: 'The schedule changed elsewhere.',
      });
      await rejectedMove.promise;
    });

    expect(button(container, 'Remove Assigned session from schedule')).not.toBeNull();
    expect(trayContains(container, assignedSession.title)).toBe(false);
    expect(toastMocks.error).toHaveBeenCalledWith('The schedule changed elsewhere.', {
      description: 'Your local change was rolled back so you do not overwrite newer work.',
    });
  });
});
