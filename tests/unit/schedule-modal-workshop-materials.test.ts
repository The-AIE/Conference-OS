/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001: adding or removing a workshop material in the session modal must not
 * discard the organizer's unsaved edits. Renders the REAL ScheduleBuilder and
 * its REAL SessionModal (with its initialization effect); only server actions,
 * toasts and drag-and-drop are mocked.
 */

import { createElement, Fragment, type ReactNode } from 'react';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '../helpers/component-render';

const actions = vi.hoisted(() => ({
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
  listWorkshopMaterials: vi.fn(),
  createWorkshopMaterial: vi.fn(),
  deleteWorkshopMaterial: vi.fn(),
  updateWorkshopMaterial: vi.fn(),
  linkSessionSpeakerAccount: vi.fn(),
  unlinkSessionSpeakerAccount: vi.fn(),
}));

vi.mock('@/app/(admin)/organizer/events/[slug]/schedule/actions', () => actions);
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock('@dnd-kit/core', () => ({
  DndContext: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  DragOverlay: ({ children }: { children: ReactNode }) => createElement(Fragment, null, children),
  KeyboardSensor: function KeyboardSensor() {},
  PointerSensor: function PointerSensor() {},
  closestCenter: vi.fn(),
  useSensor: vi.fn(() => ({})),
  useSensors: vi.fn((...sensors: unknown[]) => sensors),
  useDraggable: vi.fn(() => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    isDragging: false,
  })),
  useDroppable: vi.fn(() => ({ setNodeRef: vi.fn(), isOver: false })),
}));

const { default: ScheduleBuilder } = await import(
  '@/app/(admin)/organizer/events/[slug]/schedule/schedule-builder'
);

const sessionBase = {
  eventId: 'event_one',
  trackId: null,
  roomId: null,
  slug: null,
  speakerTitle: null,
  speakerCompany: null,
  speakerBio: null,
  speakerBlurb: null,
  speakerPhoto: null,
  speakerXHandle: null,
  speakerLinkedin: null,
  speakerClerkUserId: null as string | null,
  capacityOverride: null,
  signupsEnabled: null,
  sessionType: 'WORKSHOP' as const,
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
  seedBatch: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  track: null,
  room: null,
  speakers: [],
};

const prereqMaterial = {
  id: 'mat_prereq',
  sessionId: 'sess_ada',
  title: 'Install prerequisites',
  description: null,
  url: 'https://example.com/prereqs',
  kind: 'handout',
  isGated: false,
  displayOrder: 0,
};

const slidesMaterial = {
  id: 'mat_slides',
  sessionId: 'sess_ada',
  title: 'Workshop slides',
  description: null,
  url: null,
  kind: 'handout',
  isGated: true,
  displayOrder: 1,
};

const adaSession = {
  ...sessionBase,
  id: 'sess_ada',
  title: 'Original title',
  description: 'Original description',
  speakerName: 'Ada Lovelace',
  startTime: '2027-04-08T14:00:00.000Z',
  endTime: '2027-04-08T15:30:00.000Z',
  workshopMaterials: [prereqMaterial],
};

const graceSession = {
  ...sessionBase,
  id: 'sess_grace',
  title: 'Grace workshop',
  description: 'Grace description',
  speakerName: 'Grace Hopper',
  startTime: '2027-04-08T16:00:00.000Z',
  endTime: '2027-04-08T17:30:00.000Z',
  workshopMaterials: [],
};

function builderProps() {
  const sessions = [adaSession, graceSession];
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
      venue: { rooms: [] },
    },
    trackPopularity: { available: true, lookbackDays: 90, uniqueVisitorsByTrackId: {} },
    allSessions: sessions,
    acceptedTalks: [],
  };
}

/** A named button in the list row that shows this session title. */
function sessionRowButton(title: string, name: string) {
  const match = screen.getAllByRole('button', { name }).find((button) => {
    let row: HTMLElement | null = button.parentElement;
    while (row && row.querySelectorAll('button').length > 0) {
      const named = [...row.querySelectorAll('button')].filter((b) => b.textContent === name);
      if (named.length > 1) return false;
      if (row.textContent?.includes(title)) return true;
      row = row.parentElement;
    }
    return false;
  });
  if (!match) throw new Error(`no ${name} button for ${title}`);
  return match;
}

