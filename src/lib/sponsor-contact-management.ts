/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { Prisma } from '@prisma/client';
import {
  addOrgPartnerContact,
  deleteOrgPartnerContact,
  updateOrgPartnerContact,
} from '@/lib/org-partner-contacts';
import {
  ONLY_CONTACT_DELETE_ERROR,
  normalizeContactEmail,
  parseOrgPartnerContactInput,
} from '@/lib/org-partner-contacts-core';
import { companyEditor } from '@/lib/sponsor-company-access';
import {
  type LegacyEvidence,
  VerificationRequired,
  withSponsorContactTransaction,
} from '@/lib/sponsor-contact-revocation';

type Tx = Prisma.TransactionClient;

export type SponsorContactInput = { name: string; email: string; role: string; isPrimary: boolean };
export type SponsorContactResult =
  | { ok: true; warning: string | null }
  | { ok: false; reason: 'denied' | 'missing' | 'invalid' | 'last' | 'grant'; error?: string };

/** The new address would let an account in without a fresh invitation. */
class ImplicitGrant extends Error {}

// Membership is read inside the serializable transaction that writes, and
// again on every retry, so a concurrent removal of the actor loses no race.
async function editableCompany(tx: Tx, eventSponsorId: string, actorId: string) {
  const row = await tx.eventSponsor.findFirst({
    where: { id: eventSponsorId, reps: { some: companyEditor(actorId) } },
    select: { sponsorId: true },
  });
  return row
    ? { kind: 'sponsor' as const, id: row.sponsorId, wizardEventSponsorId: eventSponsorId }
    : null;
}

/**
 * A contact row is not access, but two older paths read contact addresses:
 * a live invitation for the address, and a company account binding whose
 * verified mailbox is on the record. Refuse an address that would satisfy
 * either one for the first time. An organizer can still add it.
 */
async function assertNoImplicitGrant(tx: Tx, sponsorId: string, email: string, evidence?: LegacyEvidence) {
  const sponsor = await tx.sponsor.findUnique({
    where: { id: sponsorId },
    select: { clerkUserId: true, contactEmail: true, contacts: { select: { email: true } } },
  });
  if (!sponsor) throw new Error('Sponsor unavailable');
  const record = new Set(sponsor.contacts.length
    ? sponsor.contacts.map(contact => normalizeContactEmail(contact.email))
    : [normalizeContactEmail(sponsor.contactEmail)]);
  if (record.has(email)) return;

  const invites = await tx.partnerOnboardingInvite.findMany({
    where: { sponsorId, status: { in: ['PENDING', 'REDEEMED'] }, revokedAt: null },
    select: { email: true },
  });
  if (invites.some(invite => normalizeContactEmail(invite.email) === email)) throw new ImplicitGrant();

  if (!sponsor.clerkUserId) return;
  if (!evidence) throw new VerificationRequired(sponsor.clerkUserId);
  if (evidence.userId !== sponsor.clerkUserId) throw new Error('Sponsor account changed. Please retry.');
  const verified = evidence.emails?.map(normalizeContactEmail) ?? [];
  if (verified.includes(email) && !verified.some(address => address && record.has(address))) {
    throw new ImplicitGrant();
  }
}

async function manage(
  eventSponsorId: string,
  actorId: string,
  run: (
    tx: Tx, parent: NonNullable<Awaited<ReturnType<typeof editableCompany>>>, evidence?: LegacyEvidence,
  ) => Promise<SponsorContactResult>,
): Promise<SponsorContactResult> {
  try {
    return await withSponsorContactTransaction(async (tx, evidence) => {
      const parent = await editableCompany(tx, eventSponsorId, actorId);
      return parent ? run(tx, parent, evidence) : { ok: false, reason: 'denied' };
    });
  } catch (error) {
    if (error instanceof ImplicitGrant) return { ok: false, reason: 'grant' };
    throw error;
  }
}

export async function addSponsorContact(
  eventSponsorId: string, actorId: string, input: SponsorContactInput,
): Promise<SponsorContactResult> {
  const parsed = parseOrgPartnerContactInput(input);
  if (!parsed.ok) return { ok: false, reason: 'invalid', error: parsed.error };
  return manage(eventSponsorId, actorId, async (tx, parent, evidence) => {
    await assertNoImplicitGrant(tx, parent.id, parsed.value.email, evidence);
    const { warning } = await addOrgPartnerContact(parent, input, tx, evidence);
    return { ok: true, warning };
  });
}

export async function updateSponsorContact(
  eventSponsorId: string, actorId: string, contactId: string, input: SponsorContactInput,
): Promise<SponsorContactResult> {
  const parsed = parseOrgPartnerContactInput(input);
  if (!parsed.ok) return { ok: false, reason: 'invalid', error: parsed.error };
  return manage(eventSponsorId, actorId, async (tx, parent, evidence) => {
    const current = await tx.orgPartnerContact.findFirst({
      where: { id: contactId, sponsorId: parent.id }, select: { email: true },
    });
    if (!current) return { ok: false, reason: 'missing' };
    if (normalizeContactEmail(current.email) !== parsed.value.email) {
      await assertNoImplicitGrant(tx, parent.id, parsed.value.email, evidence);
    }
    const { warning } = await updateOrgPartnerContact(parent, contactId, input, tx, evidence);
    return { ok: true, warning };
  });
}

export async function removeSponsorContact(
  eventSponsorId: string, actorId: string, contactId: string,
): Promise<SponsorContactResult> {
  return manage(eventSponsorId, actorId, async (tx, parent, evidence) => {
    const [current, others] = await Promise.all([
      tx.orgPartnerContact.findFirst({ where: { id: contactId, sponsorId: parent.id }, select: { id: true } }),
      tx.orgPartnerContact.count({ where: { sponsorId: parent.id, NOT: { id: contactId } } }),
    ]);
    if (!current) return { ok: false, reason: 'missing' };
    if (others === 0) return { ok: false, reason: 'last', error: ONLY_CONTACT_DELETE_ERROR };
    await deleteOrgPartnerContact(parent, contactId, tx, evidence);
    return { ok: true, warning: null };
  });
}
