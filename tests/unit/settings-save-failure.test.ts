/** @vitest-environment jsdom */
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createElement } from 'react';
import { act, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event } from '@prisma/client';
import { render, screen } from '../helpers/component-render';
const mocks = vi.hoisted(() => ({
  serverLog: vi.fn(), write: vi.fn(), updateAiAgent: vi.fn(), updateEventTravelContent: vi.fn(), updateSlackIntegration: vi.fn(), testSlackIntegration: vi.fn(), deleteEvent: vi.fn(),
  updateDiscordIntegration: vi.fn(), testDiscordIntegration: vi.fn(),
  success: vi.fn(), error: vi.fn(), push: vi.fn(), refresh: vi.fn(), capture: vi.fn(), }));
vi.mock('@/app/(admin)/organizer/events/[slug]/settings/actions', () => mocks);
vi.mock('@/lib/db', () => ({ prisma: { event: { update: mocks.write } } }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ error: mocks.serverLog }) }));
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }) }));
vi.mock('@/lib/client-errors', () => ({ captureClientError: mocks.capture }));
vi.mock('@/lib/uploadthing', () => ({ UploadButton: () => null }));
vi.mock('@/components/field-help', () => ({ FieldHelp: () => null, fieldHelpDescribedById: () => undefined }));
import { updateAiAgent as realAiSave } from '@/app/(admin)/organizer/events/[slug]/settings/actions/integrations';
import AiAgent from '@/app/(admin)/organizer/events/[slug]/settings/sections/ai-agent';
import Travel from '@/app/(admin)/organizer/events/[slug]/settings/sections/travel';
import Slack from '@/app/(admin)/organizer/events/[slug]/settings/sections/slack-integration';
import Discord from '@/app/(admin)/organizer/events/[slug]/settings/sections/discord-integration';
import Danger from '@/app/(admin)/organizer/events/[slug]/settings/sections/danger-zone';
function deferAction(mock: ReturnType<typeof vi.fn>) { const deferred = Promise.withResolvers<unknown>(); mock.mockReturnValueOnce(deferred.promise); return deferred; }
const UNCERTAIN = 'Save could not be confirmed. Your changes may or may not have been saved; check the current value before retrying.';
const event = { id: 'event-1', slug: 'conference', name: 'Conference', agentEnabled: true, agentName: 'Guide' } as Event;
const settings = { configured: true, enabled: true, triggers: [] };
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const change = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const input = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const refusal = 'This event cannot be deleted because volunteer program records are preserved. A saved program, profile, waiver version, acceptance, or benefit grant stays with the event. Disabling applications does not remove those records.';
const providers = [{ name: 'Slack', Component: Slack, testAction: mocks.testSlackIntegration, saveAction: mocks.updateSlackIntegration }, { name: 'Discord', Component: Discord, testAction: mocks.testDiscordIntegration, saveAction: mocks.updateDiscordIntegration }];
const cases = [
  { name: 'ai-agent', action: mocks.updateAiAgent, success: { ok: true, data: null }, safe: { ok: false, error: 'Support email looks like a placeholder (example.com / .example / demo@…). Use a real address or leave blank.' }, mount: () => render(createElement(AiAgent, { event })), field: () => input('Agent Name'), save: () => button('Save Configuration'), submit: () => fireEvent.click(button('Save Configuration')), current: (value: string) => expect(mocks.updateAiAgent.mock.lastCall?.[1].agentName).toBe(value) },
  { name: 'travel', action: mocks.updateEventTravelContent, success: { travelContent: { hotels: [], transitInfo: 'Station' }, updatedAt: new Date('2026-01-01') }, safe: { ok: false, error: UNCERTAIN }, mount: () => render(createElement(Travel, { event, pageConfig: null, venue: null, venueSettingsHref: '/venue' })), field: () => input('Transit info'), save: () => button('Save travel settings'), submit: () => fireEvent.click(button('Save travel settings')), current: (value: string) => expect(mocks.updateEventTravelContent.mock.lastCall?.[1].transitInfo).toBe(value) },
  ...providers.map(({ name, Component, saveAction }) => ({ name: name.toLowerCase(), action: saveAction, success: { success: true, settings }, safe: { success: false, error: `Invalid ${name} configuration` }, mount: () => render(createElement(Component, { eventId: event.id, initialSettings: settings })), field: () => input('Incoming Webhook URL'), save: () => button(`Save ${name} settings`), submit: () => fireEvent.click(button(`Save ${name} settings`)), current: (value: string) => expect(saveAction.mock.lastCall?.[1].webhookUrl).toBe(value) })),
  { name: 'danger-zone', action: mocks.deleteEvent, success: { ok: true }, safe: { ok: false, code: 'volunteer_records', message: refusal }, mount: () => { render(createElement(Danger, { event })); fireEvent.click(button('Delete Event')); change(screen.getByPlaceholderText(/Type the event name/), event.name); }, field: () => screen.getByPlaceholderText(/Type the event name/) as HTMLInputElement, save: () => button('Permanently Delete Event'), submit: async () => { await act(async () => { fireEvent.click(button('Permanently Delete Event')); }); fireEvent.click(button('Yes, delete this event forever')); }, current: () => expect(mocks.deleteEvent.mock.lastCall).toEqual([event.id]) },
];
afterEach(() => vi.unstubAllGlobals());
beforeEach(() => { vi.stubGlobal('location', { pathname: '/settings', assign: vi.fn() }); Object.values(mocks).forEach(mock => mock.mockReset()); });
describe.each(cases)('$name confirmed save boundary', (testCase) => {
  it.each(['undefined', 'rejection', 'safe', 'malformed', 'unsafe', 'success'])('classifies %s, preserves inputs and permits a later confirmed submission', async (kind) => {
      if (kind === 'rejection') testCase.action.mockRejectedValueOnce(new Error('SENTINEL_INTERNAL_ERROR')); else testCase.action.mockResolvedValueOnce(kind === 'success' ? testCase.success : kind === 'safe' ? testCase.safe : kind === 'malformed' ? { ok: true, data: undefined } : kind === 'unsafe' ? { ok: false, error: 'SENTINEL_INTERNAL_ERROR' } : undefined);
      testCase.mount(); const value = testCase.name === 'danger-zone' ? event.name : 'Draft'; change(testCase.field(), value); await testCase.submit(); await act(async () => {}); expect(testCase.action).toHaveBeenCalledTimes(1); expect(mocks.success).toHaveBeenCalledTimes(kind === 'success' ? 1 : 0); const inline = kind === 'safe' && testCase.name === 'danger-zone';
      expect(mocks.error).toHaveBeenCalledTimes(kind === 'success' || inline ? 0 : 1); expect(testCase.save().disabled).toBe(false); expect(document.body.textContent).not.toContain('SENTINEL_INTERNAL_ERROR'); expect(JSON.stringify(mocks.error.mock.calls)).not.toContain('SENTINEL_INTERNAL_ERROR');
      expect(mocks.capture).toHaveBeenCalledTimes(kind === 'success' || (kind === 'safe' && testCase.name !== 'travel') ? 0 : 1);
      if (kind !== 'success') {
        expect(testCase.field().value).toBe(value); if (inline) expect(screen.getByRole('alert').textContent).toBe(refusal); else expect(mocks.error).toHaveBeenCalledWith(kind === 'safe' ? ('error' in testCase.safe ? testCase.safe.error : refusal) : UNCERTAIN);
        expect(mocks.push).not.toHaveBeenCalled(); expect(mocks.refresh).not.toHaveBeenCalled(); testCase.action.mockResolvedValueOnce(testCase.success); const next = testCase.name === 'danger-zone' ? event.name : 'Next draft';
        change(testCase.field(), next); await testCase.submit(); await act(async () => {}); testCase.current(next);
        expect(testCase.action).toHaveBeenCalledTimes(2); expect(mocks.success).toHaveBeenCalledTimes(1); expect(mocks.error).toHaveBeenCalledTimes(inline ? 0 : 1); expect(testCase.save().disabled).toBe(false);
      } });
  it.each([false, true])('blocks double submission and keeps in-flight edits (success=%s)', async (succeeded) => {
    const { resolve: settle } = deferAction(testCase.action); testCase.mount(); if (testCase.name !== 'danger-zone') change(testCase.field(), 'Submitted'); await testCase.submit();
    const pending = screen.getByRole('button', { name: /Saving|Deleting/ }) as HTMLButtonElement; expect(pending.disabled).toBe(true); fireEvent.click(pending);
    if (['slack', 'discord'].includes(testCase.name)) { expect(button('Send test message').disabled).toBe(true); fireEvent.click(button('Send test message')); expect(mocks.testSlackIntegration).not.toHaveBeenCalled(); expect(mocks.testDiscordIntegration).not.toHaveBeenCalled(); }
    expect(testCase.action).toHaveBeenCalledTimes(1); expect(testCase.field().disabled).toBe(false); change(testCase.field(), 'Newer draft');
    await act(async () => { settle(succeeded ? testCase.success : undefined); }); expect(testCase.field().value).toBe('Newer draft'); expect(mocks.success).toHaveBeenCalledTimes(succeeded ? 1 : 0); expect(mocks.error).toHaveBeenCalledTimes(succeeded ? 0 : 1);
    testCase.action.mockResolvedValueOnce(testCase.success); if (testCase.name === 'danger-zone') change(testCase.field(), event.name);
    await testCase.submit(); await act(async () => {}); testCase.current(testCase.name === 'danger-zone' ? event.name : 'Newer draft');
    expect(testCase.action).toHaveBeenCalledTimes(2); expect(testCase.save().disabled).toBe(false); expect(mocks.success).toHaveBeenCalledTimes(succeeded ? 2 : 1); expect(mocks.error).toHaveBeenCalledTimes(succeeded ? 0 : 1); }); });
