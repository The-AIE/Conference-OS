/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { handleSettingsActionResult } from '@/app/(admin)/organizer/events/[slug]/settings/settings-mutation';
import { SETTINGS_UNCERTAIN } from '@/app/(admin)/organizer/events/[slug]/settings/action-result';
import { integrationErrors, integrationResult } from '@/app/(admin)/organizer/events/[slug]/settings/settings-adapters';
import { getErrorDefinition } from '@/lib/errors';
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const options = { success: 'Saved', safeErrors: ['safe message'] };
beforeEach(() => vi.clearAllMocks());
it.each([
  undefined, null, true, 'success', [], {}, { ok: true }, { ok: true, data: undefined },
  Object.create({ ok: true, data: null }), Object.assign(Object.create({ data: null }), { ok: true }),
  { ok: false }, { ok: false, error: 12 }, { ok: false, error: '' },
  { ok: false, error: 'SENTINEL_INTERNAL_ERROR' }, { ok: false, error: 'safe message', code: 'unknown' },
  { ok: false, error: 'SENTINEL_INTERNAL_ERROR', code: 'ERR_DB_001' },
  { ok: true, data: new Date() }, { ok: true, data: { nested: undefined } },
  { ok: true, data: BigInt(1) }, { ok: true, data: Infinity },
  { ok: true, data: new (class extends Array {})() },
  { get ok() { throw new Error('SENTINEL_INTERNAL_ERROR'); } },
])('rejects unsafe or malformed result %# with exactly one uncertainty toast', result => {
  expect(handleSettingsActionResult(result, options)).toBe(false);
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(SETTINGS_UNCERTAIN);
});
it.each([null, false, 0, '', [], [null], { rows: [{ name: 'confirmed' }] }])('accepts defined serializable own data %#', data => {
  expect(handleSettingsActionResult({ ok: true, data }, options)).toBe(true);
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('Saved'); expect(toast.error).not.toHaveBeenCalled();
});
it('accepts a null-prototype envelope and rejects cycles', () => {
  expect(handleSettingsActionResult(Object.assign(Object.create(null), { ok: true, data: null }), options)).toBe(true);
  const cycle: unknown[] = []; cycle.push(cycle);
  expect(handleSettingsActionResult({ ok: true, data: cycle }, options)).toBe(false);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(SETTINGS_UNCERTAIN);
});
it('rejects an enumerable array index getter without invoking it', () => {
  let calls = 0; const data: unknown[] = [];
  Object.defineProperty(data, 0, {
    enumerable: true, get() { calls += 1; return null; },
  });
  expect(handleSettingsActionResult({ ok: true, data }, options)).toBe(false);
  expect(calls).toBe(0); expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(SETTINGS_UNCERTAIN);
});
it.each([
  { ok: false, error: 'safe message' },
  { ok: false, code: 'ERR_AUTH_002', error: getErrorDefinition('ERR_AUTH_002').message },
])('shows only declared or registry-matched safe text %#', result => {
  expect(handleSettingsActionResult(result, options)).toBe(false);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(result.error); expect(toast.success).not.toHaveBeenCalled();
});
const integrationSafeMessages = {
  Slack: [
    'Invalid Slack configuration', 'Choose valid Slack notification triggers', 'Event not found',
    'Enter a valid Slack Incoming Webhook URL before saving this integration',
    'Slack not configured', 'Slack webhook URL is invalid', 'Stored Slack webhook could not be decrypted',
    'Slack request timed out', 'Slack provider request failed',
  ],
  Discord: [
    'Invalid Discord configuration', 'Choose valid Discord notification triggers', 'Event not found',
    'Enter a valid Discord Incoming Webhook URL before saving this integration',
    'Discord not configured', 'Discord webhook URL is invalid', 'Stored Discord webhook could not be decrypted',
    'Discord request timed out', 'Discord provider request failed',
  ],
} as const;
it.each(Object.entries(integrationSafeMessages).flatMap(([provider, messages]) =>
  messages.map(message => [provider, message] as const),
))('shows the exact fixed %s integration error %s', (provider, message) => {
  const result = integrationResult({ success: false, error: message });
  expect(handleSettingsActionResult(result, { success: 'Saved', safeErrors: integrationErrors(provider as 'Slack' | 'Discord') })).toBe(false);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(message);
});
it.each([
  ['Slack', 'Invalid Slack configuration.'],
  ['Discord', 'Enter a valid Discord Webhook URL before saving this integration'],
  ['Slack', 'Slack rejected the message (500)'], ['Discord', 'Discord rejected the message (429)'],
  ['Slack', 'database connection failed'], ['Discord', 'raw webhook provider response'],
] as const)('keeps near-miss or raw %s integration error uncertain: %s', (provider, message) => {
  const result = integrationResult({ success: false, error: message });
  expect(handleSettingsActionResult(result, { success: 'Saved', safeErrors: integrationErrors(provider) })).toBe(false);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(SETTINGS_UNCERTAIN);
});
