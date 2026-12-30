/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type * as EventPermission from '@/lib/event-permission';
import type * as DemoGuard from '@/lib/demo-mode-guard';
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

const m = vi.hoisted(() => ({
  transaction: vi.fn(), read: vi.fn(), effect: vi.fn(), role: vi.fn(), revoke: vi.fn(),
  actor: { id: 'actor', email: 'actor@example.com', role: 'admin' },
}));
vi.mock('@/lib/identity/clerk-invitations', () => ({ createClerkInvitations: () => ({ ensureSponsorRole: m.role, revokeInvitation: m.revoke }) }));
vi.mock('@/lib/auth', () => ({
  requireAdmin: async () => m.actor.id, getCurrentUser: async () => m.actor,
  requirePageActor: async () => m.actor,
  requireAuthOrDemoEventSponsor: async () => ({ mode: 'user', userId: m.actor.id, readOnly: false }),
}));
vi.mock('@/lib/event-permission', async (importOriginal) => ({
  ...await importOriginal<typeof EventPermission>(),
  requireEventPermission: vi.fn(), requireSiteAdmin: async () => m.actor.id,
}));
vi.mock('@/lib/crm/subject', () => ({ resolveCrmSubject: async () => ({ kind: 'SPEAKER', id: 'speaker' }) }));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: async () => m.actor }));
vi.mock('@/lib/demo-mode-guard', async (importOriginal) => ({
  ...await importOriginal<typeof DemoGuard>(),
  assertNotDemoEvent: vi.fn(),
}));
vi.mock('@/lib/session-reminders-dispatch', () => ({ cancelSessionReminder: m.effect, scheduleReminderForSignupId: m.effect }));
vi.mock('next/cache', () => ({ revalidatePath: m.effect, revalidateTag: m.effect, unstable_cache: (fn: unknown) => fn }));
vi.mock('@/lib/db', () => ({ prisma: {
  $transaction: m.transaction,
  sponsor: { findUnique: m.read }, partnerOnboardingInvite: { findUnique: m.read },
  event: { findUnique: m.read }, eventSponsor: { findFirst: m.read, findUnique: m.read, findFirstOrThrow: m.read },
  sponsorAddOn: { findFirst: m.read }, ticketType: { findFirst: m.read }, crmDeliverableTemplate: { findFirst: m.read },
} }));

import { completePartnerOnboardingRedeemAction } from '@/app/(public)/partner-onboarding/redeem/redeem-actions';
import * as nav from '@/lib/nav-items-actions';
import { commitSiteFooterReplacement } from '@/lib/site-footer-write';
import { saveSiteAnnouncement } from '@/app/(admin)/organizer/admin/announcement/actions';
import { EMPTY_SITE_ANNOUNCEMENT } from '@/lib/site-announcement';
import * as sponsorship from '@/lib/services/sponsorship';
import * as organizer from '@/app/(admin)/organizer/events/[slug]/sponsorship/actions';
import * as portal from '@/app/(public)/sponsor/[eventSponsorId]/actions';
import { cancelSessionSignupAsOrganizer, confirmSessionSignupAsOrganizer } from '@/app/(admin)/organizer/events/[slug]/schedule/signup-actions';
import { moveScheduledSession, scheduleAcceptedTalk } from '@/lib/schedule-service';
import { applyDeliverableTemplate } from '@/lib/crm/deliverables';
import { applySpeakerPackTemplateAction } from '@/app/(admin)/organizer/events/[slug]/crm/actions';
import { moveSessionOnSchedule, scheduleAcceptedTalkOnSchedule } from '@/app/(admin)/organizer/events/[slug]/schedule/actions';

const conflict = () => new Prisma.PrismaClientKnownRequestError('private database detail', { code: 'P2034', clientVersion: 'test' });
const navigationError = { ok: false, error: 'Someone else just changed this navigation — please retry.' };
const genericError = { success: false, error: 'Request conflicts with current resource state', code: 'ERR_API_006', status: 409 };
const sponsorInput = { companyName: 'Company', contactName: 'Person', contactEmail: 'person@northstar-fixture.com', tierId: 'tier' };
const compInput = { ticketTypeId: 'ticket', count: 1 };
const navInput = { scope: 'SITE' as const, placement: 'HEADER' as const, label: 'About', href: '/about', external: false, visible: true };
const navItem = { tempId: 'one', parentTempId: null, label: 'About', href: '/about', external: false, visible: true, order: 0 };

