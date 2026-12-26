/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { Prisma } from '@prisma/client';
import {
  addOrgPartnerContact,
  deleteOrgPartnerContact,
  ensurePrimaryFromEmbedded,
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
  SponsorContactScopeError,
  VerificationRequired,
  withSponsorContactTransaction,
} from '@/lib/sponsor-contact-revocation';

type Tx = Prisma.TransactionClient;

export type SponsorContactInput = { name: string; email: string; role: string; isPrimary: boolean };
export type SponsorContactResult =
  | { ok: true; warning: string | null }
  | { ok: false; reason: 'denied' | 'missing' | 'invalid' | 'last' | 'grant' | 'primary'; error?: string };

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

// An expired pending link cannot be redeemed. A redeemed grant outlives its link.
function liveInvites(now: Date): Prisma.PartnerOnboardingInviteWhereInput {
  return { revokedAt: null, OR: [{ status: 'PENDING', expiresAt: { gt: now } }, { status: 'REDEEMED' }] };
}

/** The bound account's verified mailboxes, or null once that account is gone. */
function boundMailboxes(accountId: string, evidence?: LegacyEvidence) {
  if (!evidence) throw new VerificationRequired(accountId);
  if (evidence.userId !== accountId) throw new Error('Sponsor account changed. Please retry.');
  return evidence.emails?.map(normalizeContactEmail) ?? null;
}

/**
 * A contact row is not access, but two older paths read contact addresses:
 * a live invitation for the address, and a company account binding, which
 * opens the portal when the account's primary mailbox is on the record. The
 * evidence does not say which mailbox is primary, so refuse any verified
 * mailbox of the bound account that is not already on the record. An
 * organizer can still add it.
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
    where: { sponsorId, ...liveInvites(new Date()) },
    select: { email: true },
  });
  if (invites.some(invite => normalizeContactEmail(invite.email) === email)) throw new ImplicitGrant();

  if (sponsor.clerkUserId && boundMailboxes(sponsor.clerkUserId, evidence)?.includes(email)) {
    throw new ImplicitGrant();
  }
}

// A promotion redirects organizer mail at every sponsorship. Throw to roll
// back any embedded contact materialized earlier in the same transaction.
class SharedPrimaryChange extends Error {}

async function assertSingleSponsorship(tx: Tx, parent: Company) {
  const sibling = await tx.eventSponsor.findFirst({
    where: { sponsorId: parent.id, id: { not: parent.wizardEventSponsorId } },
    select: { id: true },
  });
  if (sibling) throw new SharedPrimaryChange();
}

/**
 * The shared writer refuses to release a sibling event's redeemed grant. Two
 * effects at sibling events have no grant to release and would pass it: a
 * live invitation that has not produced a membership, and company-wide
 * access through an account binding whose mailbox is leaving the record.
 * An administrator of one sponsorship leaves both to an organizer.
 */
async function assertNoSiblingLoss(
  tx: Tx, parent: Company, contactId: string, leaving: string | null, evidence?: LegacyEvidence,
) {
  if (!leaving) return;
  const [others, sibling, sponsor] = await Promise.all([
    tx.orgPartnerContact.findMany({ where: { sponsorId: parent.id, NOT: { id: contactId } }, select: { email: true } }),
    tx.eventSponsor.findFirst({
      where: { sponsorId: parent.id, id: { not: parent.wizardEventSponsorId } }, select: { id: true },
    }),
    tx.sponsor.findUnique({ where: { id: parent.id }, select: { clerkUserId: true } }),
  ]);
  // Another row keeps the address on the record, so nothing is revoked.
  if (!sibling || others.some(contact => normalizeContactEmail(contact.email) === leaving)) return;

  const invites = await tx.partnerOnboardingInvite.findMany({
    where: {
      sponsorId: parent.id, ...liveInvites(new Date()),
      AND: [{ OR: [{ eventSponsorId: null }, { eventSponsorId: { not: parent.wizardEventSponsorId } }] }],
    },
    select: { email: true },
  });
  if (invites.some(invite => normalizeContactEmail(invite.email) === leaving)) throw new SponsorContactScopeError();

  if (sponsor?.clerkUserId && boundMailboxes(sponsor.clerkUserId, evidence)?.includes(leaving)) {
    throw new SponsorContactScopeError();
  }
}

type Company = NonNullable<Awaited<ReturnType<typeof editableCompany>>>;

/**
 * A company from before contact rows has only its embedded contact. The
 * shared writer treats a first row with a different address as replacing
 * it and revokes that address's invitations, at every event. Keep the
 * embedded contact as a row first, so the add displaces nothing. False
 * means it cannot be kept (no usable name or address): refuse the add.
 */
