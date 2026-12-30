/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { loadSponsorEntitlements, sponsorAttendeeReportAllowed, sponsorTicketLimit } from '@/lib/sponsor-entitlements';

describeWithPostgres('sponsor add-on payment state (#877)', getDb => {
  it('reads changes and rollback on the right transaction and keeps exceptions scoped', async () => {
    const db = getDb().client;
    const { id: eventId } = await db.event.create({ data: {
      name: 'Test', slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    const { id: tierId } = await db.sponsorTier.create({ data: {
      eventId, name: 'Tier', price: 0, logoSize: 'small', benefits: [],
    } });
    const { id: sponsorId } = await db.sponsor.create({ data: {
      companyName: 'Fixture', contactName: 'Alex', contactEmail: 'alex@example.org',
    } });
    const { id: eventSponsorId } = await db.eventSponsor.create({ data: { eventId, tierId, sponsorId } });
    const scope = { eventId, eventSponsorId };
    const { id: ticketTypeId } = await db.ticketType.create({ data: { eventId, name: 'Pass', quantity: 20, price: 0 } });
    await db.sponsorEntitlementPolicy.create({ data: { eventId, ticketsConfigured: true, reportsConfigured: true } });
    async function addOn(quantity: number, attendeeReportAllowed: boolean) {
      const { id: addOnId } = await db.sponsorAddOn.create({ data: { eventId, name: randomUUID(), price: 100 } });
      const { id: sourceId } = await db.sponsorEntitlementSource.create({ data: {
        eventId, addOnId, attendeeReportAllowed,
      } });
      await db.sponsorTicketAllowance.create({ data: { eventId, ticketTypeId, sourceId, quantity } });
      return db.eventSponsorAddOn.create({ data: { eventSponsorId, addOnId, paid: false } });
    }
    const grant = await addOn(2, true);
    const denial = await addOn(8, false);
    async function benefits(reader: Parameters<typeof loadSponsorEntitlements>[0]) {
      const r = await loadSponsorEntitlements(reader, scope);
      if (!r) throw new Error('Missing sponsorship');
      return [sponsorTicketLimit(r, ticketTypeId), sponsorAttendeeReportAllowed(r)];
    }
    const states = [await benefits(db)];
    await db.eventSponsorAddOn.update({ where: { id: grant.id }, data: { paid: true } });
    states.push(await benefits(db));
    await expect(db.$transaction(async tx => {
      await tx.eventSponsorAddOn.update({ where: { id: denial.id }, data: { paid: true } });
      states.push(await benefits(tx));
      throw new Error('fixture rollback');
    })).rejects.toThrow('fixture rollback');
    states.push(await benefits(db));
    await db.eventSponsorAddOn.update({ where: { id: grant.id }, data: { paid: false } });
    states.push(await benefits(db));
    await db.sponsorEntitlementSource.create({ data: {
      ...scope, attendeeReportAllowed: true, approvedByUserId: 'organizer', approvedAt: new Date(),
      approvalReason: 'Report only',
    } });
    states.push(await benefits(db));
    expect(await loadSponsorEntitlements(db, { ...scope, eventId: randomUUID() })).toBeNull();
    expect(states).toEqual([[0, false], [2, true], [10, false], [2, true], [0, false], [0, true]]);
  });
});