beforeEach(() => {
  vi.clearAllMocks();
  m.read.mockResolvedValue({ id: 'event', slug: 'event', eventId: 'event', tier: { ticketsIncluded: 3 }, event: { id: 'event', slug: 'event' }, itemsJson: [{ name: 'Item' }] });
  // Invoke the real callback; fail its first transaction-local query. Root preflight
  // queries use a different client and cannot stand in for a callback query.
  const query = vi.fn().mockRejectedValue(conflict());
  const tx = new Proxy({}, { get: () => new Proxy({}, { get: () => query }) });
  m.transaction.mockImplementation(async (run) => run(tx));
});

const navigation = [
  ['upsert', () => nav.upsertNavItem(navInput)],
  ['delete', () => nav.deleteNavItem('nav')],
  ['header', () => nav.materializeEventHeaderNav({ eventId: 'event', items: [navItem] })],
  ['move', () => nav.moveNavItem('nav', 'up')],
  ['reorder', () => nav.reorderNavSiblings(['nav'])],
  ['event footer', () => nav.materializeEventFooterNav({ eventId: 'event', items: [{ ...navItem }] })],
  ['site footer', () => nav.materializeSiteFooterNav({ items: [{ ...navItem }] })],
  ['replace footer', () => commitSiteFooterReplacement({ columns: [] })],
] as const;
it.each(navigation)('%s preserves its exact navigation exhaustion response after three callbacks', async (_name, call) => {
  expect(await call()).toEqual(_name === "move" || _name === "reorder"
    ? { ok: false, error: "Someone else just reordered this navigation — please retry." }
    : navigationError);
  expect(m.transaction).toHaveBeenCalledTimes(3);
  expect(m.effect).not.toHaveBeenCalled();
});

const transports = [
  ['organizer purchase', () => organizer.assignAddOnAction('event', 'sponsor', 'addon')],
  ['organizer sponsor', () => organizer.addSponsorAction('event', 'event', sponsorInput)],
  ['organizer comps', () => organizer.allocateCompTicketsAction('event', 'sponsor', compInput)],
  ['organizer override', () => organizer.setCompAllotmentOverrideAction('event', 'sponsor', null)],
  ['portal purchase', () => portal.claimAddOnAction('sponsor', 'addon')],
  ['portal hold', () => portal.holdBoothAction('sponsor', 'booth')],
  ['portal comps', () => portal.allocateCompTicketsAction('sponsor', compInput)],
  ['cancel signup', () => cancelSessionSignupAsOrganizer('event', 'signup')],
  ['confirm signup', () => confirmSessionSignupAsOrganizer('event', 'signup')],
] as const;
it.each(transports)('%s returns the fixed conflict text, status and code after three callbacks', async (_name, call) => {
  expect(await call()).toEqual(genericError);
  expect(m.transaction).toHaveBeenCalledTimes(3);
  for (const [, options] of m.transaction.mock.calls) {
    expect(options).toEqual(_name.includes('signup')
      ? { isolationLevel: 'Serializable', maxWait: 5_000, timeout: 10_000 }
      : { isolationLevel: 'Serializable' });
  }
  expect(m.effect).not.toHaveBeenCalled();
});

it('announcement returns a fixed generic exhaustion result without invalidation', async () => {
  expect(await saveSiteAnnouncement(EMPTY_SITE_ANNOUNCEMENT)).toEqual({ ok: false, error: 'Request conflicts with current resource state' });
  expect(m.transaction).toHaveBeenCalledTimes(3);
  expect(m.effect).not.toHaveBeenCalled();
});

const placement = { roomId: 'room', startTime: new Date('2027-01-01'), endTime: new Date('2027-01-02') };
it.each([
  ['move', () => moveScheduledSession({ eventId: 'event', sessionId: 'session', expected: placement, target: placement }, 'actor')],
  ['accepted talk', () => scheduleAcceptedTalk({ eventId: 'event', submissionId: 'submission', roomId: 'room', startTime: placement.startTime }, 'actor')],
] as const)('schedule %s retains its typed conflict after three callbacks', async (_name, call) => {
  await expect(call()).rejects.toMatchObject({ code: 'CONFLICT', message: 'The schedule changed while this edit was saving. Refresh and try again.' });
  expect(m.transaction).toHaveBeenCalledTimes(3);
});

