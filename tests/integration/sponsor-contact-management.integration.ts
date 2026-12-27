/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';

type User = { id: string; email: string; role?: string };
const state = vi.hoisted(() => ({
  db: undefined as unknown, actor: null as { id: string; email: string; role?: string } | null,
  owners: vi.fn(async (_email: string): Promise<string[]> => []), verified: vi.fn(), refresh: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.db; } }));
vi.mock('@/lib/auth', () => ({
  getCurrentUser: async () => state.actor,
  requirePageActor: async () => {
    if (!state.actor) throw new Error('Sign in');
    return state.actor;
  },
}));
vi.mock('@/lib/identity/provider', () => ({
  findVerifiedEmailsForUser: state.verified, findUserIdsWithVerifiedEmail: state.owners,
}));
vi.mock('@/lib/activity-write-server', () => ({ recordActivity: vi.fn() }));
vi.mock('@/lib/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: state.refresh }));

import {
  addSponsorContactAction, removeSponsorContactAction as removeAsSeen, updateSponsorContactAction as updateAsSeen,
} from '@/app/(public)/sponsor/[eventSponsorId]/contacts-actions';
import { listSponsorBriefContacts, sponsorBriefAccess } from '@/lib/sponsor-brief-access';
import { addOrgPartnerContact, primaryFromSponsor, PRIMARY_CONTACTS_SELECT } from '@/lib/org-partner-contacts';
import { ONLY_CONTACT_DELETE_ERROR } from '@/lib/org-partner-contacts-core';
import { createPrismaPartnerOnboardingPorts, redeemPartnerOnboardingInviteWith } from '@/lib/partner-onboarding-server';
import { sponsorAccessForUser } from '@/lib/sponsor-access';

const unavailable = { success: false, error: 'Contact management is unavailable. Refresh your sponsorship and try again.' };
const refused = { success: false, error: 'This contact can’t be added here. Ask the event organizer to add them.' };
const sharedPrimary = { success: false, error: 'Ask an organizer to change the primary contact for a company with multiple sponsorships.' };
const missing = { success: false, error: 'That contact is no longer on file. Refresh and try again.' };
const person = (): User => ({ id: randomUUID(), email: randomUUID() + '@example.org' });
const fields = (email: string, isPrimary = false) => ({ name: 'Riley', email, role: 'MARKETING', isPrimary });
// The panel sends the address it displayed. These act as an administrator
// whose page is current; the stale-page cases call the actions directly.
type Rows = { orgPartnerContact: { findUnique(q: { where: { id: string } }): Promise<{ email: string } | null> } };
const shownNow = async (id: string) =>
  (await (state.db as Rows).orgPartnerContact.findUnique({ where: { id } }))?.email ?? 'nobody@example.org';
const removeSponsorContactAction = async (eventSponsorId: string, id: string) =>
  removeAsSeen(eventSponsorId, id, await shownNow(id));
const updateSponsorContactAction = async (eventSponsorId: string, id: string, input: ReturnType<typeof fields>) =>
  updateAsSeen(eventSponsorId, id, input, await shownNow(id));

describeWithPostgres('sponsor dashboard contact management (#876)', getDb => {
  async function fixture() {
    const db = getDb().client;
    state.db = db;
    state.refresh.mockClear();
    const alex = person();
    const sam = person();
    state.actor = alex;
    state.owners.mockReset().mockResolvedValue([]);
    state.verified.mockReset().mockImplementation(async (id: string) => [id === sam.id ? sam.email : alex.email]);
    const tier = await db.sponsorTier.create({ data: { name: 'Partner', price: 0, benefits: [], logoSize: 'small' } });
    async function company(owner: User) {
      const sponsor = await db.sponsor.create({ data: {
        companyName: 'Garden Labs', contactName: 'Owner', contactEmail: owner.email,
      } });
      const parent = { kind: 'sponsor' as const, id: sponsor.id };
      const contact = async (email: string) => (await addOrgPartnerContact(parent, { name: 'Contact', email })).contact;
      const deal = async () => {
        const event = await db.event.create({ data: {
          slug: randomUUID(), name: 'Event', timezone: 'UTC', startDate: new Date(), endDate: new Date(),
        } });
        return db.eventSponsor.create({ data: { eventId: event.id, sponsorId: sponsor.id, tierId: tier.id } });
      };
      return { sponsor, contact, deal, primary: await contact(owner.email) };
    }
    const garden = await company(alex);
    const first = await garden.deal();
    const second = await garden.deal();
    const ports = createPrismaPartnerOnboardingPorts({
      clerk: {
        ensureSponsorRole: vi.fn(), findUserByEmail: vi.fn(), createSignInToken: vi.fn(),
        revokeSignInToken: vi.fn(), revokeInvitation: vi.fn(), createInvitation: vi.fn(),
      },
      sendExistingUserEmail: vi.fn(), isEnabled: () => true, origin: () => 'https://example.org',
    });
    const invite = (user: User, eventSponsorId = first.id, sponsorId = garden.sponsor.id) =>
      db.partnerOnboardingInvite.create({ data: {
        sponsorId, eventSponsorId, issuedByUserId: randomUUID(), email: user.email,
        clerkKind: 'INVITATION', expiresAt: new Date(Date.now() + 600000),
      } });
    // Onboard through the real redemption path so removal has a grant to release.
    const onboard = async (user: User, eventSponsorId = first.id, sponsorId = garden.sponsor.id) => {
      const row = await invite(user, eventSponsorId, sponsorId);
      expect((await redeemPartnerOnboardingInviteWith(ports, {
        inviteId: row.id, sessionUserId: user.id, sessionEmail: user.email, ticketPresented: false, role: 'speaker',
      })).ok).toBe(true);
      return row;
    };
    const alexInvite = await onboard(alex);
    const access = (user: User) => sponsorAccessForUser(user.id, user.email);
    const contacts = (sponsorId = garden.sponsor.id) => db.orgPartnerContact.findMany({
      where: { sponsorId }, orderBy: { createdAt: 'asc' },
    });
    const snapshot = async () => ({
      contacts: await contacts(),
      sponsor: await db.sponsor.findUniqueOrThrow({ where: { id: garden.sponsor.id } }),
      invites: await db.partnerOnboardingInvite.findMany({ orderBy: { id: 'asc' } }),
      reps: await db.eventSponsorRep.findMany({ orderBy: { id: 'asc' } }),
      audit: await db.auditLog.count(),
    });
    return { db, alex, sam, garden, first, second, company, invite, onboard, alexInvite, access, contacts, snapshot };
  }

  it('adds, edits and removes contacts without minting an invitation, membership or binding', async () => {
    const f = await fixture();
    const before = await f.snapshot();
    const added = await addSponsorContactAction(f.first.id, fields(' ' + f.sam.email.toUpperCase() + ' '));
    expect(added).toEqual({ success: true, warning: null });
    const [, row] = await f.contacts();
    expect(row).toMatchObject({ name: 'Riley', email: f.sam.email, role: 'MARKETING', isPrimary: false });
    // The new contact's own account, signing in fresh, opens nothing.
    expect(await f.access(f.sam)).toEqual([]);
    state.actor = f.sam;
    expect(await addSponsorContactAction(f.first.id, fields(person().email))).toEqual(unavailable);
    state.actor = f.alex;
    let after = await f.snapshot();
    expect({ ...after, contacts: before.contacts }).toEqual(before);

    expect(await updateSponsorContactAction(f.first.id, row.id, { ...fields(f.sam.email), name: 'Sam', role: 'BILLING' }))
      .toEqual({ success: true, warning: null });
    expect((await f.contacts())[1]).toMatchObject({ id: row.id, name: 'Sam', role: 'BILLING', email: f.sam.email });
    expect(await removeSponsorContactAction(f.first.id, row.id)).toEqual({ success: true, warning: null });
    after = await f.snapshot();
    expect(after).toEqual(before);
    expect(await f.access(f.alex)).toHaveLength(1);
    expect(state.refresh).toHaveBeenCalledWith('/sponsor/' + f.first.id);
  });

  it('ends an invited contact’s access on removal and keeps unrelated companies and accounts', async () => {
    const f = await fixture();
    const samContact = await f.garden.contact(f.sam.email);
    const samInvite = await f.onboard(f.sam);
    const other = await f.company(f.sam);
    const otherDeal = await other.deal();
    await f.onboard(f.sam, otherDeal.id, other.sponsor.id);
    expect(await f.access(f.sam)).toHaveLength(2);

    expect(await removeSponsorContactAction(f.first.id, samContact.id)).toEqual({ success: true, warning: null });
    // A fresh sign-in resolves grants again: only the other company remains.
    expect(await f.access(f.sam)).toEqual([expect.objectContaining({ id: otherDeal.id })]);
    expect(await f.db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: samInvite.id } }))
      .toMatchObject({ status: 'REVOKED', revokedAt: expect.any(Date) });
    expect(await f.db.eventSponsorRep.findUniqueOrThrow({
      where: { eventSponsorId_clerkUserId: { eventSponsorId: f.first.id, clerkUserId: f.sam.id } },
    })).toMatchObject({ removedAt: expect.any(Date) });
    state.actor = f.sam;
    expect(await addSponsorContactAction(f.first.id, fields(person().email))).toEqual(unavailable);
    expect(await addSponsorContactAction(otherDeal.id, fields(person().email))).toMatchObject({ success: true });
    expect(await f.access(f.alex)).toHaveLength(1);
    expect((await f.db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: f.alexInvite.id } })).status).toBe('REDEEMED');
  });

  it('ends the old account’s access when its email is replaced, and grants the new address nothing', async () => {
    const f = await fixture();
    const samContact = await f.garden.contact(f.sam.email);
    await f.onboard(f.sam);
    const next = person();
    expect(await updateSponsorContactAction(f.first.id, samContact.id, fields(next.email))).toMatchObject({ success: true });
    expect(await f.access(f.sam)).toEqual([]);
    expect(await f.access(next)).toEqual([]);
    state.actor = f.sam;
    expect(await removeSponsorContactAction(f.first.id, samContact.id)).toEqual(unavailable);
    expect((await f.contacts()).map(c => c.email)).toEqual([f.alex.email, next.email]);
  });

  it('preserves sibling broadcast and Morning Brief recipients for an event-local editor (#925)', async () => {
    const f = await fixture();
    const other = await f.garden.contact(f.sam.email);
    await f.onboard(f.sam);
    await f.onboard(f.alex, f.second.id);
    state.actor = f.sam;
    state.owners.mockImplementation(async email => email === f.alex.email ? [f.alex.id] : []);
    expect((await f.access(f.sam)).map(row => row.id)).toEqual([f.first.id]);
    const checkRecipients = async () => {
      const row = await f.db.eventSponsor.findUniqueOrThrow({
        where: { id: f.second.id },
        select: { sponsor: { select: { contactEmail: true, contactName: true, ...PRIMARY_CONTACTS_SELECT } } },
      });
      expect(primaryFromSponsor(row.sponsor).email).toBe(f.alex.email);
      const recipient = { clerkUserId: f.alex.id, email: f.alex.email };
      expect(await listSponsorBriefContacts(f.second.eventId))
        .toEqual([expect.objectContaining(recipient)]);
      expect(await sponsorBriefAccess(f.second.eventId, recipient, true))
        .toEqual([expect.objectContaining({ id: f.second.id })]);
    };
    await checkRecipients();
    expect(await updateSponsorContactAction(f.first.id, other.id, fields(f.sam.email, true))).toEqual(sharedPrimary);
    await checkRecipients();
  });

  it('protects the shared primary from direct edits and automatic promotion (#925)', async () => {
    const f = await fixture();
    const other = await f.garden.contact(f.sam.email);
    const lead = f.garden.primary.id;
    const before = await f.snapshot();
    expect(await addSponsorContactAction(f.first.id, fields(person().email, true))).toEqual(sharedPrimary);
    expect(await updateSponsorContactAction(f.first.id, other.id, fields(f.sam.email, true))).toEqual(sharedPrimary);
    expect(await updateSponsorContactAction(f.first.id, lead, fields(person().email, true))).toEqual(sharedPrimary);
    expect(await updateSponsorContactAction(f.first.id, lead, fields(f.alex.email, false))).toEqual(sharedPrimary);
    expect(await removeSponsorContactAction(f.first.id, lead)).toEqual(sharedPrimary);
    expect(await f.snapshot()).toEqual(before);
    expect(await updateSponsorContactAction(f.first.id, lead, fields(f.alex.email.toUpperCase(), true)))
      .toMatchObject({ success: true });
  });

  it('keeps the last contact, promotes a replacement primary and syncs the legacy fields', async () => {
    const f = await fixture();
    await f.db.eventSponsor.delete({ where: { id: f.second.id } });
    const only = { success: false, error: ONLY_CONTACT_DELETE_ERROR };
    expect(await removeSponsorContactAction(f.first.id, f.garden.primary.id)).toEqual(only);
    expect(await f.contacts()).toHaveLength(1);
    const next = person();
    expect(await addSponsorContactAction(f.first.id, fields(next.email, true))).toMatchObject({ success: true });
    let rows = await f.contacts();
    expect(rows.map(c => c.isPrimary)).toEqual([false, true]);
    expect(await f.db.sponsor.findUniqueOrThrow({ where: { id: f.garden.sponsor.id } }))
      .toMatchObject({ contactName: 'Riley', contactEmail: next.email });
    // Removing the new primary hands the slot back and rewrites the legacy pair.
    expect(await removeSponsorContactAction(f.first.id, rows[1].id)).toMatchObject({ success: true });
    rows = await f.contacts();
    expect(rows).toEqual([expect.objectContaining({ id: f.garden.primary.id, isPrimary: true })]);
    expect(await f.db.sponsor.findUniqueOrThrow({ where: { id: f.garden.sponsor.id } }))
      .toMatchObject({ contactName: 'Contact', contactEmail: f.alex.email });
    expect(await removeSponsorContactAction(f.first.id, rows[0].id)).toEqual(only);
  });

  it('denies another company’s sponsorship and a forged contact id', async () => {
    const f = await fixture();
    const other = await f.company(f.sam);
    const otherDeal = await other.deal();
    const before = await f.contacts(other.sponsor.id);
    expect(await addSponsorContactAction(otherDeal.id, fields(person().email))).toEqual(unavailable);
    expect(await updateSponsorContactAction(otherDeal.id, other.primary.id, fields(person().email))).toEqual(unavailable);
    expect(await removeSponsorContactAction(otherDeal.id, other.primary.id)).toEqual(unavailable);
    // Own sponsorship, another company's contact id.
    expect(await updateSponsorContactAction(f.first.id, other.primary.id, fields(person().email))).toEqual(missing);
    expect(await removeSponsorContactAction(f.first.id, other.primary.id)).toEqual(missing);
    expect(await removeSponsorContactAction(f.first.id, 'x'.repeat(129))).toEqual(missing);
    expect(await f.contacts(other.sponsor.id)).toEqual(before);
    expect(await f.contacts()).toHaveLength(1);
    // Administrator of one sponsorship only: the sibling event is not theirs to use.
    expect(await addSponsorContactAction(f.second.id, fields(person().email))).toEqual(unavailable);
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it('rechecks membership on every action', async () => {
    const f = await fixture();
    const before = await f.snapshot();
    const denied = async () => {
      expect(await addSponsorContactAction(f.first.id, fields(person().email))).toEqual(unavailable);
      expect(await updateSponsorContactAction(f.first.id, f.garden.primary.id, fields(person().email))).toEqual(unavailable);
      expect(await removeSponsorContactAction(f.first.id, f.garden.primary.id)).toEqual(unavailable);
      expect(await f.snapshot()).toEqual(before);
    };
    state.actor = null;
    await denied();
    // A site role, a booth assignment and a company binding are not membership.
    const sam = { ...f.sam, role: 'admin' };
    state.actor = sam;
    await denied();
    const rep = await f.db.eventSponsorRep.create({ data: { eventSponsorId: f.first.id, clerkUserId: sam.id } });
    const base = await f.snapshot();
    const still = async () => {
      expect(await addSponsorContactAction(f.first.id, fields(person().email))).toEqual(unavailable);
      expect(await f.contacts()).toEqual(base.contacts);
    };
    await still();
    await f.db.eventSponsorRep.update({ where: { id: rep.id }, data: { isSponsorAdmin: true } });
    await f.db.event.update({ where: { id: f.first.eventId }, data: { demoMode: true } });
    await still();
    await f.db.event.update({ where: { id: f.first.eventId }, data: { demoMode: false } });
    const added = person();
    expect(await addSponsorContactAction(f.first.id, fields(added.email))).toMatchObject({ success: true });
    await f.db.eventSponsorRep.update({ where: { id: rep.id }, data: { removedAt: new Date() } });
    const row = (await f.contacts())[1];
    expect(await removeSponsorContactAction(f.first.id, row.id)).toEqual(unavailable);
    expect(await f.contacts()).toHaveLength(2);
  });

  it('lets an administrator end their own access, then refuses their next action', async () => {
    const f = await fixture();
    await f.db.eventSponsor.delete({ where: { id: f.second.id } });
    const keep = await f.garden.contact(person().email);
    expect(await removeSponsorContactAction(f.first.id, f.garden.primary.id)).toMatchObject({ success: true });
    expect(await f.access(f.alex)).toEqual([]);
    expect(await addSponsorContactAction(f.first.id, fields(f.alex.email))).toEqual(unavailable);
    expect(await f.contacts()).toEqual([expect.objectContaining({ id: keep.id, isPrimary: true })]);
  });

  it('leaves exactly one primary when both contacts are removed at once', async () => {
    const f = await fixture();
    await f.db.eventSponsor.delete({ where: { id: f.second.id } });
    const second = await f.garden.contact(person().email);
    const results = await Promise.all([
      removeSponsorContactAction(f.first.id, f.garden.primary.id),
      removeSponsorContactAction(f.first.id, second.id),
    ]);
    expect(results.filter(r => r.success)).toHaveLength(1);
    const rows = await f.contacts();
    expect(rows).toHaveLength(1);
    expect(rows[0].isPrimary).toBe(true);
    expect((await f.db.sponsor.findUniqueOrThrow({ where: { id: f.garden.sponsor.id } })).contactEmail).toBe(rows[0].email);
  });

  it('refuses a contact who holds access at a sibling event and changes nothing', async () => {
    const f = await fixture();
    const samContact = await f.garden.contact(f.sam.email);
    const sibling = await f.onboard(f.sam, f.second.id);
    await f.db.partnerOnboardingInvite.update({ where: { id: sibling.id }, data: { wizardStep: 'complete', completedAt: new Date() } });
    const before = await f.snapshot();
    const blocked = { success: false, error: 'This contact has access at another event. Ask an organizer to make this change.' };
    expect(await removeSponsorContactAction(f.first.id, samContact.id)).toEqual(blocked);
    expect(await updateSponsorContactAction(f.first.id, samContact.id, fields(person().email))).toEqual(blocked);
    expect(await f.snapshot()).toEqual(before);
    expect(await f.access(f.sam)).toEqual([expect.objectContaining({ id: f.second.id })]);
  });

  it('refuses an address that a live invitation would turn into access', async () => {
    const f = await fixture();
    const stray = person();
    // An older writer could leave a pending link behind for an address off the record.
    const pending = await f.invite(stray);
    const other = await f.garden.contact(person().email);
    const before = await f.snapshot();
    expect(await addSponsorContactAction(f.first.id, fields(stray.email))).toEqual(refused);
    expect(await updateSponsorContactAction(f.first.id, other.id, fields(stray.email.toUpperCase()))).toEqual(refused);
    expect(await f.snapshot()).toEqual(before);
    await f.db.partnerOnboardingInvite.update({ where: { id: pending.id }, data: { status: 'REVOKED', revokedAt: new Date() } });
    expect(await addSponsorContactAction(f.first.id, fields(stray.email))).toMatchObject({ success: true });
    expect(await f.access(stray)).toEqual([]);
  });

  it('refuses an address that would revive a company account binding', async () => {
    const f = await fixture();
    const legacy = person();
    await f.db.sponsor.update({ where: { id: f.garden.sponsor.id }, data: { clerkUserId: legacy.id } });
    state.verified.mockImplementation(async (id: string) => [id === legacy.id ? legacy.email : f.alex.email]);
    expect(await f.access(legacy)).toEqual([]);
    const before = await f.snapshot();
    expect(await addSponsorContactAction(f.first.id, fields(legacy.email))).toEqual(refused);
    expect(await updateSponsorContactAction(f.first.id, f.garden.primary.id, fields(legacy.email, true))).toEqual(refused);
    expect(await f.snapshot()).toEqual(before);
    expect(await f.access(legacy)).toEqual([]);
    state.verified.mockRejectedValue(new Error('provider down'));
    expect(await addSponsorContactAction(f.first.id, fields(person().email))).toEqual(refused);
    expect(await f.snapshot()).toEqual(before);
  });

  it('does not trust a verified-address snapshot that became stale before commit (#926)', async () => {
    const f = await fixture();
    const legacy = person();
    const proposed = person().email;
    await f.db.sponsor.update({ where: { id: f.garden.sponsor.id }, data: { clerkUserId: legacy.id } });
    const before = await f.snapshot();
    let primary = legacy.email;
    state.verified.mockClear();
    state.verified.mockImplementation(async (id: string) => {
      if (id !== legacy.id) return [f.alex.email];
      const snapshot = [primary];
      // Simulate verification after the provider took its snapshot, before the writer resumes.
      primary = proposed;
      return snapshot;
    });
    const result = await addSponsorContactAction(f.first.id, fields(proposed));
    // The fixed writer never needs the snapshot. Also cover a later change of primary.
    primary = proposed;
    const fresh = await f.access({ id: legacy.id, email: primary });
    expect(fresh).toEqual([]);
    expect(result).toEqual(refused);
    expect(state.verified).not.toHaveBeenCalled();
    expect(await f.snapshot()).toEqual(before);
  });

  it('cannot seed future legacy access even before the mailbox is verified (#926)', async () => {
    const f = await fixture();
    const legacy = person();
    const future = person().email;
    const other = await f.garden.contact(f.sam.email);
    await f.db.sponsor.update({ where: { id: f.garden.sponsor.id }, data: { clerkUserId: legacy.id } });
    state.verified.mockResolvedValue([legacy.email]);
    const before = await f.snapshot();
    expect(await addSponsorContactAction(f.first.id, fields(future))).toEqual(refused);
    expect(await updateSponsorContactAction(f.first.id, other.id, fields(future))).toEqual(refused);
    expect(state.verified).not.toHaveBeenCalled();
    expect(await f.snapshot()).toEqual(before);
    state.verified.mockRejectedValue(new Error('provider down'));
    expect(await removeSponsorContactAction(f.first.id, other.id)).toEqual(unavailable);
    expect(await f.snapshot()).toEqual(before);
    state.verified.mockResolvedValue([future, legacy.email]);
    expect(await f.access({ ...legacy, email: future })).toEqual([]);
    expect(await updateSponsorContactAction(f.first.id, other.id, fields(f.sam.email.toUpperCase())))
      .toMatchObject({ success: true });
    expect(await removeSponsorContactAction(f.first.id, other.id)).toMatchObject({ success: true });
    expect((await f.db.sponsor.findUniqueOrThrow({ where: { id: f.garden.sponsor.id } })).clerkUserId).toBe(legacy.id);
  });

  it('refuses the bound account’s primary mailbox when only its secondary is on the record', async () => {
    const f = await fixture();
    const legacy = person();
    const secondary = person().email;
    await f.db.sponsor.update({ where: { id: f.garden.sponsor.id }, data: { clerkUserId: legacy.id } });
    await f.garden.contact(secondary);
    state.verified.mockImplementation(async (id: string) => id === legacy.id ? [legacy.email, secondary] : [f.alex.email]);
    // The portal reads the primary mailbox, which is not a contact, so the binding opens nothing.
    expect(await f.access(legacy)).toEqual([]);
    const before = await f.snapshot();
    expect(await addSponsorContactAction(f.first.id, fields(legacy.email))).toEqual(refused);
    expect(await updateSponsorContactAction(f.first.id, f.garden.primary.id, fields(legacy.email, true))).toEqual(refused);
    expect(await f.snapshot()).toEqual(before);
    expect(await f.access(legacy)).toEqual([]);
  });

  it('ignores an expired pending invitation but not an expired redeemed one', async () => {
    const f = await fixture();
    const lapsed = person();
    const held = person();
    const past = new Date(Date.now() - 60000);
    const pending = await f.invite(lapsed);
    await f.db.partnerOnboardingInvite.update({ where: { id: pending.id }, data: { expiresAt: past } });
    const redeemed = await f.invite(held);
    await f.db.partnerOnboardingInvite.update({
      where: { id: redeemed.id }, data: { status: 'REDEEMED', redeemedAt: past, clerkUserId: held.id, expiresAt: past },
    });
    expect(await addSponsorContactAction(f.first.id, fields(lapsed.email))).toMatchObject({ success: true });
    expect(await f.access(lapsed)).toEqual([]);
    expect(await addSponsorContactAction(f.first.id, fields(held.email))).toEqual(refused);
    expect((await f.contacts()).map(c => c.email)).toEqual([f.alex.email, lapsed.email]);
  });

  it('leaves a sibling event’s outstanding invitation to an organizer', async () => {
    const f = await fixture();
    const samContact = await f.garden.contact(f.sam.email);
    const sibling = await f.invite(f.sam, f.second.id);
    const before = await f.snapshot();
    const blocked = { success: false, error: 'This contact has access at another event. Ask an organizer to make this change.' };
    expect(await removeSponsorContactAction(f.first.id, samContact.id)).toEqual(blocked);
    expect(await updateSponsorContactAction(f.first.id, samContact.id, fields(person().email))).toEqual(blocked);
    expect(await f.snapshot()).toEqual(before);
    // A name or role edit leaves the address, and so the invitation, alone.
    expect(await updateSponsorContactAction(f.first.id, samContact.id, { ...fields(f.sam.email), name: 'Sam' }))
      .toMatchObject({ success: true });
    expect((await f.db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: sibling.id } })).status).toBe('PENDING');
    // Once that link has lapsed there is nothing at the sibling event to protect.
    await f.db.partnerOnboardingInvite.update({ where: { id: sibling.id }, data: { expiresAt: new Date(Date.now() - 60000) } });
    expect(await removeSponsorContactAction(f.first.id, samContact.id)).toMatchObject({ success: true });
  });

  it('leaves a bound account’s mailbox alone while the company has a sibling event', async () => {
    const f = await fixture();
    const legacy = person();
    const secondary = person().email;
    const verified = async (id: string) => id === legacy.id ? [legacy.email, secondary] : [f.alex.email];
    state.verified.mockImplementation(verified);
    const row = await f.garden.contact(legacy.email);
    await f.garden.contact(secondary);
    await f.db.sponsor.update({ where: { id: f.garden.sponsor.id }, data: { clerkUserId: legacy.id } });
    // Company-wide access through the binding covers both events.
    expect(await f.access(legacy)).toHaveLength(2);
    const before = await f.snapshot();
    const blocked = { success: false, error: 'This contact has access at another event. Ask an organizer to make this change.' };
    expect(await removeSponsorContactAction(f.first.id, row.id)).toEqual(blocked);
    expect(await updateSponsorContactAction(f.first.id, row.id, fields(person().email))).toEqual(refused);
    // Reusing an existing address still cannot revoke access at the sibling.
    expect(await updateSponsorContactAction(f.first.id, row.id, fields(secondary))).toEqual(blocked);
    expect(await f.snapshot()).toEqual(before);
    expect(await f.access(legacy)).toHaveLength(2);

    // With a single sponsorship there is no sibling, and removal ends that access.
    const solo = await f.company(f.alex);
    const deal = await solo.deal();
    await f.onboard(f.alex, deal.id, solo.sponsor.id);
    const bound = await solo.contact(legacy.email);
    await f.db.sponsor.update({ where: { id: solo.sponsor.id }, data: { clerkUserId: legacy.id } });
    state.verified.mockImplementation(async (id: string) => id === legacy.id ? [legacy.email] : [f.alex.email]);
    expect(await sponsorAccessForUser(legacy.id, legacy.email, { id: deal.id })).toHaveLength(1);
    expect(await removeSponsorContactAction(deal.id, bound.id)).toMatchObject({ success: true });
    expect(await sponsorAccessForUser(legacy.id, legacy.email, { id: deal.id })).toEqual([]);
    expect((await f.db.sponsor.findUniqueOrThrow({ where: { id: solo.sponsor.id } })).clerkUserId).toBeNull();
  });

  // A company from before contact rows: an embedded contact only, an
  // administrator at one event and an outstanding invitation at another.
  async function embeddedOnly(f: Awaited<ReturnType<typeof fixture>>, embedded: { name: string; email: string }) {
    const owner = person();
    const sponsor = await f.db.sponsor.create({ data: {
      companyName: 'Orchard Works', contactName: embedded.name, contactEmail: embedded.email || owner.email,
    } });
    const deal = async () => {
      const event = await f.db.event.create({ data: {
        slug: randomUUID(), name: 'Event', timezone: 'UTC', startDate: new Date(), endDate: new Date(),
      } });
      return f.db.eventSponsor.create({ data: { eventId: event.id, sponsorId: sponsor.id, tierId: f.first.tierId } });
    };
    const here = await deal();
    const there = await deal();
    // Redemption needs the administrator's address on the record; put the
    // company back to embedded-only once the membership exists.
    await addOrgPartnerContact({ kind: 'sponsor', id: sponsor.id }, { name: 'Alex', email: f.alex.email });
    await f.onboard(f.alex, here.id, sponsor.id);
    await f.db.orgPartnerContact.deleteMany({ where: { sponsorId: sponsor.id } });
    await f.db.sponsor.update({ where: { id: sponsor.id }, data: { contactName: embedded.name, contactEmail: embedded.email } });
    const pending = await f.invite({ id: owner.id, email: embedded.email || owner.email }, there.id, sponsor.id);
    const state = async () => ({
      contacts: await f.contacts(sponsor.id),
      sponsor: await f.db.sponsor.findUniqueOrThrow({ where: { id: sponsor.id } }),
      invites: await f.db.partnerOnboardingInvite.findMany({ where: { sponsorId: sponsor.id }, orderBy: { id: 'asc' } }),
      reps: await f.db.eventSponsorRep.findMany({ where: { eventSponsor: { sponsorId: sponsor.id } }, orderBy: { id: 'asc' } }),
    });
    return { sponsor, here, there, pending, owner, state };
  }

  it('blocks new mailboxes before any provider lookup on a bound embedded-only company (#926)', async () => {
    const f = await fixture();
    const legacy = person();
    const future = person().email;
    const c = await embeddedOnly(f, { name: 'Owner', email: person().email });
    await f.db.sponsor.update({ where: { id: c.sponsor.id }, data: { clerkUserId: legacy.id } });
    const before = await c.state();
    state.verified.mockClear();
    state.verified.mockResolvedValue([legacy.email]);
    for (const primary of [false, true]) {
      expect(await addSponsorContactAction(c.here.id, fields(future, primary))).toEqual(refused);
    }
    expect(state.verified).not.toHaveBeenCalled();
    expect(await c.state()).toEqual(before);
    state.verified.mockResolvedValue([future, legacy.email]);
    expect(await f.access({ id: legacy.id, email: future })).toEqual([]);
    expect(await addSponsorContactAction(c.here.id, fields(before.sponsor.contactEmail.toUpperCase())))
      .toMatchObject({ success: true });
    expect((await c.state()).invites).toEqual(before.invites);
  });

  it.each([
    { primary: false, same: false }, { primary: true, same: false },
    { primary: false, same: true }, { primary: true, same: true },
  ])('keeps the embedded contact and its sibling invitation on a first add: %o', async ({ primary, same }) => {
    const f = await fixture();
    const owner = person();
    const c = await embeddedOnly(f, { name: 'Owner', email: owner.email });
    const before = await c.state();
    expect(before.contacts).toEqual([]);
    const added = same ? owner.email.toUpperCase() : person().email;
    if (primary && !same) {
      expect(await addSponsorContactAction(c.here.id, fields(added, true))).toEqual(sharedPrimary);
      expect(await c.state()).toEqual(before);
    } else {
      expect(await addSponsorContactAction(c.here.id, fields(added, primary))).toMatchObject({ success: true });
    }

    const after = await c.state();
    // No permission changed: the same invitations, in the same state, and the same memberships.
    expect(after.invites).toEqual(before.invites);
    expect(after.reps).toEqual(before.reps);
    expect(after.sponsor.clerkUserId).toBeNull();
    if (same || !primary) {
      expect(after.contacts.map(row => row.email).sort()).toEqual([...new Set([owner.email, added.toLowerCase()])].sort());
      expect(after.contacts.filter(row => row.isPrimary)).toHaveLength(1);
      expect(after.contacts.find(row => row.isPrimary)!.email).toBe(owner.email);
      expect(after.sponsor.contactEmail).toBe(owner.email);
    }
    if (!same) expect(await f.access({ id: randomUUID(), email: added })).toEqual([]);

    // The sibling event's invitation still works for the person it was sent to.
    const invited = { id: c.owner.id, email: owner.email };
    const ports = createPrismaPartnerOnboardingPorts({
      clerk: {
        ensureSponsorRole: vi.fn(), findUserByEmail: vi.fn(), createSignInToken: vi.fn(),
        revokeSignInToken: vi.fn(), revokeInvitation: vi.fn(), createInvitation: vi.fn(),
      },
      sendExistingUserEmail: vi.fn(), isEnabled: () => true, origin: () => 'https://example.org',
    });
    expect((await redeemPartnerOnboardingInviteWith(ports, {
      inviteId: c.pending.id, sessionUserId: invited.id, sessionEmail: invited.email, ticketPresented: false, role: 'speaker',
    })).ok).toBe(true);
    expect(await f.access(invited)).toEqual([expect.objectContaining({ id: c.there.id })]);
  });

  it.each([
    { name: '', email: 'valid' }, { name: '   ', email: 'valid' }, { name: 'x'.repeat(201), email: 'valid' },
    { name: 'Owner', email: 'not-an-address' }, { name: 'Owner', email: '' },
  ])('refuses a first add when the embedded contact cannot be kept: %o', async embedded => {
    const f = await fixture();
    const owner = person();
    const stored = embedded.email === 'valid' ? owner.email : embedded.email;
    const c = await embeddedOnly(f, { name: embedded.name, email: stored });
    if (embedded.email !== 'valid') {
      await f.db.partnerOnboardingInvite.update({ where: { id: c.pending.id }, data: { email: embedded.email } });
    }
    const before = await c.state();
    expect(before.contacts).toEqual([]);
    // The helper seeds a valid address to onboard, then stores the case's own values.
    expect(before.sponsor).toMatchObject({ contactName: embedded.name, contactEmail: stored });
    for (const primary of [false, true]) {
      expect(await addSponsorContactAction(c.here.id, fields(person().email, primary))).toEqual(refused);
    }
    expect(await c.state()).toEqual(before);
    expect(before.invites.find(row => row.id === c.pending.id)!.status).toBe('PENDING');
  });

  it('lets the same address become the first row even when the embedded name is unusable', async () => {
    const f = await fixture();
    const owner = person();
    // Nothing is displaced: the address stays on the record, now with a valid name.
    const c = await embeddedOnly(f, { name: '   ', email: owner.email });
    const before = await c.state();
    expect(before.sponsor.contactEmail).toBe(owner.email);
    expect(await addSponsorContactAction(c.here.id, fields(`  ${owner.email.toUpperCase()} `))).toMatchObject({ success: true });
    const after = await c.state();
    expect(after.invites).toEqual(before.invites);
    expect(after.reps).toEqual(before.reps);
    expect(after.contacts).toEqual([expect.objectContaining({ email: owner.email, name: 'Riley', isPrimary: true })]);
    expect(after.sponsor).toMatchObject({ contactName: 'Riley', contactEmail: owner.email, clerkUserId: null });
  });

  it('leaves a stale embedded address and its invitation alone once the company has rows', async () => {
    const f = await fixture();
    const owner = person();
    const c = await embeddedOnly(f, { name: 'Owner', email: owner.email });
    // A row exists, but the embedded fields still name an address that has no row.
    await f.db.orgPartnerContact.create({ data: {
      sponsorId: c.sponsor.id, name: 'Kit', email: person().email, role: 'OTHER', isPrimary: true, sponsorPrimaryFor: c.sponsor.id,
    } });
    const before = await c.state();
    expect(await addSponsorContactAction(c.here.id, fields(person().email))).toMatchObject({ success: true });
    const after = await c.state();
    expect(after.invites).toEqual(before.invites);
    expect(after.reps).toEqual(before.reps);
    expect(after.contacts).toHaveLength(2);
    expect(after.contacts.filter(row => row.isPrimary)).toHaveLength(1);
    expect(after.contacts.some(row => row.email === owner.email)).toBe(false);
    expect(after.sponsor.contactEmail).toBe(owner.email);
  });

  it('refuses an edit or delete when the row no longer holds the address the administrator was shown', async () => {
    const f = await fixture();
    const row = await f.garden.contact(f.sam.email);
    await f.onboard(f.sam);
    // Another editor reuses the row for a different, invited person before this page refreshes.
    const pat = person();
    expect(await updateAsSeen(f.first.id, row.id, { ...fields(pat.email), name: 'Pat' }, f.sam.email)).toMatchObject({ success: true });
    await f.onboard(pat);
    const before = await f.snapshot();
    expect(await removeAsSeen(f.first.id, row.id, f.sam.email)).toEqual(missing);
    expect(await updateAsSeen(f.first.id, row.id, fields(person().email), f.sam.email)).toEqual(missing);
    for (const bad of ['', 'x'.repeat(401), 'not-an-address']) {
      expect(await removeAsSeen(f.first.id, row.id, bad)).toEqual(missing);
      expect(await updateAsSeen(f.first.id, row.id, fields(person().email), bad)).toEqual(missing);
    }
    expect(await f.snapshot()).toEqual(before);
    expect(await f.access(pat)).toEqual([expect.objectContaining({ id: f.first.id })]);
    // The address is compared as stored, not as typed.
    expect(await removeAsSeen(f.first.id, row.id, `  ${pat.email.toUpperCase()} `)).toEqual({ success: true, warning: null });
    expect(await f.access(pat)).toEqual([]);
  });

  it('rejects malformed input before any write', async () => {
    const f = await fixture();
    const before = await f.snapshot();
    const bad = { success: false, error: 'Check the contact name, email and role.' };
    for (const input of [
      { ...fields(person().email), sponsorId: randomUUID() }, { ...fields(person().email), isPrimary: 'yes' },
      { ...fields(person().email), name: 'x'.repeat(401) },
    ]) expect(await addSponsorContactAction(f.first.id, input as never)).toEqual(bad);
    expect(await addSponsorContactAction(f.first.id, fields('not-an-email'))).toMatchObject({ success: false });
    expect(await addSponsorContactAction(f.first.id, { ...fields(person().email), name: ' ' })).toMatchObject({ success: false });
    expect(await addSponsorContactAction(f.first.id, { ...fields(person().email), role: 'OWNER' })).toMatchObject({ success: false });
    expect(await f.snapshot()).toEqual(before);
  });
});
