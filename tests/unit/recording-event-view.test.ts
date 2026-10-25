/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
  speakerName: 'Alex Rivera',
  speakerCompany: 'Acme Corp',
  tags: ['Workshop'],
  slidesUrl: 'https://slides.example.org/example-workshop',
  virtualSession: { youtubeVideoId: 'examplerec1' },
};

function render() {
  const root = document.createElement('div');
  root.innerHTML = renderToStaticMarkup(
    createElement(RecordingEventView, {
      youtubeId: 'examplerec1',
      event: {
        name: 'Example Workshop: Ship a Page',
        description: 'A fictional workshop session used as sample copy.',
        startDate: new Date('2026-04-20T16:00:00Z'),
        endDate: new Date('2026-04-20T16:53:00Z'),
        timezone: 'America/New_York',
        bannerUrl: 'https://i.ytimg.com/vi/examplerec1/hqdefault.jpg',
        websiteUrl: 'https://events.example.org/sessions/example-workshop',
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
      'Example Workshop: Ship a Page'
    );
    const text = root.textContent ?? '';
    expect(text).toContain('Recorded April 20, 2026');
    expect(text).toContain('Alex Rivera, Acme Corp');
    expect(text).toContain('53 min');
    expect(text).toContain('Workshop');

    const watch = root.querySelector('[data-testid="recording-watch-cta"]');
    expect(watch?.getAttribute('href')).toBe('https://www.youtube.com/watch?v=examplerec1');
    expect(watch?.getAttribute('target')).toBe('_blank');

    const poster = root.querySelector('[data-testid="recording-player-poster"] img');
    expect(poster?.getAttribute('src')).toBe('https://i.ytimg.com/vi/examplerec1/hqdefault.jpg');

    const hrefs = [...root.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('https://events.example.org/sessions/example-workshop');
    expect(hrefs).toContain('https://slides.example.org/example-workshop');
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
      youtubeId: 'examplerec1',
      speakerName: 'Alex Rivera',
      speakerCompany: 'Acme Corp',
      tags: ['Workshop'],
      slidesUrl: 'https://slides.example.org/example-workshop',
    });
  });

  it('keeps a completed multi-session conference on the standard page', async () => {
    mocks.sessionCount.mockResolvedValue(12);
    mocks.sessionFindMany.mockResolvedValue([SESSION]);
    expect(await loadRecordingEventSession({ id: 'e', status: 'COMPLETED' })).toBeNull();
  });
});