it('deliverable template exhausts three database callbacks', async () => {
  await expect(applyDeliverableTemplate({ eventId: 'event', templateId: 'template', subjectKind: 'SPEAKER', subjectId: 'speaker' })).rejects.toMatchObject({ code: 'P2034' });
  expect(m.transaction).toHaveBeenCalledTimes(3);
});

it('CRM template action preserves its fixed exhaustion response after three callbacks', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await applySpeakerPackTemplateAction('event', 'SPEAKER', 'speaker')).toEqual({
      success: false, error: 'Failed to apply template',
    });
    expect(m.transaction).toHaveBeenCalledTimes(3);
    expect(m.effect).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

it.each([
  ['move', () => moveSessionOnSchedule({ eventId: 'event', sessionId: 'session', expected: placement, target: placement })],
  ['accepted talk', () => scheduleAcceptedTalkOnSchedule({ eventId: 'event', submissionId: 'submission', roomId: 'room', startTime: placement.startTime })],
] as const)('schedule %s action preserves its fixed exhaustion response after three callbacks', async (_name, call) => {
  expect(await call()).toEqual({ ok: false, code: 'CONFLICT', error: 'The schedule changed while this edit was saving. Refresh and try again.' });
  expect(m.transaction).toHaveBeenCalledTimes(3);
  expect(m.effect).not.toHaveBeenCalled();
});

it.each([
  ['purchase', () => sponsorship.purchaseAddOn('event', 'sponsor', 'addon')],
  ['hold', () => sponsorship.holdBooth('event', 'sponsor', 'booth')],
  ['sponsor', () => sponsorship.addSponsorToEvent('event', sponsorInput)],
  ['comps', () => sponsorship.allocateCompTickets({ eventId: 'event', eventSponsorId: 'sponsor', ...compInput })],
] as const)('%s lets non-P2034 escape after one callback', async (_name, call) => {
  const error = new Prisma.PrismaClientKnownRequestError('private non-conflict detail', { code: 'P2002', clientVersion: 'test' });
  const tx = new Proxy({}, { get: () => new Proxy({}, { get: () => async () => { throw error; } }) });
  m.transaction.mockImplementation(async (run) => run(tx));
  await expect(call()).rejects.toBe(error);
  expect(m.transaction).toHaveBeenCalledTimes(1);
});

const membership = {
  auditLog: { findMany: async () => [], create: async () => ({}) },
  eventSponsorRep: { findUnique: async () => null, createManyAndReturn: async () => [{ id: 'rep' }] },
};
const invite = () => ({ id: 'invite', createdAt: new Date(), sponsorId: 'sponsor', email: 'actor@example.com', contactEmail: 'actor@example.com', contacts: [], status: 'PENDING', wizardStep: 'profile', expiresAt: new Date('2099-01-01'), clerkKind: 'INVITATION', clerkInvitationId: 'provider-invite',
  // #860: redemption rechecks the invite's event sponsorship pair, so the fixture carries one.
  eventSponsorId: 'es', eventId: 'event', event: { name: 'Event', slug: 'event' }, eventSponsor: { id: 'es', sponsorId: 'sponsor', eventId: 'event' } });
it('redemption maps exhausted conflicts without repeating provider work', async () => {
  m.read.mockResolvedValue(invite());
  expect(await completePartnerOnboardingRedeemAction({ inviteId: 'invite', ticketPresented: false })).toEqual({ ok: false, code: 'ERR_API_006', status: 409, message: 'Request conflicts with current resource state' });
  expect(m.transaction).toHaveBeenCalledTimes(3);
  expect(m.role).toHaveBeenCalledTimes(1);
  expect(m.revoke).not.toHaveBeenCalled();
});
it('redemption retries only database work and revokes the provider invite once after commit', async () => {
  m.read.mockResolvedValue(invite());
  let attempts = 0;
  const update = vi.fn().mockResolvedValue({ count: 1 });
  m.transaction.mockImplementation(async run => {
    const result = await run({ ...membership, partnerOnboardingInvite: { findUnique: async () => ({ ...invite(), sponsor: invite() }), updateMany: update }, sponsor: { updateMany: async () => ({ count: 1 }) } });
    if (++attempts === 1) throw conflict();
    return result;
  });
  expect(await completePartnerOnboardingRedeemAction({ inviteId: 'invite', ticketPresented: false })).toEqual({ ok: true, redirectTo: '/sponsor/onboarding/invite' });
  expect(update).toHaveBeenCalledTimes(2);
  expect(m.role).toHaveBeenCalledTimes(1);
  expect(m.revoke).toHaveBeenCalledTimes(1);
  expect(m.revoke.mock.invocationCallOrder[0]).toBeGreaterThan(update.mock.invocationCallOrder[1]);
});


