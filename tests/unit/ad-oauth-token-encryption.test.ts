/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
const stores = vi.hoisted(() => Object.fromEntries(['googleAdsConnection', 'linkedInMarketingConnection', 'metaMarketingConnection'].map(name => [name, {
  findFirst: vi.fn(), create: vi.fn(), update: vi.fn(),
}])));
vi.mock('@/lib/db', () => ({ prisma: stores }));
import { FIELD_AAD, openField } from '@/lib/field-encryption';
import { upsertGoogleAdsConnection } from '@/lib/promotions/channels/google/connection';
import { upsertLinkedInConnection } from '@/lib/promotions/channels/linkedin/connection';
import { upsertMetaConnection } from '@/lib/promotions/channels/meta/connection';
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });
const cases = [
  ['googleAdsConnection', upsertGoogleAdsConnection, FIELD_AAD.GOOGLE_ADS_ACCESS_TOKEN, FIELD_AAD.GOOGLE_ADS_REFRESH_TOKEN],
  ['linkedInMarketingConnection', upsertLinkedInConnection, FIELD_AAD.LINKEDIN_ACCESS_TOKEN, FIELD_AAD.LINKEDIN_REFRESH_TOKEN],
  ['metaMarketingConnection', upsertMetaConnection, FIELD_AAD.META_ACCESS_TOKEN, null],
] as const;
it.each(cases)('persists sealed OAuth columns on create and update: %s (#534 lead)', async (name, upsert, accessAad, refreshAad) => {
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  const store = stores[name];
  let persisted: Record<string, unknown> | null = null;
  store.findFirst.mockImplementation(async () => persisted);
  const write = async ({ data }: { data: Record<string, unknown> }) => (persisted = { id: 'connection', ...data });
  store.create.mockImplementation(write); store.update.mockImplementation(write);
  for (const plain of ['initial credential', 'replacement credential']) {
    const result = await upsert({ accessToken: plain, refreshToken: plain + ' refresh' });
    expect(result.accessToken).toBe(plain);
    const saved = persisted! as Record<string, unknown>;
    expect(saved.accessToken).toMatch(/^enc:v1:/);
    expect(saved.accessToken).not.toContain(plain);
    expect(openField(saved.accessToken as string, accessAad)).toBe(plain);
    if (refreshAad) {
      expect(saved.refreshToken).toMatch(/^enc:v1:/);
      expect(openField(saved.refreshToken as string, refreshAad)).toBe(plain + ' refresh');
    }
  }
  if (refreshAad) {
    await upsert({ accessToken: 'new access only' });
    expect(openField((persisted! as Record<string, unknown>).refreshToken as string, refreshAad)).toBe('replacement credential refresh');
  }
});
