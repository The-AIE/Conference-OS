/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #819: the schedule builder shows the serializable refusal. It must not
 * depend on error.message from a thrown server action.
 */
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ScheduleSession } from '@/app/(admin)/organizer/events/[slug]/schedule/schedule-types';

const PRESENTER_CONFIRMATION_REQUIRED =
  'This session cannot be published until its presenter confirms the invitation.';
const refusal = { refused: PRESENTER_CONFIRMATION_REQUIRED };
const mocks = vi.hoisted(() => ({
  toggle: vi.fn(async () => refusal),
  bulk: vi.fn(async () => refusal),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock('sonner', () => ({ toast: { error: mocks.error, success: mocks.success, info: vi.fn(), warning: vi.fn() } }));
vi.mock('@/app/(admin)/organizer/events/[slug]/schedule/actions', () => ({
  createSession: vi.fn(),
  updateSession: vi.fn(),
  deleteSession: vi.fn(),
  createTrack: vi.fn(),
  updateTrack: vi.fn(),
  deleteTrack: vi.fn(),
  togglePublishSession: mocks.toggle,
  toggleFeaturedSession: vi.fn(),
  moveFeaturedSession: vi.fn(),
  bulkPublishSessions: mocks.bulk,
  moveSessionOnSchedule: vi.fn(),
  scheduleAcceptedTalkOnSchedule: vi.fn(),
}));
vi.mock('@/app/(admin)/organizer/events/[slug]/schedule/components/schedule-board', () => ({
  ScheduleBoard: () => createElement('div', { 'data-testid': 'board' }),
}));

import ScheduleBuilder from '@/app/(admin)/organizer/events/[slug]/schedule/schedule-builder';

const session: ScheduleSession = {
  id: 'session',
  eventId: 'event',
  title: 'Talk',
  sessionType: 'TALK',
  tags: [],
  startTime: '2099-06-01T10:00:00Z',
  endTime: '2099-06-01T11:00:00Z',
  createdAt: '2099-01-01T00:00:00Z',
  slug: null,
  description: null,
  trackId: null,
  roomId: null,
  track: null,
  room: null,
  speakerName: 'Ada',
  speakerTitle: null,
  speakerCompany: null,
  speakerBio: null,
  speakerPhoto: null,
  speakerXHandle: null,
  speakerLinkedin: null,
  capacityOverride: null,
  signupsEnabled: null,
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
  speakers: [],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it('shows the presenter-confirmation refusal from toggle and bulk publish', async () => {
  render(createElement(ScheduleBuilder, {
    event: {
      id: 'event',
      slug: 'fixture',
      name: 'Fixture',
      startDate: '2099-06-01T00:00:00Z',
      endDate: '2099-06-02T00:00:00Z',
      timezone: 'UTC',
      scheduleStatus: 'DRAFT',
      schedulePublishedAt: null,
      tracks: [],
      sessions: [session],
      venue: null,
    },
    trackPopularity: { available: false, lookbackDays: 30, uniqueVisitorsByTrackId: {} },
    allSessions: [session],
    acceptedTalks: [],
  }));

  fireEvent.click(screen.getByRole('button', { name: 'List' }));
  fireEvent.click(screen.getByRole('button', { name: 'Publish' }));
  await waitFor(() => expect(mocks.error).toHaveBeenCalledWith(PRESENTER_CONFIRMATION_REQUIRED));
  expect(mocks.success).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: 'Publish All Unpublished' }));
  await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(2));
  expect(mocks.error).toHaveBeenLastCalledWith(PRESENTER_CONFIRMATION_REQUIRED);
  expect(mocks.success).not.toHaveBeenCalled();
  expect(mocks.toggle).toHaveBeenCalledWith('session');
  expect(mocks.bulk).toHaveBeenCalledWith(['session']);
});
