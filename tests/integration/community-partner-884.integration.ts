/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { applicationSchema, recordApplication } from '@/lib/community-partner-application';

describeWithPostgres('community partner submissions (#884)', getDb => {
  it('commits one immutable application despite races, lost responses and a failed receipt', async () => {
    const db = getDb().client;
    const event = async () => db.event.create({ data: {
      slug: randomUUID(), name: 'Community test', status: 'PUBLISHED', startDate: new Date(), endDate: new Date(Date.now() + 86400000),
    } });
    const a = await event();
    const b = await event();
    const input = applicationSchema.parse({
      retryKey: randomUUID(), groupName: 'Club',
      organizers: [{ name: 'One', email: 'ONE@example.org' }, { name: 'Two', email: 'two@example.org' }],
    });
    const send = vi.fn().mockRejectedValue(new Error('mail offline'));
    const submit = () => recordApplication(db, a, input, send);
    const ids = await Promise.all([submit(), submit()]);
    expect(ids[0]).toBe(ids[1]);
    expect(await recordApplication(db, a, {
      ...input, groupName: 'Mutation', organizers: [{ name: 'Other', email: 'other@example.org' }],
    }, send)).toBe(ids[0]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('one@example.org', ids[0], a.name);
    const applications = await db.communityPartnerApplication.findMany({
      where: { eventId: a.id }, select: {
        groupName: true, status: true, eventSponsorId: true,
        organizers: { select: { email: true, inviteId: true, deliveryState: true }, orderBy: { email: 'asc' } },
      },
    });
    expect(applications).toEqual([{
      groupName: 'Club', status: 'PENDING', eventSponsorId: null,
      organizers: ['one@example.org', 'two@example.org'].map(email => ({ email, inviteId: null, deliveryState: null })),
    }]);
    expect(await db.eventSponsor.count({ where: { eventId: a.id } })).toBe(0);
    expect(await recordApplication(db, b, input, send)).not.toBe(ids[0]);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
