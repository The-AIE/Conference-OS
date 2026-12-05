/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-pathname': '/events/another-event/access' }) }));
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const WRITE_OPS = new Set([
  'create',
  'createMany',
  'update',
  'updateMany',
  'delete',
  'deleteMany',
  'upsert',
]);

const state = vi.hoisted(() => {
  const calls: { model: string; op: string; args: unknown[] }[] = [];
  const handlers: Record<string, Record<string, (...args: unknown[]) => unknown>> =
    {};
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
              return (...args: unknown[]) => {
                calls.push({ model, op, args });
                const handler = handlers[model]?.[op];
                if (!handler) {
                  throw new Error(`unexpected prisma.${model}.${op}`);
                }
                return handler(...args);
              };
            },
          }
        );
      },
    }
  );
  return {
    calls,
    handlers,
    prisma,
    verifyEventAccessPassword: vi.fn(),
    setEventAccessCookie: vi.fn(),
    clientIpForEventAccess: vi.fn(),
  };
});

vi.mock('@/lib/db', () => ({ prisma: state.prisma }));

vi.mock('@/lib/event-access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-access')>();
  return {
    ...actual,
    verifyEventAccessPassword: state.verifyEventAccessPassword,
  };
});

vi.mock('@/lib/event-access-server', () => ({
  clientIpForEventAccess: state.clientIpForEventAccess,
  setEventAccessCookie: state.setEventAccessCookie,
}));

import { _setRateLimitStoreForTests } from '@/lib/rate-limit';
import { _resetEventAccessRateLimitForTests } from '@/lib/event-access';
import { verifyEventAccessPasswordAction } from '../../src/app/(public)/events/[eventSlug]/access/actions';

const SLUG = 'locked-summit';
const HASH = 'hash-secret';
const ORGANIZER = 'org@example.com';

function writes() {
  return state.calls.filter((call) => WRITE_OPS.has(call.op));
}

