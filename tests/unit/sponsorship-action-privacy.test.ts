/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type * as LoggerModule from '@/lib/logger';
import { appError, AppError } from '@/lib/errors';
import { DemoModeMutationError } from '@/lib/demo-mode-guard';
import { sponsorshipActionFailure } from '@/lib/services/sponsorship-action-result';
const m = vi.hoisted(() => ({ permission: vi.fn(), identity: vi.fn(), effect: vi.fn(), log: vi.fn(), read: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: vi.fn(), requireAuthOrDemoEventSponsor: async () => ({ mode: 'user', readOnly: false, userId: 'actor' }) }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: m.permission }));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: m.identity }));
vi.mock('@/lib/db', () => ({ prisma: { event: { findUnique: m.read }, eventSponsor: { findUnique: m.read } } }));
vi.mock('next/cache', () => ({ revalidatePath: m.effect }));
vi.mock('@/lib/logger', async original => ({ ...await original<typeof LoggerModule>(), createLogger: () => ({ error: m.log, warn: m.log }) }));
import * as organizer from '@/app/(admin)/organizer/events/[slug]/sponsorship/actions';
import * as portal from '@/app/(public)/sponsor/[eventSponsorId]/actions';
const canaries = ['diagnostic sentinel for privacy suppression', 'subject_private_790', 'at privateHandler (private-file.ts:42:9)'];
function diagnostic(code?: string) {
  const message = canaries.join('\n');
  const error = code ? new Prisma.PrismaClientKnownRequestError(message, { code, clientVersion: 'test' }) : new Error(message);
  return Object.assign(error, { stack: message, cause: { message }, payload: { nested: canaries }, eventId: canaries[1] });
}
const consumers = [
  ...Object.entries(organizer).map(([name, call]) => [`organizer.${name}`, call, m.permission, 'Sponsorship action failed:'] as const),
  // Consent export has its own result/catch contract, outside this shared boundary.
  ...Object.entries(portal).filter(([name]) => name !== 'discloseConsenteeAttendeesAction')
    .map(([name, call]) => [`portal.${name}`, call, m.identity, 'Sponsor portal action failed:'] as const),
];
beforeEach(() => vi.resetAllMocks());
it('inventories every shared sponsorship boundary consumer', () => {
  expect(consumers).toHaveLength(43);
  expect(Object.keys(portal)).toHaveLength(14);
});
it.each(consumers)('%s suppresses unexpected diagnostics at the shared boundary', async (_name, call, path, marker) => {
  const error = diagnostic();
  path.mockRejectedValue(error);
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const result = await (call as (...args: unknown[]) => Promise<unknown>)('event', 'event', 'subject', 'subject');
    expect(path).toHaveBeenCalledTimes(1);
    await expect(path.mock.results[0].value).rejects.toBe(error);
    expect(result).toEqual({ success: false, error: 'Something went wrong' });
    expect(m.log.mock.calls).toEqual([[marker, undefined, { name: 'Error', code: 'UNKNOWN' }]]);
    expect(consoleError).not.toHaveBeenCalled();
    for (const canary of canaries) expect(JSON.stringify([result, m.log.mock.calls, consoleError.mock.calls])).not.toContain(canary);
    expect(m.read).not.toHaveBeenCalled();
    expect(m.effect).not.toHaveBeenCalled();
  } finally { consoleError.mockRestore(); }
});
it.each(consumers)('%s reaches its rejected read after authorization before proving privacy', async (_name, call, _path, marker) => {
  m.permission.mockResolvedValue('actor');
  m.identity.mockResolvedValue({ id: 'actor', role: 'admin' });
  const failure = diagnostic();
  m.read.mockRejectedValue(failure);
  const result = await (call as (...args: unknown[]) => Promise<unknown>)('event', 'event', 'subject', 'subject');
  expect(m.read).toHaveBeenCalledTimes(1);
  await expect(m.read.mock.results[0].value).rejects.toBe(failure);
  expect(result).toEqual({ success: false, error: 'Something went wrong' });
  expect(m.log.mock.calls).toEqual([[marker, undefined, { name: 'Error', code: 'UNKNOWN' }]]);
  for (const canary of canaries) expect(JSON.stringify([result, m.log.mock.calls])).not.toContain(canary);
  expect(m.effect).not.toHaveBeenCalled();
});
it.each([
  ['P1001', 'ERR_DB_001', 'Database connection failed'],
  ['P2025', 'ERR_DB_003', 'Record not found'],
  ['P2034', 'ERR_DB_002', 'Database query failed'],
])('%s retains its database mapping without diagnostic data', (code, expectedCode, message) => {
  expect(sponsorshipActionFailure(diagnostic(code))).toEqual({ success: false, error: message, code: expectedCode });
});
it('retains the exact typed exhausted-conflict envelope', () => {
  expect(sponsorshipActionFailure(appError('ERR_API_006'))).toEqual({ success: false, error: 'Request conflicts with current resource state', code: 'ERR_API_006', status: 409 });
});
it.each(['ERR_API_001', 'ERR_AUTH_001', 'ERR_AUTH_002'] as const)('%s retains explicitly public typed validation or authorization copy', code => {
  expect(sponsorshipActionFailure(appError(code, { message: 'Intentionally public copy' }))).toEqual({ success: false, error: 'Intentionally public copy' });
});
it('exposes the invalid community-partner link reason for comp allocation', async () => {
  const { sponsorshipPublicError } = await import('@/lib/services/sponsorship-public-errors');
  expect(sponsorshipActionFailure(sponsorshipPublicError.partnerLinkInvalid())).toEqual({
    success: false,
    error: 'Community partner organization link is invalid for this event.',
  });
});
it.each([
  () => diagnostic(),
  () => Object.assign(diagnostic(), { name: 'DemoModeMutationError', demoMode: true, status: 403 }),
  () => Object.assign(diagnostic(), { name: 'AppError', code: 'ERR_AUTH_002', exposeMessage: true }),
  () => appError('ERR_API_001', { message: canaries[0], exposeMessage: false }),
  () => appError('ERR_API_004', { message: canaries[0] }),
  () => appError('ERR_API_006', { message: canaries[0], exposeMessage: false }),
  () => canaries.join('\n'),
])('does not treat unknown, lookalike, private or internal errors as client-safe', create => {
  expect(sponsorshipActionFailure(create())).toEqual({ success: false, error: 'Something went wrong' });
});

