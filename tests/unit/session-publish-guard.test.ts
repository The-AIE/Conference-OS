/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));

import {
  PRESENTER_CONFIRMATION_REQUIRED,
  PresenterConfirmationRequiredError,
  publishRefusal,
  publishableConfirmationWhere,
  publishingWriteWhere,
} from '@/lib/session-publish-guard';

describe('session publish guard (#819)', () => {
  it('publishes only unlinked sessions or sessions whose submission is CONFIRMED', () => {
    expect(publishableConfirmationWhere).toEqual({
      OR: [
        { cfpSubmission: { is: null } },
        { cfpSubmission: { is: { status: 'CONFIRMED' } } },
      ],
    });
  });

  it('keeps already published sessions editable while gating a new publish', () => {
    expect(publishingWriteWhere({ id: 'session-1' })).toEqual({
      AND: [{ id: 'session-1' }, { OR: [{ isPublished: true }, publishableConfirmationWhere] }],
    });
  });

  it('returns the presenter-confirmation refusal as serializable data and rethrows other errors', () => {
    expect(publishRefusal(new PresenterConfirmationRequiredError())).toEqual({
      refused: PRESENTER_CONFIRMATION_REQUIRED,
    });
    const other = new Error('Session not found');
    expect(() => publishRefusal(other)).toThrow(other);
  });
});
