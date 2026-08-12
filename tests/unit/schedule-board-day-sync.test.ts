/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { act, createElement, Fragment, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduleBoard } from '../../src/app/(admin)/organizer/events/[slug]/schedule/components/schedule-board';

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

const noopAsync = async () => {};

function boardProps(overrides: {
  eventStart?: string;
  eventEnd?: string;
  sessions?: Array<{
    id: string;
    eventId: string;
    title: string;
    roomId: string | null;
    trackId: null;
    slug: null;
    description: null;
    speakerName: string;
    speakerTitle: null;
    speakerCompany: null;
    speakerBio: null;
    speakerPhoto: null;
    speakerXHandle: null;
    speakerLinkedin: null;
    startTime: string;
    endTime: string;
    capacityOverride: null;
    signupsEnabled: null;
    sessionType: 'TALK';
    tags: never[];
    slideCount: number;
    slidesBaseUrl: null;
    slidesUrl: null;
    recordingUrl: null;
    highlightVideoUrl: null;
    isPublished: boolean;
    isFeatured: boolean;
    featuredOrder: null;
    recapSummary: null;
    newsletterSummary: null;
    recapAiGeneratedAt: null;
    recapPublished: boolean;
    createdAt: string;
    track: null;
    room: typeof room | null;
  }>;
} = {}) {
  return {
    sessions: overrides.sessions ?? [],
    rooms: [room],
    acceptedTalks: [],
    eventStart: overrides.eventStart ?? '2027-04-08T00:00:00.000Z',
    eventEnd: overrides.eventEnd ?? '2027-04-10T23:59:59.000Z',
    timeZone: 'UTC',
    busy: false,
    onMoveSession: noopAsync,
    onScheduleAcceptedTalk: noopAsync,
    onResizeSession: noopAsync,
    onUnassignSession: noopAsync,
  };
}

function dayButtons(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Schedule day"] button')
  );
}

function pressedDayKeys(container: HTMLElement) {
  return dayButtons(container)
    .filter((btn) => btn.getAttribute('aria-pressed') === 'true')
    .map((btn) => btn.textContent ?? '');
}

describe('ScheduleBoard selectedDay resync (#1217)', () => {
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

  it('resets selectedDay when eventStart/eventEnd drop the previously selected day', async () => {
    // Initial range: Apr 8–10 (UTC). No sessions, so days come only from the range.
    await act(async () => {
      root.render(createElement(ScheduleBoard, boardProps()));
    });

    const initialButtons = dayButtons(container);
    expect(initialButtons.length).toBe(3);
    // Select a day that has no sessions (the middle day, Apr 9).
    await act(async () => {
      initialButtons[1]?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(pressedDayKeys(container).length).toBe(1);
    const selectedLabel = pressedDayKeys(container)[0];
    // Middle day should be something like "Fri, Apr 9" (not the first day).
    expect(selectedLabel).toMatch(/Apr 9/);

    // Shrink the event to Apr 8 only so the previously selected Apr 9 drops out of days.
    await act(async () => {
      root.render(
        createElement(
          ScheduleBoard,
          boardProps({
            eventStart: '2027-04-08T00:00:00.000Z',
            eventEnd: '2027-04-08T23:59:59.000Z',
          })
        )
      );
    });

    const afterButtons = dayButtons(container);
    expect(afterButtons.length).toBe(1);
    // selectedDay must resync to the remaining valid day (days[0]), not stay stale.
    expect(pressedDayKeys(container).length).toBe(1);
    expect(pressedDayKeys(container)[0]).toMatch(/Apr 8/);
    expect(pressedDayKeys(container)[0]).not.toMatch(/Apr 9/);
  });
});
