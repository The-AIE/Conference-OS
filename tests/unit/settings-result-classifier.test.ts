/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { act, renderHook } from '@testing-library/react';
import { redirect, notFound } from 'next/navigation';
import { captureClientError as capture } from '@/lib/client-errors';
import { handleSettingsActionResult as classify, useSettingsMutation } from '@/app/(admin)/organizer/events/[slug]/settings/settings-mutation';
import { SETTINGS_UNCERTAIN as U } from '@/app/(admin)/organizer/events/[slug]/settings/action-result';
import { integrationErrors as errors, integrationResult as adapt } from '@/app/(admin)/organizer/events/[slug]/settings/settings-adapters';
import { NOTIFICATION_TRIGGERS as TRIGGERS } from '@/lib/settings-contract';
import { getErrorDefinition } from '@/lib/errors';
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/client-errors', () => ({ captureClientError: vi.fn() }));
const S = 'SENTINEL_INTERNAL_ERROR'; const options = { success: 'Saved', safeErrors: ['safe message'] }; const oneError = (message: string) => expect(toast.error).toHaveBeenCalledExactlyOnceWith(message); beforeEach(() => vi.clearAllMocks());
it.each([
  undefined, null, true, 'success', [], {}, { ok: true }, { ok: true, data: undefined },
  Object.create({ ok: true, data: null }), Object.assign(Object.create({ data: null }), { ok: true }),
  { ok: false }, { ok: false, error: 12 }, { ok: false, error: '' }, { ok: false, error: S },
  { ok: false, error: 'safe message', code: 'unknown' }, { ok: false, error: S, code: 'ERR_DB_001' },
  { ok: true, data: new Date() }, { ok: true, data: { nested: undefined } }, { ok: true, data: BigInt(1) },
  { ok: true, data: Infinity }, { ok: true, data: new (class extends Array {})() }, { get ok() { throw new Error(S); } },
])('rejects unsafe or malformed result %# with exactly one uncertainty toast', result => {
  expect(classify(result, options)).toBe(false); expect(toast.success).not.toHaveBeenCalled(); oneError(U); });
it.each([null, false, 0, '', [], [null], { rows: [{ name: 'confirmed' }] }])('accepts defined serializable own data %#', data => {
  expect(classify({ ok: true, data }, options)).toBe(true); expect(toast.success).toHaveBeenCalledExactlyOnceWith('Saved'); expect(toast.error).not.toHaveBeenCalled(); });
it('accepts a null-prototype envelope and rejects cycles', () => {
  expect(classify(Object.assign(Object.create(null), { ok: true, data: null }), options)).toBe(true);
  const cycle: unknown[] = []; cycle.push(cycle); expect(classify({ ok: true, data: cycle }, options)).toBe(false); oneError(U); });
it('rejects an enumerable array index getter without invoking it', () => {
  let calls = 0; const data: unknown[] = [];
  Object.defineProperty(data, 0, { enumerable: true, get() { calls += 1; return null; } });
  expect(classify({ ok: true, data }, options)).toBe(false); expect(calls).toBe(0); expect(toast.success).not.toHaveBeenCalled(); oneError(U); });
it.each([{ ok: false, error: 'safe message' }, { ok: false, code: 'ERR_AUTH_002', error: getErrorDefinition('ERR_AUTH_002').message }])('shows only declared or registry-matched safe text %#', result => {
  expect(classify(result, options)).toBe(false); oneError(result.error); expect(toast.success).not.toHaveBeenCalled(); });
