/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  const calls: { model: string; op: string }[] = [];
  const prisma = new Proxy(
    {},
    {
      get(_target, model) {
        if (typeof model !== 'string') return undefined;
        return new Proxy(
          {},
          {
            get(_nested, op) {
              if (typeof op !== 'string') return undefined;
              return () => {
                calls.push({ model, op });
                throw new Error(`unexpected prisma.${model}.${op}`);
              };
            },
          }
        );
      },
    }
  );
  return {
    calls,
    prisma,
    assertPublicActionRateLimit: vi.fn(),
    assertNotBot: vi.fn(),
    getCurrentUser: vi.fn(),
    upsertCommPreference: vi.fn(),
    revalidatePath: vi.fn(),
  };
});

vi.mock('@/lib/db', () => ({ prisma: state.prisma }));
vi.mock('@/lib/rate-limit', () => ({
  assertPublicActionRateLimit: state.assertPublicActionRateLimit,
}));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: state.assertNotBot }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: state.getCurrentUser }));
vi.mock('next/cache', () => ({ revalidatePath: state.revalidatePath }));
vi.mock('@/lib/comm-preferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/comm-preferences')>();
  return {
    ...actual,
    upsertCommPreference: state.upsertCommPreference,
  };
});

import { saveCommPreferencesAction } from '../../src/app/(public)/preferences/actions';

const ADA = 'ada@example.com';
const OTHER = 'other@example.com';
const ADA_PHONE = '+15551230001';
const HOSTILE_PHONE = '+19998887777';

beforeEach(() => {
  state.calls.length = 0;
  vi.clearAllMocks();
  state.assertPublicActionRateLimit.mockResolvedValue({ ok: true });
  state.assertNotBot.mockResolvedValue({ ok: true });
  state.getCurrentUser.mockResolvedValue({ id: 'user_ada', email: ADA });
  state.upsertCommPreference.mockResolvedValue({ ok: true });
});

describe('saveCommPreferencesAction public allowlist', () => {
  it('saves only the signed-in email and does not write a hostile phone for another identity', async () => {
    const result = await saveCommPreferencesAction({
      email: ADA,
      phone: ADA_PHONE,
      updates: [{ channel: 'email', category: 'marketing', optedIn: true }],
    });

    expect(result).toEqual({ success: true });
    expect(Object.keys(result).sort()).toEqual(['success']);
    expect(state.upsertCommPreference).toHaveBeenCalledTimes(1);
    expect(state.upsertCommPreference).toHaveBeenCalledWith(
      expect.objectContaining({
        email: ADA,
        phone: ADA_PHONE,
      }),
      expect.anything()
    );
    for (const call of state.upsertCommPreference.mock.calls) {
      expect(call[0].email).toBe(ADA);
      expect(call[0].email).not.toBe(OTHER);
    }

    const hostile = await saveCommPreferencesAction({
      email: OTHER,
      phone: HOSTILE_PHONE,
      updates: [{ channel: 'email', category: 'marketing', optedIn: false }],
    });

    expect(hostile).toEqual({
      success: false,
      error: 'You can only update preferences for your signed-in email',
    });
    expect(Object.keys(hostile).sort()).toEqual(['error', 'success']);
    expect(state.upsertCommPreference).toHaveBeenCalledTimes(1);
    const recorded = JSON.stringify(state.upsertCommPreference.mock.calls);
    expect(recorded).not.toContain(OTHER);
    expect(recorded).not.toContain(HOSTILE_PHONE);
    expect(recorded).not.toContain('9998887777');
    expect(state.calls).toEqual([]);
    expect(state.assertPublicActionRateLimit).toHaveBeenCalledWith(
      'public:preferences-save',
      'publicForm'
    );
  });

  it('is marked public for the preferences page', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/app/(public)/preferences/actions.ts'),
      'utf8'
    );
    const marker = source
      .slice(0, source.indexOf('export async function saveCommPreferencesAction'))
      .split('\n')
      .at(-2);
    expect(marker).toBe(
      '// server-action-guard: public — /preferences calls assertPublicActionRateLimit public:preferences-save and assertNotBot before a signed-in email or verifyPreferenceToken'
    );
  });
});
