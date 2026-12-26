/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomUUID } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({
  client: undefined as unknown,
  actor: { id: '', email: 'alex@example.org', role: 'speaker' },
  verified: vi.fn(),
  benefit: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.client; } }));
vi.mock('@/lib/auth', () => ({
  requireAuth: async () => state.actor.id,
  getCurrentUser: async () => state.actor,
  requireAuthOrDemoEventSponsor: async () => ({ mode: 'user', readOnly: false, userId: state.actor.id }),
  requireAdminOrDemoEvent: async () => { throw Error('organizer auth is not reachable from the sponsor portal'); },
}));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: async () => state.actor }));
vi.mock('@/lib/identity/provider', () => ({ findUserIdsWithVerifiedEmail: state.verified }));
vi.mock('@/lib/services/sponsorship', async original => ({ ...await original<object>(), setBenefitStatus: state.benefit }));
vi.mock('@/lib/demo-mode-guard', () => ({ assertNotDemoEvent: async () => {} }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import SponsorshipDetailPage from '@/app/(public)/sponsor/[eventSponsorId]/page';
import SponsorPage from '@/app/(public)/sponsor/page';
import { toggleBenefitAction } from '@/app/(public)/sponsor/[eventSponsorId]/actions';
import { MorningBriefCard } from '@/app/(public)/events/[eventSlug]/me/morning-brief-card';
import { buildMorningBriefEmailBodies, buildMorningBriefPushPayload, buildMorningBriefSmsBody } from '@/lib/morning-brief';
import { assembleMorningBrief, loadMorningBriefForUser, listMorningBriefRecipients } from '@/lib/morning-brief-data';

describeWithPostgres('event-scoped sponsor portal (#866)', getDb => {
  const now = new Date('2026-09-14T15:00:00Z');
  async function fixture() {
    const db = getDb().client;
    state.client = db;
    const actor = { id: randomUUID(), email: 'alex@example.org', role: 'speaker' };
    state.actor = actor;
    state.verified.mockReset().mockResolvedValue([actor.id]);
    state.benefit.mockClear();
    async function event(name: string) {
      return db.event.create({ data: {
        slug: randomUUID(), name, timezone: 'UTC', status: 'PUBLISHED',
        startDate: new Date('2026-09-14T08:00:00Z'), endDate: new Date('2026-09-14T23:00:00Z'),
      } });
    }
    const [first, second] = await Promise.all([event('Systems Forum'), event('Cloud Summit')]);
    const tier = await db.sponsorTier.create({ data: {
      name: 'Community', price: 0, benefits: [], logoSize: 'small',
    } });
    const company = (companyName: string, clerkUserId?: string) => db.sponsor.create({ data: {
      companyName, clerkUserId, contactName: 'Alex', contactEmail: actor.email,
    } });
    const deal = (sponsorId: string, eventId: string) => db.eventSponsor.create({
      data: { eventId, sponsorId, tierId: tier.id },
    });
    const admin = (eventSponsorId: string, clerkUserId = actor.id, isSponsorAdmin = true) =>
      db.eventSponsorRep.create({ data: { eventSponsorId, clerkUserId, isSponsorAdmin } });
    return { db, actor, first, second, company, deal, admin };
  }

  it('lists both companies at the same event and rechecks direct actions after revocation', async () => {
    const { db, actor, first, second, company, deal, admin } = await fixture();
    const a = await company('Garden Labs');
    const b = await company('Field Works');
    const one = await deal(a.id, first.id);
    const other = await deal(b.id, first.id);
    const outside = await deal(a.id, second.id);
    const membership = await admin(one.id);
    await admin(other.id);
    await admin(outside.id, actor.id, false);
    const peer = randomUUID();
    await admin(one.id, peer);
    const page = renderToStaticMarkup(await SponsorPage());
    expect(page).toContain(a.companyName);
    expect(page).toContain(b.companyName);
    expect(page).toContain('/sponsor/' + one.id);
    expect(page).toContain('/sponsor/' + other.id);
    expect(page).not.toContain(outside.id);
    const toggle = (id: string) => toggleBenefitAction(id, 'benefit', true);
    expect((await toggle(one.id)).success).toBe(true);
    expect((await toggle(outside.id)).success).toBe(false);
    expect((await toggle(randomUUID())).success).toBe(false);
    await db.eventSponsorRep.update({ where: { id: membership.id }, data: { removedAt: now } });
    expect((await toggle(one.id)).success).toBe(false);
    expect(state.benefit).toHaveBeenCalledTimes(1);
    state.actor.id = peer;
    expect((await toggle(one.id)).success).toBe(true);
    expect((await toggle(other.id)).success).toBe(false);
  });

  it('denies another company’s detail URL and direct action to event admins and legacy owners', async () => {
    const { actor, first, second, company, deal, admin } = await fixture();
    const memberCompany = await company('Member company');
    const member = await deal(memberCompany.id, first.id);
    const legacy = await deal((await company('Linked company', actor.id)).id, first.id);
    const other = await deal((await company('Unlinked company', randomUUID())).id, first.id);
    const outside = await deal(memberCompany.id, second.id);
    await admin(member.id);
    const toggle = (id: string) => toggleBenefitAction(id, 'benefit', true);
    expect((await toggle(member.id)).success).toBe(true);
    expect((await toggle(legacy.id)).success).toBe(true);
    for (const eventSponsorId of [other.id, outside.id]) {
      await expect(SponsorshipDetailPage({
        params: Promise.resolve({ eventSponsorId }),
        searchParams: Promise.resolve({}),
      })).rejects.toMatchObject({ digest: expect.stringContaining(';/sponsor;') });
      expect((await toggle(eventSponsorId)).success).toBe(false);
    }
    expect(state.benefit).toHaveBeenCalledTimes(2);
  });

  it('keeps independent legacy grants for all matching companies and deduplicates overlaps', async () => {
    const { db, actor, first, second, company, deal, admin } = await fixture();
    const stale = await company('Former Company', actor.id);
    const hidden = await deal(stale.id, first.id);
    await db.orgPartnerContact.create({ data: { sponsorId: stale.id, name: 'New', email: 'new@example.org' } });
    const a = await company('Legacy One', actor.id);
    const b = await company('Legacy Two', actor.id);
    const one = await deal(a.id, first.id);
    const two = await deal(a.id, second.id);
    const three = await deal(b.id, first.id);
    const unrelated = await deal((await company('Contact only')).id, first.id);
    const membership = await admin(one.id);
    state.actor.email = ' ALEX@example.org ';
    const render = async () => renderToStaticMarkup(await SponsorPage());
    const page = await render();
    for (const id of [one.id, two.id, three.id]) expect(page.split('/sponsor/' + id)).toHaveLength(2);
    expect(page).not.toContain(hidden.id);
    expect(page).not.toContain(unrelated.id);
    await db.eventSponsorRep.update({ where: { id: membership.id }, data: { removedAt: now } });
    expect(await render()).toContain(one.id);
    state.actor.email = 'alex@example.org';
    await db.sponsor.update({ where: { id: a.id }, data: { contactEmail: 'changed@example.org' } });
    expect(await render()).not.toContain(one.id);
  });

  it('renders one brief with both companies and filters each grant again at delivery', async () => {
    const { db, actor, first, second, company, deal, admin } = await fixture();
    const a = await company('Lake Garden', actor.id);
    const b = await company('Cloud Works');
    const one = await deal(a.id, first.id);
    const two = await deal(b.id, first.id);
    const outside = await deal(a.id, second.id);
    await admin(one.id); // Overlaps a verified legacy grant.
    const membership = await admin(two.id);
    for (const [es, booth, name] of [
      [one, 'A17', 'Submit brochure'],
      [two, 'B23', 'Confirm demonstration'],
      [outside, 'C99', 'Other event benefit'],
    ] as const) {
      await db.eventSponsor.update({ where: { id: es.id }, data: { boothNumber: booth } });
      const benefit = await db.sponsorBenefit.create({ data: { tierId: es.tierId, name, description: name } });
      await db.sponsorBenefitStatus.create({ data: { eventSponsorId: es.id, benefitId: benefit.id } });
    }
    const person = { clerkUserId: actor.id, name: 'Alex', email: actor.email, now };
    const inApp = () => loadMorningBriefForUser({ eventSlug: first.slug, ...person });
    const recipients = await listMorningBriefRecipients(first, now);
    expect(recipients).toMatchObject([{ email: actor.email, clerkUserId: actor.id, role: 'sponsor', smsConsent: false }]);
    const queued = () => assembleMorningBrief({ ...recipients[0], event: first, now });
    const card = await inApp();
    const scheduled = await queued();
    if (!card || !scheduled) throw new Error('Expected both sponsor briefs');
    const bodies = buildMorningBriefEmailBodies(scheduled);
    for (const rendered of [renderToStaticMarkup(MorningBriefCard({ brief: card })), bodies.html, bodies.text]) {
      for (const detail of ['Lake Garden', 'Booth A17', 'Submit brochure', 'Cloud Works', 'Booth B23', 'Confirm demonstration']) {
        expect(rendered).toContain(detail);
      }
      expect(rendered.split('Booth A17')).toHaveLength(2);
      expect(rendered).not.toMatch(/C99|Other event benefit/);
    }
    expect(new Set(card.sections.map(section => section.id)).size).toBe(card.sections.length);
    expect(card.deepLinkPath).toBe('/sponsor');
    expect(buildMorningBriefPushPayload(scheduled, 'https://example.org').url).toBe('https://example.org/sponsor');
    expect(buildMorningBriefSmsBody(scheduled, 'https://example.org')).toContain('2 sponsorships');
    expect(buildMorningBriefSmsBody(scheduled, 'https://example.org')).toContain('https://example.org/sponsor');

    const other = await db.orgPartnerContact.create({ data: {
      sponsorId: b.id, name: 'Other', email: 'other@example.org', isPrimary: true, sponsorPrimaryFor: b.id,
    } });
    state.verified.mockImplementation(async email => email === actor.email ? [actor.id] : [randomUUID()]);
    expect(await listMorningBriefRecipients(first, now)).toHaveLength(1);
    expect(await queued()).toMatchObject({ deepLinkPath: '/sponsor/' + one.id });
    expect(JSON.stringify(await queued())).not.toMatch(/Cloud Works|B23|Confirm demonstration/);
    expect(JSON.stringify(await inApp())).toContain('Confirm demonstration');
    await db.orgPartnerContact.delete({ where: { id: other.id } });
    await db.eventSponsorRep.update({ where: { id: membership.id }, data: { removedAt: now } });
    for (const brief of [await inApp(), await queued()]) {
      expect(brief?.deepLinkPath).toBe('/sponsor/' + one.id);
      expect(JSON.stringify(brief)).not.toMatch(/Cloud Works|B23|Confirm demonstration/);
    }
  });

  it('withholds legacy sponsor briefs from the wrong address even with a preselected role', async () => {
    const { actor, first, company, deal } = await fixture();
    const sponsor = await company('Legacy Group', actor.id);
    const es = await deal(sponsor.id, first.id);
    const queued = { clerkUserId: actor.id, name: 'Alex', email: actor.email, now, event: first, role: 'sponsor' as const };
    expect((await assembleMorningBrief(queued))?.deepLinkPath).toBe('/sponsor/' + es.id);
    state.verified.mockResolvedValue([randomUUID()]);
    expect(await assembleMorningBrief(queued)).toBeNull();
    expect(await listMorningBriefRecipients(first, now)).toEqual([]);
  });

  it('matches grant, event and verified recipient in both brief paths, including preselected roles', async () => {
    const { db, actor, first, second, company, deal, admin } = await fixture();
    const a = await company('North Garden');
    const one = await deal(a.id, first.id);
    await deal(a.id, second.id);
    const grant = await admin(one.id);
    const person = { clerkUserId: actor.id, name: 'Alex', email: actor.email, now };
    const scheduled = () => assembleMorningBrief({ event: first, ...person, role: 'sponsor' });
    const inApp = (eventSlug: string) => loadMorningBriefForUser({ eventSlug, ...person, siteRole: 'sponsor' });
    expect((await inApp(first.slug))?.deepLinkPath).toBe('/sponsor/' + one.id);
    expect((await inApp(second.slug))?.role).not.toBe('sponsor');
    expect((await scheduled())?.deepLinkPath).toBe('/sponsor/' + one.id);
    expect(await listMorningBriefRecipients(first, now)).toContainEqual(expect.objectContaining({
      email: actor.email, clerkUserId: actor.id, role: 'sponsor',
    }));
    state.verified.mockResolvedValue([actor.id, randomUUID()]);
    expect(await scheduled()).toBeNull();
    state.verified.mockResolvedValue([randomUUID()]);
    expect((await scheduled())?.role).not.toBe('sponsor');
    expect((await inApp(first.slug))?.role).not.toBe('sponsor');
    expect(await listMorningBriefRecipients(first, now)).toEqual([]);
    state.verified.mockRejectedValue(new Error('provider unavailable'));
    await expect(scheduled()).rejects.toThrow('Sponsor brief verification unavailable');
    expect((await inApp(first.slug))?.role).not.toBe('sponsor');
    state.verified.mockResolvedValue([actor.id]);
    await db.sponsor.update({ where: { id: a.id }, data: { contactEmail: 'new@example.org' } });
    expect(await scheduled()).toBeNull();
    expect((await inApp(first.slug))?.deepLinkPath).toBe('/sponsor/' + one.id);
    await db.sponsor.update({ where: { id: a.id }, data: { contactEmail: actor.email } });
    await db.eventSponsorRep.update({ where: { id: grant.id }, data: { removedAt: now } });
    expect((await scheduled())?.role).not.toBe('sponsor');
  });
});