async function keepEmbeddedContact(tx: Tx, parent: Company, adding: string) {
  const legacy = await tx.sponsor.findFirst({
    where: { id: parent.id, contacts: { none: {} } },
    select: { contactName: true, contactEmail: true },
  });
  if (!legacy || normalizeContactEmail(legacy.contactEmail) === adding) return true;
  return Boolean(await ensurePrimaryFromEmbedded(parent, { name: legacy.contactName, email: legacy.contactEmail }, tx));
}

async function manage(
  eventSponsorId: string,
  actorId: string,
  run: (tx: Tx, parent: Company, evidence?: LegacyEvidence) => Promise<SponsorContactResult>,
): Promise<SponsorContactResult> {
  try {
    return await withSponsorContactTransaction(async (tx, evidence) => {
      const parent = await editableCompany(tx, eventSponsorId, actorId);
      return parent ? run(tx, parent, evidence) : { ok: false, reason: 'denied' };
    });
  } catch (error) {
    if (error instanceof SharedPrimaryChange) return { ok: false, reason: 'primary' };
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
    if (!await keepEmbeddedContact(tx, parent, parsed.value.email)) return { ok: false, reason: 'grant' };
    // A first row at the embedded address preserves the same recipient.
    if (parsed.value.isPrimary && await tx.orgPartnerContact.count({ where: { sponsorId: parent.id } }) > 0) {
      await assertSingleSponsorship(tx, parent);
    }
    const { warning } = await addOrgPartnerContact(parent, input, tx, evidence);
    return { ok: true, warning };
  });
}

/**
 * The panel names a person but submits a row id. If someone else has since
 * put another address on that row, acting on it would end the access of a
 * person the administrator never saw. `seen` is the address they were shown.
 */
function stillAsSeen(current: { email: string }, seen: string) {
  return normalizeContactEmail(current.email) === normalizeContactEmail(seen);
}

export async function updateSponsorContact(
  eventSponsorId: string, actorId: string, contactId: string, input: SponsorContactInput, seen: string,
): Promise<SponsorContactResult> {
  const parsed = parseOrgPartnerContactInput(input);
  if (!parsed.ok) return { ok: false, reason: 'invalid', error: parsed.error };
  return manage(eventSponsorId, actorId, async (tx, parent, evidence) => {
    const current = await tx.orgPartnerContact.findFirst({
      where: { id: contactId, sponsorId: parent.id }, select: { email: true, isPrimary: true },
    });
    if (!current || !stillAsSeen(current, seen)) return { ok: false, reason: 'missing' };
    const leaving = normalizeContactEmail(current.email);
    if (leaving !== parsed.value.email) {
      await assertNoImplicitGrant(tx, parent.id, parsed.value.email, evidence);
      await assertNoSiblingLoss(tx, parent, contactId, leaving, evidence);
    }
    // Unchecking the only row keeps it primary in the shared writer.
    const promotes = !current.isPrimary && parsed.value.isPrimary;
    const demotes = current.isPrimary && !parsed.value.isPrimary &&
      await tx.orgPartnerContact.count({ where: { sponsorId: parent.id } }) > 1;
    if (promotes || demotes || (current.isPrimary && leaving !== parsed.value.email)) {
      await assertSingleSponsorship(tx, parent);
    }
    const { warning } = await updateOrgPartnerContact(parent, contactId, input, tx, evidence);
    return { ok: true, warning };
  });
}

export async function removeSponsorContact(
  eventSponsorId: string, actorId: string, contactId: string, seen: string,
): Promise<SponsorContactResult> {
  return manage(eventSponsorId, actorId, async (tx, parent, evidence) => {
    const [current, others] = await Promise.all([
      tx.orgPartnerContact.findFirst({ where: { id: contactId, sponsorId: parent.id }, select: { email: true, isPrimary: true } }),
      tx.orgPartnerContact.count({ where: { sponsorId: parent.id, NOT: { id: contactId } } }),
    ]);
    if (!current || !stillAsSeen(current, seen)) return { ok: false, reason: 'missing' };
    if (others === 0) return { ok: false, reason: 'last', error: ONLY_CONTACT_DELETE_ERROR };
    await assertNoSiblingLoss(tx, parent, contactId, normalizeContactEmail(current.email), evidence);
    if (current.isPrimary) await assertSingleSponsorship(tx, parent);
    await deleteOrgPartnerContact(parent, contactId, tx, evidence);
    return { ok: true, warning: null };
  });
}
