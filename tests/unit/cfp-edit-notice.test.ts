/** @vitest-environment jsdom
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { fireEvent } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ReviewerQueueClient } from '@/app/(public)/reviewer/reviewer-queue-client';
import { render, screen } from '../helpers/component-render';

vi.mock('@/app/(public)/events/[eventSlug]/cfp/actions', () => ({
  recuseCfpSubmission: async () => ({ success: true }),
  scoreCfpSubmission: vi.fn(),
}));

it('drops the score warning immediately after recusal but keeps the edit time', async () => {
  const speakerEdit = { at: '2027-03-09T18:35:00.000Z', afterScore: true, timezone: 'UTC' };
  render(createElement(ReviewerQueueClient, { queues: [{
    eventId: 'event', eventSlug: 'event', eventName: 'Summit',
    submissions: [{
      id: 'talk', talkTitle: 'Talk', talkAbstract: 'Abstract', talkFormat: 'SESSION',
      talkLevel: 'ALL_LEVELS', createdAt: '2027-01-01T00:00:00Z', speakerEdit,
      scores: [{ id: 'score', relevance: 3, clarity: 3, speakerCred: 3, overall: 3 }],
    }],
  }] }));
  expect(screen.getByText('Edited after your score')).toBeDefined();
  fireEvent.click(screen.getByTestId('reviewer-recuse-button'));
  await screen.findByTestId('reviewer-recused-state');
  expect(screen.queryByText('Edited after your score')).toBeNull();
  expect(screen.getByText('Mar 9, 6:35 PM UTC').getAttribute('datetime')).toBe(speakerEdit.at);
});
