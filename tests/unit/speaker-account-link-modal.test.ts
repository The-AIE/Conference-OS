/** @vitest-environment jsdom */

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #2001 round 3: a successful Link or Unlink in the session modal must not
 * discard the organizer's unsaved edits. Renders the REAL ScheduleBuilder and
 * its REAL SessionModal (with its initialization effect); only server actions,
 * toasts and drag-and-drop are mocked.
 */

import { createElement, Fragment, type ReactNode } from 'react';
import { fireEvent, waitFor } from '@testing-library/react';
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
  seedBatch: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  track: null,
  room: null,
  speakers: [],
  workshopMaterials: [],
};

const adaSession = {
  ...sessionBase,
  id: 'sess_ada',
  title: 'Original title',
  description: 'Original description',
  speakerName: 'Ada Lovelace',
  speakerClerkUserId: null as string | null,
  startTime: '2027-04-08T14:00:00.000Z',
  endTime: '2027-04-08T14:30:00.000Z',
};

const graceSession = {
  ...sessionBase,
  id: 'sess_grace',
  title: 'Grace talk',
  description: 'Grace description',
  speakerName: 'Grace Hopper',
  speakerClerkUserId: null as string | null,
  startTime: '2027-04-08T15:00:00.000Z',
  endTime: '2027-04-08T15:30:00.000Z',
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

const LINKED_MESSAGE = "Linked. The speaker's profile details now show on public speaker pages.";
const UNLINKED_MESSAGE = 'Unlinked. Public speaker pages show the imported details again.';

/** The Edit button in the list row that shows this session title. */
function openEdit(title: string) {
  const match = screen.getAllByRole('button', { name: 'Edit' }).find((button) => {
    let row: HTMLElement | null = button.parentElement;
    while (row && row.querySelectorAll('button').length > 0) {
      const edits = [...row.querySelectorAll('button')].filter((b) => b.textContent === 'Edit');
      if (edits.length > 1) return false;
      if (row.textContent?.includes(title)) return true;
      row = row.parentElement;
    }
    return false;
  });
  if (!match) throw new Error(`no Edit button for ${title}`);
  fireEvent.click(match);
}

const titleInput = () => document.querySelector<HTMLInputElement>('input[name="title"]')!;
const descriptionInput = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[name="description"]')!;
const unlinkButton = () => screen.getByRole('button', { name: 'Unlink' }) as HTMLButtonElement;
/** The link field's own status line (the builder has other status regions). */
const status = () =>
  within(screen.getByLabelText('Account email').parentElement!.parentElement!).getByRole('status')
    .textContent;
const closeModal = () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

function renderBuilderInListView() {
  render(createElement(ScheduleBuilder, builderProps()));
  fireEvent.click(screen.getByRole('button', { name: 'List' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  actions.linkSessionSpeakerAccount.mockResolvedValue({
    ok: true,
    linked: true,
    clerkUserId: 'user_ada',
    eventSlug: 'demo',
    message: LINKED_MESSAGE,
  });
  actions.unlinkSessionSpeakerAccount.mockResolvedValue({
    ok: true,
    linked: false,
    clerkUserId: null,
    eventSlug: 'demo',
    message: UNLINKED_MESSAGE,
  });
});

describe('session modal: Link and Unlink keep unsaved edits (#2001 round 3)', () => {
  it('Link, then Unlink, leave the edited title and description in place; another session and a reopen still reset the form', async () => {
    renderBuilderInListView();
    openEdit('Original title');
    expect(titleInput().value).toBe('Original title');
    expect(status()).toBe('Not linked to an account.');

    fireEvent.change(titleInput(), { target: { value: 'Edited title awaiting Save' } });
    fireEvent.change(descriptionInput(), { target: { value: 'Edited description' } });

    // Link succeeds.
    fireEvent.change(screen.getByLabelText('Account email'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(status()).toBe(LINKED_MESSAGE));
    await waitFor(() => expect(unlinkButton().disabled).toBe(false));
    expect(actions.linkSessionSpeakerAccount).toHaveBeenCalledWith({
      sessionId: 'sess_ada',
      email: 'ada@example.com',
      expectedSpeakerName: 'Ada Lovelace',
    });
    expect(titleInput().value).toBe('Edited title awaiting Save');
    expect(descriptionInput().value).toBe('Edited description');

    // Unlink succeeds.
    fireEvent.click(unlinkButton());
    await waitFor(() => expect(status()).toBe(UNLINKED_MESSAGE));
    await waitFor(() => expect(unlinkButton().disabled).toBe(true));
    expect(actions.unlinkSessionSpeakerAccount).toHaveBeenCalledWith({
      sessionId: 'sess_ada',
      expectedSpeakerName: 'Ada Lovelace',
      expectedClerkUserId: 'user_ada',
    });
    expect(titleInput().value).toBe('Edited title awaiting Save');
    expect(descriptionInput().value).toBe('Edited description');

    // Opening a different session still resets the form.
    closeModal();
    openEdit('Grace talk');
    expect(titleInput().value).toBe('Grace talk');
    expect(descriptionInput().value).toBe('Grace description');
    expect(status()).toBe('Not linked to an account.');

    // Reopening Ada without saving shows her saved values again.
    closeModal();
    openEdit('Original title');
    expect(titleInput().value).toBe('Original title');
    expect(descriptionInput().value).toBe('Original description');
    expect(status()).toBe('Not linked to an account.');
  });

  it('Link, close and reopen shows the link on a fresh form; save and reopen shows the saved title and the link', async () => {
    renderBuilderInListView();
    openEdit('Original title');
    fireEvent.change(titleInput(), { target: { value: 'Unsaved title' } });
    fireEvent.change(screen.getByLabelText('Account email'), {
      target: { value: 'ada@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Link' }));
    await waitFor(() => expect(unlinkButton().disabled).toBe(false));
    expect(titleInput().value).toBe('Unsaved title');

    closeModal();
    openEdit('Original title');
    expect(titleInput().value).toBe('Original title');
    expect(unlinkButton().disabled).toBe(false);
    expect(status()).toBe(
      'Linked to an account. Their profile details show on public speaker pages.',
    );

    // Save, then reopen: the init effect loads the saved session.
    actions.updateSession.mockResolvedValue({
      ...adaSession,
      title: 'Saved title',
      speakerClerkUserId: 'user_ada',
    });
    fireEvent.change(titleInput(), { target: { value: 'Saved title' } });
    fireEvent.submit(titleInput().closest('form')!);
    await waitFor(() => expect(document.querySelector('input[name="title"]')).toBeNull());
    expect(actions.updateSession).toHaveBeenCalledWith(
      'event_one',
      'sess_ada',
      expect.objectContaining({ title: 'Saved title' }),
    );

    openEdit('Saved title');
    expect(titleInput().value).toBe('Saved title');
    expect(unlinkButton().disabled).toBe(false);
  });
});