/** The Edit button in the list row that shows this session title. */
function openEdit(title: string) {
  fireEvent.click(sessionRowButton(title, 'Edit'));
}

const titleInput = () => document.querySelector<HTMLInputElement>('input[name="title"]')!;
const descriptionInput = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[name="description"]')!;
const materialsEditor = () => screen.getByTestId('workshop-materials-editor');
const materialTitles = () =>
  within(materialsEditor())
    .queryAllByRole('listitem')
    .map((item) => item.querySelector('p.font-medium')?.textContent);
const closeModal = () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

/**
 * Clicks inside an async act() so the mocked action's resolution, the list
 * update and any effects it triggers (the modal's init effect included) all
 * flush before the caller asserts. A waitFor on the material alone can pass
 * before a form reset commits.
 */
async function clickAndSettle(button: HTMLElement) {
  await act(async () => {
    fireEvent.click(button);
  });
}

async function addMaterial(title: string) {
  fireEvent.change(within(materialsEditor()).getByPlaceholderText('e.g. Workshop slides'), {
    target: { value: title },
  });
  await clickAndSettle(within(materialsEditor()).getByRole('button', { name: 'Add material' }));
  expect(materialTitles()).toContain(title);
}

function renderBuilderInListView() {
  render(createElement(ScheduleBuilder, builderProps()));
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  actions.createWorkshopMaterial.mockResolvedValue({ ok: true, material: slidesMaterial });
  actions.deleteWorkshopMaterial.mockResolvedValue({ ok: true });
});

