/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2278 upload_event_image. Handler-level: prisma and auth are mocked,
 * UTApi is mocked, and DNS/fetch are mocked at the boundary
 * fetchRemoteAssetBytes already uses (node:dns lookup + the fetch dep).
 * The SSRF gate, magic-byte check, and byte caps are the real code.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpAuthContext } from '@/lib/mcp-acl';
import {
  EVENT_IMAGE_BANNER_HERO_MAX_BYTES,
  EVENT_IMAGE_INLINE_BASE64_MAX_BYTES,
  EVENT_IMAGE_LOGO_MAX_BYTES,
} from '@/lib/event-image-upload';

const PUBLIC_IP = '93.184.216.34';
const EVENT_ID = 'event-1';
const T0 = new Date('2026-10-01T12:00:00.000Z');
const T1 = new Date('2026-10-02T12:00:00.000Z');
const STALE = new Date('2026-09-01T12:00:00.000Z');
const UT_KEY = 'ut-key-hero-1';
const UT_URL = 'https://app-test.ufs.sh/f/ut-key-hero-1';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const { store, mocks, utMocks, dnsLookup, txState } = vi.hoisted(() => {
  const store = {
    eventExists: true,
    eventUpdatedAt: new Date('2026-10-01T12:00:00.000Z'),
    bannerUrl: null as string | null,
    sizzlePosterUrl: null as string | null,
    config: {
      id: 'cfg-1',
      updatedAt: new Date('2026-10-01T12:00:00.000Z'),
      heroImageUrl: null as string | null,
      heroPosterUrl: null as string | null,
      logoUrl: null as string | null,
    } as null | {
      id: string;
      updatedAt: Date;
      heroImageUrl: string | null;
      heroPosterUrl: string | null;
      logoUrl: string | null;
    },
  };
  const dnsLookup = vi.fn();
  return {
    store,
    dnsLookup,
    txState: { depth: 0, auditCreates: 0 },
    utMocks: {
      uploadFiles: vi.fn(),
      deleteFiles: vi.fn(),
    },
    mocks: {
      auditLogCreate: vi.fn(),
      revalidatePath: vi.fn(),
    },
  };
});

vi.mock('node:dns', () => ({
  promises: {
    lookup: (...args: unknown[]) => dnsLookup(...args),
  },
}));

vi.mock('uploadthing/server', () => ({
  UTApi: function UTApi(this: {
    uploadFiles: typeof utMocks.uploadFiles;
    deleteFiles: typeof utMocks.deleteFiles;
  }) {
    this.uploadFiles = utMocks.uploadFiles;
    this.deleteFiles = utMocks.deleteFiles;
  },
  UTFile: function UTFile() {
    return undefined;
  },
}));

