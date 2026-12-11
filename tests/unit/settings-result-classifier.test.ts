/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { handleSettingsActionResult } from '@/app/(admin)/organizer/events/[slug]/settings/settings-mutation';
import { SETTINGS_UNCERTAIN } from '@/app/(admin)/organizer/events/[slug]/settings/action-result';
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
it.each([null, false, 0, '', [], { rows: [{ name: 'confirmed' }] }])('accepts defined serializable own data %#', data => {
  expect(handleSettingsActionResult({ ok: true, data }, options)).toBe(true);
  expect(toast.success).toHaveBeenCalledExactlyOnceWith('Saved'); expect(toast.error).not.toHaveBeenCalled();
});
it('accepts a null-prototype envelope and rejects cycles', () => {
  expect(handleSettingsActionResult(Object.assign(Object.create(null), { ok: true, data: null }), options)).toBe(true);
  const cycle: unknown[] = []; cycle.push(cycle);
  expect(handleSettingsActionResult({ ok: true, data: cycle }, options)).toBe(false);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(SETTINGS_UNCERTAIN);
});
it.each([
  { ok: false, error: 'safe message' },
  { ok: false, code: 'ERR_AUTH_002', error: getErrorDefinition('ERR_AUTH_002').message },
])('shows only declared or registry-matched safe text %#', result => {
  expect(handleSettingsActionResult(result, options)).toBe(false);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(result.error); expect(toast.success).not.toHaveBeenCalled();
});
