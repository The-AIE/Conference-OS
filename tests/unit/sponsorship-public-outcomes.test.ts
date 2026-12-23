/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { beforeEach, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
const m = vi.hoisted(() => ({ transaction: vi.fn(), event: vi.fn(), sponsor: vi.fn(), tier: vi.fn(), booth: vi.fn(), addon: vi.fn(), count: vi.fn(), tierSponsors: vi.fn(), write: vi.fn(), effect: vi.fn(), log: vi.fn(), contact: vi.fn() }));
vi.mock('@/lib/auth', () => ({ requireAuthOrDemoEventSponsor: async () => ({ readOnly: false }) }));
vi.mock('@/lib/event-permission', () => ({ requireEventPermission: async () => 'actor' }));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: async () => ({ id: 'actor', role: 'admin' }) }));
vi.mock('@/lib/db', () => ({ prisma: { $transaction: m.transaction, event: { findUnique: m.event }, eventSponsor: { findUnique: m.event }, boothSpace: { findFirst: m.booth } } }));
vi.mock('next/cache', () => ({ revalidatePath: m.effect }));
vi.mock('@/lib/logger', async original => ({ ...await original<typeof import('@/lib/logger')>(), createLogger: () => ({ error: m.log, warn: m.log }) }));
import * as organizer from '@/app/(admin)/organizer/events/[slug]/sponsorship/actions';
import * as portal from '@/app/(public)/sponsor/[eventSponsorId]/actions';
const sponsorInput = { companyName: 'Company', contactName: 'Person', contactEmail: 'person@northstar-fixture.com', tierId: 'tier' };
const hold = () => portal.holdBoothAction('sponsor', 'booth');
const signup = () => organizer.addSponsorAction('summit', 'event', sponsorInput);
const purchase = () => portal.claimAddOnAction('sponsor', 'addon');
const booth = { id: 'booth', eventId: 'event', boothNumber: 'A12', sizeLabel: 'large', tierIds: [], status: 'AVAILABLE' };
beforeEach(() => {
  vi.resetAllMocks();
  m.event.mockResolvedValue({ id: 'event', slug: 'summit', event: { id: 'event', slug: 'summit' } });
  m.sponsor.mockResolvedValue({ id: 'sponsor', eventId: 'event', tierId: 'tier', tier: { boothSizeOptions: [] } });
  m.tier.mockResolvedValue({ id: 'tier', eventId: 'event', name: 'Gold', maxSponsors: null });
  m.booth.mockResolvedValueOnce(null).mockResolvedValue(booth);
  m.addon.mockResolvedValue({ id: 'addon', isActive: true, inventory: 5 });
  m.count.mockResolvedValue(1);
  m.tierSponsors.mockResolvedValue([]);
  m.transaction.mockImplementation(async run => run({
    sponsorTier: { findFirst: m.tier, findUnique: m.tier, deleteMany: m.write },
    eventSponsor: { findFirst: m.sponsor, findMany: m.tierSponsors, count: m.count, create: m.write, updateMany: m.write },
    sponsor: { findFirst: async () => ({ id: 'sponsor', companyName: 'Company' }) },
    orgPartnerContact: { count: m.count, findFirst: m.contact, create: m.contact },
    boothSpace: { findFirst: m.booth, updateMany: m.write, findFirstOrThrow: m.booth },
    sponsorAddOn: { findFirst: m.addon, deleteMany: m.write },
    eventSponsorAddOn: { count: m.count, create: m.write },
    virtualBooth: { findUnique: async () => ({ id: 'virtual' }) },
    virtualBoothOffer: { count: m.count, create: m.write },
  }));
});
const outcomes = [
  ['tier assigned', () => organizer.deleteTierAction('summit', 'tier'), () => m.tierSponsors.mockResolvedValue([1, 2, 3].map((n) => ({ id: `es-${n}`, eventId: 'event', sponsor: { contactEmail: `s${n}@example.com` } }))), 'Cannot delete: 3 sponsor(s) are on this level. Move them first.'],
  ['booth assigned', () => organizer.deleteBoothAction('summit', 'booth'), () => m.booth.mockReset().mockResolvedValue({ ...booth, status: 'ASSIGNED' }), 'Cannot delete an assigned booth. Release it first.'],
  ['already has booth', hold, () => m.booth.mockReset().mockResolvedValue(booth), 'You already have booth A12. Release it before picking another.'],
  ['booth allowance', hold, () => m.sponsor.mockResolvedValue({ eventId: 'event', tier: { boothSizeOptions: ['small', 'medium'] } }), 'Your level allows small or medium booths only.'],
  ['booth reserved', hold, () => m.booth.mockReset().mockResolvedValueOnce(null).mockResolvedValue({ ...booth, tierIds: ['other'] }), 'This booth is reserved for a different sponsorship level.'],
  ['booth taken', hold, () => m.booth.mockReset().mockResolvedValueOnce(null).mockResolvedValue({ ...booth, status: 'ASSIGNED' }), 'Booth A12 was just taken. Pick another.'],
  ['add-on unavailable', purchase, () => m.addon.mockResolvedValue({ isActive: false }), 'This add-on is no longer available.'],
  ['add-on sold out', purchase, () => m.count.mockResolvedValue(5), 'This add-on is sold out.'],
  ['add-on purchased', () => organizer.deleteAddOnAction('summit', 'addon'), () => m.count.mockResolvedValue(2), 'Cannot delete: 2 sponsor(s) have purchased this add-on.'],
  ['tier capacity', signup, () => m.tier.mockResolvedValue({ id: 'tier', eventId: 'event', name: 'Gold', maxSponsors: 1 }), 'Gold is sold out (1 max).'],
  ['sponsor present', signup, () => undefined, 'Company is already a sponsor of this event.'],
  ['offer allowance', () => portal.addOfferAction('sponsor', { title: 'Offer', url: 'https://example.com', ctaLabel: 'Visit' }), () => m.count.mockResolvedValue(3), 'Up to 3 offers per booth. Remove one first.'],
] as const;
it.each(outcomes)('%s keeps established public copy through the real action and service', async (_name, call, setup, message) => {
  setup();
  expect(await call()).toEqual({ success: false, error: message });
  expect(m.write).not.toHaveBeenCalled(); expect(m.effect).not.toHaveBeenCalled();
  expect(m.log.mock.calls).toEqual([[expect.any(String), undefined, { name: 'AppError', code: 'ERR_API_001' }]]);
});
it.each(outcomes)('%s does not turn indistinguishable plain errors into public validation', async (name, call, setup, message) => {
  setup();
  const failure = Object.assign(new Error(message), { cause: { payload: message }, name: 'AppError', code: 'ERR_API_001' });
  if (name === 'booth assigned') m.booth.mockRejectedValue(failure);
  else {
    const run = m.transaction.getMockImplementation()!;
    m.transaction.mockImplementation(async callback => { try { return await run(callback); } catch { throw failure; } });
  }
  expect(await call()).toEqual({ success: false, error: 'Something went wrong' });
  expect(m.transaction).toHaveBeenCalledTimes(name === 'booth assigned' ? 0 : 1); expect(m.effect).not.toHaveBeenCalled();
  expect(m.log.mock.calls).toEqual([[expect.any(String), undefined, { name: 'Error', code: 'UNKNOWN' }]]);
});
it.each(['P1001', 'P2002', 'P2034'])('%s lookalikes remain generic, including nested provider data', async code => {
  m.event.mockRejectedValue({ code, name: 'PrismaClientKnownRequestError', message: 'private', cause: new Error('private'), payload: { eventId: 'private' } });
  expect(await signup()).toEqual({ success: false, error: 'Something went wrong' });
  expect(m.log.mock.calls).toEqual([[expect.any(String), undefined, { name: 'Unknown', code: 'UNKNOWN' }]]);
});
it.each(['P2002', 'P2003', 'P2025'])('only a purchase P2002 race becomes a conflict (%s)', async code => {
  m.write.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('private', { code, clientVersion: 'test' }));
  expect(await purchase()).toEqual(code === 'P2002'
    ? { success: false, error: 'Request conflicts with current resource state', code: 'ERR_API_006', status: 409 }
    : { success: false, error: code === 'P2025' ? 'Record not found' : 'Database query failed', code: code === 'P2025' ? 'ERR_DB_003' : 'ERR_DB_002' });
  expect(m.transaction).toHaveBeenCalledTimes(1); expect(m.write).toHaveBeenCalledTimes(1); expect(m.effect).not.toHaveBeenCalled();
});

