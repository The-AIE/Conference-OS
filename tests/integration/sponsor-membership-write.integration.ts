/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({
  db: undefined as unknown, actor: { id: '', email: 'alex@example.org' }, verified: vi.fn(), alias: vi.fn(), benefit: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.db; } }));
vi.mock('@/lib/auth', () => ({
  requireAuth: async () => state.actor.id, getCurrentUser: async () => state.actor,
  requirePageActor: async () => state.actor,
  requireAuthOrDemoEventSponsor: async () => ({ readOnly: false, userId: state.actor.id }),
}));
vi.mock('@/lib/identity/provider', () => ({
  findVerifiedEmailsForUser: state.verified, findUserIdsWithVerifiedEmail: async () => [],
}));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: async () => state.actor }));
vi.mock('@/lib/demo-mode-guard', () => ({ assertNotDemoEvent: async () => {} }));
vi.mock('@/lib/services/sponsorship', () => ({ setBenefitStatus: state.benefit }));
vi.mock('@/lib/activity-write-server', () => ({ recordActivity: vi.fn() }));
vi.mock('@/lib/data-subject-rights/alias', async original => ({
  ...await original<object>(), derivedErasedAlias: state.alias,
}));
vi.mock('@/lib/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { IdentityAccountMissingError } from '@/lib/identity/types';
import { updateCommunityPartner } from '@/lib/community-partners';
import IndexPage from '@/app/(public)/sponsor/onboarding/page';
import { eraseDataSubject } from '@/lib/data-subject-rights/erase';
import type { DataSubjectTransactionalDb } from '@/lib/data-subject-rights/subject';
import { toggleBenefitAction } from '@/app/(public)/sponsor/[eventSponsorId]/actions';
import { deleteOnboardingContactAction, updateOnboardingContactAction, addOnboardingContactAction } from '@/app/(public)/sponsor/onboarding/wizard-actions';
import {
  authorizePartnerLogoUpload, createPrismaPartnerOnboardingPorts, redeemPartnerOnboardingInviteWith,
  requireBoundInvite, issuePartnerOnboardingInviteWith,
} from '@/lib/partner-onboarding-server';
import { addOrgPartnerContact, deleteOrgPartnerContact, updateOrgPartnerContact } from '@/lib/org-partner-contacts';
import { releaseSponsorMemberships } from '@/lib/sponsor-membership-write';
import { sponsorAccessForUser } from '@/lib/sponsor-access';

describeWithPostgres('sponsor organizer invitations (#870)', getDb => {
  async function fixture(legacy = false) {
    const db = getDb().client;
    state.db = db;
    const alex = { id: randomUUID(), email: randomUUID() + '@example.org' };
    const sam = { id: randomUUID(), email: randomUUID() + '@example.org' };
    state.actor = alex;
    state.verified.mockReset().mockResolvedValue([alex.email]);
    const sponsor = await db.sponsor.create({ data: {
      companyName: 'Garden Labs', contactName: 'Alex', contactEmail: alex.email, clerkUserId: legacy ? alex.id : null,
    } });
    const parent = { kind: 'sponsor' as const, id: sponsor.id };
    const contact = async (email: string) => (await addOrgPartnerContact(parent, { name: 'Contact', email })).contact;
    const primary = await contact(alex.email);
    const alternate = await contact(sam.email);
    const tier = await db.sponsorTier.create({ data: { name: 'Partner', price: 0, benefits: [], logoSize: 'small' } });
    async function deal() {
      const event = await db.event.create({ data: {
        slug: randomUUID(), name: 'Event', timezone: 'UTC', startDate: new Date(), endDate: new Date(),
      } });
      return db.eventSponsor.create({ data: { eventId: event.id, sponsorId: sponsor.id, tierId: tier.id } });
    }
    const first = await deal();
    const second = await deal();
    const send = vi.fn();
    const ensureSponsorRole = vi.fn();
    const clerk = {
      ensureSponsorRole, findUserByEmail: vi.fn().mockResolvedValue(alex),
      createSignInToken: vi.fn().mockResolvedValue({ id: randomUUID(), token: 'test' }),
      revokeSignInToken: vi.fn(), revokeInvitation: vi.fn(), createInvitation: vi.fn(),
    };
    const ports = createPrismaPartnerOnboardingPorts({
      clerk, sendExistingUserEmail: send, isEnabled: () => true, origin: () => 'https://example.org',
      checkIssueRateLimit: async () => true, listRecentInvites: async () => [],
    });
    const data = { sponsorId: sponsor.id, issuedByUserId: randomUUID(), email: alex.email, eventSponsorId: first.id };
    const invite = (email = alex.email, eventSponsorId = first.id) => db.partnerOnboardingInvite.create({ data: {
      ...data, email, eventSponsorId, clerkKind: 'INVITATION', expiresAt: new Date(Date.now() + 600000),
    } });
    const redeem = (id: string, user = alex, ticketPresented = false) => redeemPartnerOnboardingInviteWith(ports, {
      inviteId: id, sessionUserId: user.id, sessionEmail: user.email, ticketPresented, role: 'speaker',
    });
    const read = (id: string) => db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id } });
    const binding = async () => (await db.sponsor.findUniqueOrThrow({ where: { id: sponsor.id } })).clerkUserId;
    const reps = () => db.eventSponsorRep.findMany({ where: { eventSponsorId: first.id } });
    const access = (user = alex) => sponsorAccessForUser(user.id, user.email);
    const remove = (id = primary.id) => deleteOrgPartnerContact(parent, id);
    return { db, alex, sam, primary, alternate, parent, contact, remove, first, second, ports, data,
      send, clerk, invite, redeem, read, binding, reps, access };
  }

  it('races two different organizers and one duplicate while keeping a single grant per pair', async () => {
    const f = await fixture();
    const a = await f.invite();
    const b = await f.invite(f.sam.email);
    const results = await Promise.all([f.redeem(a.id), f.redeem(b.id, f.sam), f.redeem(a.id)]);
    expect(results.filter(r => r.ok && !r.resumed)).toHaveLength(2);
    expect(results.filter(r => r.ok && r.resumed)).toHaveLength(1);
    expect(await f.binding()).toBeNull();
    const reps = await f.reps();
    expect(reps).toHaveLength(2);
    for (const [user, link] of [[f.alex, a], [f.sam, b]] as const) {
      expect(await f.access(user)).toEqual([expect.objectContaining({ id: f.first.id })]);
      const rep = reps.find(r => r.clerkUserId === user.id);
      expect(rep).toMatchObject({ isSponsorAdmin: true, removedAt: null, addedByUserId: null });
      expect(await f.read(link.id)).toMatchObject({ issuedByUserId: f.data.issuedByUserId, clerkUserId: user.id, status: 'REDEEMED' });
      expect(await f.db.auditLog.findMany({ where: { entityId: link.id } })).toEqual([
        expect.objectContaining({ actorType: 'SYSTEM', diff: expect.objectContaining({ repId: rep?.id }) }),
      ]);
    }
    expect(await f.redeem(a.id, f.alex, true)).toMatchObject({ ok: false, code: 'invite_replayed' });
    expect((await f.redeem(a.id, { ...f.alex, id: randomUUID() })).ok).toBe(false);
    await f.remove();
    expect(await f.access()).toEqual([]);
    expect(await f.access(f.sam)).toHaveLength(1);
    expect((await requireBoundInvite(b.id, f.sam)).ok).toBe(true);
  });

  it('rejects concurrent ticket replay and a pending link already assigned to another user', async () => {
    const f = await fixture();
    const link = await f.invite();
    const ticket = () => f.redeem(link.id, f.alex, true);
    expect((await Promise.all([ticket(), ticket()])).filter(r => r.ok)).toHaveLength(1);
    const other = await f.invite(f.sam.email);
    await f.db.partnerOnboardingInvite.update({ where: { id: other.id }, data: { clerkUserId: f.alex.id } });
    f.clerk.ensureSponsorRole.mockClear();
    expect((await f.redeem(other.id, f.sam)).ok).toBe(false);
    expect(f.clerk.ensureSponsorRole).not.toHaveBeenCalled();
    expect(await f.reps()).toHaveLength(1);
  });

  it('rolls the invite claim back when the membership write fails', async () => {
    const f = await fixture();
    const link = await f.invite();
    const broken = f.db.$extends({ query: { eventSponsorRep: { async $allOperations({ operation, args, query }) {
      if (!operation.startsWith('find')) throw new Error('membership failed');
      return query(args);
    } } } });
    state.db = broken;
    await expect(f.redeem(link.id)).rejects.toThrow('membership failed');
    expect(await f.read(link.id)).toMatchObject({ status: 'PENDING', clerkUserId: null, redeemedAt: null });
    expect(await f.reps()).toEqual([]);
    expect(await f.binding()).toBeNull();
  });

  it('rejects a contact removed during provider work and never resumes a revoked link after re-adding', async () => {
    const f = await fixture();
    const old = await f.invite();
    f.clerk.ensureSponsorRole.mockImplementationOnce(() => f.remove());
    expect((await f.redeem(old.id)).ok).toBe(false);
    expect(await f.reps()).toEqual([]);
    await f.contact(f.alex.email);
    expect((await f.redeem(old.id)).ok).toBe(false);
    const fresh = await f.invite();
    expect((await f.redeem(fresh.id)).ok).toBe(true);
    expect((await requireBoundInvite(old.id, f.alex)).ok).toBe(false);
  });

  it('keeps completed grants until contact replacement, then requires a fresh invitation', async () => {
    const f = await fixture();
    const old = await f.invite();
    await f.redeem(old.id);
    const pending = await f.invite();
    await f.db.partnerOnboardingInvite.update({ where: { id: old.id }, data: { completedAt: new Date(), wizardStep: 'complete' } });
    const rep = (await f.reps())[0];
    expect(await f.access()).toHaveLength(1);
    await updateOrgPartnerContact(f.parent, f.primary.id, { name: 'Replacement', email: 'new@example.org', isPrimary: true });
    expect(await f.access()).toEqual([]);
    expect((await f.reps())[0].removedAt).toBeInstanceOf(Date);
    await f.contact(f.alex.email);
    expect((await f.redeem(pending.id)).ok).toBe(false);
    expect((await f.redeem((await f.invite()).id)).ok).toBe(true);
    expect(await f.reps()).toEqual([expect.objectContaining({ id: rep.id, removedAt: null })]);
    expect(await f.read(old.id)).toMatchObject({ status: 'REVOKED', clerkUserId: f.alex.id, completedAt: expect.any(Date) });
  });

  it('cannot use an older pending link or wizard to undo direct removal', async () => {
    const f = await fixture();
    const old = await f.invite();
    await f.redeem(old.id);
    const stale = await f.invite();
    await f.db.eventSponsorRep.updateMany({ where: { eventSponsorId: f.first.id }, data: { removedAt: new Date() } });
    expect((await f.redeem(old.id)).ok).toBe(false);
    expect((await requireBoundInvite(old.id, f.alex)).ok).toBe(false);
    expect(await authorizePartnerLogoUpload(f.first.eventId, f.alex.id, f.alex.email)).toBeNull();
    expect((await f.redeem(stale.id)).ok).toBe(false);
    expect(await f.access()).toEqual([]);
    expect((await f.redeem((await f.invite()).id)).ok).toBe(true);
    expect((await f.redeem(stale.id)).ok).toBe(false);
    expect((await requireBoundInvite(old.id, f.alex)).ok).toBe(false);
  });

  it.each([true, false])('restores prior independent access (admin %s) after the last grant', async admin => {
    const f = await fixture();
    const prior = await f.db.eventSponsorRep.create({ data: {
      clerkUserId: f.alex.id, isSponsorAdmin: admin, eventSponsorId: f.first.id, addedByUserId: admin ? null : 'staff',
    } });
    const one = await f.invite();
    const two = await f.invite(f.sam.email);
    await f.redeem(one.id);
    await f.redeem(two.id, { ...f.alex, email: f.sam.email });
    expect((await f.reps())[0]).toMatchObject({ isSponsorAdmin: true, addedByUserId: null });
    await f.remove();
    expect((await f.reps())[0].isSponsorAdmin).toBe(true);
    await f.contact('other@example.org');
    await f.remove(f.alternate.id);
    expect(await f.reps()).toEqual([prior]);
  });

  it('preserves a separately bound company and clears only its outgoing verified account', async () => {
    const f = await fixture(true);
    const historical = await f.invite(f.sam.email);
    await f.db.partnerOnboardingInvite.update({ where: { id: historical.id }, data: {
      status: 'REVOKED', revokedAt: new Date(), redeemedAt: new Date(), clerkUserId: f.alex.id,
    } });
    const link = await f.invite(f.sam.email);
    expect((await f.redeem(link.id, f.sam)).ok).toBe(true);
    expect(await f.access()).toHaveLength(2);
    expect(await f.access(f.sam)).toHaveLength(1);
    const duplicate = await f.contact(f.sam.email.toUpperCase());
    await f.remove(f.alternate.id);
    expect(await f.access(f.sam)).toHaveLength(1);
    await f.remove(duplicate.id);
    expect(await f.binding()).toBe(f.alex.id);
    expect(await f.access(f.sam)).toEqual([]);
    await f.contact('new@example.org');
    await f.remove();
    expect(await f.binding()).toBeNull();
    await f.contact(f.alex.email);
    expect(await f.access()).toEqual([]);
  });

  it('skips a detached newer invitation at login, then revokes all live wizard access on removal', async () => {
    const f = await fixture();
    const old = await f.invite();
    await f.redeem(old.id);
    const recent = await f.invite(f.alex.email, f.second.id);
    await f.redeem(recent.id);
    await f.db.eventSponsor.delete({ where: { id: f.second.id } });
    await f.db.partnerOnboardingInvite.update({ where: { id: recent.id }, data: { updatedAt: new Date(Date.now() + 5000) } });
    await expect(IndexPage()).rejects.toMatchObject({ digest: expect.stringContaining('/sponsor/onboarding/' + old.id) });
    expect(await deleteOnboardingContactAction(old.id, f.primary.id)).toMatchObject({ success: true });
    expect((await requireBoundInvite(old.id, f.alex)).ok).toBe(false);
    expect(await authorizePartnerLogoUpload(f.first.eventId, f.alex.id, f.alex.email)).toBeNull();
    expect(await f.access()).toEqual([]);
  });

  it('keeps pending invitations at other events and checks the contact again before issuance', async () => {
    const f = await fixture();
    const outside = await f.invite(f.alex.email, f.second.id);
    f.clerk.findUserByEmail.mockImplementationOnce(async () => { await f.remove(); return f.alex; });
    expect((await issuePartnerOnboardingInviteWith(f.ports, f.data)).ok).toBe(false);
    expect(f.send).not.toHaveBeenCalled();
    expect((await f.read(outside.id)).status).toBe('REVOKED');
    await f.contact(f.alex.email);
    const pending = await f.invite(f.alex.email, f.second.id);
    expect((await issuePartnerOnboardingInviteWith(f.ports, f.data)).ok).toBe(true);
    expect((await f.read(pending.id)).status).toBe('PENDING');
  });

  it('serializes two fresh claims for the same account and releases both together', async () => {
    const f = await fixture();
    const links = await Promise.all([f.invite(), f.invite()]);
    const results = await Promise.all(links.map(i => f.redeem(i.id)));
    expect(results.every(r => r.ok && !r.resumed)).toBe(true);
    expect(await f.reps()).toHaveLength(1);
    await f.remove();
    expect(await f.access()).toEqual([]);
    for (const link of links) expect((await f.read(link.id)).status).toBe('REVOKED');
  });

  it('loses a claim if removal commits after the transaction read', async () => {
    const f = await fixture();
    const link = await f.invite();
    const duringClaim = vi.fn().mockImplementationOnce(async () => {
      state.db = f.db;
      await f.remove();
    });
    state.db = f.db.$extends({ query: { partnerOnboardingInvite: { async updateMany({ args, query }) {
      await duringClaim();
      return query(args);
    } } } });
    expect((await f.redeem(link.id)).ok).toBe(false);
    expect(duringClaim).toHaveBeenCalledTimes(1);
    expect(f.clerk.ensureSponsorRole).toHaveBeenCalledTimes(1);
    expect((await f.read(link.id)).status).toBe('REVOKED');
    expect(await f.reps()).toEqual([]);
  });

  it('catches a claim committed after removal reads the pending link', async () => {
    const f = await fixture();
    const link = await f.invite();
    const duringRemoval = vi.fn().mockImplementationOnce(async () => {
      state.db = f.db;
      expect((await f.redeem(link.id)).ok).toBe(true);
    });
    state.db = f.db.$extends({ query: { partnerOnboardingInvite: { async updateManyAndReturn({ args, query }) {
      await duringRemoval();
      return query(args);
    } } } });
    await f.remove();
    expect(duringRemoval).toHaveBeenCalled();
    expect((await f.read(link.id)).status).toBe('REVOKED');
    expect((await f.reps())[0].removedAt).toBeInstanceOf(Date);
    expect(await f.access()).toEqual([]);
  });

  it('rolls back a legacy edit on provider failure or a concurrent change of account', async () => {
    const f = await fixture(true);
    const link = await f.invite();
    await f.redeem(link.id);
    state.verified.mockRejectedValueOnce(new Error('private'));
    await expect(f.remove()).rejects.toThrow('Unable to verify sponsor contact');
    expect(await f.binding()).toBe(f.alex.id);
    state.verified.mockImplementationOnce(async () => {
      await f.db.sponsor.update({ where: { id: f.parent.id }, data: { clerkUserId: f.sam.id } });
      return [f.alex.email];
    });
    await expect(f.remove()).rejects.toThrow('Sponsor account changed');
    expect(await f.binding()).toBe(f.sam.id);
    expect((await f.read(link.id)).status).toBe('REDEEMED');
    expect((await requireBoundInvite(link.id, f.alex)).ok).toBe(true);
    expect(state.verified).toHaveBeenCalledTimes(2);
  });

  it('can remove an unrelated contact after the legacy account is confirmed missing', async () => {
    const f = await fixture(true);
    const link = await f.invite(f.sam.email);
    expect((await f.redeem(link.id, f.sam)).ok).toBe(true);
    state.verified.mockRejectedValueOnce(new IdentityAccountMissingError());
    await f.remove(f.alternate.id);
    expect(state.verified).toHaveBeenCalledWith(f.alex.id);
    expect(await f.binding()).toBeNull();
    expect(await f.access(f.sam)).toEqual([]);
    expect((await f.read(link.id)).status).toBe('REVOKED');
    expect(await f.db.orgPartnerContact.findUnique({ where: { id: f.primary.id } })).not.toBeNull();
  });

  it('never clears a replacement binding on stale missing-account evidence', async () => {
    const f = await fixture(true);
    const link = await f.invite(f.sam.email);
    state.verified.mockImplementationOnce(async () => {
      await f.db.sponsor.update({ where: { id: f.parent.id }, data: { clerkUserId: f.sam.id } });
      throw new IdentityAccountMissingError();
    });
    await expect(f.remove(f.alternate.id)).rejects.toThrow('Sponsor account changed');
    expect(await f.binding()).toBe(f.sam.id);
    expect((await f.read(link.id)).status).toBe('PENDING');
    expect(await f.access(f.sam)).toHaveLength(2);
  });

  it('keeps an existing account with no verified mailboxes separate from a deleted account', async () => {
    const f = await fixture(true);
    state.verified.mockResolvedValueOnce([]);
    await f.remove(f.alternate.id);
    expect(await f.binding()).toBe(f.alex.id);
  });

  it('resumes pre-membership invitations only against their current legacy binding', async () => {
    const f = await fixture(true);
    const link = await f.invite();
    await f.db.partnerOnboardingInvite.update({ where: { id: link.id }, data: {
      status: 'REDEEMED', clerkUserId: f.alex.id, redeemedAt: new Date(),
    } });
    expect(await f.redeem(link.id)).toMatchObject({ ok: true, resumed: true });
    expect((await requireBoundInvite(link.id, f.alex)).ok).toBe(true);
    await f.db.sponsor.update({ where: { id: f.parent.id }, data: { clerkUserId: f.sam.id } });
    expect((await f.redeem(link.id)).ok).toBe(false);
    expect((await requireBoundInvite(link.id, f.alex)).ok).toBe(false);
    expect(f.clerk.ensureSponsorRole).not.toHaveBeenCalled();
    expect(await f.reps()).toEqual([]);
  });

  it('removes a company contact through a community edit without disturbing another account', async () => {
    const f = await fixture();
    await f.redeem((await f.invite()).id);
    await f.redeem((await f.invite(f.sam.email)).id, f.sam);
    const org = await f.db.affiliateOrganization.create({ data: {
      eventId: f.first.eventId, name: 'Garden Labs', quota: 0, contactEmail: f.alex.email,
      notes: '[cos:communityPartner eventSponsorId=' + f.first.id + ']',
    } });
    await updateCommunityPartner(f.first.eventId, org.id, {
      name: 'Garden Labs', quota: 0, contactName: 'Pat', contactEmail: 'pat@example.org',
      website: null, notes: null, logoUrl: null,
    });
    expect(await f.access()).toEqual([]);
    expect(await f.access(f.sam)).toHaveLength(1);
  });

  it('uses the exact per-row erased alias to release a retained invitation grant', async () => {
    const f = await fixture();
    const link = await f.invite();
    await f.redeem(link.id);
    const alias = 'erased+' + 'a'.repeat(32);
    const contactEmail = alias + '@erased.invalid';
    const inviteEmail = alias + '.' + 'b'.repeat(16) + '@erased.invalid';
    state.alias.mockReset().mockReturnValue(inviteEmail);
    await f.db.orgPartnerContact.update({ where: { id: f.primary.id }, data: { email: contactEmail } });
    await f.db.partnerOnboardingInvite.update({ where: { id: link.id }, data: { email: inviteEmail, clerkUserId: null } });
    await f.remove();
    expect((await f.read(link.id)).status).toBe('REVOKED');
    expect(await f.access()).toEqual([]);
    expect(state.alias).toHaveBeenCalledWith(contactEmail, link.id);
  });

  it('preserves a second verified address and revokes only the removed contact’s grants across events', async () => {
    const f = await fixture(true);
    state.verified.mockResolvedValue([f.alex.email, f.sam.email.toUpperCase()]);
    for (const deal of [f.first, f.second]) await f.redeem((await f.invite(f.alex.email, deal.id)).id);
    const retained = await f.invite(f.sam.email);
    await f.redeem(retained.id, { ...f.alex, email: f.sam.email });
    await f.remove();
    expect(await f.binding()).toBe(f.alex.id);
    expect(await f.access()).toEqual([expect.objectContaining({ id: f.first.id })]);
    expect(await f.access({ ...f.alex, email: f.sam.email })).toHaveLength(2);
    expect((await f.read(retained.id)).status).toBe('REDEEMED');
  });

  it('revokes a replaced primary address when another contact takes over the primary slot', async () => {
    const f = await fixture();
    const link = await f.invite();
    await f.redeem(link.id);
    await updateOrgPartnerContact(f.parent, f.primary.id, {
      name: 'Replacement', email: 'new@example.org', isPrimary: false,
    });
    expect(await f.access()).toEqual([]);
    expect((await f.read(link.id)).status).toBe('REVOKED');
    expect((await f.db.sponsor.findUniqueOrThrow({ where: { id: f.parent.id } })).contactEmail).toBe(f.sam.email);
  });

  async function independentRegrant(previousBooth: boolean) {
    const f = await fixture();
    const pair = { eventSponsorId: f.first.id, clerkUserId: f.alex.id };
    if (previousBooth) await f.db.eventSponsorRep.create({ data: {
      ...pair, isSponsorAdmin: false, addedByUserId: 'original-staff',
    } });
    const original = await f.invite();
    expect((await f.redeem(original.id)).ok).toBe(true);
    const [rep] = await f.reps();
    const where = { id: rep.id };
    await f.db.eventSponsorRep.update({ where, data: { removedAt: new Date() } });
    const independent = await f.db.eventSponsorRep.update({ where, data: {
      removedAt: null, isSponsorAdmin: true, addedByUserId: 'new-organizer',
    } });
    return { ...f, original, independent };
  }

  async function expectOldWizardDenied(priorBooth: boolean) {
    const f = await independentRegrant(priorBooth);
    expect((await requireBoundInvite(f.original.id, f.alex)).ok).toBe(false);
    expect((await f.redeem(f.original.id)).ok).toBe(false);
    expect(await authorizePartnerLogoUpload(f.first.eventId, f.alex.id, f.alex.email)).toBeNull();
    expect(await f.access()).toHaveLength(1);
  }

  it('denies the old wizard after staff re-add an independent admin (prior absent)', async () => {
    await expectOldWizardDenied(false);
  });

  it('denies the old wizard after staff re-add an independent admin (prior booth)', async () => {
    await expectOldWizardDenied(true);
  });

  async function expectIndependentGrantPreserved(priorBooth: boolean) {
    const f = await independentRegrant(priorBooth);
    await f.remove();
    expect((await f.read(f.original.id)).status).toBe('REVOKED');
    expect(await f.reps()).toEqual([f.independent]);
    expect(await f.access()).toHaveLength(1);
  }

  it('preserves an independent re-grant after removing the old invite contact (prior absent)', async () => {
    await expectIndependentGrantPreserved(false);
  });

  it('preserves an independent re-grant after removing the old invite contact (prior booth)', async () => {
    await expectIndependentGrantPreserved(true);
  });

  async function expectFreshGrantHistory(priorBooth: boolean) {
    const f = await independentRegrant(priorBooth);
    const fresh = await f.invite(f.sam.email);
    const alias = { ...f.alex, email: f.sam.email };
    expect((await f.redeem(fresh.id, alias)).ok).toBe(true);
    expect((await f.read(f.original.id)).status).toBe('REVOKED');
    expect((await requireBoundInvite(fresh.id, alias)).ok).toBe(true);
    expect((await requireBoundInvite(f.original.id, f.alex)).ok).toBe(false);
    const log = await f.db.auditLog.findFirstOrThrow({ where: { entityId: fresh.id } });
    expect(log.diff).toMatchObject({ repId: f.independent.id, previous: 'independent' });
    expect(JSON.stringify(log.diff)).not.toContain('new-organizer');
    await f.remove();
    await f.contact('replacement@example.org');
    await f.remove(f.alternate.id);
    expect(await f.reps()).toEqual([f.independent]);
  }

  it('starts fresh history after an independent re-grant (prior absent)', async () => {
    await expectFreshGrantHistory(false);
  });

  it('starts fresh history after an independent re-grant (prior booth)', async () => {
    await expectFreshGrantHistory(true);
  });

  it('keeps the original booth operator in the receipt through overlapping invitation grants', async () => {
    const f = await fixture();
    const prior = await f.db.eventSponsorRep.create({ data: {
      clerkUserId: f.alex.id, eventSponsorId: f.first.id, addedByUserId: 'booth-organizer', isSponsorAdmin: false,
    } });
    const first = await f.invite();
    const second = await f.invite(f.sam.email);
    await f.redeem(first.id);
    await f.redeem(second.id, { ...f.alex, email: f.sam.email });
    const promoted = (await f.reps())[0];
    expect(promoted).toMatchObject({ id: prior.id, isSponsorAdmin: true, addedByUserId: null });
    const moved = await f.db.eventSponsorRep.updateMany({
      where: { id: prior.id, addedByUserId: 'booth-organizer' }, data: { addedByUserId: 'kept-account' },
    });
    expect(moved.count).toBe(0);
    for (const link of [first, second]) {
      const log = await f.db.auditLog.findFirstOrThrow({ where: { entityId: link.id } });
      expect(log.diff).toMatchObject({ repId: prior.id, previous: 'booth', boothOperator: 'booth-organizer' });
      expect(JSON.stringify(log.diff)).not.toContain(f.alex.email);
    }
    await f.remove();
    expect(await f.reps()).toEqual([promoted]);
    await f.contact('replacement@example.org');
    await f.remove(f.alternate.id);
    expect(await f.reps()).toEqual([prior]);
  });

  it('keeps a pre-existing staff-assigned admin byte-for-byte unchanged', async () => {
    const f = await fixture();
    const prior = await f.db.eventSponsorRep.create({ data: {
      clerkUserId: f.alex.id, eventSponsorId: f.first.id, addedByUserId: 'staff', isSponsorAdmin: true,
    } });
    const link = await f.invite();
    expect((await f.redeem(link.id)).ok).toBe(true);
    expect((await requireBoundInvite(link.id, f.alex)).ok).toBe(true);
    expect(await f.reps()).toEqual([prior]);
    await f.remove();
    expect(await f.reps()).toEqual([prior]);
  });

  it('isolates malformed receipts for other reps on the same sponsorship', async () => {
    const f = await fixture();
    const first = await f.invite();
    const second = await f.invite(f.sam.email);
    await f.redeem(first.id);
    await f.redeem(second.id, f.sam);
    const otherRep = (await f.reps()).find(r => r.clerkUserId === f.sam.id);
    await f.db.auditLog.updateMany({ where: { entityId: second.id }, data: { diff: { repId: otherRep!.id } } });
    await f.remove();
    expect(await f.access()).toEqual([]);
    expect(await f.access(f.sam)).toHaveLength(1);
  });

  afterEach(() => vi.unstubAllEnvs());

  function erase(db: DataSubjectTransactionalDb, subjectEmail: string) {
    vi.stubEnv('DATA_SUBJECT_ERASURE_KEY', '71'.repeat(32));
    return eraseDataSubject(db, { subjectEmail, requestedByClerkId: 'admin_proof', confirm: true });
  }

  it('retires a detached invitation before the next signed-in portal action, preserving peers and unrelated grants', async () => {
    const f = await fixture();
    const link = await f.invite();
    const peer = await f.invite(f.sam.email);
    await f.redeem(link.id);
    await f.redeem(peer.id, f.sam);
    const outside = await f.db.eventSponsorRep.create({ data: {
      eventSponsorId: f.second.id, clerkUserId: f.alex.id, isSponsorAdmin: true,
    } });
    const action = () => toggleBenefitAction(f.first.id, 'benefit', true);
    state.benefit.mockClear();
    expect((await action()).success).toBe(true);
    const erased = await erase(f.db, f.alex.email);
    expect(erased.status).toBe('COMPLETED');
    const detached = await f.read(link.id);
    expect(detached.clerkUserId).toBeNull();
    expect(detached.email).not.toBe(f.alex.email);
    expect((await action()).success).toBe(false);
    expect(state.benefit).toHaveBeenCalledTimes(1);
    expect(await f.access()).toEqual([expect.objectContaining({ id: f.second.id })]);
    expect(await f.access(f.sam)).toEqual([expect.objectContaining({ id: f.first.id })]);
    expect(await f.db.eventSponsorRep.findUnique({ where: { id: outside.id } })).toEqual(outside);
    const retained = await f.reps();
    expect(retained.find(r => r.clerkUserId === f.alex.id)?.removedAt).toBeInstanceOf(Date);
    expect((await erase(f.db, f.alex.email)).alreadyErased).toBe(true);
    expect(await f.reps()).toEqual(retained);
  });

  it('restores booth provenance when erasure detaches the last of two invitation grants', async () => {
    const f = await fixture();
    const booth = await f.db.eventSponsorRep.create({ data: {
      eventSponsorId: f.first.id, clerkUserId: f.alex.id, addedByUserId: 'staff',
    } });
    await f.redeem((await f.invite()).id);
    await f.redeem((await f.invite(f.sam.email)).id, { ...f.alex, email: f.sam.email });
    await erase(f.db, f.alex.email);
    expect(await f.access()).toHaveLength(1);
    await erase(f.db, f.sam.email);
    expect(await f.access()).toEqual([]);
    expect(await f.reps()).toEqual([booth]);
  });

  it('does not downgrade a pre-existing administrator on erasure', async () => {
    const f = await fixture();
    const independent = await f.db.eventSponsorRep.create({ data: {
      eventSponsorId: f.first.id, clerkUserId: f.alex.id, isSponsorAdmin: true,
    } });
    await f.redeem((await f.invite()).id);
    await erase(f.db, f.alex.email);
    expect(await f.reps()).toEqual([independent]);
  });

  it('retires a grant missed by an older writer when erasure detaches a previously revoked invitation', async () => {
    const f = await fixture();
    const link = await f.invite();
    await f.redeem(link.id);
    await f.db.partnerOnboardingInvite.update({ where: { id: link.id }, data: { status: 'REVOKED', revokedAt: new Date() } });
    await erase(f.db, f.alex.email);
    expect((await f.read(link.id)).clerkUserId).toBeNull();
    expect(await f.access()).toEqual([]);
  });

  it('does not release the same receipt twice after a later independent assignment', async () => {
    const f = await fixture();
    const link = await f.invite();
    await f.redeem(link.id);
    await f.remove();
    const [removed] = await f.reps();
    const independent = await f.db.eventSponsorRep.update({ where: { id: removed.id }, data: { removedAt: null } });
    await erase(f.db, f.alex.email);
    expect(await f.reps()).toEqual([independent]);
  });

  it('refuses to retire a receipt without both membership writes and the transaction clock', async () => {
    const f = await fixture();
    const link = await f.invite();
    await f.redeem(link.id);
    await f.db.$transaction(async tx => {
      const delegates = { auditLog: tx.auditLog, partnerOnboardingInvite: tx.partnerOnboardingInvite };
      const revoked = [{ id: link.id, eventSponsorId: f.first.id }];
      const message = 'Incomplete sponsor release transaction';
      await expect(releaseSponsorMemberships({ ...delegates, $queryRaw: tx.$queryRaw }, revoked)).rejects.toThrow(message);
      await expect(releaseSponsorMemberships({ ...delegates, eventSponsorRep: tx.eventSponsorRep }, revoked)).rejects.toThrow(message);
      expect(await tx.auditLog.count({ where: { entityId: link.id, action: 'sponsor.invitation_released' } })).toBe(0);
    });
    expect(await f.access()).toHaveLength(1);
  });

  it('rolls back erasure of the contact and invitation on a failed grant release', async () => {
    const f = await fixture();
    const link = await f.invite();
    await f.redeem(link.id);
    const failed = f.db.$extends({ query: { eventSponsorRep: {
      async updateMany() { throw new Error('internal release failure'); },
    } } });
    await expect(erase(failed as unknown as DataSubjectTransactionalDb, f.alex.email)).rejects.toThrow('ERASURE_FAILED');
    expect(await f.read(link.id)).toMatchObject({ clerkUserId: f.alex.id, email: f.alex.email });
    expect((await f.db.orgPartnerContact.findUniqueOrThrow({ where: { id: f.primary.id } })).email).toBe(f.alex.email);
    expect(await f.access()).toHaveLength(1);
  });

  const blocked = { success: false, error: 'This contact has access at another event. Ask an organizer to make this change.' };
  it('blocks wizard deletion across sponsorships but allows organizer removal after onboarding', async () => {
    const f = await fixture();
    const wizard = await f.invite();
    const sibling = await f.invite(f.sam.email, f.second.id);
    await f.redeem(wizard.id);
    await f.redeem(sibling.id, f.sam);
    await f.db.partnerOnboardingInvite.update({ where: { id: sibling.id }, data: { wizardStep: 'complete', completedAt: new Date() } });
    expect(await deleteOnboardingContactAction(wizard.id, f.alternate.id)).toEqual(blocked);
    expect(await f.access(f.sam)).toHaveLength(1);
    expect((await f.read(sibling.id)).status).toBe('REDEEMED');
    await f.remove(f.alternate.id);
    expect(await f.access(f.sam)).toEqual([]);
    expect(await f.access()).toHaveLength(1);
  });

  it('blocks a wizard from releasing a sibling grant detached by an older writer', async () => {
    const f = await fixture();
    const wizard = await f.invite();
    const sibling = await f.invite(f.sam.email, f.second.id);
    await f.redeem(wizard.id);
    await f.redeem(sibling.id, f.sam);
    const alias = 'erased+' + 'c'.repeat(32);
    const contact = alias + '@erased.invalid';
    const invite = alias + '.' + 'd'.repeat(16) + '@erased.invalid';
    state.alias.mockReset().mockReturnValue(invite);
    await f.db.orgPartnerContact.update({ where: { id: f.alternate.id }, data: { email: contact } });
    await f.db.partnerOnboardingInvite.update({ where: { id: sibling.id }, data: { email: invite, clerkUserId: null } });
    expect(await deleteOnboardingContactAction(wizard.id, f.alternate.id)).toEqual(blocked);
    expect(await f.access(f.sam)).toHaveLength(1);
    expect((await f.read(sibling.id)).status).toBe('REDEEMED');
    await f.remove(f.alternate.id);
    expect(await f.access(f.sam)).toEqual([]);
  });

  it('rolls back primary replacement and all contact changes when the old address manages a sibling event', async () => {
    const f = await fixture();
    const wizard = await f.invite(f.sam.email);
    await f.redeem(wizard.id, f.sam);
    state.actor = f.sam;
    await f.redeem((await f.invite(f.alex.email, f.second.id)).id);
    expect(await updateOnboardingContactAction(wizard.id, f.primary.id, {
      name: 'Replacement', email: 'change@example.org', isPrimary: true, role: 'OTHER',
    })).toEqual(blocked);
    expect((await f.db.sponsor.findUniqueOrThrow({ where: { id: f.parent.id } })).contactEmail).toBe(f.alex.email);
    expect(await f.db.orgPartnerContact.findUnique({ where: { id: f.primary.id } })).toMatchObject({ email: f.alex.email, isPrimary: true });
    expect(await f.access()).toHaveLength(1);
  });

  it('protects a sibling legacy grant on embedded primary replacement', async () => {
    const f = await fixture(true);
    await f.db.orgPartnerContact.deleteMany({ where: { sponsorId: f.parent.id } });
    const wizard = await f.invite();
    await f.redeem(wizard.id);
    expect(await addOnboardingContactAction(wizard.id, {
      name: 'New primary', email: 'other@example.org', isPrimary: true, role: 'OTHER',
    })).toEqual(blocked);
    expect(await f.binding()).toBe(f.alex.id);
    expect(await f.access()).toHaveLength(2);
    expect(await f.db.orgPartnerContact.count({ where: { sponsorId: f.parent.id } })).toBe(0);
  });

  it('permits same-event contact changes and deletion of a duplicate sibling email', async () => {
    const f = await fixture();
    const wizard = await f.invite();
    await f.redeem(wizard.id);
    await f.redeem((await f.invite(f.sam.email)).id, f.sam);
    expect(await deleteOnboardingContactAction(wizard.id, f.alternate.id)).toEqual({ success: true });
    expect(await f.access(f.sam)).toEqual([]);
    await f.contact(f.sam.email);
    const duplicate = await f.contact(f.sam.email.toUpperCase());
    await f.redeem((await f.invite(f.sam.email, f.second.id)).id, f.sam);
    expect(await deleteOnboardingContactAction(wizard.id, duplicate.id)).toEqual({ success: true });
    expect(await f.access(f.sam)).toHaveLength(1);
  });
});