describe('session modal: workshop materials keep unsaved edits (#2001)', () => {
  it('adding and removing a material leaves the edited title and description in place; another session, create mode and a reopen still reset the form', async () => {
    renderBuilderInListView();
    openEdit('Original title');
    expect(titleInput().value).toBe('Original title');
    expect(materialTitles()).toEqual(['Install prerequisites']);

    fireEvent.change(titleInput(), { target: { value: 'Edited title awaiting Save' } });
    fireEvent.change(descriptionInput(), { target: { value: 'Edited description' } });

    // Add a material.
    await addMaterial('Workshop slides');
    expect(actions.createWorkshopMaterial).toHaveBeenCalledWith(
      'event_one',
      'sess_ada',
      expect.objectContaining({ title: 'Workshop slides' }),
    );
    expect(materialTitles()).toEqual(['Install prerequisites', 'Workshop slides']);
    expect(titleInput().value).toBe('Edited title awaiting Save');
    expect(descriptionInput().value).toBe('Edited description');

    // Remove a material.
    const prereqRow = within(materialsEditor()).getByText('Install prerequisites').closest('li')!;
    await clickAndSettle(within(prereqRow).getByRole('button', { name: 'Delete' }));
    expect(materialTitles()).toEqual(['Workshop slides']);
    expect(actions.deleteWorkshopMaterial).toHaveBeenCalledWith(
      'event_one',
      'sess_ada',
      'mat_prereq',
    );
    expect(titleInput().value).toBe('Edited title awaiting Save');
    expect(descriptionInput().value).toBe('Edited description');

    // Opening a different session still resets the form.
    closeModal();
    openEdit('Grace workshop');
    expect(titleInput().value).toBe('Grace workshop');
    expect(descriptionInput().value).toBe('Grace description');
    expect(materialTitles()).toEqual([]);
    expect(within(materialsEditor()).getByText('No materials yet.')).toBeTruthy();

    // Create mode starts from a blank form with no materials editor.
    closeModal();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Session' }));
    expect(titleInput().value).toBe('');
    expect(descriptionInput().value).toBe('');
    expect(screen.queryByTestId('workshop-materials-editor')).toBeNull();

    // Reopening Ada without saving shows her saved values and current materials.
    closeModal();
    openEdit('Original title');
    expect(titleInput().value).toBe('Original title');
    expect(descriptionInput().value).toBe('Original description');
    expect(materialTitles()).toEqual(['Workshop slides']);
  });

  it('save and reopen shows the saved title and the added material', async () => {
    renderBuilderInListView();
    openEdit('Original title');
    fireEvent.change(titleInput(), { target: { value: 'Saved title' } });
    await addMaterial('Workshop slides');
    expect(titleInput().value).toBe('Saved title');

    // The update action returns the bare session row, without relations.
    const { workshopMaterials: _materials, track: _track, room: _room, speakers: _speakers, ...row } =
      adaSession;
    actions.updateSession.mockResolvedValue({ ...row, title: 'Saved title' });
    fireEvent.submit(titleInput().closest('form')!);
    await waitFor(() => expect(document.querySelector('input[name="title"]')).toBeNull());
    expect(actions.updateSession).toHaveBeenCalledWith(
      'event_one',
      'sess_ada',
      expect.objectContaining({ title: 'Saved title' }),
    );

    openEdit('Saved title');
    expect(titleInput().value).toBe('Saved title');
    expect(descriptionInput().value).toBe('Original description');
    expect(materialTitles()).toEqual(['Install prerequisites', 'Workshop slides']);
  });

  it('a material added while Update is pending is still in state after the save resolves', async () => {
    renderBuilderInListView();
    openEdit('Original title');
    expect(materialTitles()).toEqual(['Install prerequisites']);

    // The update action returns the bare session row, without relations.
    const { workshopMaterials: _materials, track: _track, room: _room, speakers: _speakers, ...row } =
      adaSession;
    let resolveUpdate: (value: typeof row) => void = () => {
      throw new Error('updateSession resolve is not armed');
    };
    actions.updateSession.mockReturnValue(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    });
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeTruthy();

    await addMaterial('Workshop slides');
    expect(materialTitles()).toEqual(['Install prerequisites', 'Workshop slides']);

    await act(async () => {
      resolveUpdate(row);
    });
    await waitFor(() => expect(document.querySelector('input[name="title"]')).toBeNull());

    openEdit('Original title');
    expect(materialTitles()).toEqual(['Install prerequisites', 'Workshop slides']);
  });

  it('a material added while Publish is pending is still in state after publish resolves', async () => {
    renderBuilderInListView();

    const { workshopMaterials: _materials, track: _track, room: _room, speakers: _speakers, ...row } =
      adaSession;
    let resolvePublish: (value: typeof row & { isPublished: boolean }) => void = () => {
      throw new Error('togglePublishSession resolve is not armed');
    };
    actions.togglePublishSession.mockReturnValue(
      new Promise((resolve) => {
        resolvePublish = resolve;
      }),
    );

    await act(async () => {
      fireEvent.click(sessionRowButton('Original title', 'Publish'));
    });

    await act(async () => {
      openEdit('Original title');
    });
    expect(materialTitles()).toEqual(['Install prerequisites']);

    await addMaterial('Workshop slides');
    expect(materialTitles()).toEqual(['Install prerequisites', 'Workshop slides']);

    await act(async () => {
      resolvePublish({ ...row, isPublished: true });
    });

    await act(async () => {
      closeModal();
    });
    await act(async () => {
      openEdit('Original title');
    });
    expect(materialTitles()).toEqual(['Install prerequisites', 'Workshop slides']);
  });

  it('a material added while Publish All Unpublished is pending is still in state after bulk publish resolves', async () => {
    renderBuilderInListView();

    let resolveBulk: (value: Array<{ id: string }>) => void = () => {
      throw new Error('bulkPublishSessions resolve is not armed');
    };
    actions.bulkPublishSessions.mockReturnValue(
      new Promise((resolve) => {
        resolveBulk = resolve;
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Publish All Unpublished' }));
    });

    await act(async () => {
      openEdit('Original title');
    });
    expect(materialTitles()).toEqual(['Install prerequisites']);

    await addMaterial('Workshop slides');
    expect(materialTitles()).toEqual(['Install prerequisites', 'Workshop slides']);

    await act(async () => {
      resolveBulk([{ id: 'sess_ada' }, { id: 'sess_grace' }]);
    });

    await act(async () => {
      closeModal();
    });
    await act(async () => {
      openEdit('Original title');
    });
    expect(materialTitles()).toEqual(['Install prerequisites', 'Workshop slides']);
  });
});
