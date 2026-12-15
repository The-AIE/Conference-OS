/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type * as Actions from '@/app/(admin)/organizer/events/[slug]/schedule/actions';
import ScheduleBuilder from '@/app/(admin)/organizer/events/[slug]/schedule/schedule-builder';
import type { ScheduleSession } from '@/app/(admin)/organizer/events/[slug]/schedule/schedule-types';

const mocks = vi.hoisted(() => ({ save: vi.fn(), error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: mocks.error, success: mocks.success } }));
vi.mock('@/app/(admin)/organizer/events/[slug]/schedule/actions', async (original) => ({
  ...await original<typeof Actions>(), updateSession: mocks.save,
}));
vi.mock('@/app/(admin)/organizer/events/[slug]/schedule/components/schedule-board', () => ({
  ScheduleBoard: ({ sessions }: { sessions: ScheduleSession[] }) => createElement('pre', { 'data-testid': 'sessions' }, JSON.stringify(sessions)),
}));
vi.mock('@/app/(admin)/organizer/events/[slug]/schedule/components/session-modal', () => ({
  default: ({ open, onUpdate }: { open: boolean; onUpdate: (id: string, patch: object) => Promise<void> }) =>
    createElement('button', { 'data-open': String(open), onClick: () => onUpdate('session', { speakerName: 'Grace', speakerTitle: 'Host' }) }, 'Save fixture'),
}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it.each([true, false])('keeps the editor and client lineup consistent when conflict=%s', async (conflict) => {
  const original: ScheduleSession = { id: 'session', eventId: 'event', title: 'Talk', sessionType: 'TALK', tags: [],
    startTime: '2099-06-01T10:00:00Z', endTime: '2099-06-01T11:00:00Z',
    createdAt: '2099-01-01T00:00:00Z', slug: null, description: null,
    trackId: null, roomId: null, track: null, room: null,
    speakerName: 'Ada', speakerTitle: 'Old', speakerCompany: null, speakerBio: null,
    speakerPhoto: null, speakerXHandle: null, speakerLinkedin: null,
    capacityOverride: null, signupsEnabled: null, slideCount: 0, slidesBaseUrl: null, slidesUrl: null,
    recordingUrl: null, highlightVideoUrl: null, isPublished: false, isFeatured: false, featuredOrder: null,
    recapSummary: null, newsletterSummary: null, recapAiGeneratedAt: null, recapPublished: false,
    speakers: [{ id: 'row', name: 'Ada', title: 'Old', displayOrder: 7 }] };
  const updated = { id: original.id, speakerName: 'Grace', speakerTitle: 'Host', speakers: [{ ...original.speakers![0], name: 'Grace', title: 'Host' }] };
  const error = 'This speaker is already on the session lineup. Remove that row before making them the primary speaker.';
  mocks.save.mockResolvedValue(conflict ? { success: false, code: 'ERR_API_006', error } : { success: true, ...updated });
  render(createElement(ScheduleBuilder, {
    event: { id: 'event', slug: 'fixture', name: 'Fixture', startDate: '2099-06-01T00:00:00Z', endDate: '2099-06-02T00:00:00Z',
      timezone: 'UTC', scheduleStatus: 'DRAFT', schedulePublishedAt: null, tracks: [], sessions: [original], venue: null },
    trackPopularity: { available: false, lookbackDays: 30, uniqueVisitorsByTrackId: {} }, allSessions: [original], acceptedTalks: [],
  }));
  fireEvent.click(screen.getByText('+ Add Session'));
  fireEvent.click(screen.getByText('Save fixture'));
  await waitFor(() => expect(conflict ? mocks.error : mocks.success).toHaveBeenCalledTimes(1));
  expect(JSON.parse(screen.getByTestId('sessions').textContent!)).toEqual([conflict ? original : { ...original, ...updated }]);
  expect(screen.getByText('Save fixture').getAttribute('data-open')).toBe(String(conflict));
  if (conflict) {
    expect(mocks.error).toHaveBeenCalledWith(error);
    expect(mocks.success).not.toHaveBeenCalled();
  } else {
    expect(mocks.success).toHaveBeenCalledWith('Session updated successfully');
    expect(mocks.error).not.toHaveBeenCalled();
  }
});
