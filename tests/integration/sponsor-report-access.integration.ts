/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { discloseConsenteeAttendeesAction } from '@/app/(public)/sponsor/[eventSponsorId]/actions';
import { lockSponsorConsentForWithdrawal, SPONSOR_DATA_SHARING_PURPOSE } from '@/lib/sponsor-consent';

const state = vi.hoisted(() => ({
  db: undefined as unknown, actor: { id: '', email: '', role: 'speaker' },
}));
vi.mock('@/lib/db', () => ({ get prisma() { return state.db; } }));
vi.mock('@/lib/auth', () => ({
  requireAuthOrDemoEventSponsor: async () => ({ mode: 'user', userId: state.actor.id, readOnly: false }),
}));
vi.mock('@/lib/test-mode-server', () => ({ getCurrentUserOrTestIdentity: async () => state.actor }));
vi.mock('@/lib/demo-mode-guard', () => ({ assertNotDemoEvent: vi.fn() }));
vi.mock('@/lib/sponsor-consent-server', () => ({ resolveConsentSourceIp: async () => null }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const denied = { success: false, error: 'Could not load consented attendees.' };

describeWithPostgres('event-wide sponsor report (#880)', getDb => {
  async function fixture() {
    const db = getDb().client;
    const actor = { id: randomUUID(), email: 'member@example.test', role: 'speaker' };
    state.actor = actor;
    const { id: eventId } = await db.event.create({ data: {
      name: 'Test', slug: randomUUID(), startDate: new Date(), endDate: new Date(),
    } });
    const { id: sponsorId } = await db.sponsor.create({ data: {
      companyName: 'Fixture', contactName: 'Owner', contactEmail: actor.email,
    } });
    const { id: tierId } = await db.sponsorTier.create({ data: {
      eventId, name: 'Synthetic', benefits: [], price: 0, logoSize: 'small',
    } });
    const { id: eventSponsorId } = await db.eventSponsor.create({ data: { eventId, sponsorId, tierId } });
    const rep = await db.eventSponsorRep.create({ data: { eventSponsorId, clerkUserId: actor.id, isSponsorAdmin: true } });
    const ticket = await db.ticketType.create({ data: { eventId, name: 'Entry', price: 0, quantity: 10 } });
    const email = 'attendee@example.test';
    await db.registration.create({ data: {
      eventId, ticketTypeId: ticket.id, firstName: 'Sample', lastName: 'Person', email, status: 'CONFIRMED',
    } });
    const consent = await db.attendeeConsent.create({ data: {
      eventId, attendeeEmail: email, purpose: SPONSOR_DATA_SHARING_PURPOSE, consentText: 'Synthetic', granted: true,
    } });
    const reads = vi.fn(), locked = vi.fn(), audit = vi.fn();
    function observe(afterLock = async () => {}, afterAudit = async () => {}) {
      locked.mockClear();
      state.db = db.$extends({ query: {
        async $executeRaw({ args, query }) {
          const result = await query(args);
          if (!locked.mock.calls.length) { locked(); await afterLock(); }
          return result;
        },
        registration: { async findMany({ args, query }) { reads(); return query(args); } },
        attendeeConsent: { async findMany({ args, query }) { reads(); return query(args); } },
        auditLog: { async create({ args, query }) {
          const result = await query(args);
          audit();
          await afterAudit();
          return result;
        } },
      } });
    }
    observe();
    const send = () => discloseConsenteeAttendeesAction(eventSponsorId);
    const audits = () => db.auditLog.count({ where: { action: 'sponsor_attendee.disclose', entityId: eventId } });
    async function paid() {
      await db.sponsorEntitlementPolicy.create({ data: { eventId, reportsConfigured: true } });
      const { id: addOnId } = await db.sponsorAddOn.create({ data: { eventId, name: 'Extra', price: 10 } });
      await db.sponsorEntitlementSource.create({ data: { eventId, addOnId, attendeeReportAllowed: true } });
      return db.eventSponsorAddOn.create({ data: { eventSponsorId, addOnId, paid: true } });
    }
    return { db, eventId, eventSponsorId, tierId, sponsorId, actor, rep, email, consent, paid,
      send, reads, audit, audits, locked, observe };
  }

  it.each(['absent', 'disabled', 'denied', 'unpaid', 'removed', 'withdrawn payment', 'admin without package'])(
    'refuses %s before either attendee query', async mode => {
      const f = await fixture();
      const { db, eventId, tierId } = f;
      if (mode === 'admin without package') f.actor.role = 'admin';
      if (mode === 'disabled' || mode === 'denied') {
        await db.sponsorEntitlementPolicy.create({ data: { eventId, reportsConfigured: mode === 'denied' } });
        await db.sponsorEntitlementSource.create({ data: { eventId, tierId, attendeeReportAllowed: mode === 'disabled' } });
      }
      if (mode === 'unpaid' || mode === 'removed' || mode === 'withdrawn payment') {
        const { id } = await f.paid();
        const cancel = async () => { await db.eventSponsorAddOn.update({ where: { id }, data: { paid: false } }); };
        if (mode === 'unpaid') await cancel();
        else f.observe(mode === 'removed' ? async () => {
          await db.eventSponsorRep.update({ where: { id: f.rep.id }, data: { removedAt: new Date() } });
        } : cancel);
      }
      const result = await f.send();
      expect(f.locked).toHaveBeenCalledOnce();
      expect(f.reads).not.toHaveBeenCalled();
      expect(result).toEqual(denied);
      expect(await f.audits()).toBe(0);
    },
  );

  it('audits a paid export, then excludes a withdrawn attendee', async () => {
    const f = await fixture();
    await f.paid();
    const result = await f.send();
    expect(result.success).toBe(true);
    expect(result.csv).toContain(f.email);
    expect(f.reads).toHaveBeenCalledTimes(2);
    await f.db.attendeeConsent.update({ where: { id: f.consent.id }, data: { withdrawnAt: new Date() } });
    const retry = await f.send();
    expect(retry).toMatchObject({ success: true, attendees: [], excludedCount: 1 });
    expect(retry.csv).not.toContain(f.email);
    expect(await f.audits()).toBe(2);
  });

  it('rolls back an inserted audit and returns no data if the transaction fails', async () => {
    const f = await fixture();
    await f.paid();
    f.observe(undefined, async () => { throw new Error('synthetic-audit-failure'); });
    expect(await f.send()).toEqual(denied);
    expect(f.audit).toHaveBeenCalledOnce();
    expect(await f.audits()).toBe(0);
  });

  it('allows verified legacy access until the current contact changes', async () => {
    const f = await fixture();
    await f.paid();
    await f.db.eventSponsorRep.delete({ where: { id: f.rep.id } });
    await f.db.sponsor.update({ where: { id: f.sponsorId }, data: { clerkUserId: f.actor.id } });
    expect((await f.send()).success).toBe(true);
    f.reads.mockClear();
    f.observe(async () => {
      await f.db.sponsor.update({ where: { id: f.sponsorId }, data: { contactEmail: 'new@example.test' } });
    });
    expect(await f.send()).toEqual(denied);
    expect(f.locked).toHaveBeenCalledOnce();
    expect(await f.audits()).toBe(1);
    expect(f.reads).not.toHaveBeenCalled();
  });

  it('honors a scoped denial even with a paid package', async () => {
    const f = await fixture();
    await f.paid();
    await f.db.sponsorEntitlementSource.create({ data: {
      eventId: f.eventId, eventSponsorId: f.eventSponsorId, attendeeReportAllowed: false,
      approvedByUserId: 'organizer', approvedAt: new Date(), approvalReason: 'Synthetic exception',
    } });
    expect(await f.send()).toEqual(denied);
    expect(f.reads).not.toHaveBeenCalled();
    expect(await f.audits()).toBe(0);
  });

  it.each(['policy deactivation', 'source decision', 'exception insertion'])(
    'refuses %s committed after the initial gate but before report permission', async mode => {
      const f = await fixture();
      const purchase = await f.paid();
      f.observe(async () => {
        if (mode === 'policy deactivation') {
          await f.db.sponsorEntitlementPolicy.update({
            where: { eventId: f.eventId }, data: { reportsConfigured: false },
          });
        } else if (mode === 'source decision') {
          await f.db.sponsorEntitlementSource.updateMany({
            where: { eventId: f.eventId, addOnId: purchase.addOnId }, data: { attendeeReportAllowed: false },
          });
        } else {
          await f.db.sponsorEntitlementSource.create({ data: {
            eventId: f.eventId, eventSponsorId: f.eventSponsorId, attendeeReportAllowed: false,
            approvedByUserId: 'organizer', approvedAt: new Date(), approvalReason: 'Synthetic exception',
          } });
        }
      });
      expect(await f.send()).toEqual(denied);
      expect(f.locked).toHaveBeenCalledOnce();
      expect(f.reads).not.toHaveBeenCalled();
      expect(await f.audits()).toBe(0);
    },
  );

  async function waitForBlock(pid: number, done: () => boolean) {
    const deadline = Date.now() + 10000;
    while (!done() && Date.now() < deadline) {
      const [row] = await getDb().client.$queryRaw<{ blocked: boolean }[]>`
        SELECT cardinality(pg_blocking_pids(${pid}::int)) > 0 AS blocked`;
      if (row.blocked) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Expected a waiting transaction');
  }

  it.each(['membership', 'payment', 'withdrawal', 'policy deactivation', 'source decision', 'exception insertion'])('holds %s through audit commit', async mode => {
    const f = await fixture();
    const purchase = await f.paid();
    const writer = getDb().newClient();
    let rival: Promise<void> | undefined;
    let blocked = false;
    try {
      f.observe(undefined, async () => {
        let announce!: (pid: number) => void;
        const ready = new Promise<number>(resolve => { announce = resolve; });
        rival = writer.$transaction(async tx => {
          const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
          announce(pid);
          if (mode === 'membership') {
            await tx.eventSponsorRep.update({ where: { id: f.rep.id }, data: { removedAt: new Date() } });
          } else if (mode === 'payment') {
            await tx.eventSponsorAddOn.update({ where: { id: purchase.id }, data: { paid: false } });
          } else if (mode === 'policy deactivation') {
            await tx.sponsorEntitlementPolicy.update({
              where: { eventId: f.eventId }, data: { reportsConfigured: false },
            });
          } else if (mode === 'source decision') {
            await tx.sponsorEntitlementSource.updateMany({
              where: { eventId: f.eventId, addOnId: purchase.addOnId }, data: { attendeeReportAllowed: false },
            });
          } else if (mode === 'exception insertion') {
            await tx.sponsorEntitlementSource.create({ data: {
              eventId: f.eventId, eventSponsorId: f.eventSponsorId, attendeeReportAllowed: false,
              approvedByUserId: 'organizer', approvedAt: new Date(), approvalReason: 'Synthetic exception',
            } });
          } else {
            await lockSponsorConsentForWithdrawal(tx, f.eventId, f.email);
            await tx.attendeeConsent.update({ where: { id: f.consent.id }, data: { granted: false } });
          }
        }, { timeout: 20000 });
        let done = false;
        try {
          await Promise.race([
            ready.then(pid => waitForBlock(pid, () => done)),
            rival.then(() => { throw new Error('Early write'); }),
          ]);
        } finally {
          done = true;
        }
        blocked = true;
      });
      const result = await f.send();
      expect(blocked).toBe(true);
      expect(result.csv).toContain(f.email);
      await rival;
      f.observe();
      f.reads.mockClear();
      const next = await f.send();
      if (mode === 'withdrawal') {
        expect(next).toMatchObject({ success: true, attendees: [] });
        expect(next.csv).not.toContain(f.email);
      } else {
        expect(next).toEqual(denied);
        expect(f.reads).not.toHaveBeenCalled();
      }
      expect(await f.audits()).toBe(mode === 'withdrawal' ? 2 : 1);
    } finally {
      await rival?.catch(() => {});
      await writer.$disconnect();
    }
  });

  it('waits for a withdrawal that took the consent lock first', async () => {
    const f = await fixture();
    await f.paid();
    const writer = getDb().newClient();
    let attempt: ReturnType<typeof f.send> | undefined;
    try {
      await writer.$transaction(async tx => {
        await lockSponsorConsentForWithdrawal(tx, f.eventId, f.email);
        attempt = f.send();
        const deadline = Date.now() + 10000;
        while (true) {
          const waiters = await tx.$queryRaw<{ pid: number }[]>`
            SELECT pid FROM pg_stat_activity
            WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid)) AND wait_event = 'advisory'`;
          if (waiters.length > 0) break;
          if (Date.now() > deadline) throw new Error('Export never waited for withdrawal');
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(f.reads).not.toHaveBeenCalled();
        await tx.attendeeConsent.update({ where: { id: f.consent.id }, data: { withdrawnAt: new Date() } });
      }, { timeout: 20000 });
      expect(await attempt).toMatchObject({ success: true, attendees: [], excludedCount: 1 });
      expect(await f.audits()).toBe(1);
    } finally {
      await attempt?.catch(() => {});
      await writer.$disconnect();
    }
  });
});
