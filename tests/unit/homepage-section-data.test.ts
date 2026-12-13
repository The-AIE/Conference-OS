/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { prisma } from '@/lib/db';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadHomepageSectionData,
  SECTION_DATA_LOADERS,
  type SectionDataLoader,
  type SectionDataLoaderArgs,
  type SectionDataLoaders,
} from '@/lib/homepage-section-data';
import { DEFAULT_SECTION_ORDER, type HomepageSectionType } from '@/lib/homepage-sections';

const ARGS: SectionDataLoaderArgs = {
  orgId: 'org-1',
  featuredEventId: 'event-1',
};

function plan(...types: HomepageSectionType[]) {
  return types.map((type) => ({ type }));
}

function loaderReturning(value: unknown): SectionDataLoader {
  return vi.fn(async () => value) as unknown as SectionDataLoader;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe('loadHomepageSectionData', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('starts with the TRACKS registration and returns a frozen null-prototype aggregate', async () => {
    expect(Object.keys(SECTION_DATA_LOADERS)).toEqual([
      'TRACKS',
      'PROGRAM_DAYS',
      'SESSION_LIBRARY',
      'AUDIENCE_BAND',
      'TESTIMONIALS',
      'TICKETS',
      'TRACK_RECORD',
      'SPEAKERS',
      'NEXT_UP',
    ]);

    const result = await loadHomepageSectionData(plan('HERO'), ARGS);

    expect(Object.getPrototypeOf(result)).toBeNull();
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.keys(result)).toEqual([]);
  });

  it('registers PROGRAM_DAYS in the production loader registry', () => {
    expect(SECTION_DATA_LOADERS.PROGRAM_DAYS).toBeTypeOf('function');
  });

  it('invokes only own registered renderable plan types, once and in first-appearance order', async () => {
    const invocationOrder: string[] = [];
    const news = vi.fn(async (args: SectionDataLoaderArgs) => {
      invocationOrder.push('NEWS');
      expect(args).toBe(ARGS);
      return { news: 'ready' };
    });
    const hero = vi.fn(async (args: SectionDataLoaderArgs) => {
      invocationOrder.push('HERO');
      expect(args).toBe(ARGS);
      return { hero: 'ready' };
    });
    const unsupported = vi.fn(async () => ({ unsupported: true }));
    const inherited = vi.fn(async () => ({ inherited: true }));
    const unplanned = vi.fn(async () => ({ unplanned: true }));
    const loaders = Object.assign(Object.create({ CONTACT: inherited }), {
      NEWS: news,
      HERO: hero,
      PHOTO_COLLAGE: unsupported,
      SITE_DIRECTORY: unplanned,
    }) as SectionDataLoaders;

    const result = await loadHomepageSectionData(
      plan('NEWS', 'PHOTO_COLLAGE', 'HERO', 'NEWS', 'CONTACT'),
      ARGS,
      loaders,
    );

    expect(invocationOrder).toEqual(['NEWS', 'HERO']);
    expect(news).toHaveBeenCalledTimes(1);
    expect(hero).toHaveBeenCalledTimes(1);
    expect(unsupported).not.toHaveBeenCalled();
    expect(inherited).not.toHaveBeenCalled();
    expect(unplanned).not.toHaveBeenCalled();
    expect(Object.keys(result)).toEqual(['news', 'hero']);
  });

  it('invokes AUDIENCE_BAND as a renderable plan type once', async () => {
    const audienceBand = vi.fn(async (args: SectionDataLoaderArgs) => {
      expect(args).toBe(ARGS);
      return { audienceBand: 'ready' };
    });

    const result = await loadHomepageSectionData(
      plan('AUDIENCE_BAND', 'AUDIENCE_BAND'),
      ARGS,
      { AUDIENCE_BAND: audienceBand },
    );

    expect(audienceBand).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ audienceBand: 'ready' });
  });

  it('invokes TESTIMONIALS as a renderable plan type once', async () => {
    const testimonials = vi.fn(async (args: SectionDataLoaderArgs) => {
      expect(args).toBe(ARGS);
      return { testimonials: [] };
    });

    const result = await loadHomepageSectionData(
      plan('TESTIMONIALS', 'TESTIMONIALS'),
      ARGS,
      { TESTIMONIALS: testimonials },
    );

    expect(testimonials).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ testimonials: [] });
  });

  it('isolates synchronous throws and rejected promises without logging their contents', async () => {
    const syncFailure = vi.fn(() => {
      throw new Error('private synchronous detail');
    }) as unknown as SectionDataLoader;
    const asyncFailure = vi.fn(async () => {
      throw new Error('private rejection detail');
    });
    const healthy = loaderReturning({ healthy: true });

    const result = await loadHomepageSectionData(
      plan('HERO', 'NEWS', 'CONTACT'),
      ARGS,
      { HERO: syncFailure, NEWS: asyncFailure, CONTACT: healthy },
    );

    expect(result).toEqual({ healthy: true });
    const lines = vi.mocked(console.warn).mock.calls.map(([line]) => String(line));
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).not.toContain('private synchronous detail');
    expect(lines.join('\n')).not.toContain('private rejection detail');
    expect(lines[0]).toContain('HERO');
    expect(lines[1]).toContain('NEWS');
  });

  it.each([
    ['null', null],
    ['array', []],
    ['primitive', 42],
    ['class instance', new (class Packet {})()],
  ])('rejects a malformed %s result as an empty packet', async (_name, value) => {
    const result = await loadHomepageSectionData(plan('HERO'), ARGS, {
      HERO: loaderReturning(value),
    });

    expect(Object.keys(result)).toEqual([]);
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);
    expect(String(vi.mocked(console.warn).mock.calls[0][0])).toContain('HERO');
  });

  it('accepts a null-prototype loader result', async () => {
    const packet = Object.assign(Object.create(null) as Record<string, unknown>, {
      accepted: true,
    });

    const result = await loadHomepageSectionData(plan('HERO'), ARGS, {
      HERO: loaderReturning(packet),
    });

    expect(result).toEqual({ accepted: true });
    expect(vi.mocked(console.warn)).not.toHaveBeenCalled();
  });

  it.each(['__proto__', 'prototype', 'constructor'])(
    'rejects an own enumerable dangerous key %s',
    async (dangerousKey) => {
      const packet = { safe: 'must-not-merge' };
      Object.defineProperty(packet, dangerousKey, {
        enumerable: true,
        value: 'blocked',
      });

      const result = await loadHomepageSectionData(plan('HERO'), ARGS, {
        HERO: loaderReturning(packet),
      });

      expect(Object.keys(result)).toEqual([]);
      expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);
    },
  );

  it('stages the full result so hostile getters and proxy traps cannot partially merge or escape', async () => {
    const getterPacket = {
      safeBeforeGetter: 'must-not-merge',
      get hostile() {
        throw new Error('private getter detail');
      },
    };
    const proxyPacket = new Proxy(
      { safeBeforeTrap: 'must-not-merge' },
      {
        ownKeys() {
          throw new Error('private proxy detail');
        },
      },
    );

    const result = await loadHomepageSectionData(
      plan('HERO', 'NEWS', 'CONTACT'),
      ARGS,
      {
        HERO: loaderReturning(getterPacket),
        NEWS: loaderReturning(proxyPacket),
        CONTACT: loaderReturning({ healthy: true }),
      },
    );

    expect(result).toEqual({ healthy: true });
    expect(result).not.toHaveProperty('safeBeforeGetter');
    expect(result).not.toHaveProperty('safeBeforeTrap');
    const lines = vi.mocked(console.warn).mock.calls.map(([line]) => String(line));
    expect(lines).toHaveLength(2);
    expect(lines.join('\n')).not.toContain('private getter detail');
    expect(lines.join('\n')).not.toContain('private proxy detail');
  });

  it('rejects a colliding later packet whole and logs sorted conflicting keys', async () => {
    const result = await loadHomepageSectionData(plan('HERO', 'NEWS'), ARGS, {
      HERO: loaderReturning({ zeta: 'first-z', alpha: 'first-a' }),
      NEWS: loaderReturning({ zeta: 'later-z', uniqueLater: 'must-not-merge', alpha: 'later-a' }),
    });

    expect(result).toEqual({ zeta: 'first-z', alpha: 'first-a' });
    expect(result).not.toHaveProperty('uniqueLater');
    const line = String(vi.mocked(console.warn).mock.calls[0][0]);
    const parsed = JSON.parse(line) as {
      context?: { sectionType?: string; conflictingKeys?: string[] };
    };
    expect(parsed.context).toEqual({
      sectionType: 'NEWS',
      conflictingKeys: ['alpha', 'zeta'],
    });
  });

  it('merges strictly in plan order when promises complete in reverse order', async () => {
    const first = deferred<Partial<Record<string, unknown>>>();
    const second = deferred<Partial<Record<string, unknown>>>();
    const calls: string[] = [];
    const loading = loadHomepageSectionData(plan('HERO', 'NEWS'), ARGS, {
      HERO: vi.fn(() => {
        calls.push('HERO');
        return first.promise;
      }),
      NEWS: vi.fn(() => {
        calls.push('NEWS');
        return second.promise;
      }),
    });

    expect(calls).toEqual(['HERO', 'NEWS']);
    second.resolve({ winner: 'completion-order', laterOnly: 'must-not-merge' });
    first.resolve({ winner: 'plan-order' });
    const result = await loading;

    expect(result).toEqual({ winner: 'plan-order' });
    expect(result).not.toHaveProperty('laterOnly');
  });

  it('is shallow-frozen without recursively freezing loader-owned values', async () => {
    const nested = { mutableByOwner: true };
    const result = await loadHomepageSectionData(plan('HERO'), ARGS, {
      HERO: loaderReturning({ nested }),
    });

    expect(Object.getPrototypeOf(result)).toBeNull();
    expect(Object.isFrozen(result)).toBe(true);
    expect(result.nested).toBe(nested);
    expect(Object.isFrozen(nested)).toBe(false);
  });

  it('isolates a hostile loader-map own-property lookup', async () => {
    const loaders = new Proxy(Object.create(null) as SectionDataLoaders, {
      getOwnPropertyDescriptor() {
        throw new Error('private loader-map detail');
      },
    });

    const result = await loadHomepageSectionData(plan('HERO'), ARGS, loaders);

    expect(Object.keys(result)).toEqual([]);
    const line = String(vi.mocked(console.warn).mock.calls[0][0]);
    expect(line).toContain('HERO');
    expect(line).not.toContain('private loader-map detail');
  });
});

