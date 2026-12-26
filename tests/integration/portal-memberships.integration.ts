/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({
  db: undefined as unknown, signedIn: true, benefit: vi.fn(),
  actor: { id: '', email: '', verifiedEmails: [] as string[], role: '', firstName: null, lastName: null, imageUrl: null },
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.db; } }));
vi.mock('@/lib/auth', () => ({
  requireAuth: async () => state.actor.id, getCurrentUser: async () => state.actor,
  isClerkConfigured: true, isIdentityProviderConfigured: () => true,
  requireAdminOrDemoEvent: async () => { throw Error('organizer auth is not reachable from the sponsor portal'); },
  resolveCurrentIdentity: async () => ({ status: 'ok', actor: state.actor, subject: state.actor.id }),
  requirePageActor: async () => {
    if (!state.signedIn) throw Error('signed out');
    return state.actor;
  },
  requireAuthOrDemoEventSponsor: async () => ({ mode: 'user', readOnly: false, userId: state.actor.id }),
}));
vi.mock('@/lib/identity/provider', () => ({
  findVerifiedEmailsForUser: async () => state.actor.verifiedEmails,
  findUserIdsWithVerifiedEmail: async () => [],
}));
vi.mock('@/lib/cfp-reviewer-session-server', () => ({ readCfpReviewerSessionPayload: async () => null }));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: async () => state.actor }));
vi.mock('@/lib/demo-mode-guard', () => ({ assertNotDemoEvent: async () => {} }));
vi.mock('@/lib/services/sponsorship', async original => ({ ...await original<object>(), setBenefitStatus: state.benefit }));
vi.mock('@/lib/activity-write-server', () => ({ recordActivity: vi.fn() }));
vi.mock('@/lib/resend', () => ({ sendEmail: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import DashboardPage from '@/app/(public)/dashboard/page';
import { portalMemberships } from '@/lib/portal-memberships';
import { readAccountPortalsAction } from '@/app/(public)/profile/portal-actions';
import { addOrgPartnerContact } from '@/lib/org-partner-contacts';
import { createPrismaPartnerOnboardingPorts, redeemPartnerOnboardingInviteWith } from '@/lib/partner-onboarding-server';
import { loadSpeakerSubmissions } from '@/lib/speaker-submissions';
import { getEventCfpReviewerAccess } from '@/lib/cfp-reviewer-access';
import { scoreCfpSubmission } from '@/app/(public)/events/[eventSlug]/cfp/actions';
import ReviewerPage from '@/app/(public)/reviewer/page';
import SponsorPage from '@/app/(public)/sponsor/page';
import SponsorshipDetailPage from '@/app/(public)/sponsor/[eventSponsorId]/page';
import { toggleBenefitAction } from '@/app/(public)/sponsor/[eventSponsorId]/actions';

describeWithPostgres('account destinations (#875)', getDb => {
  async function fixture(role: string) {
    const db = getDb().client;
    state.db = db;
    state.signedIn = true;
    state.benefit.mockClear();
    const email = randomUUID() + '@example.org';
    const actor = { ...state.actor, role, id: randomUUID(), email, verifiedEmails: [email] };
    state.actor = actor;
    const newEvent = (name: string) => db.event.create({ data: {
      slug: randomUUID(), name, timezone: 'UTC', startDate: new Date(), endDate: new Date(),
    } });
    const event = await newEvent('Data Summit');
    const eventId = event.id;
    const tier = await db.sponsorTier.create({ data: { name: 'Partner', price: 0, benefits: [], logoSize: 'small' } });
    const company = (companyName: string, clerkUserId?: string) => db.sponsor.create({ data: {
      companyName, clerkUserId, contactName: 'Alex', contactEmail: email,
    } });
    const deal = (sponsorId: string, target = eventId) => db.eventSponsor.create({
      data: { eventId: target, sponsorId, tierId: tier.id },
    });
    const sponsor = await company('Field Lab');
    const first = await deal(sponsor.id);
    const propose = (clerkUserId: string | null, address: string) => db.cfpSubmission.create({ data: {
      eventId, clerkUserId, email: address, firstName: 'Dana', lastName: 'Ray', bio: 'Bio',
      talkTitle: 'Data quality', talkAbstract: 'Summary', talkFormat: 'SESSION', talkLevel: 'BEGINNER',
    } });
    const assign = () => db.cfpReviewer.create({ data: { eventId, email: email.toUpperCase() } });
    async function redeem() {
      await addOrgPartnerContact({ kind: 'sponsor', id: sponsor.id }, { name: 'Alex', email });
      const ports = createPrismaPartnerOnboardingPorts({
        clerk: {
          ensureSponsorRole: vi.fn(), findUserByEmail: vi.fn().mockResolvedValue(actor),
          createSignInToken: vi.fn(), revokeSignInToken: vi.fn(), revokeInvitation: vi.fn(), createInvitation: vi.fn(),
        },
        sendExistingUserEmail: vi.fn(), isEnabled: () => true, origin: () => 'https://example.org',
        checkIssueRateLimit: async () => true, listRecentInvites: async () => [],
      });
      const invite = await db.partnerOnboardingInvite.create({ data: {
        email, sponsorId: sponsor.id, issuedByUserId: randomUUID(), eventSponsorId: first.id,
        clerkKind: 'INVITATION', expiresAt: new Date(Date.now() + 600000),
      } });
      expect(await redeemPartnerOnboardingInviteWith(ports, {
        inviteId: invite.id, sessionUserId: actor.id, sessionEmail: email, ticketPresented: false, role,
      })).toMatchObject({ ok: true });
    }
    const read = () => readAccountPortalsAction(actor.id);
    const paths = async () => (await read()).map(link => link.href).sort();
    return { db, actor, email, event, eventId, newEvent, company, deal, sponsor, first, propose, assign, redeem, read, paths };
  }

  it.each(['speaker', 'sponsor'])('supports %s first and independently enforces bookmarks and recusals after removal', async role => {
    const { db, actor, email, eventId, first, propose, assign, redeem, paths } = await fixture(role);
    expect(await paths()).toEqual([]);
    expect(renderToStaticMarkup(await DashboardPage())).toContain('href="/profile"');
    const href = '/sponsor/' + first.id;
    if (role === 'sponsor') {
      await redeem();
      expect(await paths()).toEqual([href]);
    }
    const own = await propose(actor.id, email);
    const assignment = await assign();
    if (role === 'speaker') {
      expect(await paths()).toEqual(['/reviewer', '/speaker']);
      await redeem();
    }
    expect(await paths()).toEqual(['/reviewer', '/speaker', href]);
    await expect(DashboardPage()).rejects.toMatchObject({ digest: expect.stringContaining(';/' + role + ';') });
    expect(await db.cfpReviewer.findUnique({ where: { id: assignment.id } }))
      .toMatchObject({ status: 'INVITED', clerkUserId: null });
    expect(await readAccountPortalsAction(randomUUID())).toEqual([]);
    state.signedIn = false;
    expect(await paths()).toEqual([]);
    state.signedIn = true;
    expect(await paths()).toContain(href);
    const other = await propose(randomUUID(), 'other@example.org');
    await db.cfpReviewRecusal.create({ data: { submissionId: own.id, reviewerClerkId: actor.id } });
    await db.eventSponsorRep.updateMany({ where: { eventSponsorId: first.id }, data: { removedAt: new Date() } });
    expect(await paths()).toEqual(['/reviewer', '/speaker']);
    await expect(SponsorshipDetailPage({
      params: Promise.resolve({ eventSponsorId: first.id }), searchParams: Promise.resolve({}),
    })).rejects.toMatchObject({ digest: expect.stringContaining(';/sponsor;') });
    expect((await toggleBenefitAction(first.id, 'benefit', true)).success).toBe(false);
    expect(state.benefit).not.toHaveBeenCalled();
    expect((await loadSpeakerSubmissions(actor)).rows.map(row => row.id)).toEqual([own.id]);
    const score = (id: string) => scoreCfpSubmission(id, { relevance: 4, clarity: 4, speakerCred: 4, overall: 4 }, eventId);
    expect(await score(own.id)).toMatchObject({ success: false, error: expect.stringContaining('recused') });
    expect(await score(other.id)).toMatchObject({ success: true, data: { reviewerClerkId: actor.id } });
    await db.cfpReviewer.update({ where: { id: assignment.id }, data: { status: 'REMOVED' } });
    expect(await paths()).toEqual(['/speaker']);
    expect(await score(other.id)).toMatchObject({ success: false, error: 'Unauthorized' });
  });

  it('lists each verified legacy and exact membership once, excludes booth reps and isolates source failures', async () => {
    const { db, actor, first, newEvent, company, deal, sponsor, assign, redeem, read, paths } = await fixture('attendee');
    const second = await newEvent('Systems Forum');
    const legacy = await company('Garden Co', actor.id);
    const a = await deal(legacy.id);
    const b = await deal(legacy.id, second.id);
    const rep = await deal(sponsor.id, second.id);
    const clerkUserId = actor.id;
    await db.eventSponsorRep.createMany({ data: [
      { eventSponsorId: a.id, clerkUserId, isSponsorAdmin: true },
      { eventSponsorId: rep.id, clerkUserId, isSponsorAdmin: false },
    ] });
    await redeem();
    await assign();
    const expected = ['/reviewer', ...[first, a, b].map(row => '/sponsor/' + row.id)].sort();
    expect(await paths()).toEqual(expected);
    expect(await read()).toContainEqual({ kind: 'sponsor', label: 'Sponsor · Garden Co · Systems Forum', href: '/sponsor/' + b.id });
    expect((await portalMemberships({ ...actor, email: undefined })).map(x => x.href).sort())
      .toEqual([first, a].map(row => '/sponsor/' + row.id).sort());
    await db.eventSponsorRep.updateMany({ where: { eventSponsorId: a.id }, data: { removedAt: new Date() } });
    expect(await paths()).toEqual(expected);
    state.db = db.$extends({ query: { cfpSubmission: { async findMany() { throw Error('offline'); } } } });
    expect(await paths()).toEqual(expected);
    await db.sponsor.update({ where: { id: legacy.id }, data: { contactEmail: 'changed@example.org' } });
    expect(await paths()).toEqual(['/reviewer', '/sponsor/' + first.id]);
  });

  it('groups only authorized deals for an exact company and event and rechecks scoped bookmarks', async () => {
    const { db, actor, eventId, first, newEvent, company, deal, sponsor, read, paths } = await fixture('sponsor');
    const second = await deal(sponsor.id);
    const denied = await deal(sponsor.id);
    const other = await deal((await company(sponsor.companyName)).id);
    const away = await deal(sponsor.id, (await newEvent('Data Summit')).id);
    await db.eventSponsorRep.createMany({ data: [first, second, other, away].map(row => ({
      eventSponsorId: row.id, clerkUserId: actor.id, isSponsorAdmin: true,
    })) });
    const group = { sponsorId: sponsor.id, eventId };
    const grouped = '/sponsor?' + new URLSearchParams(group);
    const ungrouped = [other, away].map(row => '/sponsor/' + row.id);
    expect(await paths()).toEqual([grouped, ...ungrouped].sort());
    expect(new Set((await read()).map(row => row.label)).size).toBe(3);
    const render = async (params: Record<string, string | string[] | undefined>) =>
      renderToStaticMarkup(await SponsorPage({ searchParams: Promise.resolve(params) }));
    const detailIds = (html: string) => Array.from(html.matchAll(/href="\/sponsor\/([^"]+)"/g), m => m[1]).sort();
    const chooser = await render(group);
    expect(detailIds(chooser)).toEqual([first.id, second.id].sort());
    expect(chooser).toContain('Sponsorship 1 of 2');
    expect(chooser).toContain('Sponsorship 2 of 2');
    expect(detailIds(await render({}))).toEqual([first, second, other, away].map(row => row.id).sort());
    await expect(SponsorshipDetailPage({
      params: Promise.resolve({ eventSponsorId: denied.id }), searchParams: Promise.resolve({}),
    })).rejects.toMatchObject({ digest: expect.stringContaining(';/sponsor;') });
    for (const invalid of [
      { eventId }, { sponsorId: sponsor.id }, { ...group, eventId: '' },
      { ...group, sponsorId: [sponsor.id, other.sponsorId] }, { ...group, eventId: [eventId, eventId] },
      { ...group, sponsorId: randomUUID() }, { sponsorId: other.sponsorId, eventId: away.eventId },
    ]) {
      expect(detailIds(await render(invalid))).toEqual([]);
    }
    const revoke = (eventSponsorId: string) => db.eventSponsorRep.updateMany({
      where: { eventSponsorId, clerkUserId: actor.id }, data: { removedAt: new Date() },
    });
    await revoke(first.id);
    expect(await paths()).toEqual(['/sponsor/' + second.id, ...ungrouped].sort());
    expect(detailIds(await render(group))).toEqual([second.id]);
    expect((await toggleBenefitAction(first.id, 'benefit', true)).success).toBe(false);
    expect((await toggleBenefitAction(second.id, 'benefit', true)).success).toBe(true);
    await revoke(second.id);
    expect(await paths()).toEqual(ungrouped.sort());
    expect(detailIds(await render(group))).toEqual([]);
    expect((await toggleBenefitAction(second.id, 'benefit', true)).success).toBe(false);
    expect(state.benefit).toHaveBeenCalledTimes(1);
  });

  it('keeps default sign-in read-only on missing and failed sponsorship lookups', async () => {
    const { db, actor, email, propose, redeem } = await fixture('sponsor');
    const unclaimed = await propose(null, email);
    const choices = async () => {
      const html = renderToStaticMarkup(await DashboardPage());
      expect(html).toContain('href="/profile"');
      expect(html).toContain('href="/speaker"');
      expect(html).not.toContain('href="/sponsor');
      expect(await db.userProfile.count({ where: { clerkUserId: actor.id } })).toBe(0);
      expect(await db.cfpSubmission.findUnique({ where: { id: unclaimed.id } })).toMatchObject({ clerkUserId: null });
    };
    await choices();
    await redeem();
    const offline = vi.fn(async () => { throw Error('sponsorships unavailable'); });
    state.db = db.$extends({ query: { eventSponsor: { findMany: offline } } });
    await choices();
    expect(offline).toHaveBeenCalled();
    state.db = db;
    await expect(DashboardPage()).rejects.toMatchObject({ digest: expect.stringContaining(';/sponsor;') });
  });

  it('offers one or multiple event queues without linking the reviewer until the queue is opened', async () => {
    const { db, email, actor, event, newEvent, assign } = await fixture('reviewer');
    const another = await newEvent('Data Forum');
    const events = [event, another];
    for (const target of events) {
      await db.eventMember.create({ data: { eventId: target.id, email, role: 'REVIEWER' } });
      const html = renderToStaticMarkup(await DashboardPage());
      expect(html).toContain('href="/events/' + event.slug + '/reviewer"');
      if (target === another) expect(html).toContain('href="/events/' + another.slug + '/reviewer"');
      expect(html).toContain('href="/profile"');
      expect(html).not.toContain('href="/reviewer"');
      expect(await db.eventMember.count({ where: { email, userId: { not: null } } })).toBe(0);
      expect(await db.userProfile.count({ where: { clerkUserId: actor.id } })).toBe(0);
    }
    expect(await getEventCfpReviewerAccess(event.id)).toMatchObject({ clerkUserId: actor.id });
    expect(await db.eventMember.findFirst({ where: { eventId: event.id, email } })).toMatchObject({ userId: actor.id });
    const direct = await assign();
    await expect(DashboardPage()).rejects.toMatchObject({ digest: expect.stringContaining(';/reviewer;') });
    expect(await db.cfpReviewer.findUnique({ where: { id: direct.id } })).toMatchObject({ clerkUserId: null });
  });

  it('resolves active event-only reviewers, verified unclaimed submissions and literal addresses without writing', async () => {
    const { db, eventId, event, actor, assign, propose, paths } = await fixture('reviewer');
    actor.email = 'my_%' + actor.email;
    const alternate = 'alt-' + actor.email;
    actor.verifiedEmails = [actor.email, alternate];
    const unrelated = actor.email.replace('_%', 'xx');
    await db.cfpReviewer.create({ data: { eventId, email: unrelated } });
    await db.eventMember.create({ data: { eventId, role: 'REVIEWER', email: unrelated } });
    await propose(randomUUID(), alternate);
    expect(await paths()).toEqual([]);
    expect(renderToStaticMarkup(await DashboardPage())).toContain('href="/profile"');
    expect(await getEventCfpReviewerAccess(eventId)).toBeNull();
    expect(renderToStaticMarkup(await ReviewerPage())).toContain('not been invited');
    expect(await db.cfpReviewer.findFirst({ where: { eventId } })).toMatchObject({ clerkUserId: null });
    expect(await db.eventMember.findFirst({ where: { eventId } })).toMatchObject({ userId: null });
    const member = await db.eventMember.create({ data: { eventId, role: 'REVIEWER', email: actor.email.toUpperCase() } });
    const href = '/events/' + event.slug + '/reviewer';
    expect(renderToStaticMarkup(await DashboardPage())).toContain('href="' + href + '"');
    const own = await propose(null, alternate);
    expect(await paths()).toEqual([href, '/speaker']);
    expect(await db.eventMember.findUnique({ where: { id: member.id } })).toMatchObject({ userId: null });
    expect(await db.cfpSubmission.findUnique({ where: { id: own.id } })).toMatchObject({ clerkUserId: null });

    expect(await getEventCfpReviewerAccess(eventId)).toMatchObject({ clerkUserId: actor.id });
    const direct = await assign();
    await db.cfpReviewer.update({ where: { id: direct.id }, data: { clerkUserId: actor.id } });
    expect(await paths()).toEqual(['/reviewer', '/speaker']);
    await db.cfpReviewer.update({ where: { id: direct.id }, data: { status: 'REMOVED' } });
    await db.eventMember.update({ where: { id: member.id }, data: { status: 'REMOVED' } });
    expect(await paths()).toEqual(['/speaker']);
    expect(await getEventCfpReviewerAccess(eventId)).toBeNull();
  });
});
