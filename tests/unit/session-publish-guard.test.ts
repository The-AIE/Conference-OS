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
  updateSessionRowFromProgrammaticWrite,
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

  it('locks the session and rechecks confirmation before a publish-only programmatic write', async () => {
    const calls: string[] = [];
    const tx = {
      $queryRaw: vi.fn(async (query: { strings?: readonly string[] }) => {
        const text = (query?.strings ?? []).join(' ');
        calls.push(text.includes('speakerClerkUserId') && text.includes('FOR UPDATE') ? 'lock' : 'other');
        return [];
      }),
      session: {
        count: vi.fn(async () => {
          calls.push('recheck');
          return 1;
        }),
        update: vi.fn(async () => {
          calls.push('update');
          return { id: 'sess-1' };
        }),
      },
    };
    await expect(
      updateSessionRowFromProgrammaticWrite(
        tx as never,
        'sess-1',
        { isPublished: true },
        true,
        { id: true },
      ),
    ).rejects.toBeInstanceOf(PresenterConfirmationRequiredError);
    expect(calls[0]).toBe('lock');
    expect(calls.indexOf('recheck')).toBeGreaterThan(calls.indexOf('lock'));
    expect(calls).not.toContain('update');
  });
});
