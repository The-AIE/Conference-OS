/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { encodeCommunityPartnerNotes } from '@/lib/community-partners-core';
import { describeWithPostgres } from '../helpers/postgres-harness';

const state = vi.hoisted(() => ({
  db: undefined as unknown,
  actor: null as { id: string; email: string; role: string } | null,
  refresh: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.db; } }));
vi.mock('@/lib/auth', () => ({
  requirePageActor: async () => {
    if (!state.actor) throw new Error('Sign in');
    return state.actor;
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: state.refresh }));

import {
  publishPartnerPageAction,
  savePartnerPageAction,
} from '@/app/(public)/sponsor/[eventSponsorId]/partner-page-actions';
import {
  partnerPageLongSlugKey, publishPartnerPage, readPartnerPageEditor, savePartnerPageDraft,
} from '@/lib/partner-page';

const draft = {
  name: 'Guild', logoUrl: null, website: null, socialLinks: [], description: null, callToAction: null,
};

describeWithPostgres('partner page save and publish (#889)', getDb => {
  async function fixture() {
    const db = getDb().client;
    state.db = db;
    state.refresh.mockClear();
    const a = randomUUID();
    const b = randomUUID();
    const stranger = randomUUID();
    state.actor = { id: a, email: a + '@example.test', role: 'speaker' };
    async function company(companyName: string) {
      return db.sponsor.create({ data: {
        companyName, contactName: 'Person', contactEmail: 'person@example.test',
      } });
    }
    const shared = await company('River Guild');
    const foreign = await company('Other Guild');

    async function partner(sponsorId: string, companyName: string, eventName = 'Sample') {
      const event = await db.event.create({ data: {
        slug: randomUUID(), name: eventName, startDate: new Date(), endDate: new Date(),
      } });
      const org = await db.affiliateOrganization.create({ data: {
        eventId: event.id, name: companyName + '-' + randomUUID().slice(0, 8), quota: 1,
      } });
      const tier = await db.sponsorTier.create({ data: {
        eventId: event.id, name: 'Community Partner', price: 0, benefits: [], logoSize: 'small',
      } });
      const sponsorship = await db.eventSponsor.create({ data: {
        eventId: event.id, tierId: tier.id, sponsorId,
        affiliateOrganizationId: org.id, publishCodeOnPartnerPage: true,
        customBenefits: { partnerDiscountCodeId: 'keep-me' },
      } });
      return { event, org, sponsorship };
    }

    const one = await partner(shared.id, 'River Guild');
    const two = await partner(shared.id, 'River Guild', 'Other Event');
    const other = await partner(foreign.id, 'Other Guild');
    await db.eventSponsorRep.createMany({ data: [
      { clerkUserId: a, eventSponsorId: one.sponsorship.id, isSponsorAdmin: true },
      { clerkUserId: b, eventSponsorId: one.sponsorship.id, isSponsorAdmin: true },
      { clerkUserId: stranger, eventSponsorId: other.sponsorship.id, isSponsorAdmin: true },
    ] });

    const read = (eventSponsorId = one.sponsorship.id) =>
      db.partnerPage.findUnique({ where: { eventSponsorId } });
    const audits = async (eventSponsorId = one.sponsorship.id) => {
      const page = await read(eventSponsorId);
      return page ? db.auditLog.findMany({ where: { entityId: page.id }, orderBy: { createdAt: 'asc' } }) : [];
    };
    return { db, a, b, stranger, one, two, other, read, audits };
  }

  it('reads only the authorized event draft across fresh editing sessions without creating a row', async () => {
    const { db, a, b, stranger, one, two, other, read } = await fixture();
    const eventSponsorId = one.sponsorship.id;
    const target = { eventId: one.event.id, eventSponsorId };
    expect(await readPartnerPageEditor(a, eventSponsorId)).toEqual({
      ...target, pageId: null, revision: 0, status: 'DRAFT', publishedRevision: null, draft: {},
    });
    expect(await read()).toBeNull();
    expect(await savePartnerPageDraft(a, { eventSponsorId, revision: 0, draft })).toMatchObject({ ok: true });
    expect(await publishPartnerPage(a, { eventSponsorId, revision: 1 })).toMatchObject({ ok: true });
    const unpublished = { ...draft, name: 'Draft only' };
    expect(await savePartnerPageDraft(a, { eventSponsorId, revision: 1, draft: unpublished }))
      .toMatchObject({ ok: true, revision: 2 });
    expect(await readPartnerPageEditor(b, eventSponsorId)).toEqual({
      ...target, pageId: (await read())?.id, revision: 2, status: 'PUBLISHED',
      publishedRevision: 1, draft: unpublished,
    });
    expect((await read())?.published).toEqual(draft);
    expect(await readPartnerPageEditor(stranger, eventSponsorId)).toBeNull();
    expect(await readPartnerPageEditor(a, two.sponsorship.id)).toBeNull();
    expect(await readPartnerPageEditor(a, other.sponsorship.id)).toBeNull();
    expect(await readPartnerPageEditor('', eventSponsorId)).toBeNull();
    await db.eventSponsorRep.updateMany({ where: { clerkUserId: b, eventSponsorId }, data: { isSponsorAdmin: false } });
    expect(await readPartnerPageEditor(b, eventSponsorId)).toBeNull();
    await db.eventSponsorRep.updateMany({ where: { clerkUserId: a, eventSponsorId }, data: { removedAt: new Date() } });
    expect(await readPartnerPageEditor(a, eventSponsorId)).toBeNull();
  });

  it('denies editor reads when the linked event enters demo mode', async () => {
    const { db, a, one } = await fixture();
    expect(await readPartnerPageEditor(a, one.sponsorship.id)).not.toBeNull();
    await db.event.update({ where: { id: one.event.id }, data: { demoMode: true } });
    expect(await readPartnerPageEditor(a, one.sponsorship.id)).toBeNull();
  });

  it('denies a scoped editor reader for a foreign event tier, even when the partner link is valid', async () => {
    const { db, a, one, two, read } = await fixture();
    await db.eventSponsor.update({
      where: { id: one.sponsorship.id },
      data: { tierId: two.sponsorship.tierId },
    });
    expect(await readPartnerPageEditor(a, one.sponsorship.id)).toBeNull();
    expect(await read()).toBeNull();
  });

  it('denies first save when a same-event partner references another event tier', async () => {
    const { db, a, one, two, read, audits } = await fixture();
    await db.eventSponsor.update({
      where: { id: one.sponsorship.id },
      data: { tierId: two.sponsorship.tierId },
    });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft,
    })).toEqual({ ok: false, reason: 'denied' });
    expect(await read()).toBeNull();
    expect(await audits()).toHaveLength(0);
  });

  it('denies a stale save after the tier changes to a foreign event', async () => {
    const { db, a, one, two, read, audits } = await fixture();
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    const before = await read();
    await db.eventSponsor.update({
      where: { id: one.sponsorship.id },
      data: { tierId: two.sponsorship.tierId },
    });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 1, draft: { ...draft, name: 'Foreign' },
    })).toEqual({ ok: false, reason: 'denied' });
    expect(await read()).toEqual(before);
    expect(await audits()).toHaveLength(1);
  });

  it('denies publishing a previously saved draft after the tier changes to a foreign event', async () => {
    const { db, a, one, two, read, audits } = await fixture();
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    const before = await read();
    await db.eventSponsor.update({
      where: { id: one.sponsorship.id },
      data: { tierId: two.sponsorship.tierId },
    });
    expect(await publishPartnerPage(a, { eventSponsorId: one.sponsorship.id, revision: 1 }))
      .toEqual({ ok: false, reason: 'denied' });
    expect(await read()).toEqual(before);
    expect(await audits()).toHaveLength(1);
  });

  it('preserves global community tier eligibility and scopes a published row after a tier move', async () => {
    const { db, a, one, two, read, audits } = await fixture();
    const eventSponsorId = one.sponsorship.id;
    await db.sponsorTier.update({
      where: { id: one.sponsorship.tierId }, data: { eventId: null },
    });
    await db.eventSponsor.update({ where: { id: eventSponsorId }, data: { paid: true } });
    expect(await readPartnerPageEditor(a, eventSponsorId)).not.toBeNull();
    expect(await savePartnerPageDraft(a, { eventSponsorId, revision: 0, draft }))
      .toMatchObject({ ok: true, revision: 1 });
    expect(await publishPartnerPage(a, { eventSponsorId, revision: 1 }))
      .toMatchObject({ ok: true, revision: 1 });
    const before = await read();
    expect(before).toMatchObject({ status: 'PUBLISHED', publishedRevision: 1, published: draft });
    expect(await readPartnerPageEditor(a, eventSponsorId)).toMatchObject({ status: 'PUBLISHED', publishedRevision: 1, draft });
    await db.eventSponsor.update({
      where: { id: eventSponsorId }, data: { tierId: two.sponsorship.tierId },
    });
    expect(await readPartnerPageEditor(a, eventSponsorId)).toBeNull();
    expect(await read()).toEqual(before);
    expect(await audits()).toHaveLength(2);
  });

  it('lets an authorized organizer save and publish their own page', async () => {
    const { a, one, read, audits } = await fixture();
    const saved = await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft: { ...draft, name: 'River Guild' },
    });
    expect(saved).toMatchObject({ ok: true, revision: 1 });
    expect(await publishPartnerPage(a, { eventSponsorId: one.sponsorship.id, revision: 1 }))
      .toMatchObject({ ok: true, revision: 1 });
    expect(await read()).toMatchObject({
      status: 'PUBLISHED', revision: 1, publishedRevision: 1, publishedBy: a,
      draft: { ...draft, name: 'River Guild' }, published: { ...draft, name: 'River Guild' },
      legacySlug: 'river-guild', slug: 'river-guild',
    });
    expect(await audits()).toMatchObject([
      { action: 'partner.page.save', actorId: a },
      { action: 'partner.page.publish', actorId: a },
    ]);
  });

  it('does not assign an ambiguous existing name as the first canonical path of same-event partners', async () => {
    const { db, a, one, read } = await fixture();
    await db.eventSponsor.update({ where: { id: one.sponsorship.id }, data: { pipelineStage: 'COMMITTED' } });
    const otherSponsor = await db.sponsor.create({ data: {
      companyName: 'RIVER GUILD', contactName: 'Synthetic', contactEmail: 'peer@example.test',
    } });
    const otherOrg = await db.affiliateOrganization.create({ data: {
      eventId: one.event.id, name: 'Duplicate company fixture', quota: 1,
    } });
    const other = await db.eventSponsor.create({ data: {
      eventId: one.event.id, tierId: one.sponsorship.tierId, sponsorId: otherSponsor.id,
      affiliateOrganizationId: otherOrg.id, pipelineStage: 'COMMITTED',
    } });
    await db.eventSponsorRep.create({ data: {
      eventSponsorId: other.id, clerkUserId: a, isSponsorAdmin: true,
    } });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    const firstPage = await read();
    expect(firstPage?.slug).not.toBe('river-guild');
    expect(firstPage?.legacySlug).toBeNull();
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: other.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    const secondPage = await read(other.id);
    expect(secondPage?.slug).not.toBe('river-guild');
    expect(secondPage?.legacySlug).toBeNull();
    expect(secondPage?.slug).not.toBe(firstPage?.slug);
    expect(await db.partnerPage.count({ where: { eventId: one.event.id } })).toBe(2);
  });

  it('returns a conflict for a stale save and writes nothing', async () => {
    const { a, b, one, read, audits } = await fixture();
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    const before = await read();
    expect(await savePartnerPageDraft(b, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft: { ...draft, name: 'Stale' },
    })).toEqual({ ok: false, reason: 'conflict' });
    expect(await read()).toEqual(before);
    expect(await audits()).toHaveLength(1);
  });

  it('lets exactly one of two editors save the same revision', async () => {
    const { a, b, one, read, audits } = await fixture();
    await savePartnerPageDraft(a, { eventSponsorId: one.sponsorship.id, revision: 0, draft });
    const results = await Promise.all([
      savePartnerPageDraft(a, {
        eventSponsorId: one.sponsorship.id, revision: 1, draft: { ...draft, name: 'One' },
      }),
      savePartnerPageDraft(b, {
        eventSponsorId: one.sponsorship.id, revision: 1, draft: { ...draft, name: 'Two' },
      }),
    ]);
    expect(results.map((row) => row.ok).sort()).toEqual([false, true]);
    expect(await read()).toMatchObject({ revision: 2, published: null, status: 'DRAFT' });
    expect(await audits()).toHaveLength(2);
  });

  it('copies one exact draft and keeps that snapshot while the draft changes', async () => {
    const { a, b, one, read } = await fixture();
    await savePartnerPageDraft(a, { eventSponsorId: one.sponsorship.id, revision: 0, draft });
    expect(await publishPartnerPage(a, { eventSponsorId: one.sponsorship.id, revision: 1 }))
      .toMatchObject({ ok: true });
    expect(await savePartnerPageDraft(b, {
      eventSponsorId: one.sponsorship.id, revision: 1, draft: { ...draft, name: 'Edited' },
    })).toMatchObject({ ok: true, revision: 2 });
    expect(await read()).toMatchObject({
      status: 'PUBLISHED', revision: 2, publishedRevision: 1,
      published: draft, draft: { ...draft, name: 'Edited' }, publishedBy: a, updatedBy: b,
    });
  });

  it('rejects a stale publish after another editor saved', async () => {
    const { a, b, one, read } = await fixture();
    await savePartnerPageDraft(a, { eventSponsorId: one.sponsorship.id, revision: 0, draft });
    await savePartnerPageDraft(b, {
      eventSponsorId: one.sponsorship.id, revision: 1, draft: { ...draft, name: 'Newer' },
    });
    const before = await read();
    expect(await publishPartnerPage(a, { eventSponsorId: one.sponsorship.id, revision: 1 }))
      .toEqual({ ok: false, reason: 'conflict' });
    expect(await read()).toEqual(before);
    expect(before).toMatchObject({ status: 'DRAFT', published: null, revision: 2 });
  });

  it('never publishes unseen edits when publication races a save', async () => {
    const { a, b, one, read } = await fixture();
    await savePartnerPageDraft(a, { eventSponsorId: one.sponsorship.id, revision: 0, draft });
    const [saved, published] = await Promise.all([
      savePartnerPageDraft(a, {
        eventSponsorId: one.sponsorship.id, revision: 1, draft: { ...draft, name: 'Race' },
      }),
      publishPartnerPage(b, { eventSponsorId: one.sponsorship.id, revision: 1 }),
    ]);
    expect(saved).toMatchObject({ ok: true });
    expect(published.ok === true || published.ok === false).toBe(true);
    const page = await read();
    expect(page).toMatchObject({ revision: 2, draft: { ...draft, name: 'Race' } });
    if (published.ok) {
      expect(page).toMatchObject({ published: draft, publishedRevision: 1 });
    } else {
      expect(page).toMatchObject({ published: null, status: 'DRAFT' });
    }
  });

  it('denies a revoked editor, another partner, and a second event of the same company', async () => {
    const { db, a, stranger, one, two, other, read, audits } = await fixture();
    await savePartnerPageDraft(a, { eventSponsorId: one.sponsorship.id, revision: 0, draft });
    const before = await read();
    await db.eventSponsorRep.updateMany({
      where: { clerkUserId: a, eventSponsorId: one.sponsorship.id },
      data: { removedAt: new Date() },
    });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 1, draft: { ...draft, name: 'Nope' },
    })).toEqual({ ok: false, reason: 'denied' });
    expect(await publishPartnerPage(a, { eventSponsorId: one.sponsorship.id, revision: 1 }))
      .toEqual({ ok: false, reason: 'denied' });
    expect(await savePartnerPageDraft(stranger, {
      eventSponsorId: one.sponsorship.id, revision: 1, draft,
    })).toEqual({ ok: false, reason: 'denied' });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: other.sponsorship.id, revision: 0, draft,
    })).toEqual({ ok: false, reason: 'denied' });
    expect(await read()).toEqual(before);
    expect(await audits()).toHaveLength(1);

    await db.eventSponsorRep.create({ data: {
      clerkUserId: a, eventSponsorId: two.sponsorship.id, isSponsorAdmin: true,
    } });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: two.sponsorship.id, revision: 0, draft: { ...draft, name: 'Event Two' },
    })).toMatchObject({ ok: true });
    expect(await read()).toEqual(before);
    expect(await read(two.sponsorship.id)).toMatchObject({
      draft: { ...draft, name: 'Event Two' }, eventId: two.event.id,
    });
  });

  it('rejects unsafe content, extra fields, invalid persisted drafts, and leaves code settings alone', async () => {
    const { db, a, one, read, audits } = await fixture();
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0,
      draft: { ...draft, website: 'javascript:alert(1)' },
    })).toEqual({ ok: false, reason: 'invalid' });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0,
      draft: { ...draft, publishCodeOnPartnerPage: true },
    })).toEqual({ ok: false, reason: 'invalid' });
    expect(await read()).toBeNull();

    await savePartnerPageDraft(a, { eventSponsorId: one.sponsorship.id, revision: 0, draft });
    const page = await read();
    await db.partnerPage.update({
      where: { id: page!.id },
      data: { draft: { ...draft, contactEmail: 'private@example.test' } },
    });
    expect(await publishPartnerPage(a, { eventSponsorId: one.sponsorship.id, revision: 1 }))
      .toEqual({ ok: false, reason: 'invalid' });
    const sponsor = await db.eventSponsor.findUniqueOrThrow({ where: { id: one.sponsorship.id } });
    expect(sponsor.publishCodeOnPartnerPage).toBe(true);
    expect(sponsor.customBenefits).toEqual({ partnerDiscountCodeId: 'keep-me' });
    expect((await read())?.published).toBeNull();
    expect(await audits()).toHaveLength(1);
  });

  async function laterPartner(
    f: Awaited<ReturnType<typeof fixture>>, companyName: string,
  ) {
    const sponsor = await f.db.sponsor.create({ data: {
      companyName, contactName: 'Synthetic', contactEmail: 'later@example.test',
    } });
    const org = await f.db.affiliateOrganization.create({ data: {
      eventId: f.one.event.id, name: 'Later fixture ' + randomUUID().slice(0, 8), quota: 1,
    } });
    const later = await f.db.eventSponsor.create({ data: {
      eventId: f.one.event.id, tierId: f.one.sponsorship.tierId, sponsorId: sponsor.id,
      affiliateOrganizationId: org.id,
    } });
    await f.db.eventSponsorRep.create({ data: {
      eventSponsorId: later.id, clerkUserId: f.a, isSponsorAdmin: true,
    } });
    return later;
  }
  const rename = (f: Awaited<ReturnType<typeof fixture>>, companyName: string) =>
    f.db.sponsor.update({ where: { id: f.one.sponsorship.sponsorId }, data: { companyName } });
  const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest();

  it.each([81, 200, 399])('records a %i-character legacy name path in full on the first save', async (length) => {
    const f = await fixture();
    const path = 'r'.repeat(length);
    await rename(f, path.toUpperCase());
    expect(await savePartnerPageDraft(f.a, {
      eventSponsorId: f.one.sponsorship.id, revision: 0, draft: { ...draft, name: 'Long Path' },
    })).toMatchObject({ ok: true, revision: 1 });
    const page = await f.read();
    expect(page).toMatchObject({ slug: 'r'.repeat(80), legacySlug: null, legacyLongSlug: path });
    expect(Buffer.from(page!.legacyLongSlugKey!).equals(sha(path))).toBe(true);
    expect(Buffer.from(page!.legacyLongSlugKey!).equals(partnerPageLongSlugKey(path))).toBe(true);
    expect(await f.audits()).toHaveLength(1);
    // A reader finds the record by key, then confirms the full text.
    const found = await f.db.partnerPage.findUnique({
      where: { eventId_legacyLongSlugKey: { eventId: f.one.event.id, legacyLongSlugKey: partnerPageLongSlugKey(path) } },
    });
    expect(found?.legacyLongSlug).toBe(path);
    expect(await f.db.partnerPage.findUnique({
      where: { eventId_legacyLongSlugKey: { eventId: f.one.event.id, legacyLongSlugKey: partnerPageLongSlugKey(path + 'r') } },
    })).toBeNull();
  });

  it.each([80, 81])(
    'keeps a %i-character original path with its first owner through a rename, a same-name peer and withdrawal',
    async (length) => {
      const f = await fixture();
      const path = 'r'.repeat(length);
      await rename(f, path);
      expect(await savePartnerPageDraft(f.a, {
        eventSponsorId: f.one.sponsorship.id, revision: 0, draft,
      })).toMatchObject({ ok: true, revision: 1 });
      const original = await f.read();
      const alias = length > 80
        ? { legacySlug: null, legacyLongSlug: path }
        : { legacySlug: path, legacyLongSlug: null };
      expect(original).toMatchObject({ slug: 'r'.repeat(80), ...alias });

      await rename(f, 'Renamed Guild');
      const later = await laterPartner(f, path);
      expect(await savePartnerPageDraft(f.a, {
        eventSponsorId: later.id, revision: 0, draft,
      })).toMatchObject({ ok: true, revision: 1 });
      const laterPage = await f.read(later.id);
      // The old URL is not reassigned: the peer gets no legacy alias and a different canonical slug.
      expect(laterPage).toMatchObject({ legacySlug: null, legacyLongSlug: null, legacyLongSlugKey: null });
      expect(laterPage!.slug).not.toBe(original!.slug);
      expect(await f.read()).toMatchObject({ slug: original!.slug, ...alias });

      await f.db.partnerPage.update({ where: { id: original!.id }, data: {
        status: 'WITHDRAWN', withdrawnAt: new Date(), withdrawnBy: 'user_organizer',
      } });
      await f.db.sponsor.update({ where: { id: later.sponsorId }, data: { companyName: 'Later Renamed' } });
      const third = await laterPartner(f, path);
      // The name is unique again, but the withdrawn record still holds the path.
      expect(await savePartnerPageDraft(f.a, {
        eventSponsorId: third.id, revision: 0, draft,
      })).toMatchObject({ ok: true, revision: 1 });
      expect(await f.read(third.id)).toMatchObject({ legacySlug: null, legacyLongSlug: null });
      expect(await f.read()).toMatchObject({ status: 'WITHDRAWN', slug: original!.slug, ...alias });
      const holders = await f.db.partnerPage.findMany({ where: {
        eventId: f.one.event.id, OR: [{ legacySlug: path }, { legacyLongSlug: path }, { slug: path }],
      } });
      expect(holders.map((row) => row.id)).toEqual([original!.id]);
    },
  );

  it('does not hand a long path to a peer whose page was created while the owner had no record', async () => {
    const f = await fixture();
    const path = 'r'.repeat(81);
    await rename(f, path);
    const peer = await laterPartner(f, 'Peer Guild');
    expect(await savePartnerPageDraft(f.a, { eventSponsorId: peer.id, revision: 0, draft }))
      .toMatchObject({ ok: true });
    // The owner has no record yet, so its current name path is reserved for it.
    expect(await f.read(peer.id)).toMatchObject({ slug: 'peer-guild', legacySlug: 'peer-guild', legacyLongSlug: null });
    expect(await savePartnerPageDraft(f.a, { eventSponsorId: f.one.sponsorship.id, revision: 0, draft }))
      .toMatchObject({ ok: true });
    expect(await f.read()).toMatchObject({ legacyLongSlug: path });
  });

  it('stores two long paths that share their first 80 characters without merging them', async () => {
    const f = await fixture();
    const first = 'r'.repeat(80) + 'a';
    const second = 'r'.repeat(80) + 'b';
    await rename(f, first);
    const peer = await laterPartner(f, second);
    for (const eventSponsorId of [f.one.sponsorship.id, peer.id]) {
      expect(await savePartnerPageDraft(f.a, { eventSponsorId, revision: 0, draft }))
        .toMatchObject({ ok: true, revision: 1 });
    }
    const [mine, theirs] = [await f.read(), await f.read(peer.id)];
    expect(mine).toMatchObject({ slug: 'r'.repeat(80), legacyLongSlug: first });
    expect(theirs).toMatchObject({ slug: 'r'.repeat(78) + '-2', legacyLongSlug: second });
    expect(Buffer.from(mine!.legacyLongSlugKey!).equals(Buffer.from(theirs!.legacyLongSlugKey!))).toBe(false);
    // Renaming both leaves each original path with its first owner.
    await rename(f, 'Renamed One');
    await f.db.sponsor.update({ where: { id: peer.sponsorId }, data: { companyName: 'Renamed Two' } });
    const taker = await laterPartner(f, first);
    expect(await savePartnerPageDraft(f.a, { eventSponsorId: taker.id, revision: 0, draft }))
      .toMatchObject({ ok: true });
    expect(await f.read(taker.id)).toMatchObject({ legacySlug: null, legacyLongSlug: null });
    expect(await f.read()).toMatchObject({ legacyLongSlug: first });
    expect(await f.read(peer.id)).toMatchObject({ legacyLongSlug: second });
  });

  it.each([
    [81, 'short-first', 'DRAFT'],
    [81, 'long-first', 'DRAFT'],
    [399, 'short-first', 'DRAFT'],
    [399, 'long-first', 'DRAFT'],
    [81, 'short-first', 'PUBLISHED'],
    [399, 'short-first', 'WITHDRAWN'],
  ] as const)(
    'keeps an 80-character path apart from its %i-character extension (%s, 80-character owner %s)',
    async (length, order, status) => {
      const f = await fixture();
      const short = 'r'.repeat(80);
      const long = 'r'.repeat(length);
      await rename(f, short);
      const peer = await laterPartner(f, long);
      const ids = [f.one.sponsorship.id, peer.id];
      if (order === 'long-first') ids.reverse();
      expect(await savePartnerPageDraft(f.a, { eventSponsorId: ids[0], revision: 0, draft }))
        .toMatchObject({ ok: true, revision: 1 });
      if (status === 'PUBLISHED') {
        expect(await publishPartnerPage(f.a, { eventSponsorId: ids[0], revision: 1 }))
          .toMatchObject({ ok: true });
      }
      if (status === 'WITHDRAWN') {
        await f.db.partnerPage.update({ where: { id: (await f.read())!.id }, data: {
          status, withdrawnAt: new Date(), withdrawnBy: 'user_organizer',
        } });
      }
      expect(await savePartnerPageDraft(f.a, { eventSponsorId: ids[1], revision: 0, draft }))
        .toMatchObject({ ok: true, revision: 1 });
      const [mine, theirs] = [await f.read(), await f.read(peer.id)];
      // The 80-character owner keeps its own path in both orders.
      expect(mine).toMatchObject({
        status, slug: short, legacySlug: short, legacyLongSlug: null, legacyLongSlugKey: null,
      });
      // The extension gets a different address and its whole original path.
      expect(theirs).toMatchObject({ slug: 'r'.repeat(78) + '-2', legacySlug: null, legacyLongSlug: long });
      expect(Buffer.from(theirs!.legacyLongSlugKey!).equals(partnerPageLongSlugKey(long))).toBe(true);
    },
  );

  it('lets exactly one of two concurrent first saves record the long path', async () => {
    const f = await fixture();
    const path = 'r'.repeat(120);
    await rename(f, path);
    const results = await Promise.all([f.a, f.b].map((actor) => savePartnerPageDraft(actor, {
      eventSponsorId: f.one.sponsorship.id, revision: 0, draft,
    })));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await f.db.partnerPage.count({ where: { eventId: f.one.event.id } })).toBe(1);
    expect(await f.read()).toMatchObject({ legacyLongSlug: path, revision: 1 });
  });

  it('binds save and publish actions to the signed-in actor', async () => {
    const { a, one, read } = await fixture();
    state.actor = { id: a, email: a + '@example.test', role: 'speaker' };
    expect(await savePartnerPageAction(one.sponsorship.id, 0, draft))
      .toMatchObject({ success: true, revision: 1 });
    expect(await publishPartnerPageAction(one.sponsorship.id, 1))
      .toMatchObject({ success: true, revision: 1 });
    expect(await read()).toMatchObject({ status: 'PUBLISHED', publishedBy: a });
    expect(state.refresh).toHaveBeenCalled();
  });

  it('keeps a committed save successful when cache refresh fails', async () => {
    const { a, one, read } = await fixture();
    state.actor = { id: a, email: a + '@example.test', role: 'speaker' };
    state.refresh.mockImplementation((path: string) => {
      if (path.includes('/partners')) throw new Error('Synthetic refresh failure');
    });
    try {
      expect(await savePartnerPageAction(' ' + one.sponsorship.id + ' ', 0, draft))
        .toMatchObject({ success: true, revision: 1 });
      expect(await read()).toMatchObject({ revision: 1, draft });
      expect(state.refresh).toHaveBeenCalledWith('/sponsor/' + one.sponsorship.id);
    } finally {
      state.refresh.mockReset();
    }
  });

  it('lets a null or false demoMode event save and denies a demo event', async () => {
    const { db, a, one, two, read } = await fixture();
    await db.event.update({ where: { id: one.event.id }, data: { demoMode: null } });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    await db.eventSponsorRep.create({ data: {
      clerkUserId: a, eventSponsorId: two.sponsorship.id, isSponsorAdmin: true,
    } });
    await db.event.update({ where: { id: two.event.id }, data: { demoMode: false } });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: two.sponsorship.id, revision: 0, draft: { ...draft, name: 'Event Two' },
    })).toMatchObject({ ok: true, revision: 1 });
    await db.event.update({ where: { id: one.event.id }, data: { demoMode: true } });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 1, draft: { ...draft, name: 'Nope' },
    })).toEqual({ ok: false, reason: 'denied' });
    expect(await publishPartnerPage(a, { eventSponsorId: one.sponsorship.id, revision: 1 }))
      .toEqual({ ok: false, reason: 'denied' });
    expect(await read()).toMatchObject({ revision: 1, published: null, status: 'DRAFT' });
  });

  it('does not give a later partner a path another page still reserves after a rename', async () => {
    const { db, a, one, read } = await fixture();
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    expect(await read()).toMatchObject({ slug: 'river-guild', legacySlug: 'river-guild' });
    await db.sponsor.update({
      where: { id: one.sponsorship.sponsorId },
      data: { companyName: 'Renamed Guild' },
    });
    const laterSponsor = await db.sponsor.create({ data: {
      companyName: 'River Guild', contactName: 'Synthetic', contactEmail: 'later@example.test',
    } });
    const laterOrg = await db.affiliateOrganization.create({ data: {
      eventId: one.event.id, name: 'Later guild fixture', quota: 1,
    } });
    const later = await db.eventSponsor.create({ data: {
      eventId: one.event.id, tierId: one.sponsorship.tierId, sponsorId: laterSponsor.id,
      affiliateOrganizationId: laterOrg.id,
    } });
    await db.eventSponsorRep.create({ data: {
      eventSponsorId: later.id, clerkUserId: a, isSponsorAdmin: true,
    } });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: later.id, revision: 0, draft: { ...draft, name: 'River Guild' },
    })).toMatchObject({ ok: true, revision: 1 });
    const laterPage = await read(later.id);
    expect(laterPage?.slug).not.toBe('river-guild');
    expect(laterPage?.legacySlug).toBeNull();
    expect(await read()).toMatchObject({ slug: 'river-guild', legacySlug: 'river-guild' });
  });

  async function peerRenameFixture() {
    const f = await fixture();
    const peer = await f.db.sponsor.create({ data: {
      companyName: 'Peer Guild', contactName: 'Synthetic', contactEmail: 'peer@example.test',
    } });
    const org = await f.db.affiliateOrganization.create({ data: {
      eventId: f.one.event.id, name: 'Peer fixture', quota: 1,
    } });
    await f.db.eventSponsor.create({ data: {
      eventId: f.one.event.id, tierId: f.one.sponsorship.tierId, sponsorId: peer.id,
      affiliateOrganizationId: org.id, pipelineStage: 'COMMITTED',
    } });
    await f.db.eventSponsor.update({
      where: { id: f.one.sponsorship.id }, data: { pipelineStage: 'COMMITTED' },
    });
    return { ...f, peer, rename: { where: { id: peer.id }, data: { companyName: 'RIVER GUILD' } } };
  }

  it('allocates from the committed roster when a peer rename wins first', async () => {
    const f = await peerRenameFixture();
    const rival = getDb().newClient();
    let pending: ReturnType<typeof savePartnerPageDraft> | undefined;
    try {
      await rival.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM "EventSponsorRep"
          WHERE "eventSponsorId" = ${f.one.sponsorship.id} AND "clerkUserId" = ${f.a} FOR UPDATE`;
        expect(locked).toHaveLength(1);
        pending = savePartnerPageDraft(f.a, {
          eventSponsorId: f.one.sponsorship.id, revision: 0, draft,
        });
        const until = Date.now() + 3000;
        while (Date.now() < until) {
          const [row] = await tx.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (SELECT FROM pg_stat_activity
              WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))) AS blocked`;
          if (row.blocked) {
            await tx.sponsor.update(f.rename);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        throw new Error('First save did not reach the grant lock');
      }, { timeout: 10000 });
      expect(await pending).toMatchObject({ ok: true, revision: 1 });
      const after = await f.read();
      expect(after?.legacySlug).toBeNull();
      expect(after?.slug).not.toBe('river-guild');
      expect(await f.audits()).toHaveLength(1);
    } finally {
      await pending?.catch(() => {});
      await rival.$disconnect();
    }
  });

  it('keeps the unique name path when the first save wins before a peer rename', async () => {
    const f = await peerRenameFixture();
    expect(await savePartnerPageDraft(f.a, {
      eventSponsorId: f.one.sponsorship.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    await f.db.sponsor.update(f.rename);
    expect(await f.read()).toMatchObject({ slug: 'river-guild', legacySlug: 'river-guild' });
    expect(await f.audits()).toHaveLength(1);
  });

  it('denies a save after the community tier is renamed', async () => {
    const { db, a, one, read } = await fixture();
    await db.sponsorTier.update({
      where: { id: one.sponsorship.tierId },
      data: { name: 'Gold Sponsor' },
    });
    expect(await savePartnerPageDraft(a, {
      eventSponsorId: one.sponsorship.id, revision: 0, draft,
    })).toEqual({ ok: false, reason: 'denied' });
    expect(await read()).toBeNull();
  });

  it.each(['rename', 'event move'] as const)('observes a community tier %s before save commits', async (change) => {
    const f = await fixture();
    const rival = getDb().newClient();
    let pending: ReturnType<typeof savePartnerPageDraft> | undefined;
    try {
      await rival.$transaction(async (tx) => {
        await tx.sponsorTier.update({
          where: { id: f.one.sponsorship.tierId },
          data: change === 'rename' ? { name: 'Gold Sponsor' } : { eventId: f.two.event.id },
        });
        pending = savePartnerPageDraft(f.a, {
          eventSponsorId: f.one.sponsorship.id, revision: 0, draft,
        });
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const [row] = await tx.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT FROM pg_stat_activity
              WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
            ) AS blocked`;
          if (row.blocked) return;
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        throw new Error('Missing overlapping page write');
      }, { timeout: 10000 });
      expect(await pending).toEqual({ ok: false, reason: 'denied' });
      expect(await f.read()).toBeNull();
      expect(await f.audits()).toEqual([]);
    } finally {
      await pending?.catch(() => {});
      await rival.$disconnect();
    }
  });

  async function seeded() {
    const f = await fixture();
    expect(await savePartnerPageDraft(f.a, {
      eventSponsorId: f.one.sponsorship.id, revision: 0, draft,
    })).toMatchObject({ ok: true, revision: 1 });
    return f;
  }

  async function legacyFixture() {
    const f = await seeded();
    const notes = encodeCommunityPartnerNotes({
      eventSponsorId: f.one.sponsorship.id, affiliateOrgId: f.one.org.id,
    });
    await f.db.eventSponsor.update({
      where: { id: f.one.sponsorship.id },
      data: { affiliateOrganizationId: null, notes },
    });
    await f.db.affiliateOrganization.update({ where: { id: f.one.org.id }, data: { notes } });
    return f;
  }

  const save = (f: Awaited<ReturnType<typeof seeded>>) => savePartnerPageDraft(f.a, {
    eventSponsorId: f.one.sponsorship.id, revision: 1, draft: { ...draft, name: 'Next' },
  });
  const publish = (f: Awaited<ReturnType<typeof seeded>>) => publishPartnerPage(f.a, {
    eventSponsorId: f.one.sponsorship.id, revision: 1,
  });

  it.each(['save', 'publish'] as const)('rechecks a legacy association removed after the %s snapshot', async (kind) => {
    const f = await legacyFixture();
    const before = await f.read();
    const rival = getDb().newClient();
    let reads = 0;
    try {
      state.db = f.db.$extends({ query: { affiliateOrganization: {
        async findFirst({ args, query }) {
          const snapshot = await query(args);
          if (++reads === 1) {
            await rival.affiliateOrganization.update({ where: { id: f.one.org.id }, data: { notes: null } });
          }
          return snapshot;
        },
      } } });
      expect(await (kind === 'save' ? save(f) : publish(f))).toEqual({ ok: false, reason: 'denied' });
      expect(await rival.affiliateOrganization.findUniqueOrThrow({ where: { id: f.one.org.id } }))
        .toMatchObject({ notes: null });
      expect(await f.read()).toEqual(before);
      expect(await f.audits()).toHaveLength(1);
    } finally {
      state.db = f.db;
      await rival.$disconnect();
    }
  });

  it.each(['save', 'publish'] as const)('rolls back a %s if its audit cannot commit', async (kind) => {
    const f = await seeded();
    const before = await f.read();
    state.db = f.db.$extends({ query: { auditLog: {
      async create({ args, query }) {
        await query(args);
        throw new Error('Synthetic audit failure');
      },
    } } });
    try {
      await expect(kind === 'save' ? save(f) : publish(f)).rejects.toThrow('Synthetic audit failure');
      expect(await f.read()).toEqual(before);
      expect(await f.audits()).toHaveLength(1);
    } finally {
      state.db = f.db;
    }
  });

  const races = [
    { change: 'revocation', kind: 'save' },
    { change: 'revocation', kind: 'publish' },
    { change: 'withdrawal', kind: 'publish' },
    { change: 'unlink', kind: 'publish' },
  ] as const;

  async function changeAccess(
    tx: Prisma.TransactionClient,
    f: Awaited<ReturnType<typeof legacyFixture>>,
    change: typeof races[number]['change'],
  ) {
    if (change === 'withdrawal') {
      await tx.partnerPage.update({
        where: { eventSponsorId: f.one.sponsorship.id },
        data: { status: 'WITHDRAWN', withdrawnAt: new Date() },
      });
    } else if (change === 'unlink') {
      await tx.affiliateOrganization.update({ where: { id: f.one.org.id }, data: { notes: null } });
    } else {
      const result = await tx.eventSponsorRep.updateMany({
        where: { clerkUserId: f.a, eventSponsorId: f.one.sponsorship.id },
        data: { removedAt: new Date() },
      });
      expect(result.count).toBe(1);
    }
  }

  it.each(races)('observes $change before $kind commits', async ({ change, kind }) => {
    const f = await legacyFixture();
    const rival = getDb().newClient();
    let pending: ReturnType<typeof savePartnerPageDraft> | undefined;
    try {
      const expected = await rival.$transaction(async (tx) => {
        await changeAccess(tx, f, change);
        const result = await tx.partnerPage.findUniqueOrThrow({
          where: { eventSponsorId: f.one.sponsorship.id },
        });
        pending = kind === 'save' ? save(f) : publish(f);
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
          const [row] = await tx.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT FROM pg_stat_activity
              WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))
            ) AS blocked`;
          if (row.blocked) return result;
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        throw new Error('Missing overlapping page write');
      }, { timeout: 10000 });
      expect(await pending).toEqual({ ok: false, reason: 'denied' });
      expect(await f.read()).toEqual(expected);
      expect(await f.audits()).toHaveLength(1);
    } finally {
      await pending?.catch(() => {});
      await rival.$disconnect();
    }
  });

  it.each(races)('holds the $kind through its audit before $change', async ({ change, kind }) => {
    const f = await legacyFixture();
    const rival = getDb().newClient();
    let pending: Promise<void> | undefined;
    let observed = false;
    try {
      state.db = f.db.$extends({ query: { auditLog: {
        async create({ args, query }) {
          const audit = await query(args);
          let announce!: (pid: number) => void;
          const connected = new Promise<number>((resolve) => { announce = resolve; });
          pending = rival.$transaction(async (tx) => {
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            announce(pid);
            await changeAccess(tx, f, change);
          }, { timeout: 10000 });
          const pid = await Promise.race([
            connected,
            pending.then(() => { throw new Error('Unexpected early commit'); }),
          ]);
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            const [row] = await f.db.$queryRaw<{ blocked: boolean }[]>`
              SELECT cardinality(pg_blocking_pids(${pid}::int)) > 0 AS blocked`;
            if (row.blocked) {
              observed = true;
              return audit;
            }
            await new Promise((resolve) => setTimeout(resolve, 15));
          }
          throw new Error('Access changed before page commit');
        },
      } } });
      expect(await (kind === 'save' ? save(f) : publish(f))).toMatchObject({ ok: true });
      expect(observed).toBe(true);
      await pending;
      state.db = f.db;
      const after = await f.read();
      expect(after).toMatchObject(kind === 'save'
        ? { revision: 2, draft: { ...draft, name: 'Next' }, published: null, updatedBy: f.a }
        : {
            publishedRevision: 1, published: draft, publishedBy: f.a,
            status: change === 'withdrawal' ? 'WITHDRAWN' : 'PUBLISHED',
          });
      expect(await publishPartnerPage(f.a, {
        eventSponsorId: f.one.sponsorship.id, revision: after!.revision,
      })).toEqual({ ok: false, reason: 'denied' });
      expect(await f.read()).toEqual(after);
      expect(await f.audits()).toHaveLength(2);
    } finally {
      state.db = f.db;
      await pending?.catch(() => {});
      await rival.$disconnect();
    }
  });
});
