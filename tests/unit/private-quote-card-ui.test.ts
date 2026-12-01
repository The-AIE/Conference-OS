/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(admin)/organizer/events/[slug]/pull-quotes/actions', () => ({}));
import { PullQuotesClient } from '@/app/(admin)/organizer/events/[slug]/pull-quotes/pull-quotes-client';
it.each([
  ['SELECTED', true, false], ['PUBLISHED', false, false], ['PUBLISHED', true, true],
] as const)('card UI for %s on published session %s is visible %s', (status, isPublished, visible) => {
  const html = renderToStaticMarkup(createElement(PullQuotesClient, {
    event: { id: 'event', name: 'Event', slug: 'event' }, readOnly: true,
    sessions: [{ id: 'session', title: 'Session', speakerName: null, startTime: '',
      hasRecording: false, hasDescription: false, isPublished,
      quotes: [{ id: 'quote', quoteText: 'Quote text', speakerName: null, status, source: 'MANUAL',
        sourceExcerpt: null, displayOrder: 0, publishedAt: null, updatedAt: '',
        cardImageUrl: '/api/og/quote-card?eventSlug=event&quoteId=quote', downloadName: 'quote.png' }],
    }],
  }));
  expect(html.includes('Download card')).toBe(visible);
  expect(html.includes('<img')).toBe(visible);
});
