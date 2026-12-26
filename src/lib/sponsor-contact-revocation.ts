/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { Prisma } from '@prisma/client';
import { derivedErasedAlias, parseErasedAlias } from '@/lib/data-subject-rights/alias';
import { IdentityAccountMissingError } from '@/lib/identity/types';
import { findVerifiedEmailsForUser } from '@/lib/identity/provider';
import { normalizeContactEmail } from '@/lib/org-partner-contacts-core';
import { withSerializableRetry } from '@/lib/prisma-retry';
import { releaseSponsorMemberships } from '@/lib/sponsor-membership-write';

type Tx = Prisma.TransactionClient;
// null means the provider confirmed absence. An empty array is an existing user.
export type LegacyEvidence = { userId: string; emails: string[] | null };
export class SponsorContactScopeError extends Error {
  constructor() { super('This contact has access at another event. Ask an organizer to make this change.'); }
}
export class VerificationRequired extends Error {
  constructor(readonly userId: string) { super('Contact verification required'); }
}

/** Fetch identity evidence only if losing a contact on a bound company. Roll
 * back first, never hold a transaction or repeat provider calls on conflicts.
 * Restart from authorization and recheck the binding against this evidence. */
export async function withSponsorContactTransaction<T>(
  run: (tx: Tx, evidence?: LegacyEvidence) => Promise<T>,
): Promise<T> {
  try {
    return await withSerializableRetry(tx => run(tx), { classifier: 'driver' });
  } catch (error) {
    if (!(error instanceof VerificationRequired)) throw error;
    const userId = error.userId;
    let emails: string[] | null;
    try {
      emails = await findVerifiedEmailsForUser(userId);
      if (!Array.isArray(emails) || emails.some(email => !normalizeContactEmail(email))) {
        throw new Error('Invalid verified address response');
      }
    } catch (cause) {
      if (!(cause instanceof IdentityAccountMissingError)) throw new Error('Unable to verify sponsor contact. Please retry.');
      emails = null;
    }
    return withSerializableRetry(tx => run(tx, { userId, emails }), { classifier: 'driver' });
  }
}

/** Run after editing contact rows, in the same transaction. Neither an
 * arbitrary historical invite nor the primary slot proves account ownership. */
export async function revokeSponsorContactInvites(
  tx: Tx, sponsorId: string, email: string, evidence?: LegacyEvidence, wizardEventSponsorId?: string,
) {
  const normalized = normalizeContactEmail(email);
  if (!normalized) return;
  const contacts = await tx.orgPartnerContact.findMany({ where: { sponsorId }, select: { email: true } });
  const remaining = new Set(contacts.map(c => normalizeContactEmail(c.email)));
  if (remaining.has(normalized)) return;

  const sponsor = await tx.sponsor.findUnique({ where: { id: sponsorId }, select: { clerkUserId: true } });
  if (sponsor?.clerkUserId) {
    if (!evidence) throw new VerificationRequired(sponsor.clerkUserId);
    if (evidence.userId !== sponsor.clerkUserId) throw new Error('Sponsor account changed. Please retry.');
    const verified = evidence.emails?.map(normalizeContactEmail);
    if (evidence.emails === null ||
        (verified?.includes(normalized) && !verified.some(address => address && remaining.has(address)))) {
      if (wizardEventSponsorId && evidence.emails !== null && await tx.eventSponsor.findFirst({
        where: { sponsorId, id: { not: wizardEventSponsorId } }, select: { id: true },
      })) throw new SponsorContactScopeError();
      await tx.sponsor.updateMany({
        where: { id: sponsorId, clerkUserId: evidence.userId }, data: { clerkUserId: null },
      });
    }
  }

  const where = { sponsorId, status: { in: ['PENDING', 'REDEEMED'] }, revokedAt: null } satisfies Prisma.PartnerOnboardingInviteWhereInput;
  const grants = await tx.partnerOnboardingInvite.findMany({
    where, select: { id: true, email: true, clerkUserId: true },
  });
  // Erasure keeps one alias for the contact but uses a distinct alias per
  // invitation and clears its account. Require the exact derived mailbox.
  const erased = parseErasedAlias(normalized)?.kind === 'keyed';
  const ids = grants.filter(g => {
    const address = normalizeContactEmail(g.email);
    if (address === normalized) return true;
    return erased && !g.clerkUserId && address && parseErasedAlias(address)?.kind === 'derived' &&
      address === derivedErasedAlias(normalized, g.id);
  }).map(g => g.id);
  if (!ids.length) return;
  const now = new Date();
  const revoked = await tx.partnerOnboardingInvite.updateManyAndReturn({
    where: { ...where, id: { in: ids } }, data: { status: 'REVOKED', revokedAt: now },
    select: { id: true, eventSponsorId: true },
  });
  const released = await releaseSponsorMemberships(tx, revoked);
  // Check the receipts actually retired, even for completed wizards or an
  // earlier erasure that detached the account. Throw to roll back *all*
  // contact, invitation and membership writes in this transaction.
  if (wizardEventSponsorId && revoked.some(g => g.eventSponsorId && g.eventSponsorId !== wizardEventSponsorId && released.has(g.id))) {
    throw new SponsorContactScopeError();
  }
}
