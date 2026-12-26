/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { exportSponsorLeadsAction } from '@/app/(public)/sponsor/[eventSponsorId]/lead-export-actions';
import { captureBoothLead } from '@/lib/booth-lead-capture';
import { issueBoothStaffTokenMaterial } from '@/lib/booth-staff-tokens';
import { sealLeadContactFields } from '@/lib/lead-contact-encryption';
import {
  BADGE_SCAN_SHARING_PURPOSE, SPONSOR_DATA_SHARING_PURPOSE, lockBadgeScanChoice,
} from '@/lib/sponsor-consent';

const state = vi.hoisted(() => ({
  db: undefined as unknown,
  actor: { id: '', email: '' as string | undefined, role: 'speaker' },
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.db; } }));
vi.mock('@/lib/auth', () => ({
  requireAuthOrDemoEventSponsor: async () => ({ mode: 'user', userId: state.actor.id, readOnly: false }),
  getCurrentUser: async () => state.actor,
}));

const header = '\uFEFFFirst name,Last name,Email,Company,Job title';
const badgeAction = 'sponsor_attendee.booth_scan_disclose';
const denied = { success: false, error: expect.any(String) };

describeWithPostgres('sponsor lead export (#872)', getDb => {
  beforeEach(() => { vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64')); });
  afterEach(() => { vi.unstubAllEnvs(); });

  async function fixture() {
    const db = getDb().client;
    state.db = db;
    const actor = { id: randomUUID(), email: randomUUID() + '@example.org', role: 'speaker' };
    state.actor = actor;
    const event = await db.event.create({ data: {
      name: 'Garden Expo', slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    const eventId = event.id;
    const sponsor = await db.sponsor.create({ data: {
      contactName: 'Bo', contactEmail: actor.email, companyName: 'Garden',
    } });
    const tier = await db.sponsorTier.create({ data: {
      name: 'Garden', price: 0, logoSize: 'small', benefits: [],
    } });
    const ticket = await db.ticketType.create({ data: { eventId, name: 'Entry', quantity: 500, price: 0 } });
    async function booth(owner: string, at: string) {
      const es = await db.eventSponsor.create({ data: { sponsorId: owner, eventId: at, tierId: tier.id } });
      const { rawToken, ...material } = issueBoothStaffTokenMaterial();
      const token = await db.boothStaffToken.create({ data: {
        eventSponsorId: es.id, issuedByUserId: 'organizer', ...material,
      } });
      return { eventSponsorId: es.id, capturedByTokenId: token.id, rawToken };
    }
    const { eventSponsorId, capturedByTokenId, rawToken } = await booth(sponsor.id, eventId);
    const rep = await db.eventSponsorRep.create({ data: { eventSponsorId, clerkUserId: actor.id, isSponsorAdmin: true } });
    const send = () => exportSponsorLeadsAction(eventSponsorId);
    const audits = () => db.auditLog.findMany({ where: {
      action: 'sponsor_leads.export', entityId: eventSponsorId,
    } });
    const entry = { eventSponsorId, capturedByTokenId, source: 'BOOTH_SCAN' as const };
    const device = { rawToken, deviceFingerprint: randomUUID() };
    async function manual(firstName: string, email?: string) {
      const result = await captureBoothLead({
        ...device, idempotencyKey: randomUUID(), contact: { firstName, email },
      });
      if (!result.ok) throw new Error('manual fixture failed');
      return result.lead;
    }
    async function badge(name: string, explicit = true) {
      const email = name + '@example.org';
      const registration = await db.registration.create({ data: {
        email, firstName: name, lastName: 'Holder', ticketTypeId: ticket.id, eventId, clerkUserId: 'buyer',
      } });
      const choice = await db.attendeeConsent.create({ data: {
        eventId, attendeeEmail: email, consentText: 'Synthetic choice', granted: true,
        purpose: explicit ? BADGE_SCAN_SHARING_PURPOSE : SPONSOR_DATA_SHARING_PURPOSE,
      } });
      const result = await captureBoothLead({
        ...device, idempotencyKey: randomUUID(), badgeCode: registration.qrCode,
      });
      if (!result.ok) throw new Error('badge fixture failed');
      return { email, registration, choice, lead: result.lead };
    }
    return { db, actor, sponsor, rep, event, entry, booth, manual, badge, send, audits };
  }

  it('exports 205 tied contacts once across batches, with no sibling event, other company or unsupported rows', async () => {
    const { db, actor, sponsor, event, booth, entry, send, audits } = await fixture();
    const other = await db.sponsor.create({ data: {
      companyName: 'Other', contactEmail: 'other@example.org', contactName: 'Lee',
    } });
    const elsewhere = await db.event.create({ data: {
      name: 'Elsewhere', slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    const foreign = await booth(other.id, event.id);
    const sibling = await booth(sponsor.id, elsewhere.id);
    for (const { eventSponsorId, capturedByTokenId } of [foreign, sibling]) {
      await db.lead.create({ data: {
        eventSponsorId, capturedByTokenId, source: 'BOOTH_SCAN', idempotencyKey: randomUUID(), firstName: 'Other',
      } });
      expect(await exportSponsorLeadsAction(eventSponsorId)).toEqual(denied);
    }
    const rows = Array.from({ length: 205 }, (_, i) => ({
      ...entry, id: 'lead-' + String(i).padStart(3, '0'), idempotencyKey: randomUUID(),
      email: 'repeat@example.org', firstName: 'Contact ' + i, capturedAt: new Date(1000),
    }));
    await db.lead.createMany({ data: [
      ...[...rows].reverse(),
      { ...entry, idempotencyKey: randomUUID(), source: 'VIRTUAL_BOOTH', firstName: 'Virtual' },
      { ...entry, idempotencyKey: randomUUID(), source: 'BADGE_SCAN', firstName: 'Rep' },
      { ...entry, idempotencyKey: randomUUID(), capturedByTokenId: null, firstName: 'Unknown' },
      { ...entry, idempotencyKey: randomUUID(), capturedByTokenId: foreign.capturedByTokenId, firstName: 'Wrong token' },
      { ...entry, idempotencyKey: randomUUID(), email: 'erased+111111111111@erased.invalid', firstName: 'Erased' },
      { ...entry, idempotencyKey: randomUUID() },
    ] });
    const csv = [header, ...rows.map(row => row.firstName + ',,repeat@example.org,,')].join('\r\n');
    expect(await send()).toEqual({ success: true, count: 205, csv });
    expect(await audits()).toEqual([{
      id: expect.any(String), createdAt: expect.any(Date), actorType: 'HUMAN', actorId: actor.id,
      action: 'sponsor_leads.export', entityType: 'EventSponsor', entityId: entry.eventSponsorId,
      diff: { eventId: event.id, count: 205 }, ip: null,
    }]);
  });

  it('handles revocation, ordinary reps, independent verified legacy grants, site admins and demo', async () => {
    const { db, actor, rep, sponsor, event, manual, send, audits } = await fixture();
    await manual('Garden');
    await db.eventSponsorRep.update({ where: { id: rep.id }, data: { isSponsorAdmin: false } });
    expect(await send()).toEqual(denied);
    await db.eventSponsorRep.update({ where: { id: rep.id }, data: { isSponsorAdmin: true, removedAt: new Date() } });
    expect(await send()).toEqual(denied);
    await db.sponsor.update({ where: { id: sponsor.id }, data: { clerkUserId: actor.id } });
    state.actor = { ...actor, email: undefined };
    expect(await send()).toEqual(denied);
    state.actor = actor;
    expect(await send()).toMatchObject({ success: true, count: 1 });
    const contact = await db.orgPartnerContact.create({ data: {
      sponsorId: sponsor.id, name: 'Other', email: 'other@example.org',
    } });
    expect(await send()).toEqual(denied);
    await db.orgPartnerContact.update({ where: { id: contact.id }, data: { email: actor.email.toUpperCase() } });
    expect(await send()).toMatchObject({ success: true, count: 1 });
    state.actor = { ...actor, id: 'site-admin', role: 'admin' };
    expect(await send()).toMatchObject({ success: true, count: 1 });
    await db.event.update({ where: { id: event.id }, data: { demoMode: true } });
    expect(await send()).toEqual(denied);
    state.actor = actor;
    expect(await send()).toEqual(denied);
    expect(await audits()).toHaveLength(3);
  });

  it('rejects a grant removed after the portal lookup and before reading any contacts', async () => {
    const { db, manual, send, rep, audits } = await fixture();
    await manual('Sensitive');
    const reads = vi.fn();
    state.db = db.$extends({ query: {
      eventSponsor: {
        async findMany({ args, query }) {
          const grants = await query(args);
          await db.eventSponsorRep.update({ where: { id: rep.id }, data: { removedAt: new Date() } });
          return grants;
        },
      },
      lead: { async findMany({ args, query }) { reads(); return query(args); } },
    } });
    expect(await send()).toEqual(denied);
    expect(await db.eventSponsorRep.findUnique({ where: { id: rep.id } })).toMatchObject({ removedAt: expect.any(Date) });
    expect(reads).not.toHaveBeenCalled();
    expect(await audits()).toEqual([]);
  });

  it('honors current badge choice, fallback, holder email, cancellation and transfers while preserving manual consent', async () => {
    const { db, badge, manual, send, event } = await fixture();
    const allowed = await badge('allowed');
    const refused = await badge('refused');
    const withdrawn = await badge('withdrawn', false);
    await badge('fallback', false);
    const unknown = await badge('unknown');
    const transfer = await badge('transfer');
    const replaced = await badge('replaced');
    const cancelled = await badge('cancelled');
    await manual('Verbal', refused.email);
    await manual('=FORMULA');
    await db.attendeeConsent.createMany({ data: [allowed.email, refused.email].map(attendeeEmail => ({
      eventId: event.id, attendeeEmail, consentText: 'General', purpose: SPONSOR_DATA_SHARING_PURPOSE,
      granted: attendeeEmail === refused.email,
    })) });
    await db.attendeeConsent.update({ where: { id: refused.choice.id }, data: { granted: false } });
    await db.attendeeConsent.update({ where: { id: withdrawn.choice.id }, data: { withdrawnAt: new Date() } });
    await db.attendeeConsent.delete({ where: { id: unknown.choice.id } });
    await db.registration.update({ where: { id: transfer.registration.id }, data: { qrCode: randomUUID() } });
    await db.registration.update({ where: { id: replaced.registration.id }, data: { email: allowed.email } });
    await db.registration.update({ where: { id: cancelled.registration.id }, data: { status: 'CANCELLED' } });
    const result = await send();
    if (!result.success) throw new Error('export rejected');
    expect(result.count).toBe(4);
    expect(result.csv.split('\r\n').sort()).toEqual([
      header, 'allowed,Holder,allowed@example.org,,', 'fallback,Holder,fallback@example.org,,',
      'Verbal,,refused@example.org,,', "'=FORMULA,,,,",
    ].sort());
  });

  it('omits conflicting, duplicate and orphaned badge evidence even when the audit loses the lead id', async () => {
    const { db, badge, audits, send } = await fixture();
    const first = await badge('conflict');
    const second = await badge('duplicate');
    const third = await badge('orphan');
    const fourth = await badge('missinghash');
    const audit = async (entityId: string) => db.auditLog.findFirstOrThrow({ where: { action: badgeAction, entityId } });
    const conflict = await audit(first.registration.id);
    await db.auditLog.update({ where: { id: conflict.id }, data: {
      diff: { ...conflict.diff as object, eventSponsorId: 'other' },
    } });
    const duplicate = await audit(second.registration.id);
    await db.auditLog.create({ data: { ...duplicate, id: randomUUID(), diff: duplicate.diff as object } });
    const orphan = await audit(third.registration.id);
    await db.auditLog.update({ where: { id: orphan.id }, data: { diff: { badgeCodeHash: 'malformed' } } });
    const malformed = await audit(fourth.registration.id);
    await db.auditLog.update({ where: { id: malformed.id }, data: { diff: {
      ...malformed.diff as object, badgeCodeHash: null,
    } } });
    expect(await send()).toEqual({ success: true, count: 0, csv: header });
    expect((await audits())[0].diff).toEqual(expect.objectContaining({ count: 0 }));
  });

  it('waits for a concurrent badge opt-out, sees the change and excludes a late offline insert', async () => {
    const { db, event, badge, entry, send, manual, audits } = await fixture();
    const holder = await badge('waiting');
    await manual('Present');
    const writer = getDb().newClient();
    let attempt: ReturnType<typeof send> | undefined;
    try {
      await writer.$transaction(async tx => {
        await lockBadgeScanChoice(tx, event.id, holder.email);
        attempt = send();
        // Prove the export actually waits on this transaction before changing consent.
        const deadline = Date.now() + 10000;
        while (true) {
          const waiters = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pid FROM pg_stat_activity
            WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid)) AND wait_event = 'advisory'`;
          if (waiters.length > 0) break;
          if (Date.now() > deadline) throw new Error('Export never waited for badge consent');
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        await tx.attendeeConsent.update({ where: { id: holder.choice.id }, data: { granted: false } });
        await tx.lead.create({ data: {
          ...entry, idempotencyKey: randomUUID(), firstName: 'Later', capturedAt: new Date(1000),
        } });
      }, { timeout: 20000 });
      expect(await attempt).toEqual({ success: true, count: 1, csv: header + '\r\nPresent,,,,' });
      expect((await audits())[0].diff).toEqual({ eventId: event.id, count: 1 });
      expect(await send()).toEqual({ success: true, count: 2, csv: header + '\r\nLater,,,,\r\nPresent,,,,' });
    } finally {
      await attempt;
      await writer.$disconnect();
    }
  }, 45000);

  it('withholds every row if the disclosure audit fails or a lead was sealed under another sponsorship', async () => {
    const { db, manual, send, entry, audits } = await fixture();
    await manual('Private');
    const broken = vi.fn(() => { throw new Error('private@example.org'); });
    state.db = db.$extends({ query: { auditLog: { create: broken } } });
    expect(await send()).toEqual(denied);
    expect(broken).toHaveBeenCalledOnce();
    state.db = db;
    await db.lead.create({ data: {
      ...entry, idempotencyKey: randomUUID(), ...sealLeadContactFields({ firstName: 'Wrong scope' }, 'other'),
    } });
    expect(await send()).toEqual(denied);
    expect(await audits()).toEqual([]);
  });
});