function unconfiguredCompPolicy() {
  return {
    sponsorEntitlementPolicy: { findUnique: async () => null },
    sponsorTicketRule: { findMany: async () => [] },
    sponsorEntitlementSource: { findMany: async () => [] },
  };
}

async function readCompSponsor({ where }: { where: { id: string; eventId: string } }) {
  expect(where).toEqual({ id: 'sponsor', eventId: 'event' });
  return { id: 'sponsor', eventId: 'event', tierId: 'tier', addOns: [] };
}

it('comp allocation re-reads an override between attempts and cannot overshoot the new cap', async () => {
  let attempts = 0;
  m.read.mockResolvedValueOnce({ id: 'sponsor', eventId: 'event', event: { slug: 'event' } })
    .mockResolvedValueOnce({ id: 'ticket', name: 'General' });
  const created: unknown[] = [];
  const current = vi.fn().mockResolvedValueOnce({
    id: 'sponsor', eventId: 'event', notes: null, tier: { ticketsIncluded: 3 }, customBenefits: null,
    event: { slug: 'event' }, compTickets: [],
  }).mockResolvedValue({
    id: 'sponsor', eventId: 'event', notes: null, tier: { ticketsIncluded: 3 }, customBenefits: { compTicketAllotment: 0 },
    event: { slug: 'event' }, compTickets: [],
  });
  m.transaction.mockImplementation(async run => {
    attempts++;
    const pending: unknown[] = [];
    const result = await run({ ...unconfiguredCompPolicy(), eventSponsor: { findFirst: readCompSponsor, findUnique: current }, sponsorCompTicket: {
      findMany: async () => [], create: async ({ data }: { data: unknown }) => { pending.push(data); return { id: 'seat', status: 'ALLOCATED' }; },
    } });
    if (attempts === 1) throw conflict();
    created.push(...pending);
    return result;
  });
  await expect(sponsorship.allocateCompTickets({ eventId: 'event', eventSponsorId: 'sponsor', ...compInput }))
    .rejects.toThrow('Allotment exceeded: 0 of 0 remaining; requested 1.');
  expect(current).toHaveBeenCalledTimes(3);
  expect(created).toEqual([]);
});

it.each(['same-user', 'different-user', 'revoked'] as const)('redemption retry handles %s committed state', async state => {
  m.read.mockResolvedValue(invite());
  let attempts = 0;
  const update = vi.fn().mockResolvedValue({ count: 1 });
  m.transaction.mockImplementation(async run => {
    attempts++;
    const current = { ...invite(), sponsor: { ...invite(), clerkUserId: 'actor' },
      ...(attempts > 1 ? { status: state === 'revoked' ? 'REVOKED' : 'REDEEMED', clerkUserId: state === 'different-user' ? 'other' : 'actor' } : {}) };
    const result = await run({ ...membership, partnerOnboardingInvite: { findUnique: async () => current, updateMany: update }, sponsor: { updateMany: async () => ({ count: 1 }) } });
    if (attempts === 1) throw conflict();
    return result;
  });
  const result = await completePartnerOnboardingRedeemAction({ inviteId: 'invite', ticketPresented: false });
  expect(result).toMatchObject(state === 'same-user' ? { ok: true, redirectTo: '/sponsor/onboarding/invite' } : { ok: false, code: 'invite_revoked' });
  expect(update).toHaveBeenCalledTimes(1);
  expect(m.revoke).not.toHaveBeenCalled();
  expect(attempts).toBe(2);
});