vi.mock('@/lib/db', () => {
  const client = {
    event: {
      findUnique: vi.fn(async () => {
        if (!store.eventExists) return null;
        return {
          id: EVENT_ID,
          slug: 'ata-2027',
          updatedAt: store.eventUpdatedAt,
          bannerUrl: store.bannerUrl,
          sizzlePosterUrl: store.sizzlePosterUrl,
          pageConfig: store.config,
        };
      }),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { id: string; updatedAt: Date };
          data: { bannerUrl?: string; sizzlePosterUrl?: string };
        }) => {
          if (store.eventUpdatedAt.getTime() !== where.updatedAt.getTime()) {
            return { count: 0 };
          }
          if (data.bannerUrl !== undefined) store.bannerUrl = data.bannerUrl;
          if (data.sizzlePosterUrl !== undefined) {
            store.sizzlePosterUrl = data.sizzlePosterUrl;
          }
          store.eventUpdatedAt = new Date('2026-10-02T12:00:00.000Z');
          return { count: 1 };
        }
      ),
      update: vi.fn(async () => {
        throw new Error('event.update bypasses the updatedAt compare-and-swap');
      }),
    },
    eventPageConfig: {
      findUnique: vi.fn(async () => store.config),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { eventId: string; updatedAt: Date };
          data: {
            heroImageUrl?: string;
            heroPosterUrl?: string;
            logoUrl?: string;
          };
        }) => {
          if (
            !store.config ||
            store.config.updatedAt.getTime() !== where.updatedAt.getTime()
          ) {
            return { count: 0 };
          }
          store.config = {
            ...store.config,
            ...data,
            updatedAt: new Date('2026-10-02T12:00:00.000Z'),
          };
          return { count: 1 };
        }
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        store.config = {
          id: 'cfg-new',
          updatedAt: new Date('2026-10-02T12:00:00.000Z'),
          heroImageUrl: (data.heroImageUrl as string | null) ?? null,
          heroPosterUrl: (data.heroPosterUrl as string | null) ?? null,
          logoUrl: (data.logoUrl as string | null) ?? null,
        };
        return store.config;
      }),
      upsert: vi.fn(async () => {
        throw new Error('eventPageConfig.upsert bypasses the updatedAt compare-and-swap');
      }),
    },
    eventPageSection: {
      deleteMany: vi.fn(async () => {
        throw new Error('upload must not rewrite EventPageSection rows');
      }),
      createMany: vi.fn(async () => {
        throw new Error('upload must not rewrite EventPageSection rows');
      }),
    },
    auditLog: {
      create: (args: unknown) => {
        if (txState.depth > 0) txState.auditCreates += 1;
        return mocks.auditLogCreate(args);
      },
    },
    // The mock applies writes immediately. Restoring the snapshot when the
    // callback throws is the rollback Prisma performs, so a test can see
    // that an audit rejection undid the field write.
    $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const snap = {
        eventExists: store.eventExists,
        eventUpdatedAt: new Date(store.eventUpdatedAt),
        bannerUrl: store.bannerUrl,
        sizzlePosterUrl: store.sizzlePosterUrl,
        config: store.config
          ? {
              id: store.config.id,
              updatedAt: new Date(store.config.updatedAt),
              heroImageUrl: store.config.heroImageUrl,
              heroPosterUrl: store.config.heroPosterUrl,
              logoUrl: store.config.logoUrl,
            }
          : null,
      };
      txState.depth += 1;
      try {
        return await fn(client);
      } catch (error) {
        store.eventExists = snap.eventExists;
        store.eventUpdatedAt = snap.eventUpdatedAt;
        store.bannerUrl = snap.bannerUrl;
        store.sizzlePosterUrl = snap.sizzlePosterUrl;
        store.config = snap.config;
        throw error;
      } finally {
        txState.depth -= 1;
      }
    }),
  };
  return { prisma: client };
});

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));

import { handleMcpRequest } from '@/lib/mcp-server';
import { MCP_TOOLS } from '@/lib/mcp-tools/registry';
import { uploadEventImageTool } from '@/lib/mcp-tools/upload-event-image';
import { EVENT_IMAGE_FIELD_CONFLICT_MESSAGE } from '@/lib/event-image-field-write';

const ctx: McpAuthContext = {
  keyId: 'key_event_1',
  eventId: EVENT_ID,
  scopes: ['mcp'],
  role: 'event_admin',
};

const fetchMock = vi.fn();
let errorSpy: ReturnType<typeof vi.spyOn> | undefined;

function resetStore() {
  store.eventExists = true;
  store.eventUpdatedAt = new Date(T0);
  store.bannerUrl = null;
  store.sizzlePosterUrl = null;
  store.config = {
    id: 'cfg-1',
    updatedAt: new Date(T0),
    heroImageUrl: null,
    heroPosterUrl: null,
    logoUrl: null,
  };
}

function uploaded(key = UT_KEY, url = UT_URL) {
  return { data: { key, url, ufsUrl: url, name: 'hero.png', size: PNG.length }, error: null };
}

function pngResponse(body: BodyInit = PNG, headers?: Record<string, string>): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'image/png', ...headers },
  });
}

function streamPast(total: number): {
  stream: ReadableStream<Uint8Array>;
  cancelled: () => boolean;
  sent: () => number;
} {
  let cancelled = false;
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= total) {
        controller.close();
        return;
      }
      const n = Math.min(256 * 1024, total - sent);
      const chunk = new Uint8Array(n);
      if (sent === 0) chunk.set(PNG.subarray(0, Math.min(PNG.length, n)));
      controller.enqueue(chunk);
      sent += n;
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, cancelled: () => cancelled, sent: () => sent };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetStore();
  process.env.UPLOADTHING_TOKEN = 'ut_test_token';
  dnsLookup.mockImplementation(async () => [{ address: PUBLIC_IP, family: 4 }]);
  fetchMock.mockImplementation(async () => pngResponse());
  utMocks.uploadFiles.mockResolvedValue(uploaded());
  utMocks.deleteFiles.mockResolvedValue({ success: true, deletedCount: 1 });
  txState.depth = 0;
  txState.auditCreates = 0;
  mocks.auditLogCreate.mockResolvedValue({ id: 'audit-1' });
  mocks.revalidatePath.mockReturnValue(undefined);
  vi.stubGlobal('fetch', fetchMock);
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  errorSpy?.mockRestore();
  vi.unstubAllGlobals();
  delete process.env.UPLOADTHING_TOKEN;
});

