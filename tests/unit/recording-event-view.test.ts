/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
/** @vitest-environment jsdom */

import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sessionCount: vi.fn(),
  sessionFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: { session: { count: mocks.sessionCount, findMany: mocks.sessionFindMany } },
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: ComponentProps<'a'>) =>
    createElement('a', { href, ...props }, children),
}));

import { RecordingEventView } from '@/components/recording-event-view';
import { loadRecordingEventSession } from '@/lib/recording-event-server';

const SESSION = {
  speakerName: 'Mark Hinkle',
  speakerCompany: 'Peripety Labs',
  tags: ['Workshop'],
  slidesUrl: 'https://github.com/mrhinkle/VibeCoding-a-Website',
  virtualSession: { youtubeVideoId: 'fhn3VzJ7Yno' },
};

function render() {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(
    createElement(RecordingEventView, {
      youtubeId: 'fhn3VzJ7Yno',
      event: {
        name: 'Vibe Coding a Website (For Non-Technical Users)',
        description: 'From a business idea to a live website in about an hour.',
        startDate: new Date('2026-04-20T16:00:00Z'),
        endDate: new Date('2026-04-20T16:53:00Z'),
        timezone: 'America/New_York',
        bannerUrl: 'https://i.ytimg.com/vi/fhn3VzJ7Yno/hqdefault.jpg',
        websiteUrl: 'https://www.meetup.com/all-things-ai-live/events/314210555/',
      },
      session: SESSION,
    })
  );
  return root;
}

describe('RecordingEventView', () => {
  it('leads with the recording: title, date, presenter, poster and a Watch on YouTube CTA', () => {
    const root = render();
    expect(root.querySelector('h1')?.textContent).toBe(
      'Vibe Coding a Website (For Non-Technical Users)'
    );
    const text = root.textContent ?? '';
    expect(text).toContain('Recorded April 20, 2026');
    expect(text).toContain('Mark Hinkle, Peripety Labs');
    expect(text).toContain('53 min');
    expect(text).toContain('Workshop');

    const watch = root.querySelector('[data-testid="recording-watch-cta"]');
    expect(watch?.getAttribute('href')).toBe('https://www.youtube.com/watch?v=fhn3VzJ7Yno');
    expect(watch?.getAttribute('target')).toBe('_blank');

    const poster = root.querySelector('[data-testid="recording-player-poster"] img');
    expect(poster?.getAttribute('src')).toBe('https://i.ytimg.com/vi/fhn3VzJ7Yno/hqdefault.jpg');

    const hrefs = [...root.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('https://www.meetup.com/all-things-ai-live/events/314210555/');
    expect(hrefs).toContain('https://github.com/mrhinkle/VibeCoding-a-Website');
    expect(hrefs).toContain('/#past');
    // The player iframe is created only on click.
    expect(root.querySelector('iframe')).toBeNull();
  });
});

describe('loadRecordingEventSession', () => {
  beforeEach(() => vi.clearAllMocks());

  it('skips the queries for events that are not completed', async () => {
    expect(await loadRecordingEventSession({ id: 'e', status: 'PUBLISHED' })).toBeNull();
    expect(mocks.sessionCount).not.toHaveBeenCalled();
  });

  it('returns the recording for a completed single-session event', async () => {
    mocks.sessionCount.mockResolvedValue(1);
    mocks.sessionFindMany.mockResolvedValue([SESSION]);
    expect(await loadRecordingEventSession({ id: 'e', status: 'COMPLETED' })).toEqual({
      youtubeId: 'fhn3VzJ7Yno',
      speakerName: 'Mark Hinkle',
      speakerCompany: 'Peripety Labs',
      tags: ['Workshop'],
      slidesUrl: 'https://github.com/mrhinkle/VibeCoding-a-Website',
    });
  });

  it('keeps a completed multi-session conference on the standard page', async () => {
    mocks.sessionCount.mockResolvedValue(12);
    mocks.sessionFindMany.mockResolvedValue([SESSION]);
    expect(await loadRecordingEventSession({ id: 'e', status: 'COMPLETED' })).toBeNull();
  });
});