it.each([
  ['cancel', cancelSessionSignupAsOrganizer], ['confirm', confirmSessionSignupAsOrganizer],
] as const)('%s does not mislabel a post-commit conflict or leak database detail', async (_name, call) => {
  const written: string[] = [];
  m.transaction.mockImplementation(async run => run({
    $queryRaw: async () => [],
    session: { findUnique: async () => ({ signupsEnabled: true, event: { sessionSignupsEnabled: true }, capacityOverride: null }) },
    sessionSignup: {
      findFirst: async () => ({ id: 'signup', sessionId: 'session', status: 'WAITLISTED' }),
      findMany: async () => [{ id: 'signup', status: 'WAITLISTED', createdAt: new Date() }],
      count: async () => 0,
      update: async ({ data }: { data: { status: string } }) => { written.push(data.status); },
    },
  }));
  m.effect.mockRejectedValueOnce(conflict());
  const result = await call('event', 'signup');
  expect(written).toEqual([_name === 'cancel' ? 'CANCELLED' : 'SIGNED_UP']);
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(result).toEqual({ success: false, error: 'Database query failed', code: 'ERR_DB_002' });
});

it.each([cancelSessionSignupAsOrganizer, confirmSessionSignupAsOrganizer])('signup database failure returns registry text only', async call => {
  m.transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('SENTINEL_PRIVATE_DATABASE', { code: 'P2002', clientVersion: 'test' }));
  expect(await call('event', 'signup')).toEqual({ success: false, error: 'Database query failed', code: 'ERR_DB_002' });
  expect(m.transaction).toHaveBeenCalledTimes(1);
});

it.each(navigation)('%s rejects a duck-typed conflict without translating it', async (_name, call) => {
  const error = { code: 'P2034' };
  m.transaction.mockRejectedValueOnce(error);
  await expect(call()).rejects.toBe(error);
  expect(m.transaction).toHaveBeenCalledTimes(1);
});

const adapterConflicts = [
  { name: 'DriverAdapterError', message: 'TransactionWriteConflict' },
  { cause: { kind: 'TransactionWriteConflict' } },
  { cause: { code: '40001', message: 'private adapter detail' } },
];
it.each(adapterConflicts)('comp allocation retries adapter conflicts and keeps exhaustion safe: %j', async error => {
  m.transaction.mockRejectedValue(error);
  expect(await organizer.allocateCompTicketsAction('event', 'sponsor', compInput)).toEqual(genericError);
  expect(m.transaction).toHaveBeenCalledTimes(3);
  expect(m.effect).not.toHaveBeenCalled();
  m.transaction.mockClear();
  expect(await portal.allocateCompTicketsAction('sponsor', compInput)).toEqual(genericError);
  expect(m.transaction).toHaveBeenCalledTimes(3);
});
it.each(adapterConflicts)('comp allocation reruns the callback after adapter rollback: %j', async error => {
  let attempts = 0;
  const committed: unknown[] = [];
  m.read.mockResolvedValue({ id: 'sponsor', eventId: 'event', event: { slug: 'event' }, tier: { ticketsIncluded: 1 }, compTickets: [{ status: 'ALLOCATED' }] });
  m.transaction.mockImplementation(async run => {
    const pending: unknown[] = [];
    const result = await run({ ...unconfiguredCompPolicy(), eventSponsor: { findFirst: readCompSponsor, findUnique: async () => ({ id: 'sponsor', eventId: 'event', notes: null, customBenefits: null, tier: { ticketsIncluded: 1 }, event: { slug: 'event' } }) }, sponsorCompTicket: {
      findMany: async () => [], create: async ({ data }: { data: unknown }) => { pending.push(data); return { id: 'seat', status: 'ALLOCATED' }; },
    } });
    if (++attempts === 1) throw error;
    committed.push(...pending); return result;
  });
  const result = await sponsorship.allocateCompTickets({ eventId: 'event', eventSponsorId: 'sponsor', ...compInput });
  expect(attempts).toBe(2);
  expect(committed).toHaveLength(1);
  expect(result.seats).toHaveLength(1);
  expect(result.seats[0].id).toBe('seat');
});

it('comp allocation never retries an unrelated error in driver mode', async () => {
  const error = new TypeError('synthetic unrelated failure');
  m.transaction.mockRejectedValue(error);
  await expect(sponsorship.allocateCompTickets({ eventId: 'event', eventSponsorId: 'sponsor', ...compInput })).rejects.toBe(error);
  expect(m.transaction).toHaveBeenCalledTimes(1);
});