async function withConsole<T>(run: () => Promise<T>): Promise<{ result: T; logged: string }> {
  const chunks: string[] = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const spies = methods.map((method) =>
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      try {
        chunks.push(JSON.stringify(args));
      } catch {
        chunks.push(args.map((arg) => String(arg)).join(' '));
      }
    })
  );
  try {
    return { result: await run(), logged: chunks.join('\n') };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

function assertNoSecrets(payload: string) {
  expect(payload).not.toContain(HASH);
  expect(payload).not.toContain(ORGANIZER);
}

beforeEach(() => {
  state.calls.length = 0;
  for (const key of Object.keys(state.handlers)) delete state.handlers[key];
  vi.clearAllMocks();
  _resetEventAccessRateLimitForTests();
  state.clientIpForEventAccess.mockResolvedValue('198.51.100.10');
  state.setEventAccessCookie.mockResolvedValue(undefined);
  state.verifyEventAccessPassword.mockImplementation(
    async (password: string) => password === 'correct-horse'
  );
  state.handlers.event = {
    findUnique: () => ({
      status: 'PUBLISHED', visibility: 'PRIVATE',
      accessPasswordHash: HASH,
      organizerEmail: ORGANIZER,
    }),
  };
});

describe('verifyEventAccessPasswordAction public allowlist', () => {
  it('rejects an oversized event slug before looking up data or allocating a bucket (#528)', async () => {
    expect(await verifyEventAccessPasswordAction({ eventSlug: 'x'.repeat(201), password: 'wrong' })).toEqual({ ok: false, error: 'Invalid event.' }); expect(state.calls).toEqual([]); expect(state.clientIpForEventAccess).not.toHaveBeenCalled();
  });
  it.each([null, 'DRAFT', ...['PUBLISHED', 'COMPLETED'].flatMap(status => [null, ''].map(accessPasswordHash => ({ status, accessPasswordHash })))])('does not allocate durable attempt buckets for missing or unpublished events: %s (#528)', async (status) => {
    const hit = vi.fn(async () => ({ count: 1, resetAt: Date.now() + 60_000 })); _setRateLimitStoreForTests({ hit }); vi.stubEnv('RATE_LIMIT_DISABLED', 'false');
    state.handlers.event.findUnique = () => status ? { status, visibility: 'PRIVATE', accessPasswordHash: HASH, ...(typeof status === 'object' ? status : {}) } : null;
    try { expect(await verifyEventAccessPasswordAction({ eventSlug: 'nonexistent', password: 'wrong' })).toEqual({ ok: false, error: 'Event not found.' });
      expect(hit).not.toHaveBeenCalled(); expect(state.clientIpForEventAccess).not.toHaveBeenCalled(); expect(state.setEventAccessCookie).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); _resetEventAccessRateLimitForTests(); }
  });
  it('allows a published public cross-slug action without setting a cookie (#528)', async () => { state.handlers.event.findUnique = () => ({ status: 'PUBLISHED', visibility: 'PUBLIC', accessPasswordHash: null });
    expect(await verifyEventAccessPasswordAction({ eventSlug: SLUG, password: '' })).toEqual({ ok: true, redirectTo: `/events/${SLUG}` });
    expect(state.setEventAccessCookie).not.toHaveBeenCalled(); expect(state.verifyEventAccessPassword).not.toHaveBeenCalled();
  });
  it('returns only ok and error on the wrong password and does not set a cookie', async () => {
    const { result, logged } = await withConsole(() =>
      verifyEventAccessPasswordAction({
        eventSlug: SLUG,
        password: 'wrong-password',
      })
    );

    expect(result).toEqual({ ok: false, error: 'Incorrect password.' });
    expect(Object.keys(result).sort()).toEqual(['error', 'ok']);
    assertNoSecrets(JSON.stringify(result));
    assertNoSecrets(logged);
    expect(state.clientIpForEventAccess).toHaveBeenCalledTimes(1);
    expect(state.verifyEventAccessPassword).toHaveBeenCalledWith('wrong-password', HASH);
    expect(state.setEventAccessCookie).not.toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it('returns only ok and redirectTo after the correct password, then sets the cookie', async () => {
    const { result, logged } = await withConsole(() =>
      verifyEventAccessPasswordAction({
        eventSlug: SLUG,
        password: 'correct-horse',
        nextPath: `/events/${SLUG}/agenda`,
      })
    );

    expect(result).toEqual({
      ok: true,
      redirectTo: `/events/${SLUG}/agenda`,
    });
    expect(Object.keys(result).sort()).toEqual(['ok', 'redirectTo']);
    assertNoSecrets(JSON.stringify(result));
    assertNoSecrets(logged);
    expect(state.verifyEventAccessPassword).toHaveBeenCalledWith('correct-horse', HASH);
    expect(state.setEventAccessCookie).toHaveBeenCalledTimes(1);
    expect(state.setEventAccessCookie).toHaveBeenCalledWith(SLUG, HASH);
    expect(state.verifyEventAccessPassword.mock.invocationCallOrder[0]).toBeLessThan(
      state.setEventAccessCookie.mock.invocationCallOrder[0]
    );
    expect(writes()).toEqual([]);
  });

  it('returns a safe error when unlock cookie issuance is unavailable (#528)', async () => { state.setEventAccessCookie.mockRejectedValue(new Error('signing configuration unavailable'));
    const { result, logged } = await withConsole(() => verifyEventAccessPasswordAction({ eventSlug: SLUG, password: 'correct-horse' }));
    expect(result).toEqual({ ok: false, error: 'Event access is temporarily unavailable. Please try again later.' });
    expect(logged).toBe(''); expect(writes()).toEqual([]);
  });
  it('is marked public for the access page shared password and checkEventAccessRateLimit', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/app/(public)/events/[eventSlug]/access/actions.ts'),
      'utf8'
    );
    const marker = source
      .slice(0, source.indexOf('export async function verifyEventAccessPasswordAction'))
      .split('\n')
      .at(-2);
    expect(marker).toBe(
      '// server-action-guard: public — /events/[eventSlug]/access checks the shared event password after checkEventAccessRateLimit'
    );
  });
});

vi.mock('@/app/(admin)/organizer/events/[slug]/settings/actions', () => ({ updateEventVisibility: vi.fn() }));
import { getFieldHelp } from '@/lib/field-help';
import VisibilitySection, { SAVING_ACCESS_HINT } from '@/app/(admin)/organizer/events/[slug]/settings/sections/visibility';
it('describes the enforced public, private, and password access rules in full (#528)', () => {
  expect(SAVING_ACCESS_HINT).toBe('Saving will require guests to unlock event pages, downloads, APIs, and share images.');
  expect(getFieldHelp('event-settings.visibility')?.hint).toBe('Published public events are open to visitors. Private events require an unlock password or event staff access.');
  for (const hasAccessPassword of [false, true]) {
    const text = renderToStaticMarkup(createElement(VisibilitySection, { event: {
      id: 'event', slug: 'gated', visibility: 'PRIVATE', hasAccessPassword,
    } })).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Published and completed public events can be viewed without an unlock.');
    expect(text).toContain('Hidden from listings. Event staff can open it. Add a password to let guests unlock access.');
    expect(text).toContain(hasAccessPassword
      ? 'Clear access password (only event staff will retain access)'
      : 'No password: only event staff can view this private event.');
    if (hasAccessPassword) expect(text).toContain('A password is set. Guests must unlock event pages, downloads, APIs, and share images.');
  }
});
