/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({
  db: undefined as unknown,
  actor: null as { id: string; email: string; role: string } | null,
  refresh: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.db; } }));
vi.mock('@/lib/auth', () => ({
  isClerkConfigured: true,
  getCurrentUser: async () => state.actor,
  requirePageActor: async () => {
    if (!state.actor) throw new Error('Sign in');
    return state.actor;
  },
}));
vi.mock('@/lib/identity/provider', () => ({
  findVerifiedEmailsForUser: async () => [state.actor?.email],
  findUserIdsWithVerifiedEmail: async () => [],
}));
vi.mock('@/lib/uploadthing-cleanup', () => ({ isUploadThingConfigured: () => true }));
vi.mock('@/lib/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/activity-write-server', () => ({ recordActivity: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: state.refresh }));

import {
  authorizePartnerLogoUpload, createPrismaPartnerOnboardingPorts, redeemPartnerOnboardingInviteWith,
} from '@/lib/partner-onboarding-server';
import {
  completeOnboardingAction, saveOnboardingLogoAction, saveOnboardingProfileAction,
} from '@/app/(public)/sponsor/onboarding/wizard-actions';
import { saveCompanyProfileAction } from '@/app/(public)/sponsor/[eventSponsorId]/company-actions';
import { sponsorCompanyLogo } from '@/app/api/uploadthing/sponsor-company-logo';
import { companyLogoAccess } from '@/lib/sponsor-company-access';
import { sponsorAccessForUser } from '@/lib/sponsor-access';

const file = { type: 'image/png', name: 'logo.png', size: 543, ufsUrl: 'https://example.ufs.sh/f/logo' };
const route = sponsorCompanyLogo as unknown as {
  middleware(args: { input: { eventSponsorId: string }; files: typeof file[] }): Promise<unknown>;
  onUploadComplete(args: { metadata: unknown; file: typeof file }): Promise<unknown>;
};
const sign = (eventSponsorId: string, files = [file]) => route.middleware({ input: { eventSponsorId }, files });

const logoUrl = 'https://images.example.org/new.png';
const input = {
  companyName: '  Garden Systems  ', website: 'https://garden.example.org',
  description: '  Tools for community gardens.  ', logoUrl,
};