describe.each(providers)('$name provider integration', ({ name, Component, testAction, saveAction }) => {
  it('applies the full confirmed settings and clears the webhook when the submitted draft is unchanged', async () => {
    saveAction.mockResolvedValueOnce({ success: true, settings: { configured: true, enabled: true, triggers: ['ANNOUNCEMENT'] } }); render(createElement(Component, { eventId: event.id, initialSettings: { configured: false, enabled: false, triggers: [] } }));
    change(input('Incoming Webhook URL'), 'Submitted webhook'); await act(async () => { fireEvent.click(button(`Save ${name} settings`)); });
    expect(input('Incoming Webhook URL').value).toBe(''); expect((screen.getByRole('checkbox', { name: new RegExp(`Enable ${name} notifications`) }) as HTMLInputElement).checked).toBe(true); expect((screen.getByRole('checkbox', { name: /Organizer announcements/ }) as HTMLInputElement).checked).toBe(true); expect(button('Send test message').disabled).toBe(false); });
  it('applies confirmed metadata and clears only the submitted webhook while preserving an in-flight trigger edit', async () => {
    const { resolve: settle } = deferAction(saveAction); render(createElement(Component, { eventId: event.id, initialSettings: { configured: false, enabled: true, triggers: [] } }));
    change(input('Incoming Webhook URL'), 'Submitted webhook'); fireEvent.click(button(`Save ${name} settings`)); fireEvent.click(screen.getByRole('checkbox', { name: /Organizer announcements/ })); await act(async () => { settle({ success: true, settings: { configured: true, enabled: true, triggers: [] } }); });
    expect(input('Incoming Webhook URL').value).toBe(''); expect((screen.getByRole('checkbox', { name: /Organizer announcements/ }) as HTMLInputElement).checked).toBe(true); expect(button('Send test message').disabled).toBe(false); });
  it.each(['undefined', 'rejection', 'safe', 'malformed', 'success'])('test connection %s sends once and releases both controls', async kind => {
    const { resolve: settle, reject } = deferAction(testAction); render(createElement(Component, { eventId: event.id, initialSettings: settings })); change(input('Incoming Webhook URL'), 'Draft');
    const testButton = button('Send test message'); fireEvent.click(testButton); fireEvent.click(testButton);
    expect(testButton.disabled).toBe(true); expect(button(`Save ${name} settings`).disabled).toBe(true); expect(testButton.textContent).toBe('Sending…'); fireEvent.click(button(`Save ${name} settings`)); expect(testAction).toHaveBeenCalledTimes(1); expect(saveAction).not.toHaveBeenCalled();
    change(input('Incoming Webhook URL'), 'New draft'); await act(async () => { if (kind === 'rejection') reject(new Error('SENTINEL_INTERNAL_ERROR')); else settle(kind === 'success' ? { success: true } : kind === 'safe' ? { success: false, error: `${name} not configured` } : kind === 'malformed' ? { success: 'true' } : undefined); });
    expect(mocks.success).toHaveBeenCalledTimes(kind === 'success' ? 1 : 0); expect(mocks.error).toHaveBeenCalledTimes(kind === 'success' ? 0 : 1); if (kind !== 'success') expect(mocks.error).toHaveBeenCalledWith(kind === 'safe' ? `${name} not configured` : UNCERTAIN);
    expect(input('Incoming Webhook URL').value).toBe('New draft'); expect(testButton.disabled).toBe(false); expect(button(`Save ${name} settings`).disabled).toBe(false); expect(document.body.textContent).not.toContain('SENTINEL_INTERNAL_ERROR');
    testAction.mockResolvedValueOnce({ success: true }); await act(async () => { fireEvent.click(testButton); }); expect(testAction).toHaveBeenCalledTimes(2); expect(saveAction).not.toHaveBeenCalled(); expect(mocks.success).toHaveBeenCalledTimes(kind === 'success' ? 2 : 1); }); });