it.each([
  ['organizer', () => organizer.createTierAction('event', 'event', { name: 'Tier', price: 0 }), 'Sponsorship action failed:'],
  ['portal', () => portal.holdBoothAction('sponsor', 'booth'), 'Sponsor portal action failed:'],
] as const)('%s suppresses diagnostics after authorization reaches a rejected read', async (_name, call, marker) => {
  m.permission.mockResolvedValue('actor');
  m.identity.mockResolvedValue({ id: 'actor', role: 'admin' });
  const failure = diagnostic();
  m.read.mockRejectedValue(failure);
  expect(await call()).toEqual({ success: false, error: 'Something went wrong' });
  expect(m.read).toHaveBeenCalledTimes(1);
  await expect(m.read.mock.results[0].value).rejects.toBe(failure);
  expect(m.log.mock.calls).toEqual([[marker, undefined, { name: 'Error', code: 'UNKNOWN' }]]);
  expect(m.effect).not.toHaveBeenCalled();
});

it('preserves the existing typed Demo Mode authorization denial', () => {
  expect(sponsorshipActionFailure(new DemoModeMutationError())).toEqual({ success: false, error: 'Mutations are not permitted in Demo Mode.' });
});

it.each(consumers)('%s preserves only genuine public typed copy at the actual action boundary', async (_name, call, path, marker) => {
  const cases = [
    ...(['ERR_API_001', 'ERR_AUTH_001', 'ERR_AUTH_002'] as const).map(code => ({
      failure: appError(code, { message: 'Intentionally public copy', exposeMessage: true }),
      expected: 'Intentionally public copy',
    })),
    { failure: appError('ERR_API_001', { message: canaries[0], exposeMessage: false }), expected: 'Something went wrong' },
    { failure: appError('ERR_API_004', { message: canaries[0] }), expected: 'Something went wrong' },
    { failure: { name: 'AppError', code: 'ERR_API_001', exposeMessage: true, message: canaries[0], cause: { payload: canaries } }, expected: 'Something went wrong' },
  ];
  for (const { failure, expected } of cases) {
    vi.resetAllMocks();
    path.mockRejectedValue(failure);
    const result = await (call as (...args: unknown[]) => Promise<unknown>)('event', 'event', 'subject', 'subject');
    expect(path).toHaveBeenCalledTimes(1);
    await expect(path.mock.results[0].value).rejects.toBe(failure);
    expect(result).toEqual({ success: false, error: expected });
    expect(m.log.mock.calls).toEqual([[marker, undefined, failure instanceof AppError ? { name: 'AppError', code: failure.code } : { name: 'Unknown', code: 'UNKNOWN' }]]);
    for (const canary of canaries) expect(JSON.stringify([result, m.log.mock.calls])).not.toContain(canary);
    expect(m.read).not.toHaveBeenCalled();
    expect(m.effect).not.toHaveBeenCalled();
  }
});
