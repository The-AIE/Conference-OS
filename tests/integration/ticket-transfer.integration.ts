/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { describeWithPostgres } from '../helpers/postgres-harness';
import { planImport, applyImport } from '@/lib/eventbrite/load';
import { createPrismaWriter } from '@/lib/eventbrite/write';
import { sealRegistrationAnswerValue, openRegistrationAnswerValue } from '@/lib/registration-answer-encryption';
import { hashTransferToken } from '@/lib/ticket-transfer';

const seam = vi.hoisted(() => ({ client: undefined as PrismaClient | undefined }));
vi.mock('@/lib/db', () => ({ get prisma() { return seam.client; } }));
vi.mock('@/lib/bot-protection', () => ({ assertNotBot: async () => ({ ok: true }) }));
vi.mock('@/lib/resend', () => ({ sendEmail: async () => ({ success: true }) }));
import { transferTicket } from '@/app/(public)/events/[eventSlug]/register/transfer/actions';

let db: PrismaClient;
describeWithPostgres('ticket transfer privacy', (getDb) => {
  beforeAll(() => {
    db = getDb().client;
    seam.client = db;
    vi.stubEnv('SECRETS_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.com');
  });
  afterAll(() => { vi.unstubAllEnvs(); });

  async function fixture() {
    const token = Buffer.from(randomUUID().replaceAll('-', '')).toString('base64url');
    const future = new Date(Date.now() + 60 * 86400_000);
    const event = await db.event.create({
      data: {
        name: 'Transfer privacy test', slug: `transfer-${randomUUID()}`,
        startDate: future, endDate: future, timezone: 'UTC', ticketTransfersEnabled: true,
        ticketTypes: { create: { name: 'Pass', price: 9900, quantity: 10 } },
        registrationQuestions: { create: { label: 'Dietary requirements', type: 'TEXT', displayOrder: 0 } },
      },
      include: { ticketTypes: true, registrationQuestions: true },
    });
    const registration = await db.registration.create({
      data: {
        eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
        firstName: 'Old', lastName: 'Holder', email: 'old@example.com', clerkUserId: 'old-user',
        transferTokenHash: hashTransferToken(token), transferTokenExpiresAt: future,
        emailVerifiedAt: new Date(), emailVerifyTokenHash: 'old-verification-token',
        firstTouchClickIds: { gclid: 'old-click' },
        answers: { create: { questionId: event.registrationQuestions[0].id, value: 'Private dietary answer' } },
        directoryProfile: { create: { eventId: event.id, bio: 'Private old biography', visible: true } },
      },
    });
    const other = await db.registration.create({
      data: {
        eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
        firstName: 'Other', lastName: 'Holder', email: 'other@example.com',
        answers: { create: { questionId: event.registrationQuestions[0].id, value: 'Other answer' } },
        directoryProfile: { create: { eventId: event.id, bio: 'Other biography' } },
      },
    });
    await db.attendeeMessage.create({ data: {
      eventId: event.id, fromRegistrationId: other.id, toRegistrationId: registration.id, body: 'Old private conversation',
    } });
    await db.crmNote.create({ data: { eventId: event.id, subjectKind: 'REGISTRATION', subjectId: registration.id, body: 'Private holder note' } });
    await db.espSync.create({ data: {
      eventId: event.id, provider: 'BEEHIIV', direction: 'OUTBOUND', recordType: 'REGISTRATION',
      recordId: registration.id, espContactId: 'old-provider-contact', status: 'SUCCESS',
    } });
    await db.crmSync.create({ data: {
      eventId: event.id, provider: 'monday', direction: 'push', recordType: 'registration',
      recordId: registration.id, crmRecordId: 'old-crm-contact', status: 'SUCCESS',
    } });
    return { registration, other, event, token };
  }

  it('commits the new identity with empty answers/profile and removes private messages and CRM data in PostgreSQL', async () => {
    const { registration, other, event, token } = await fixture();
    const request = { eventSlug: event.slug, token, firstName: 'New', lastName: 'Holder', email: 'new@example.com' };
    expect(await transferTicket(request)).toMatchObject({ data: { completed: true } });
    const recipient = await db.registration.findFirstOrThrow({
      where: { id: registration.id, email: request.email },
      include: { answers: true, directoryProfile: true, messagesReceived: true },
    });
    expect(recipient.answers).toEqual([]);
    expect(recipient.directoryProfile).toBeNull();
    expect(recipient.messagesReceived).toEqual([]);
    expect(recipient.emailVerifiedAt).toBeNull();
    expect(recipient.emailVerifyTokenHash).toBeNull();
    expect(recipient.firstTouchClickIds).toBeNull();
    expect(recipient.clerkUserId).not.toBe(registration.clerkUserId);
    expect(await db.crmNote.count({ where: { subjectId: registration.id } })).toBe(0);
    expect(await db.espSync.count({ where: { recordId: registration.id } })).toBe(0);
    expect(await db.crmSync.count({ where: { recordId: registration.id } })).toBe(0);
    expect(await db.registrationAnswer.findMany({ where: { registrationId: other.id } })).toHaveLength(1);
    expect(await db.directoryProfile.findUnique({ where: { registrationId: other.id } })).toMatchObject({ bio: 'Other biography' });
    await db.registrationAnswer.create({ data: { registrationId: registration.id, questionId: event.registrationQuestions[0].id, value: 'New dietary answer' } });
    await db.directoryProfile.create({ data: { eventId: event.id, registrationId: registration.id, bio: 'New biography' } });
    expect(await transferTicket(request)).toEqual({ data: { completed: true } });
    expect(await db.registrationAnswer.findMany({ where: { registrationId: registration.id } })).toMatchObject([{ value: 'New dietary answer' }]);
    expect(await db.directoryProfile.findUnique({ where: { registrationId: registration.id } })).toMatchObject({ bio: 'New biography' });
  });

  it('clears row-bound answers on transfer while other registrations remain decryptable (#534)', async () => {
    const { registration, other, event, token } = await fixture();
    const question = event.registrationQuestions[0];
    for (const holder of [registration, other]) {
      const value = sealRegistrationAnswerValue('Private dietary answer', question.label, {
        registrationId: holder.id, questionId: question.id,
      });
      expect(value).toEqual({ sealed: expect.stringMatching(/^enc:v1:row:/) });
      await db.registrationAnswer.updateMany({ where: { registrationId: holder.id }, data: { value } });
    }
    expect(await transferTicket({ eventSlug: event.slug, token, firstName: 'New', lastName: 'Holder', email: 'new@example.com' }))
      .toEqual({ data: { completed: true } });
    expect(await db.registrationAnswer.findMany({ where: { registrationId: registration.id } })).toEqual([]);
    const retained = await db.registrationAnswer.findFirstOrThrow({ where: { registrationId: other.id } });
    expect(openRegistrationAnswerValue(retained.value, retained)).toBe('Private dietary answer');
  });

  it('deduplicates the original Eventbrite attendee after transfer without adding a row or increasing sold', async () => {
    const { registration, event, token } = await fixture();
    const attendee = {
      id: `eb-${registration.id}`, order_id: 'original-order',
      profile: { first_name: 'Old', last_name: 'Holder', email: registration.email },
      barcodes: [{ barcode: `original-${registration.id}` }],
    };
    await db.registration.update({ where: { id: registration.id }, data: {
      eventbriteAttendeeId: attendee.id, eventbriteOrderId: attendee.order_id,
      eventbriteBarcode: attendee.barcodes[0].barcode,
      qrCode: `eb:${attendee.barcodes[0].barcode}`, registrationSource: 'EVENTBRITE',
    } });
    await db.ticketType.update({ where: { id: registration.ticketTypeId }, data: { sold: 2 } });
    expect(await transferTicket({ eventSlug: event.slug, token, firstName: 'New', lastName: 'Holder', email: 'new@example.com' }))
      .toMatchObject({ data: { completed: true } });

    const before = await db.registration.findMany({ where: { eventId: event.id } });
    const plan = planImport({
      attendees: [attendee], existingRegistrations: before, ticketTypes: event.ticketTypes,
      fallbackTicketTypeId: registration.ticketTypeId,
    });
    const result = await applyImport({
      eventId: event.id, actions: plan.actions, questions: event.registrationQuestions,
      dryRun: false, writer: createPrismaWriter(db),
      resolveClerkUser: async () => ({ clerkUserId: 'original-import-holder' }),
    });
    expect(await db.registration.count({ where: { eventId: event.id } })).toBe(before.length);
    expect(await db.ticketType.findUnique({ where: { id: registration.ticketTypeId } })).toMatchObject({ sold: 2 });
    expect(result).toMatchObject({ created: 0, skipped: 1, errors: 0, actions: [{
      kind: 'skip', reason: 'duplicate:eventbriteAttendeeId', existingRegistrationId: registration.id,
    }] });
    expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({
      email: 'new@example.com', eventbriteAttendeeId: attendee.id,
      eventbriteOrderId: attendee.order_id, eventbriteBarcode: null,
    });
  });

  it('rolls back the real identity update and answer deletion when profile deletion fails', async () => {
    const { registration, event, token } = await fixture();
    // The extension fails inside Prisma's real transaction, after the answer delete.
    seam.client = db.$extends({ query: { directoryProfile: {
      async deleteMany() { throw new Error('Injected profile delete failure'); },
    } } }) as unknown as PrismaClient;
    try {
      expect(await transferTicket({ eventSlug: event.slug, token, firstName: 'New', lastName: 'Holder', email: 'new@example.com' }))
        .toEqual({ error: 'The ticket could not be transferred. Please try again.' });
      expect(await db.registration.findUnique({ where: { id: registration.id } })).toMatchObject({
        email: 'old@example.com', transferTokenHash: hashTransferToken(token), transferCount: 0,
      });
      expect(await db.registrationAnswer.findMany({ where: { registrationId: registration.id } })).toMatchObject([{ value: 'Private dietary answer' }]);
      expect(await db.directoryProfile.findUnique({ where: { registrationId: registration.id } })).toMatchObject({ bio: 'Private old biography' });
      expect(await db.auditLog.count({ where: { entityId: registration.id } })).toBe(0);
    } finally {
      seam.client = db;
    }
  });
});