describeWithPostgres('shared sponsor profile (#871)', getDb => {
  async function fixture() {
    const db = getDb().client;
    state.db = db;
    state.refresh.mockClear();
    const actor = { id: randomUUID(), email: randomUUID() + '@example.org', role: 'speaker' };
    state.actor = actor;
    const sponsor = await db.sponsor.create({ data: {
      companyName: 'Garden Labs', contactName: 'Alex', contactEmail: actor.email,
    } });
    const tier = await db.sponsorTier.create({ data: {
      name: 'Community', price: 0, benefits: [], logoSize: 'small',
    } });
    async function deal(name: string) {
      const event = await db.event.create({ data: {
        slug: randomUUID(), name, startDate: new Date(), endDate: new Date(),
      } });
      return db.eventSponsor.create({ data: {
        eventId: event.id, sponsorId: sponsor.id, tierId: tier.id, paid: true,
      }, include: { event: true } });
    }
    const [one, two] = await Promise.all([deal('Systems Forum'), deal('Community Summit')]);
    const invite = await db.partnerOnboardingInvite.create({ data: {
      sponsorId: sponsor.id, eventSponsorId: one.id, issuedByUserId: randomUUID(), email: actor.email,
      clerkKind: 'INVITATION', expiresAt: new Date(Date.now() + 600000),
    } });
    const company = () => db.sponsor.findUniqueOrThrow({ where: { id: sponsor.id } });
    return { db, company, sponsor, actor, one, two, invite };
  }

  it('edits only shared fields from a fresh session after the actual wizard closes', async () => {
    const { db, company, actor, one, two, invite } = await fixture();
    const ports = createPrismaPartnerOnboardingPorts({
      clerk: {
        ensureSponsorRole: vi.fn(), findUserByEmail: vi.fn(), createSignInToken: vi.fn(),
        revokeSignInToken: vi.fn(), revokeInvitation: vi.fn(), createInvitation: vi.fn(),
      },
      sendExistingUserEmail: vi.fn(), isEnabled: () => true, origin: () => 'https://example.org',
    });
    expect((await redeemPartnerOnboardingInviteWith(ports, {
      inviteId: invite.id, sessionUserId: actor.id, sessionEmail: actor.email,
      ticketPresented: false, role: 'speaker',
    })).ok).toBe(true);
    const oldLogo = 'https://images.example.org/initial.png';
    expect((await saveOnboardingProfileAction(invite.id, {
      companyName: 'Garden Lab', website: '', description: '',
    })).success).toBe(true);
    expect((await saveOnboardingLogoAction(invite.id, oldLogo)).success).toBe(true);
    expect((await completeOnboardingAction(invite.id)).success).toBe(true);
    const finished = await db.partnerOnboardingInvite.findUniqueOrThrow({ where: { id: invite.id } });
    expect(finished.completedAt).toBeInstanceOf(Date);
    expect(await authorizePartnerLogoUpload(one.eventId, actor.id, actor.email)).toBeNull();
    expect((await company()).logoUrl).toBe(oldLogo);
    state.actor = null;
    await expect(sign(one.id)).rejects.toThrow('Unauthorized');
    expect((await saveCompanyProfileAction(one.id, input)).success).toBe(false);
    state.actor = { ...actor };
    expect(await companyLogoAccess(one.id, actor.id)).toBeTruthy();
    expect(await companyLogoAccess(two.id, actor.id)).toBeNull();
    await expect(sign(two.id)).rejects.toThrow('Unauthorized');
    const metadata = await sign(one.id);
    expect(await route.onUploadComplete({ metadata, file })).toEqual({ ok: true, url: file.ufsUrl });
    expect((await company()).logoUrl).toBe(oldLogo);
    expect((await saveCompanyProfileAction(two.id, input)).success).toBe(false);
    expect((await saveCompanyProfileAction(one.id, input)).success).toBe(true);
    expect(await company()).toMatchObject({
      companyName: 'Garden Systems', website: 'https://garden.example.org/',
      description: 'Tools for community gardens.', logoUrl, clerkUserId: null, contactEmail: actor.email,
    });
    const logo = async (id: string) => {
      const row = await db.eventSponsor.findUniqueOrThrow({ where: { id }, include: { sponsor: true } });
      return [row.logoUrl, row.logoUrl || row.sponsor.logoUrl];
    };
    expect(await logo(one.id)).toEqual([oldLogo, oldLogo]);
    expect(await logo(two.id)).toEqual([null, logoUrl]);
    for (const { event } of [one, two]) expect(state.refresh).toHaveBeenCalledWith('/events/' + event.slug);
    await db.eventSponsor.update({ where: { id: two.id }, data: { logoUrl: 'https://images.example.org/other.png' } });
    expect((await saveCompanyProfileAction(one.id, { ...input, logoUrl: '' })).success).toBe(true);
    expect((await company()).logoUrl).toBeNull();
    expect((await logo(two.id))[0]).toBe('https://images.example.org/other.png');
    expect(await db.partnerOnboardingInvite.findUnique({ where: { id: invite.id } })).toEqual(finished);
  });

  it('denies invitation, legacy or admin role alone, ordinary reps, demo and stale grants', async () => {
    const { actor, db, company, sponsor, one } = await fixture();
    state.actor = { ...actor, role: 'admin' };
    await db.sponsor.update({ where: { id: sponsor.id }, data: { clerkUserId: actor.id } });
    const before = await company();
    const denies = async () => {
      expect(await companyLogoAccess(one.id, actor.id)).toBeNull();
      await expect(sign(one.id)).rejects.toThrow('Unauthorized');
      expect((await saveCompanyProfileAction(one.id, input)).success).toBe(false);
      expect(await company()).toEqual(before);
    };
    await denies();
    const rep = await db.eventSponsorRep.create({ data: { eventSponsorId: one.id, clerkUserId: actor.id } });
    await denies();
    await db.eventSponsorRep.update({ where: { id: rep.id }, data: { isSponsorAdmin: true } });
    await db.event.update({ where: { id: one.eventId }, data: { demoMode: true } });
    await denies();
    await db.event.update({ where: { id: one.eventId }, data: { demoMode: false } });
    expect(await companyLogoAccess(one.id, actor.id)).toBeTruthy();
    const metadata = await sign(one.id);
    await db.eventSponsorRep.update({ where: { id: rep.id }, data: { removedAt: new Date() } });
    expect(await route.onUploadComplete({ metadata, file })).toMatchObject({ ok: false });
    expect(await sponsorAccessForUser(actor.id, actor.email)).toContainEqual(expect.objectContaining({ id: one.id }));
    await denies();
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it('checks the upload file, provider and original sponsorship on completion', async () => {
    const { actor, db, one, company, sponsor, invite } = await fixture();
    await db.eventSponsorRep.create({ data: { eventSponsorId: one.id, clerkUserId: actor.id, isSponsorAdmin: true } });
    const metadata = await sign(one.id);
    await expect(sign(one.id, [file, file])).rejects.toThrow();
    for (const invalid of [{ type: 'image/svg+xml' }, { size: 4194305 }, { size: 0 }]) {
      const bad = { ...file, ...invalid };
      await expect(sign(one.id, [bad])).rejects.toThrow();
      expect(await route.onUploadComplete({ metadata, file: bad })).toMatchObject({ ok: false });
    }
    expect(await route.onUploadComplete({
      metadata, file: { ...file, ufsUrl: 'https://images.example.org/logo' },
    })).toMatchObject({ ok: false });
    const other = await db.sponsor.create({ data: {
      companyName: 'Other company', contactName: 'Alex', contactEmail: actor.email,
    } });
    // An existing invite pins the pair by foreign key. Model a membership-only sponsorship.
    await db.partnerOnboardingInvite.delete({ where: { id: invite.id } });
    await db.eventSponsor.update({ where: { id: one.id }, data: { sponsorId: other.id } });
    expect(await route.onUploadComplete({ metadata, file })).toMatchObject({ ok: false });
    expect(await company()).toEqual(sponsor);
  });

  it('rejects unsafe URLs and forged fields, and preserves an unchanged local logo', async () => {
    const { actor, db, company, sponsor, one } = await fixture();
    await db.eventSponsorRep.create({ data: { eventSponsorId: one.id, clerkUserId: actor.id, isSponsorAdmin: true } });
    for (const bad of [
      { website: 'javascript:alert(1)' }, { logoUrl: 'http://example.org/foo.jpg' },
      { logoUrl: 'https://user@example.org/logo' }, { website: 'https://127.0.0.1' },
      { companyName: ' ' }, { sponsorId: randomUUID() }, { companyName: 'x'.repeat(121) },
    ]) expect((await saveCompanyProfileAction(one.id, { ...input, ...bad })).success).toBe(false);
    expect(await company()).toEqual(sponsor);
    const local = '/sponsors/local.svg';
    await db.sponsor.update({ where: { id: sponsor.id }, data: { logoUrl: local } });
    expect((await saveCompanyProfileAction(one.id, {
      companyName: 'Garden', website: '', description: '',
    })).success).toBe(true);
    expect(await company()).toMatchObject({ companyName: 'Garden', website: null, description: null, logoUrl: local });
  });
});
