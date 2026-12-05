/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/app/(admin)/organizer/events/[slug]/schedule/actions', () => ({
  linkSessionSpeakerAccount: vi.fn(),
  unlinkSessionSpeakerAccount: vi.fn(),
  createWorkshopMaterial: vi.fn(),
  deleteWorkshopMaterial: vi.fn(),
  updateWorkshopMaterial: vi.fn(),
}));

import SessionModal from '../../src/app/(admin)/organizer/events/[slug]/schedule/components/session-modal';
import type { ScheduleSession } from '../../src/app/(admin)/organizer/events/[slug]/schedule/schedule-types';

function setValue(element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = Object.getPrototypeOf(element) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

function button(container: HTMLElement, text: RegExp): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((b) =>
    text.test(b.textContent ?? '') || text.test(b.getAttribute('aria-label') ?? ''),
  );
  if (!found) throw new Error(`No button matching ${text}`);
  return found;
}

function rowNames(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLInputElement>('[data-testid="co-speaker-row"] input[id$="-name"]')].map(
    (input) => input.value,
  );
}

const panelSession = {
  id: 'sess_panel',
  eventId: 'evt_1',
  title: 'Agents in production',
  slug: null,
  description: null,
  speakerName: 'Ada Lovelace',
  speakerTitle: 'Moderator',
  speakerCompany: null,
  speakerBio: null,
  speakerBlurb: null,
  speakerPhoto: null,
  speakerXHandle: null,
  speakerLinkedin: null,
  speakerClerkUserId: null,
  startTime: '2027-04-08T14:00:00.000Z',
  endTime: '2027-04-08T15:00:00.000Z',
  createdAt: '2027-01-01T00:00:00.000Z',
  capacityOverride: null,
  signupsEnabled: null,
  sessionType: 'PANEL',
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
  trackId: null,
  roomId: null,
  track: null,
  room: null,
  speakers: [
    { id: 'r_ada', name: 'Ada Lovelace', displayOrder: 0 },
    { id: 'r_grace', name: 'Grace Hopper', company: 'US Navy', displayOrder: 1 },
    { id: 'r_linus', name: 'Linus Torvalds', displayOrder: 2, seedBatch: 'demo-2026' },
  ],
  workshopMaterials: [],
} as unknown as ScheduleSession;

describe('session modal co-speakers', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('builds a panel on create: add panelists, reorder, remove, and send the lineup', async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    await act(async () => {
      root.render(
        createElement(SessionModal, {
          open: true,
          mode: 'create',
          eventId: 'evt_1',
          tracks: [],
          rooms: [],
          onClose: vi.fn(),
          onCreate,
          onUpdate: vi.fn(),
        }),
      );
    });

    expect(container.textContent).toContain('Co-speakers');
    await act(async () => {
      setValue(container.querySelector('select[name="sessionType"]')!, 'PANEL');
    });
    expect(container.textContent).toContain('Panelists');

    for (const name of ['Grace Hopper', 'Linus Torvalds', 'Margaret Hamilton']) {
      await act(async () => button(container, /Add panelist/).click());
      const inputs = container.querySelectorAll<HTMLInputElement>('[data-testid="co-speaker-row"] input[id$="-name"]');
      await act(async () => setValue(inputs[inputs.length - 1]!, name));
    }
    const photo = container.querySelectorAll<HTMLInputElement>('[data-testid="co-speaker-row"] input[id$="-photo"]')[0]!;
    await act(async () => setValue(photo, 'https://cdn.example.com/grace.jpg'));

    await act(async () => button(container, /Move Margaret Hamilton up/).click());
    await act(async () => button(container, /Remove Linus Torvalds/).click());
    expect(rowNames(container)).toEqual(['Grace Hopper', 'Margaret Hamilton']);

    await act(async () => {
      setValue(container.querySelector('input[name="title"]')!, 'Agents in production');
      setValue(container.querySelector('input[name="speakerName"]')!, 'Ada Lovelace');
      setValue(container.querySelector('input[name="startTime"]')!, '2027-04-08T14:00');
      setValue(container.querySelector('input[name="endTime"]')!, '2027-04-08T15:00');
    });
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionType: 'PANEL',
        speakerName: 'Ada Lovelace',
        coSpeakers: [
          expect.objectContaining({ id: null, name: 'Grace Hopper', imageUrl: 'https://cdn.example.com/grace.jpg' }),
          expect.objectContaining({ id: null, name: 'Margaret Hamilton', imageUrl: null }),
        ],
      }),
    );
  });

  it('loads saved panelists on edit without the primary and sends their row ids back', async () => {
    const onUpdate = vi.fn().mockResolvedValue(undefined);
    await act(async () => {
      root.render(
        createElement(SessionModal, {
          open: true,
          mode: 'edit',
          session: panelSession,
          eventId: 'evt_1',
          tracks: [],
          rooms: [],
          onClose: vi.fn(),
          onCreate: vi.fn(),
          onUpdate,
        }),
      );
    });

    expect(rowNames(container)).toEqual(['Grace Hopper', 'Linus Torvalds']);
    expect(container.querySelector('[data-testid="co-speakers-list"]')?.textContent).toContain('Seeded');
    expect(container.querySelector('[role="note"]')).toBeNull();

    await act(async () => button(container, /Move Linus Torvalds up/).click());
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(onUpdate).toHaveBeenCalledWith(
      'sess_panel',
      expect.objectContaining({
        coSpeakers: [
          expect.objectContaining({ id: 'r_linus', name: 'Linus Torvalds' }),
          expect.objectContaining({ id: 'r_grace', name: 'Grace Hopper', company: 'US Navy' }),
        ],
      }),
    );
  });

  it('explains when an imported combined name is only a label', async () => {
    await act(async () => {
      root.render(
        createElement(SessionModal, {
          open: true,
          mode: 'edit',
          session: { ...panelSession, speakerName: 'Grace Hopper & Linus Torvalds' } as ScheduleSession,
          eventId: 'evt_1',
          tracks: [],
          rooms: [],
          onClose: vi.fn(),
          onCreate: vi.fn(),
          onUpdate: vi.fn(),
        }),
      );
    });
    expect(rowNames(container)).toEqual(['Ada Lovelace', 'Grace Hopper', 'Linus Torvalds']);
    expect(container.querySelector('[role="note"]')?.textContent).toContain('treated as a label');
  });
});
