/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Prisma, PrismaClient, SlackDelivery, SlackIntegration } from '@prisma/client';
import { createSetsidPostgresRunner, describeWithPostgres } from '../helpers/postgres-harness';
import { encryptSecret, SECRET_AAD } from '@/lib/secrets-encryption';

const state = vi.hoisted(() => ({ context: undefined as AsyncLocalStorage<unknown> | undefined }));
state.context = new AsyncLocalStorage();
vi.mock('@/lib/db', () => ({ get prisma() { return state.context!.getStore(); } }));
import { deliverSlackEvent, retryFailedSlackRegistrationConfirmation } from '@/lib/integrations/slack-notifications';
import { deliverDiscordEvent, retryFailedDiscordRegistrationConfirmation } from '@/lib/integrations/discord-notifications';

// Narrow the generated delegates to fixture operations shared by both models.
type DeliveryLookup = { id: string } | { eventId_idempotencyKey: { eventId: string; idempotencyKey: string } };
interface DeliveryFixtures {
  create(args: { data: Pick<Prisma.SlackDeliveryUncheckedCreateInput, 'eventId' | 'integrationId' | 'trigger' | 'idempotencyKey' | 'status' | 'claimedAt' | 'sentAt'> }): Promise<SlackDelivery>;
  update(args: { where: { id: string }; data: { claimedAt: Date } }): Promise<SlackDelivery>;
  findUnique(args: { where: DeliveryLookup }): Promise<SlackDelivery | null>;
  findUniqueOrThrow(args: { where: DeliveryLookup }): Promise<SlackDelivery>;
}
interface IntegrationFixtures {
  create(args: { data: Pick<Prisma.SlackIntegrationUncheckedCreateInput, 'eventId' | 'enabled' | 'triggers' | 'webhookUrl'> }): Promise<SlackIntegration>;
  update(args: { where: { id: string }; data: { webhookUrl: string } }): Promise<SlackIntegration>;
}
const providers: Array<{
  name: string;
  deliver: typeof deliverSlackEvent;
  retry: typeof retryFailedSlackRegistrationConfirmation;
  deliveries: (db: PrismaClient) => DeliveryFixtures;
  integrations: (db: PrismaClient) => IntegrationFixtures;
  aad: string;
  webhook: string;
}> = [
  { name: 'Slack', deliver: deliverSlackEvent, retry: retryFailedSlackRegistrationConfirmation,
    deliveries: (db: PrismaClient) => db.slackDelivery,
    integrations: (db: PrismaClient) => db.slackIntegration,
    aad: SECRET_AAD.SLACK_WEBHOOK_URL,
    webhook: ['https://hooks.slack.com', 'services', 'fixture', 'fixture', 'fixture'].join('/') },
  { name: 'Discord', deliver: deliverDiscordEvent, retry: retryFailedDiscordRegistrationConfirmation,
    deliveries: (db: PrismaClient) => db.discordDelivery,
    integrations: (db: PrismaClient) => db.discordIntegration,
    aad: SECRET_AAD.DISCORD_WEBHOOK_URL,
    webhook: ['https://discord.com', 'api', 'webhooks', '1'.repeat(18), 'fixture'.repeat(5)].join('/') },
];

function latch() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