it.each(navigation)('%s does not translate a committed cache failure into retry exhaustion', async (_name, call) => {
  const error = conflict();
  m.transaction.mockResolvedValue({ ok: true, scope: 'SITE', eventSlug: 'event' });
  m.effect.mockImplementationOnce(() => { throw error; });
  await expect(call()).rejects.toBe(error);
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(m.effect).toHaveBeenCalledTimes(1);
});
it.each([
  ['organizer purchase', () => organizer.assignAddOnAction('event', 'sponsor', 'addon')],
  ['organizer sponsor', () => organizer.addSponsorAction('event', 'event', sponsorInput)],
  ['portal purchase', () => portal.claimAddOnAction('sponsor', 'addon')],
  ['portal hold', () => portal.holdBoothAction('sponsor', 'booth')],
] as const)('%s returns an ordinary safe database failure after committed refresh failure', async (_name, call) => {
  m.transaction.mockResolvedValue({ id: 'sponsor' });
  m.effect.mockImplementationOnce(() => { throw conflict(); });
  expect(await call()).toEqual({ success: false, error: 'Database query failed', code: 'ERR_DB_002' });
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(m.effect).toHaveBeenCalledTimes(1);
});
it.each(transports.filter(([name]) => !name.includes('signup')))('%s does not classify a preflight database failure as exhaustion', async (_name, call) => {
  m.read.mockRejectedValueOnce(conflict());
  expect(await call()).toEqual({ success: false, error: 'Database query failed', code: 'ERR_DB_002' });
  expect(m.transaction).not.toHaveBeenCalled();
});
it('a failed post-commit checklist refresh retains the committed purchase without raw diagnostics', async () => {
  const marker = 'SYNTHETIC_PRIVATE_429';
  m.transaction.mockResolvedValue({ id: 'purchase' });
  m.read.mockRejectedValue(Object.assign(conflict(), { message: marker, stack: marker, cause: { payload: marker } }));
  const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    expect(await sponsorship.purchaseAddOn('event', 'sponsor', 'addon')).toEqual({ id: 'purchase' });
    expect(m.transaction).toHaveBeenCalledTimes(1);
    expect(logger).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.mock.calls)).not.toContain(marker);
  } finally { logger.mockRestore(); }
});

it('comp override readback after commit is an ordinary database failure', async () => {
  m.transaction.mockResolvedValue(undefined);
  m.read.mockResolvedValueOnce({ id: 'event', slug: 'event' }).mockRejectedValueOnce(conflict());
  expect(await organizer.setCompAllotmentOverrideAction('event', 'sponsor', null)).toEqual({ success: false, error: 'Database query failed', code: 'ERR_DB_002' });
  expect(m.transaction).toHaveBeenCalledTimes(1);
  expect(m.effect).not.toHaveBeenCalled();
});

it.each([
  ['organizer', () => organizer.allocateCompTicketsAction('event', 'sponsor', compInput)],
  ['portal', () => portal.allocateCompTicketsAction('sponsor', compInput)],
] as const)('%s allocation readback cannot masquerade as exhausted transaction work', async (_name, call) => {
  const before = { id: 'event', slug: 'event', eventId: 'event', name: 'General', event: { id: 'event', slug: 'event' } };
  m.read.mockImplementation(async ({ where }: { where: { id?: string; slug?: string } }) => {
    if (m.transaction.mock.calls.length) throw conflict();
    return { ...before, id: where.id ?? before.id };
  });
  m.transaction.mockImplementation(async (run) => {
    const seats: Array<{ id: string; status: string; claimedByRegistrationId: null }> = [];
    return run({
      ...unconfiguredCompPolicy(),
      eventSponsor: {
        findFirst: readCompSponsor,
        findUnique: async () => ({
          id: 'sponsor', eventId: 'event', notes: null, customBenefits: null,
          tier: { ticketsIncluded: 3 }, event: { slug: 'event' },
        }),
      },
      sponsorCompTicket: {
        findMany: async () => seats,
        create: async () => {
          const seat = { id: 'seat', ticketTypeId: 'ticket', claimTokenExpiresAt: null, status: 'ALLOCATED', claimedByRegistrationId: null };
          seats.push(seat);
          return seat;
        },
      },
    });
  });
  const result = await call();
  expect(result).toMatchObject({ success: true, remaining: 2 });
  expect(result.seats).toHaveLength(1);
  expect(m.transaction).toHaveBeenCalledTimes(1);
});