const safeMessages = Object.fromEntries(['Slack', 'Discord'].map(provider => [provider, [
  `Invalid ${provider} configuration`, `Choose valid ${provider} notification triggers`, 'Event not found',
  `Enter a valid ${provider} Incoming Webhook URL before saving this integration`, `${provider} not configured`, `${provider} webhook URL is invalid`,
  `Stored ${provider} webhook could not be decrypted`, `${provider} request timed out`, `${provider} provider request failed`,
]]));
it.each(Object.entries(safeMessages).flatMap(([provider, messages]) => messages.map(message => [provider, message] as const)))('shows the exact fixed %s integration error %s', (provider, message) => {
  expect(classify(adapt({ success: false, error: message }), { success: 'Saved', safeErrors: errors(provider as 'Slack' | 'Discord') })).toBe(false); oneError(message); });
it.each([
  ['Slack', 'Invalid Slack configuration.'],
  ['Discord', 'Enter a valid Discord Webhook URL before saving this integration'],
  ['Slack', 'Slack rejected the message (500)'], ['Discord', 'Discord rejected the message (429)'], ['Slack', 'database connection failed'],
  ['Discord', 'raw webhook provider response'],
] as const)('keeps near-miss or raw %s integration error uncertain: %s', (provider, message) => {
  expect(classify(adapt({ success: false, error: message }), { success: 'Saved', safeErrors: errors(provider) })).toBe(false); oneError(U); });
it.each(['redirect', 'notFound', 'rejection', 'malformed'])('preserves control flow or captures one sanitized failure: %s', async kind => {
  let failure: unknown = new Error(S);
  try { if (kind === 'redirect') redirect('/sign-in'); if (kind === 'notFound') notFound(); } catch (error) { failure = error; }
  const { result } = renderHook(() => useSettingsMutation('branding'));
  const action = vi.fn(async () => { if (kind !== 'malformed') throw failure; return { ok: true }; });
  await act(async () => {
    const run = result.current.run(action, options);
    if (kind === 'redirect' || kind === 'notFound') await expect(run).rejects.toBe(failure);
    else await expect(run).resolves.toBe(false); });
  const control = kind === 'redirect' || kind === 'notFound';
  expect(action).toHaveBeenCalledTimes(1); expect(result.current.pending).toBe(false); expect(toast.success).not.toHaveBeenCalled(); expect(toast.error).toHaveBeenCalledTimes(control ? 0 : 1); expect(capture).toHaveBeenCalledTimes(control ? 0 : 1);
  if (!control) { expect(toast.error).toHaveBeenCalledWith(U); expect(capture).toHaveBeenCalledWith({ code: 'ERR_CLI_002', source: 'settings:branding:save', message: U, context: { kind: kind === 'rejection' ? 'Error' : 'unknown' } }); }
});
it.each([403, 404])('recognizes a provider refusal by code despite prose drift: %s', status => {
  expect(classify(adapt({ success: false, code: 'provider_rejected', status, error: S }, true), options)).toBe(false);
  oneError('The webhook provider rejected the test message. Check that the webhook still exists and allows messages.');
  expect(capture).not.toHaveBeenCalled(); });
it('rejects unknown integration codes and uses the shared trigger definition without server imports', () => {
  expect(adapt({ success: false, code: 'unknown', error: 'Slack not configured' }, true)).toBeUndefined(); expect(adapt({ success: true, settings: { configured: true, enabled: true, triggers: TRIGGERS } })).toEqual({ ok: true, data: { configured: true, enabled: true, triggers: TRIGGERS } });
  expect(adapt({ success: true, settings: { configured: true, enabled: true, triggers: ['unknown'] } })).toBeUndefined(); });
it.each(['branding', 'travel'] as const)('captures sanitized caught error context once for %s', async section => {
  const { result } = renderHook(() => useSettingsMutation(section));
  await act(async () => { await result.current.run(async () => { throw Object.assign(new TypeError(S), { code: 'P2025', url: S }); }, options); });
  expect(capture).toHaveBeenCalledExactlyOnceWith({ code: 'ERR_CLI_002', source: `settings:${section}:save`, message: U, context: { kind: 'TypeError', errorCode: 'P2025' } }); expect(JSON.stringify(vi.mocked(capture).mock.calls)).not.toContain(S); oneError(U); });