describeWithPostgres('Slack and Discord durable notification claims (#484)', getDb => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  describe.each(providers)('$name', provider => {
    async function fixture(webhookUrl = provider.webhook) {
      const db = getDb().client;
      const event = await db.event.create({ data: {
        name: 'Notification fixture', slug: `notification-${randomUUID()}`,
        startDate: new Date(), endDate: new Date(), totalCapacity: 100,
      } });
      const integration = await provider.integrations(db).create({ data: {
        eventId: event.id, enabled: true, triggers: ['ANNOUNCEMENT', 'NEW_REGISTRATION'], webhookUrl,
      } });
      const input = { eventId: event.id, trigger: 'ANNOUNCEMENT' as const,
        idempotencyKey: 'announcement:fixture',
        message: { eventName: event.name, title: 'Update', body: 'Fixture message' } };
      const read = () => provider.deliveries(getDb().newClient()).findUniqueOrThrow({
        where: { eventId_idempotencyKey: { eventId: event.id, idempotencyKey: input.idempotencyKey } },
      });
      return { db, event, integration, input, read };
    }

    it.each(['malformed', 'wrong-aad'])('settles %s then contends on separate connections and sends exactly once', async failure => {
      vi.stubEnv('SECRETS_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
      const f = await fixture(failure === 'malformed' ? 'enc:v1:broken' : encryptSecret(provider.webhook, 'wrong-field'));
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);
      const before = new Date();
      expect(await state.context!.run(f.db, () => provider.deliver(f.input))).toEqual({
        success: false, error: `Stored ${provider.name} webhook could not be decrypted`,
      });
      expect(fetchMock).toHaveBeenCalledTimes(0);
      const failed = await f.read();
      expect(failed).toMatchObject({ status: 'FAILED', attempts: 1, sentAt: null,
        lastError: `Stored ${provider.name} webhook could not be decrypted` });
      expect(failed.claimedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(failed.createdAt.getTime()).toBeLessThanOrEqual(failed.updatedAt.getTime());
      const unrelated = await provider.deliveries(f.db).create({ data: {
        eventId: f.event.id, integrationId: f.integration.id, trigger: 'ANNOUNCEMENT', idempotencyKey: 'announcement:unrelated',
      } });
      await provider.integrations(f.db).update({ where: { id: f.integration.id }, data: {
        webhookUrl: encryptSecret(provider.webhook, provider.aad),
      } });
      // Old timestamps make a missed retry timestamp reset observable without sleeping.
      await provider.deliveries(f.db).update({ where: { id: failed.id }, data: { claimedAt: new Date(0) } });
      const clients = [getDb().newClient(), getDb().newClient()];
      const pids = await Promise.all(clients.map(client => client.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`));
      expect(pids[0][0].pid).not.toBe(pids[1][0].pid);
      const start = latch();
      const transport = latch();
      let arrivals = 0;
      const counts: number[] = [];
      const connections = clients.map(client => client.$extends({ query: { $allModels: {
        async updateMany({ model, args, query }) {
          if ((model === 'SlackDelivery' || model === 'DiscordDelivery') && args.where?.status === 'FAILED') {
            arrivals += 1;
            await start.promise;
            const result = await query(args);
            counts.push(result.count);
            return result;
          }
          return query(args);
        },
      } } }));
      fetchMock.mockImplementation(async () => {
        await transport.promise;
        return new Response(null, { status: 204 });
      });
      const workers = connections.map(client => state.context!.run(client, () => provider.deliver(f.input)));
      try {
        await vi.waitFor(() => expect(arrivals).toBe(2));
        start.release();
        await vi.waitFor(() => expect(counts.slice().sort()).toEqual([0, 1]));
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const pending = await f.read();
        expect(pending).toMatchObject({ id: failed.id, status: 'PENDING', attempts: 2, sentAt: null, lastError: null });
        expect(pending.claimedAt.getTime()).toBeGreaterThanOrEqual(before.getTime());
        expect(pending.updatedAt.getTime()).toBeGreaterThanOrEqual(failed.updatedAt.getTime());
        expect(pending.createdAt).toEqual(failed.createdAt);
        expect(await state.context!.run(getDb().newClient(), () => provider.deliver(f.input))).toEqual({ success: false, skipped: true, duplicate: true });
      } finally {
        start.release();
        transport.release();
        await Promise.all(workers);
      }
      const results = await Promise.all(workers);
      expect(results.filter(result => result.success)).toHaveLength(1);
      expect(results.filter(result => result.duplicate)).toHaveLength(1);
      const sent = await f.read();
      expect(sent).toMatchObject({ id: failed.id, status: 'SENT', attempts: 2, sentAt: expect.any(Date), lastError: null });
      expect(sent.sentAt!.getTime()).toBeGreaterThanOrEqual(sent.claimedAt.getTime());
      expect(sent.updatedAt.getTime()).toBeGreaterThanOrEqual(sent.sentAt!.getTime());
      expect(sent.createdAt).toEqual(failed.createdAt);
      expect(await state.context!.run(getDb().newClient(), () => provider.deliver(f.input))).toEqual({ success: false, skipped: true, duplicate: true });
      expect(await f.read()).toEqual(sent);
      expect(await provider.deliveries(getDb().newClient()).findUnique({ where: { id: unrelated.id } })).toEqual(unrelated);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it.each(['network', 'timeout'])('never retries an ambiguous %s result', async failure => {
      const f = await fixture();
      const fetchMock = vi.fn().mockRejectedValue(failure === 'timeout' ? new DOMException('fixture', 'TimeoutError') : new Error('unknown outcome'));
      vi.stubGlobal('fetch', fetchMock);
      await state.context!.run(f.db, () => provider.deliver(f.input));
      const pending = await f.read();
      expect(pending).toMatchObject({ status: 'PENDING', attempts: 1, sentAt: null, lastError: null });
      expect(await state.context!.run(getDb().newClient(), () => provider.deliver(f.input))).toEqual({ success: false, skipped: true, duplicate: true });
      expect(await f.read()).toEqual(pending);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('preserves explicit rejection and destination validation transitions', async () => {
      const f = await fixture('https://invalid.example/destination');
      const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 400 })).mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);
      await state.context!.run(f.db, () => provider.deliver(f.input));
      expect(await f.read()).toMatchObject({ status: 'FAILED', attempts: 1, sentAt: null, lastError: `${provider.name} webhook URL is invalid` });
      expect(fetchMock).toHaveBeenCalledTimes(0);
      await provider.integrations(f.db).update({ where: { id: f.integration.id }, data: { webhookUrl: provider.webhook } });
      await state.context!.run(f.db, () => provider.deliver(f.input));
      expect(await f.read()).toMatchObject({ status: 'FAILED', attempts: 2, sentAt: null, lastError: `${provider.name} rejected the message (400)` });
      await state.context!.run(f.db, () => provider.deliver(f.input));
      expect(await f.read()).toMatchObject({ status: 'SENT', attempts: 3, sentAt: expect.any(Date), lastError: null });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([null, 'PENDING', 'SENT', 'SKIPPED', 'FAILED'] as const)('pins producer replay with historical state %s', async status => {
      const f = await fixture();
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);
      const idempotencyKey = 'new-registration:fixture';
      const prior = status && await provider.deliveries(f.db).create({ data: {
        eventId: f.event.id, integrationId: f.integration.id, trigger: 'NEW_REGISTRATION', idempotencyKey, status,
        claimedAt: new Date(0), sentAt: status === 'SENT' ? new Date(1) : null,
      } });
      expect(await state.context!.run(f.db, () => provider.retry({ eventId: f.event.id, sourceKey: 'fixture' }))).toBe(status === 'FAILED');
      const after = await provider.deliveries(getDb().newClient()).findUnique({ where: {
        eventId_idempotencyKey: { eventId: f.event.id, idempotencyKey },
      } });
      if (status === 'FAILED') expect(after).toMatchObject({ status: 'SENT', attempts: 2, sentAt: expect.any(Date), lastError: null });
      else expect(after).toEqual(prior);
      expect(fetchMock).toHaveBeenCalledTimes(status === 'FAILED' ? 1 : 0);
    });
  });
}, { runChild: createSetsidPostgresRunner() });
