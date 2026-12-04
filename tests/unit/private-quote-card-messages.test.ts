/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/(admin)/organizer/events/[slug]/pull-quotes/actions', () => ({
  createManualPullQuote: async () => ({ ok: true }),
  updateSessionPullQuote: async () => ({ ok: true }),
}));
import { PullQuotesClient } from '@/app/(admin)/organizer/events/[slug]/pull-quotes/pull-quotes-client';
afterEach(cleanup);
function show(status: string) {
  return render(createElement(PullQuotesClient, {
    event: { id: 'event', name: 'Event', slug: 'event' }, readOnly: false,
    sessions: [{ id: 'session', title: 'Session', speakerName: null, startTime: '',
      hasRecording: false, hasDescription: false, isPublished: false,
      quotes: [{ id: 'quote', quoteText: 'Quote text', speakerName: null, status, source: 'MANUAL',
        sourceExcerpt: null, displayOrder: 0, publishedAt: null, updatedAt: '',
        cardImageUrl: '/api/og/quote-card?eventSlug=event&quoteId=quote', downloadName: 'quote.png' }],
    }],
  }));
}
it.each([
  ['CANDIDATE', 'Select', 'Selected for review.'],
  ['SELECTED', 'Publish', 'Quote published.'],
  ['PUBLISHED', 'Unpublish', 'Unpublished.'],
])('truthful status feedback for %s via %s', async (status, action, message) => {
  show(status);
  fireEvent.click(screen.getByRole('button', { name: action }));
  expect(await screen.findByText(message, { exact: true })).toBeTruthy();
});
it('manual quote feedback does not promise an unpublished download', async () => {
  show('CANDIDATE');
  fireEvent.change(screen.getByPlaceholderText('Paste a single pull quote…'), { target: { value: 'A useful manual quote.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add manual quote' }));
  expect(await screen.findByText('Manual quote added as Selected.', { exact: true })).toBeTruthy();
});
it('explains the complete card publication requirement', () => {
  show('SELECTED');
  expect(screen.getByText('Extract candidate quotes from session transcripts or add your own. Review quote text before publishing. Card preview and download require both a published quote and a published session.', { exact: true })).toBeTruthy();
});
