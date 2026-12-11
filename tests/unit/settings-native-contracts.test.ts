/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import type * as Contract from '@/lib/settings-contract';
import type * as SlackModule from '@/lib/integrations/slack';
import type * as DiscordModule from '@/lib/integrations/discord';
vi.mock('@/lib/settings-contract', async importOriginal => {
  const actual = await importOriginal<typeof Contract>();
  return { ...actual, integrationMessages: (provider: 'Slack' | 'Discord') => ({ ...actual.integrationMessages(provider), missing: `${provider} event unavailable` }) }; });
const mock = vi.hoisted(() => ({ permission: vi.fn(), event: vi.fn(), saved: vi.fn(), existing: vi.fn(), send: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: mock.permission }));
vi.mock('next/cache', () => ({ revalidatePath: mock.revalidate }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: mock.event }, slackIntegration: { findUnique: mock.existing }, discordIntegration: { findUnique: mock.existing },
  $transaction: async (callback: (tx: unknown) => unknown) => callback({ slackIntegration: { upsert: mock.saved }, discordIntegration: { upsert: mock.saved } }), } }));
vi.mock('@/lib/integrations/slack', async importOriginal => ({ ...await importOriginal<typeof SlackModule>(), normalizeSlackWebhookUrl: () => 'fixture', sendSlackMessage: mock.send, }));
vi.mock('@/lib/integrations/discord', async importOriginal => ({ ...await importOriginal<typeof DiscordModule>(), normalizeDiscordWebhookUrl: () => 'fixture', sendDiscordMessage: mock.send, }));
import { updateEspIntegration, updateSlackIntegration, testSlackIntegration, updateDiscordIntegration, testDiscordIntegration } from '@/app/(admin)/organizer/events/[slug]/settings/actions/integrations';
beforeEach(() => { vi.clearAllMocks(); mock.permission.mockResolvedValue(undefined);
  mock.event.mockResolvedValue({ id: 'event', slug: 'conference', name: 'Conference' });
  mock.existing.mockResolvedValue(null); mock.saved.mockResolvedValue({ id: 'integration', enabled: true, triggers: [] }); });
for (const [provider, save, test] of [ ['Slack', updateSlackIntegration, testSlackIntegration], ['Discord', updateDiscordIntegration, testDiscordIntegration], ] as const) {
  it(`${provider} retains the native safe failure and successful non-secret DTO`, async () => {
    expect(await save('', { enabled: true, triggers: [] })).toEqual({ success: false, error: `Invalid ${provider} configuration` }); expect(mock.saved).not.toHaveBeenCalled(); expect(mock.revalidate).not.toHaveBeenCalled();
    expect(await save('event', { webhookUrl: 'fixture', enabled: true, triggers: [] })).toEqual({ success: true, settings: { configured: true, enabled: true, triggers: [] } }); expect(mock.saved.mock.calls[0][0].update).toMatchObject({ enabled: true, triggers: [] });
    expect(mock.revalidate).toHaveBeenCalledExactlyOnceWith('/organizer/events/conference/settings'); expect(mock.send).not.toHaveBeenCalled(); });
  it.each([true, false])(`${provider} test preserves native provider result without retry (success=%s)`, async success => {
    mock.send.mockResolvedValueOnce({ success, skipped: !success, error: success ? undefined : 'provider fixture', ...(success ? {} : { code: 'provider_rejected' }) });
    expect(await test('event')).toEqual({ success, skipped: !success, error: success ? undefined : 'provider fixture', ...(success ? {} : { code: 'provider_rejected' }) }); expect(mock.send).toHaveBeenCalledTimes(1); expect(mock.saved).not.toHaveBeenCalled();
    expect(mock.revalidate).not.toHaveBeenCalled(); });
  it(`${provider} retains rejected authorization and provider boundaries`, async () => {
    mock.permission.mockRejectedValueOnce(new Error('denied'));
    await expect(save('event', { enabled: true, triggers: [] })).rejects.toThrow('denied');
    expect(mock.event).not.toHaveBeenCalled();
    mock.send.mockRejectedValueOnce(new Error('provider fixture'));
    await expect(test('event')).rejects.toThrow('provider fixture');
    expect(mock.send).toHaveBeenCalledTimes(1); expect(mock.revalidate).not.toHaveBeenCalled(); });
}
it('retains the excluded ESP rejection contract', async () => {
  await expect(updateEspIntegration('event', { espProvider: null, espListId: null, espEnabled: false })).rejects.toThrow('ESP provider and list ID are managed under Site Admin → ESP. Event settings no longer accept ESP edits.');
});
it.each([[updateSlackIntegration, testSlackIntegration, 'Slack'], [updateDiscordIntegration, testDiscordIntegration, 'Discord']] as const)('keeps provider-specific missing refusals: %#', async (save, test, provider) => {
  mock.event.mockResolvedValue(null);
  for (const result of [await save('event', { enabled: false, triggers: [] }), await test('event')]) expect(result).toEqual({ success: false, error: `${provider} event unavailable` });
  expect(mock.saved).not.toHaveBeenCalled(); expect(mock.send).not.toHaveBeenCalled(); });
