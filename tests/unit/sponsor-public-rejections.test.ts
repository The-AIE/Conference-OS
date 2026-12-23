/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { appError, AppError } from '@/lib/errors';
import type * as LoggerModule from '@/lib/logger';
import { BoothRetiredError } from '@/lib/services/sponsorship';

const m = vi.hoisted(() => ({
  transaction: vi.fn(), sponsor: vi.fn(), booth: vi.fn(), addOn: vi.fn(), count: vi.fn(),
  publicError: vi.fn(), write: vi.fn(), refresh: vi.fn(), log: vi.fn(), authorize: vi.fn(),
}));
vi.mock('@/lib/errors', async original => { const actual = await original<typeof import('@/lib/errors')>(); return { ...actual, appError: (...args: Parameters<typeof actual.appError>) => { m.publicError(); return actual.appError(...args); } }; });
vi.mock('@/lib/auth', () => ({ requireAuthOrDemoEventSponsor: async () => ({ readOnly: false }) }));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: async () => ({ id: 'actor', role: 'admin' }) }));
vi.mock('@/lib/db', () => ({ prisma: {
  $transaction: m.transaction,
  eventSponsor: { findUnique: m.authorize, findFirst: m.refresh },
} }));
vi.mock('next/cache', () => ({ revalidatePath: m.refresh }));
vi.mock('@/lib/logger', async original => ({
  ...await original<typeof LoggerModule>(), createLogger: () => ({ error: m.log, warn: m.log }),
}));
import { claimAddOnAction, holdBoothAction } from '@/app/(public)/sponsor/[eventSponsorId]/actions';

beforeEach(() => {
  vi.resetAllMocks();
  m.authorize.mockResolvedValue({ event: { id: 'event', slug: 'summit' } });
  m.sponsor.mockResolvedValue({ id: 'sponsor', eventId: 'event' });
  m.booth.mockResolvedValueOnce(null).mockResolvedValue({ id: 'booth', status: 'RETIRED' });
  m.addOn.mockResolvedValue({ id: 'addon', name: 'private catalog sentinel', isActive: true, inventory: 1 });
  m.count.mockResolvedValue(1);
  m.transaction.mockImplementation(async run => run({
    eventSponsor: { findFirst: m.sponsor, updateMany: m.write },
    boothSpace: { findFirst: m.booth, updateMany: m.write, findFirstOrThrow: m.refresh },
    sponsorAddOn: { findFirst: m.addOn },
    eventSponsorAddOn: { count: m.count, create: m.write },
  }));
});

const paths = [
  { name: 'retired booth', call: () => holdBoothAction('sponsor', 'booth'), read: m.booth,
    message: 'Booth is retired and read-only', reads: 2, authorizations: 2 },
  { name: 'sold-out add-on', call: () => claimAddOnAction('sponsor', 'addon'), read: m.count,
    message: 'This add-on is sold out.', reads: 1, authorizations: 1 },
];
function assertNoEffects(code?: string, name = code ? 'AppError' : 'Error') {
  expect(m.write).not.toHaveBeenCalled();
  expect(m.refresh).not.toHaveBeenCalled();
  expect(m.log.mock.calls).toEqual([['Sponsor portal action failed:', undefined, { name, code: code ?? 'UNKNOWN' }]]);
}

it.each(paths)('$name preserves its fixed public rejection through the production action and service', async ({ call, read, message, reads, authorizations }) => {
  expect(await call()).toEqual({ success: false, error: message });
  expect(m.authorize).toHaveBeenCalledTimes(authorizations);
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(m.sponsor).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'sponsor', eventId: 'event' } }));
  expect(read).toHaveBeenCalledTimes(reads);
  if (read === m.booth) {
    expect(read).toHaveBeenLastCalledWith({ where: { id: 'booth', eventId: 'event' } });
    await expect(m.transaction.mock.results[0].value).rejects.toBeInstanceOf(BoothRetiredError);
  } else {
    expect(m.addOn).toHaveBeenCalledWith({ where: { id: 'addon', eventId: 'event' } });
    expect(read).toHaveBeenCalledWith({ where: { addOnId: 'addon' } });
    await expect(m.transaction.mock.results[0].value).rejects.toMatchObject({ code: 'ERR_API_001', exposeMessage: true });
  }
  assertNoEffects(read === m.count ? 'ERR_API_001' : undefined);
});

const privateText = 'private nested diagnostic sentinel';
const controls = [
  ['plain Error', (message: string) => new Error(message)],
  ['same-name Error', (message: string) => Object.assign(new Error(message), { name: 'BoothRetiredError', code: 'BOOTH_RETIRED' })],
  ['AppError lookalike', (message: string) => ({ name: 'AppError', code: 'ERR_API_001', exposeMessage: true, message })],
  ['same-name AppError', (message: string) => Object.assign(new Error(message), { name: 'AppError', code: 'ERR_API_001', exposeMessage: true })],
  ['booth lookalike', (message: string) => ({ name: 'BoothRetiredError', code: 'BOOTH_RETIRED', message })],
  ['private AppError', (message: string) => appError('ERR_API_001', { message, exposeMessage: false })],
  ['nested public cause', (message: string) => new Error(message, { cause: appError('ERR_API_001', { message, exposeMessage: true }) })],
] as const;
it.each(paths.flatMap(path => controls.map(([control, create]) => ({ ...path, control, create }))))(
  '$name keeps $control generic at the production transaction read', async path => {
    const error = path.create(path.message);
    const failure = Object.assign(error, { stack: privateText, cause: 'cause' in error ? error.cause : { message: privateText }, payload: { nested: privateText } });
    // Reject the same read reached by the real guard, after transaction-current authorization.
    path.read.mockReset();
    if (path.read === m.booth) path.read.mockResolvedValueOnce(null);
    path.read.mockRejectedValueOnce(failure);
    const result = await path.call();
    expect(path.read).toHaveBeenCalledTimes(path.reads);
    await expect(path.read.mock.results[path.reads - 1].value).rejects.toBe(failure);
    expect(m.transaction).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ success: false, error: 'Something went wrong' });
    expect(JSON.stringify([result, m.log.mock.calls])).not.toContain(privateText);
    assertNoEffects(error instanceof AppError ? error.code : undefined, error instanceof AppError ? 'AppError' : error instanceof Error ? 'Error' : 'Unknown');
  });

it('maps a genuine retired-booth error using fixed copy without its message, cause or payload', async () => {
  const failure = Object.assign(new BoothRetiredError(), {
    message: privateText, stack: privateText, cause: new Error(privateText), payload: { nested: privateText },
  });
  m.booth.mockReset().mockResolvedValueOnce(null).mockRejectedValueOnce(failure);
  expect(await holdBoothAction('sponsor', 'booth')).toEqual({ success: false, error: 'Booth is retired and read-only' });
  expect(m.publicError).not.toHaveBeenCalled();
  await expect(m.booth.mock.results[1].value).rejects.toBe(failure);
  assertNoEffects();
});