describe('homepage section-data module boundary', () => {
  it('keeps the aggregator server-only and the renderer free of data-source imports', () => {
    const loaderSource = readFileSync(
      join(process.cwd(), 'src/lib/homepage-section-data.ts'),
      'utf8',
    );
    const rendererSource = readFileSync(
      join(process.cwd(), 'src/components/homepage-renderers.tsx'),
      'utf8',
    );

    expect(loaderSource).toMatch(/import ['"]server-only['"];?/);
    expect(rendererSource).not.toMatch(/import ['"]server-only['"];?/);
    expect(rendererSource).not.toMatch(/from ['"]@prisma\//);
    expect(rendererSource).not.toMatch(/from ['"]@clerk\//);
    expect(rendererSource).not.toMatch(/from ['"]@\/lib\/db['"]/);
  });
});
describe('unadopted homepage load plan (#726)', () => {
  it('runs exactly the speakers, tracks, program days and testimonials registered loaders', async () => {
    const calls: string[] = [];
    const loaders = Object.fromEntries(Object.keys(SECTION_DATA_LOADERS).map((type) => [type, async () => {
      calls.push(type); return { [type]: 'loaded' };
    }])) as SectionDataLoaders;
    const data = await loadHomepageSectionData(plan(...DEFAULT_SECTION_ORDER), ARGS, loaders);
    expect(calls).toEqual(['SPEAKERS', 'TRACKS', 'PROGRAM_DAYS', 'TESTIMONIALS']);
    expect(data).toEqual({ SPEAKERS: 'loaded', TRACKS: 'loaded', PROGRAM_DAYS: 'loaded', TESTIMONIALS: 'loaded' });
  });
  it('keeps paired source comments and the organizer guide truthful about defaults', () => {
    expect(readFileSync('docs/user/event-setup-how-to.md', 'utf8')).not.toContain('single availability probe');
    const page = readFileSync(join(process.cwd(), 'src/app/(public)/page.tsx'), 'utf8');
    const model = readFileSync(join(process.cwd(), 'src/lib/homepage-sections.ts'), 'utf8');
    const guide = readFileSync(join(process.cwd(), 'docs/user/event-setup-how-to.md'), 'utf8');
    for (const source of [page, model]) {
      expect(source).toContain('marketing-first'); expect(source).toContain('TRACKS, PROGRAM_DAYS and TESTIMONIALS');
      expect(source).not.toContain('directory-first');
    }
    expect(guide).toContain('Explore is hidden until you explicitly enable it');
    expect(guide).toContain('Hiding a source section does not hide its Explore link');
    expect(guide).toContain('hero → sponsor marquee → sizzle reel → speakers → tracks → program days → testimonials → events directory → news → newsletter → contact → site directory');
  });
});
it('starts every default loader without a probe and keeps data when raw probing is unavailable', async () => {
  const raw = vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('probe unavailable'));
  const gate = deferred<Partial<Record<string, unknown>>>(), calls: string[] = [];
  const types = ['TRACKS', 'PROGRAM_DAYS', 'TESTIMONIALS', 'SPEAKERS'] as const;
  const loading = loadHomepageSectionData(types.map(type => ({ type, isDefault: true })), ARGS,
    Object.fromEntries(types.map(type => [type, () => { calls.push(type); return gate.promise.then(() => ({ [type]: ['present'] })); }])));
  expect(calls).toEqual(types); gate.resolve({}); expect(await loading).toEqual(Object.fromEntries(types.map(type => [type, ['present']])));
  expect(raw).not.toHaveBeenCalled(); raw.mockRestore();
});