it.each([['travel_conflict', 'Travel content was updated elsewhere. Reload and try again.'], ['travel_invalid', 'Travel settings were not saved. Check hotel names, booking links, and dates.']])('renders definite travel refusal %s once and keeps the draft', async (code, error) => {
  mocks.updateEventTravelContent.mockResolvedValueOnce({ ok: false, code, error }); cases[1].mount(); change(input('Transit info'), 'Draft'); await act(async () => { fireEvent.click(button('Save travel settings')); });
  expect(mocks.error).toHaveBeenCalledExactlyOnceWith(error); expect(mocks.capture).not.toHaveBeenCalled(); expect(mocks.success).not.toHaveBeenCalled(); expect(input('Transit info').value).toBe('Draft'); });

it('counts one safe telemetry event across the real AI write rejection and form classifier', async () => {
  mocks.write.mockRejectedValueOnce(Object.assign(new Error('SENTINEL_INTERNAL_ERROR provider database HTTP 503'), { code: 'P1001', response: 'RAW_PROVIDER_RESPONSE', subject: 'SUBJECT_DATA_SENTINEL' }));
  mocks.updateAiAgent.mockImplementationOnce(realAiSave); cases[0].mount(); change(input('Agent Name'), 'Draft'); await act(async () => { fireEvent.click(button('Save Configuration')); }); expect(mocks.write).toHaveBeenCalledTimes(1); expect(mocks.updateAiAgent).toHaveBeenCalledTimes(1);
  expect(mocks.serverLog.mock.calls.length + mocks.capture.mock.calls.length).toBe(1);
  expect(mocks.serverLog).toHaveBeenCalledExactlyOnceWith('AI settings save failed', undefined, { stage: 'write', outcome: 'ERR_DB_001', kind: 'Error', errorCode: 'P1001' });
  expect(mocks.capture).not.toHaveBeenCalled(); expect(mocks.error).toHaveBeenCalledExactlyOnceWith(UNCERTAIN); expect(mocks.success).not.toHaveBeenCalled();
  expect(JSON.stringify([mocks.serverLog.mock.calls, mocks.capture.mock.calls, mocks.error.mock.calls])).not.toMatch(/SENTINEL_INTERNAL_ERROR|provider|database|HTTP|503|RAW_PROVIDER_RESPONSE|SUBJECT_DATA_SENTINEL|event-1/);
  expect(input('Agent Name').value).toBe('Draft'); expect(button('Save Configuration').disabled).toBe(false);
});
