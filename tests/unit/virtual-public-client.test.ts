/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ join: vi.fn() }));
vi.mock('../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/join-actions', () => ({ getVirtualSessionJoinUrl: mocks.join }));
vi.mock('../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/actions', () => ({ getVirtualSessionStatus: vi.fn().mockResolvedValue({ success: true, status: 'SCHEDULED' }) }));
import Legacy from '../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/virtual-session-client';
import LinkOnly from '../../src/app/(public)/events/[eventSlug]/virtual/[sessionId]/virtual-link-only-client';
const session = {
  id: 'session-1', title: 'Public session', startTime: '2099-01-01T12:00:00Z', endTime: '2099-01-01T13:00:00Z',
  recordingUrl: null, event: { name: 'Conference' },
  virtualSession: { id: 'virtual-1', provider: 'ZOOM' as const, status: 'SCHEDULED' as const, recordingUrl: null, attendeeCount: null, peakConcurrent: null, avgWatchTime: null },
};
function view(linkOnly: boolean, ended = false) {
  const timing = ended ? { startTime: '2020-01-01T12:00:00Z', endTime: '2020-01-01T13:00:00Z' } : {};
  const recordingUrl = ended ? 'https://example.com/public-replay.mp4' : null;
  return linkOnly ? createElement(LinkOnly, {
    session: { ...session, ...timing, provider: 'ZOOM', status: 'SCHEDULED', eventName: 'Conference', recordingUrl },
    event: { endDate: '2099-01-02', status: 'PUBLISHED' }, eventSlug: 'conference', sessionId: 'session-1',
  }) : createElement(Legacy, { session: { ...session, ...timing, recordingUrl }, eventSlug: 'conference' });
}
beforeEach(() => { vi.clearAllMocks(); mocks.join.mockResolvedValue({ success: false, error: 'Registration required' }); });
afterEach(cleanup);
it.each([false, true])('anonymous viewers get an event registration prompt, never a live URL (link only: %s)', async linkOnly => {
  const result = render(view(linkOnly));
  await waitFor(() => expect(mocks.join).toHaveBeenCalledWith('conference', 'session-1'));
  expect(screen.getByRole('link', { name: 'Register for this event' }).getAttribute('href')).toBe('/events/conference/register');
  expect(result.container.textContent).toContain('and sign in with your registered account to join live sessions.');
  expect(result.container.innerHTML).not.toContain('attendee-room');
  if (linkOnly) expect(result.container.textContent).toContain('Live access requires a confirmed event registration or staff access.');
});
it.each([false, true])('confirmed attendees receive the server-authorized join link (link only: %s)', async linkOnly => {
  mocks.join.mockResolvedValue({ success: true, joinUrl: 'https://example.com/attendee-room' });
  const result = render(view(linkOnly));
  await waitFor(() => expect(result.container.querySelector('a[href="https://example.com/attendee-room"]')).not.toBeNull());
  expect(screen.queryByText('Register for this event')).toBeNull();
  if (!linkOnly) expect(result.container.textContent).toContain('Your join link is available below.');
});
it.each([false, true])('public ended-session recordings remain watchable without registration (link only: %s)', async linkOnly => {
  const result = render(view(linkOnly, true));
  await waitFor(() => expect(mocks.join).toHaveBeenCalled());
  expect(result.container.innerHTML).toContain('https://example.com/public-replay.mp4');
  expect(screen.queryByText("You're registered")).toBeNull();
  if (!linkOnly) expect(result.container.textContent).toContain('This session has ended.');
});