it('a conditional booth-write loser gets the same actionable rejection without retrying effects', async () => {
  m.write.mockResolvedValue({ count: 0 });
  expect(await hold()).toEqual({ success: false, error: 'Booth A12 was just taken. Pick another.' });
  expect(m.write).toHaveBeenCalledTimes(2); expect(m.transaction).toHaveBeenCalledTimes(1); expect(m.effect).not.toHaveBeenCalled();
});
it.each(['P2002', 'P2003'])('sponsor primary-contact race uses the canonical conflict only for P2002 (%s)', async code => {
  m.count.mockResolvedValue(0);
  m.contact.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('private', { code, clientVersion: 'test' }));
  expect(await signup()).toEqual(code === 'P2002'
    ? { success: false, error: 'Request conflicts with current resource state', code: 'ERR_API_006', status: 409 }
    : { success: false, error: 'Database query failed', code: 'ERR_DB_002' });
  expect(m.contact).toHaveBeenCalledTimes(1);
  expect(m.contact).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ sponsorPrimaryFor: 'sponsor' }) })); expect(m.transaction).toHaveBeenCalledTimes(1); expect(m.effect).not.toHaveBeenCalled();
});

it.each(['P2002', 'P2034', 'P2999'])('%s before the transaction is never mislabeled a write conflict', async code => {
  m.event.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('private', { code, clientVersion: 'test' }));
  expect(await signup()).toEqual({ success: false, error: 'Database query failed', code: 'ERR_DB_002' });
  expect(m.transaction).not.toHaveBeenCalled(); expect(m.effect).not.toHaveBeenCalled();
  expect(JSON.stringify(m.log.mock.calls)).not.toContain('private');
});

it.each(['P2034', 'P2002', 'P2003'])('a non-retrying tier transaction maps only genuine serialization conflicts (%s)', async code => {
  m.transaction.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('private', { code, clientVersion: 'test' }));
  expect(await organizer.deleteTierAction('summit', 'tier')).toEqual(code === 'P2034'
    ? { success: false, error: 'Request conflicts with current resource state', code: 'ERR_API_006', status: 409 }
    : { success: false, error: 'Database query failed', code: 'ERR_DB_002' });
  expect(m.transaction).toHaveBeenCalledTimes(1); expect(m.effect).not.toHaveBeenCalled();
});
