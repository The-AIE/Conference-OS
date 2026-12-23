/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * #819: bulk publish must not use Prisma's default 5s transaction timeout, and
 * a refused batch must not write any row.
 */
import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  options: null as { timeout?: number; maxWait?: number } | null,
  calls: [] as string[],
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>, options?: { timeout?: number; maxWait?: number }) => {
      state.options = options ?? null;
      const tx = {
        $queryRaw: vi.fn(async (query: { strings?: readonly string[] }) => {
          const text = (query?.strings ?? []).join(' ');
          state.calls.push(text.includes('FOR UPDATE') ? 'lock' : 'query');
          return [];
        }),
        session: {
          count: vi.fn(async () => {
            state.calls.push('recheck');
            return 1;
          }),
          updateMany: vi.fn(async () => {
            state.calls.push('update');
            return { count: 1 };
          }),
        },
      };
      return fn(tx);
    }),
  },
}));

import { bulkPublishSessionsWithConfirmation, PRESENTER_CONFIRMATION_REQUIRED } from '@/lib/session-publish-guard';

beforeEach(() => {
  state.options = null;
  state.calls = [];
});

it('gives bulk publish a timeout above 5s and refuses the whole batch before any write', async () => {
  await expect(bulkPublishSessionsWithConfirmation(['b', 'a', 'b'])).resolves.toEqual({
    refused: PRESENTER_CONFIRMATION_REQUIRED,
  });
  expect(state.options?.timeout).toBeGreaterThan(5000);
  expect(state.calls[0]).toBe('lock');
  expect(state.calls.indexOf('recheck')).toBeGreaterThan(0);
  expect(state.calls).not.toContain('update');
});