function inline(bytes: Buffer, extra: Record<string, unknown> = {}) {
  return uploadEventImageTool(
    {
      kind: 'hero',
      dataBase64: bytes.toString('base64'),
      contentType: 'image/png',
      filename: 'hero.png',
      ...extra,
    },
    ctx,
    EVENT_ID
  );
}

describe('upload_event_image registry (#2278)', () => {
  it('documents the 3MB inline cap, per-kind caps, and which updatedAt is pinned', () => {
    const tool = MCP_TOOLS.find((entry) => entry.name === 'upload_event_image');
    expect(tool).toBeDefined();
    expect(tool!.acl.minRole).toBe('event_admin');
    expect(tool!.acl.access).toBe('write');
    const text = `${tool!.description} ${tool!.behaviorSummary}`;
    expect(text).toMatch(/3MB/);
    expect(text).toMatch(/3145728/);
    expect(text).toMatch(/sourceUrl/);
    expect(text).toMatch(/EventPageConfig\.updatedAt/);
    expect(text).toMatch(/Event\.updatedAt/);
    expect(text).toMatch(/Organization homepage images are not accepted/);
    expect(text).toMatch(/SVG/);
    expect(tool!.inputSchema.properties.expectedUpdatedAt?.type).toEqual(['string', 'null']);
    expect(tool!.inputSchema.required).toEqual(['kind']);
  });
});

describe('upload_event_image rejections happen before upload (#2278)', () => {
  it('rejects a speaker_admin key and a role-less key before fetch, DNS, or upload', async () => {
    for (const role of ['speaker_admin', null] as const) {
      dnsLookup.mockClear();
      fetchMock.mockClear();
      utMocks.uploadFiles.mockClear();
      const response = await handleMcpRequest(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'upload_event_image',
            arguments: {
              kind: 'hero',
              sourceUrl: 'https://cdn.example.org/hero.png',
            },
          },
        },
        { ...ctx, role }
      );
      expect(response.error?.code).toBe(-32003);
      expect(dnsLookup).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(utMocks.uploadFiles).not.toHaveBeenCalled();
    }
  });

  it('rejects http, IP literals, and credential URLs before DNS, fetch, and upload', async () => {
    for (const sourceUrl of [
      'http://cdn.example.org/hero.png',
      'https://127.0.0.1/hero.png',
      'https://user:pass@cdn.example.org/hero.png',
    ]) {
      dnsLookup.mockClear();
      fetchMock.mockClear();
      utMocks.uploadFiles.mockClear();
      await expect(
        uploadEventImageTool({ kind: 'hero', sourceUrl }, ctx, EVENT_ID)
      ).rejects.toThrow();
      expect(dnsLookup, sourceUrl).not.toHaveBeenCalled();
      expect(fetchMock, sourceUrl).not.toHaveBeenCalled();
      expect(utMocks.uploadFiles, sourceUrl).not.toHaveBeenCalled();
    }
  });

  it('rejects a hostname that resolves to 10.x before fetch or upload', async () => {
    dnsLookup.mockImplementation(async () => [{ address: '10.1.2.3', family: 4 }]);
    await expect(
      uploadEventImageTool(
        { kind: 'hero', sourceUrl: 'https://cdn.example.org/hero.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/blocked address/);
    expect(dnsLookup).toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects a redirect onto a private address before upload', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      })
    );
    await expect(
      uploadEventImageTool(
        { kind: 'hero', sourceUrl: 'https://cdn.example.org/hero.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('rejects a redirect onto public http before a second fetch or upload', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'http://images.example.org/hero.png' },
      })
    );
    await expect(
      uploadEventImageTool(
        { kind: 'hero', sourceUrl: 'https://cdn.example.org/hero.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/not https/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(dnsLookup).toHaveBeenCalledTimes(1);
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects an organization homepage kind before fetch or upload', async () => {
    await expect(
      uploadEventImageTool(
        { kind: 'orgLogo', sourceUrl: 'https://cdn.example.org/logo.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/Organization homepage images are not accepted/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dnsLookup).not.toHaveBeenCalled();
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects a sourceUrl Content-Type of application/octet-stream even when the bytes are a PNG', async () => {
    fetchMock.mockResolvedValue(
      pngResponse(PNG, { 'content-type': 'application/octet-stream' })
    );
    await expect(
      uploadEventImageTool(
        { kind: 'hero', sourceUrl: 'https://cdn.example.org/hero.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/does not match/);
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects SVG, a jpeg declaration over PNG bytes, and garbage magic', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await expect(
      uploadEventImageTool(
        {
          kind: 'hero',
          dataBase64: svg.toString('base64'),
          contentType: 'image/svg+xml',
          filename: 'hero.svg',
        },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/SVG/);

    await expect(
      uploadEventImageTool(
        {
          kind: 'hero',
          dataBase64: PNG.toString('base64'),
          contentType: 'image/jpeg',
          filename: 'hero.jpg',
        },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/does not match/);

    await expect(
      uploadEventImageTool(
        {
          kind: 'logo',
          dataBase64: Buffer.from('this is not an image').toString('base64'),
          contentType: 'image/jpeg',
          filename: 'logo.jpg',
        },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/PNG, JPEG, or WebP/);

    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a sourceUrl whose Content-Type disagrees with the sniffed bytes', async () => {
    fetchMock.mockResolvedValue(
      pngResponse(PNG, { 'content-type': 'image/jpeg' })
    );
    await expect(
      uploadEventImageTool(
        { kind: 'hero', sourceUrl: 'https://cdn.example.org/hero.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/does not match/);
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects dataBase64 above the 3MB decoded cap before upload', async () => {
    const over = Buffer.alloc(EVENT_IMAGE_INLINE_BASE64_MAX_BYTES + 1);
    PNG.copy(over);
    await expect(inline(over, { kind: 'hero' })).rejects.toThrow(/3MB|3145728/);
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects a logo sourceUrl over 4MB by cancelling the stream before upload', async () => {
    const total = EVENT_IMAGE_LOGO_MAX_BYTES + 1024 * 1024;
    const body = streamPast(total);
    fetchMock.mockResolvedValue(
      new Response(body.stream, { status: 200, headers: { 'content-type': 'image/png' } })
    );
    await expect(
      uploadEventImageTool(
        { kind: 'logo', sourceUrl: 'https://cdn.example.org/logo.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(new RegExp(`${EVENT_IMAGE_LOGO_MAX_BYTES} byte cap`));
    expect(body.cancelled()).toBe(true);
    expect(body.sent()).toBeGreaterThan(EVENT_IMAGE_LOGO_MAX_BYTES);
    expect(body.sent()).toBeLessThan(total);
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('rejects a hero sourceUrl over 8MB by cancelling the stream before upload', async () => {
    const total = EVENT_IMAGE_BANNER_HERO_MAX_BYTES + 1024 * 1024;
    const body = streamPast(total);
    fetchMock.mockResolvedValue(
      new Response(body.stream, { status: 200, headers: { 'content-type': 'image/png' } })
    );
    await expect(
      uploadEventImageTool(
        { kind: 'hero', sourceUrl: 'https://cdn.example.org/hero.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(new RegExp(`${EVENT_IMAGE_BANNER_HERO_MAX_BYTES} byte cap`));
    expect(body.cancelled()).toBe(true);
    expect(body.sent()).toBeGreaterThan(EVENT_IMAGE_BANNER_HERO_MAX_BYTES);
    expect(body.sent()).toBeLessThan(total);
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });

  it('does not fetch when the event is missing or expectedUpdatedAt is not a timestamp', async () => {
    store.eventExists = false;
    await expect(
      uploadEventImageTool(
        { kind: 'hero', sourceUrl: 'https://cdn.example.org/hero.png' },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/Event not found/);
    expect(fetchMock).not.toHaveBeenCalled();

    store.eventExists = true;
    await expect(
      uploadEventImageTool(
        {
          kind: 'hero',
          sourceUrl: 'https://cdn.example.org/hero.png',
          expectedUpdatedAt: 'not-a-date',
        },
        ctx,
        EVENT_ID
      )
    ).rejects.toThrow(/expectedUpdatedAt/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
  });
});

describe('upload_event_image apply (#2278)', () => {
  it('dryRun fetches and checks but does not upload or write', async () => {
    const result = await uploadEventImageTool(
      { kind: 'hero', sourceUrl: 'https://cdn.example.org/hero.png', dryRun: true, apply: true },
      ctx,
      EVENT_ID
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(utMocks.uploadFiles).not.toHaveBeenCalled();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      url: null,
      key: null,
      bytes: PNG.length,
      contentType: 'image/png',
      kind: 'hero',
      appliedField: null,
      updatedAt: null,
      dryRun: true,
    });
    expect(store.config?.heroImageUrl).toBeNull();
  });

  it.each([
    ['hero', 'heroImageUrl'],
    ['heroPoster', 'heroPosterUrl'],
    ['logo', 'logoUrl'],
  ] as const)('apply writes only EventPageConfig.%s', async (kind, field) => {
    const result = await inline(PNG, { kind });
    expect(result).toMatchObject({
      url: UT_URL,
      key: UT_KEY,
      bytes: PNG.length,
      contentType: 'image/png',
      kind,
      appliedField: field,
      updatedAt: T1.toISOString(),
      dryRun: false,
    });
    expect(store.config?.[field]).toBe(UT_URL);
    const writtenKeys = Object.entries(store.config ?? {}).filter(
      ([key, value]) => key.endsWith('Url') && value !== null
    );
    expect(writtenKeys).toEqual([[field, UT_URL]]);
    expect(store.bannerUrl).toBeNull();
    expect(store.sizzlePosterUrl).toBeNull();
  });

  it.each([
    ['banner', 'bannerUrl'],
    ['sizzlePoster', 'sizzlePosterUrl'],
  ] as const)('apply writes only Event.%s', async (kind, field) => {
    const result = await inline(PNG, { kind });
    expect(result.appliedField).toBe(field);
    expect(result.updatedAt).toBe(T1.toISOString());
    expect(store[field]).toBe(UT_URL);
    expect(store[field === 'bannerUrl' ? 'sizzlePosterUrl' : 'bannerUrl']).toBeNull();
    expect(store.config?.heroImageUrl).toBeNull();
    expect(store.config?.heroPosterUrl).toBeNull();
    expect(store.config?.logoUrl).toBeNull();
  });

  it('pins an omitted expectedUpdatedAt to the row read at the start', async () => {
    await inline(PNG, { kind: 'hero' });
    const { prisma } = await import('@/lib/db');
    const updateMany = prisma.eventPageConfig.updateMany as unknown as ReturnType<typeof vi.fn>;
    expect(updateMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, updatedAt: T0 },
      data: { heroImageUrl: UT_URL },
    });
  });

  it('writes an audit row with actor, event, kind, url, and bytes inside the field transaction', async () => {
    await inline(PNG, { kind: 'hero' });
    expect(txState.auditCreates).toBe(1);
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorType: 'API_KEY',
        actorId: ctx.keyId,
        action: 'MCP_UPLOAD_EVENT_IMAGE',
        entityType: 'event_page_config',
        entityId: 'cfg-1',
        diff: expect.objectContaining({
          eventId: EVENT_ID,
          kind: 'hero',
          url: UT_URL,
          key: UT_KEY,
          bytes: PNG.length,
          contentType: 'image/png',
          appliedField: 'heroImageUrl',
          principalType: 'API_KEY',
        }),
      }),
    });
    const { prisma } = await import('@/lib/db');
    const transaction = prisma.$transaction as unknown as ReturnType<typeof vi.fn>;
    await expect(transaction.mock.results[0]?.value).resolves.toMatchObject({
      appliedField: 'heroImageUrl',
      entityId: 'cfg-1',
    });
  });

  it('apply false uploads and audits but does not write a field', async () => {
    const result = await inline(PNG, { kind: 'banner', apply: false });
    expect(result).toMatchObject({
      url: UT_URL,
      key: UT_KEY,
      appliedField: null,
      updatedAt: null,
      dryRun: false,
    });
    expect(store.bannerUrl).toBeNull();
    expect(txState.auditCreates).toBe(0);
    expect(mocks.auditLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'MCP_UPLOAD_EVENT_IMAGE',
        diff: expect.objectContaining({ appliedField: null, url: UT_URL, key: UT_KEY }),
      }),
    });
  });

  it('rolls the field write back and deletes the upload when the in-transaction audit rejects', async () => {
    mocks.auditLogCreate.mockRejectedValueOnce(new Error('transient audit outage'));
    const { prisma } = await import('@/lib/db');
    const transaction = prisma.$transaction as unknown as ReturnType<typeof vi.fn>;
    const updateMany = prisma.eventPageConfig.updateMany as unknown as ReturnType<typeof vi.fn>;
    await expect(inline(PNG, { kind: 'hero' })).rejects.toThrow(/transient audit outage/);
    expect(transaction).toHaveBeenCalledTimes(1);
    await expect(transaction.mock.results[0]?.value).rejects.toThrow(/transient audit outage/);
    expect(txState.auditCreates).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { eventId: EVENT_ID, updatedAt: T0 },
      data: { heroImageUrl: UT_URL },
    });
    expect(store.config?.heroImageUrl).toBeNull();
    expect(utMocks.deleteFiles).toHaveBeenCalledWith([UT_KEY]);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('deletes the upload when the apply:false audit rejects', async () => {
    mocks.auditLogCreate.mockRejectedValueOnce(new Error('transient audit outage'));
    const { prisma } = await import('@/lib/db');
    const transaction = prisma.$transaction as unknown as ReturnType<typeof vi.fn>;
    await expect(inline(PNG, { kind: 'banner', apply: false })).rejects.toThrow(
      /transient audit outage/
    );
    expect(transaction).not.toHaveBeenCalled();
    expect(txState.auditCreates).toBe(0);
    expect(store.bannerUrl).toBeNull();
    expect(utMocks.deleteFiles).toHaveBeenCalledWith([UT_KEY]);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('cleans up the uploaded key when updatedAt conflicts', async () => {
    const before = store.config?.heroImageUrl;
    await expect(
      inline(PNG, { kind: 'hero', expectedUpdatedAt: STALE.toISOString() })
    ).rejects.toThrow(EVENT_IMAGE_FIELD_CONFLICT_MESSAGE);
    expect(utMocks.deleteFiles).toHaveBeenCalledWith([UT_KEY]);
    expect(store.config?.heroImageUrl).toBe(before);
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('reports the orphaned key when conflict cleanup itself fails', async () => {
    utMocks.deleteFiles.mockResolvedValue({ success: false, deletedCount: 0 });
    await expect(
      inline(PNG, { kind: 'hero', expectedUpdatedAt: STALE.toISOString() })
    ).rejects.toThrow(new RegExp(`orphaned key: ${UT_KEY}`));
    expect(utMocks.deleteFiles).toHaveBeenCalledWith([UT_KEY]);
  });

  it('cleans up when compare-and-swap updates zero rows', async () => {
    const { prisma } = await import('@/lib/db');
    const updateMany = prisma.eventPageConfig.updateMany as unknown as ReturnType<typeof vi.fn>;
    updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(inline(PNG, { kind: 'hero' })).rejects.toThrow(
      EVENT_IMAGE_FIELD_CONFLICT_MESSAGE
    );
    expect(utMocks.deleteFiles).toHaveBeenCalledWith([UT_KEY]);
  });

  it('cleans up when the UploadThing URL is not an allowed host', async () => {
    utMocks.uploadFiles.mockResolvedValue(
      uploaded('ut-key-bad', 'https://evil.example/not-ut.png')
    );
    await expect(inline(PNG, { kind: 'hero' })).rejects.toThrow(/allowed UploadThing host/);
    expect(utMocks.deleteFiles).toHaveBeenCalledWith(['ut-key-bad']);
    expect(store.config?.heroImageUrl).toBeNull();
    expect(mocks.auditLogCreate).not.toHaveBeenCalled();
  });

  it('resolves an empty eventId to the key scope through the MCP router', async () => {
    const response = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: {
          name: 'upload_event_image',
          arguments: {
            eventId: '',
            kind: 'banner',
            dataBase64: PNG.toString('base64'),
            contentType: 'image/png',
            filename: 'banner.png',
          },
        },
      },
      ctx
    );
    expect(response.error).toBeUndefined();
    const text = (response.result as { content: { text: string }[] }).content[0]?.text ?? '';
    const body = JSON.parse(text) as { appliedField: string; url: string; key: string };
    expect(body.appliedField).toBe('bannerUrl');
    expect(body.url).toBe(UT_URL);
    expect(body.key).toBe(UT_KEY);
    expect(store.bannerUrl).toBe(UT_URL);
  });
});
