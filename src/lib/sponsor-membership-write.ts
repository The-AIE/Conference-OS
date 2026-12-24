/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;
type Previous = 'independent' | 'booth' | 'none';
type Receipt = { repId: string; previous: Previous; removedThrough: number };
const receiptType = {
  actorType: 'SYSTEM', actorId: 'partner-onboarding',
  action: 'sponsor.invitation_granted', entityType: 'PartnerOnboardingInvite',
} as const;

// An API grant or a backfill can also have null addedByUserId. Only a receipt
// written with the claim can establish ownership of the change to a rep.
// The invitation itself retains the issuer, account and redemption time.
async function receipts(tx: Tx, ids: string[]) {
  const result = new Map<string, Receipt>();
  if (!ids.length) return result;
  const rows = await tx.auditLog.findMany({
    where: { ...receiptType, entityId: { in: ids } }, select: { entityId: true, diff: true },
  });
  for (const { entityId, diff } of rows) {
    if (!diff || typeof diff !== 'object' || Array.isArray(diff) ||
        typeof diff.repId !== 'string' || typeof diff.removedThrough !== 'number' ||
        (diff.previous !== 'independent' && diff.previous !== 'booth' && diff.previous !== 'none') ||
        result.has(entityId)) throw new Error('Invalid sponsor invitation history');
    result.set(entityId, { repId: diff.repId, previous: diff.previous, removedThrough: diff.removedThrough });
  }
  return result;
}

export async function hasWizardMembership(
  tx: Tx, inviteId: string, eventSponsorId: string, clerkUserId: string, legacyAccount: string | null,
) {
  const receipt = (await receipts(tx, [inviteId])).get(inviteId);
  // Pre-membership invitations were redeemed against a company binding.
  if (!receipt) return legacyAccount === clerkUserId;
  const rep = await tx.eventSponsorRep.findUnique({
    where: { eventSponsorId_clerkUserId: { eventSponsorId, clerkUserId } },
  });
  return rep?.id === receipt.repId && rep.isSponsorAdmin && !rep.removedAt;
}

async function liveReceipts(tx: Tx, eventSponsorId: string, repId: string) {
  const invites = await tx.partnerOnboardingInvite.findMany({
    where: { eventSponsorId, status: 'REDEEMED', revokedAt: null },
    select: { id: true },
  });
  const records = await receipts(tx, invites.map(i => i.id));
  return [...records].filter(([, receipt]) => receipt.repId === repId);
}

/** Called only after rechecking the exact sponsorship, contact and account
 * in the same serializable transaction. Never synthesize a company link. */
export async function claimSponsorMembership(
  tx: Tx, invite: { id: string; createdAt: Date }, eventSponsorId: string, clerkUserId: string, now: Date,
) {
  const pair = { eventSponsorId, clerkUserId };
  const where = { eventSponsorId_clerkUserId: pair };
  const prior = await tx.eventSponsorRep.findUnique({ where });
  const live = prior ? await liveReceipts(tx, eventSponsorId, prior.id) : [];
  const previousRemoval = prior?.removedAt?.getTime() ?? 0;
  const removedThrough = Math.max(previousRemoval, ...live.map(([, r]) => r.removedThrough));
  if (invite.createdAt.getTime() <= removedThrough) return false;

  const claim = await tx.partnerOnboardingInvite.updateMany({
    where: { id: invite.id, status: 'PENDING', revokedAt: null, eventSponsorId },
    data: { status: 'REDEEMED', redeemedAt: now, clerkUserId },
  });
  if (claim.count !== 1) return false;

  // Preserve the original role through overlapping invitations. After a
  // direct removal, an explicitly newer invitation starts a new grant.
  const previous: Previous = !prior || prior.removedAt ? 'none'
    : !prior.isSponsorAdmin ? 'booth' : live[0]?.[1].previous ?? 'independent';
  if (prior && (prior.removedAt || !prior.isSponsorAdmin) && live.length) {
    await tx.partnerOnboardingInvite.updateMany({
      where: { id: { in: live.map(([id]) => id) }, status: 'REDEEMED' },
      data: { status: 'REVOKED', revokedAt: now },
    });
  }
  let rep = prior;
  if (!prior) {
    [rep] = await tx.eventSponsorRep.createManyAndReturn({
      data: [{ ...pair, isSponsorAdmin: true, addedByUserId: null }], skipDuplicates: true,
    });
  } else if (prior.removedAt || !prior.isSponsorAdmin) {
    rep = await tx.eventSponsorRep.update({
      where, data: { isSponsorAdmin: true, removedAt: null, ...(prior.removedAt ? { addedByUserId: null } : {}) },
    });
  }
  if (!rep) throw new Error('Sponsor membership unavailable');
  await tx.auditLog.create({ data: {
    ...receiptType, entityId: invite.id, diff: { repId: rep.id, previous, removedThrough },
  } });
  return true;
}

/** Only unwind changes this invite made. Completed or time-expired wizards
 * can still own active memberships until the contact is removed. */
export async function releaseSponsorMemberships(
  tx: Tx, revoked: { id: string; eventSponsorId: string | null }[], now: Date,
) {
  const grants = await receipts(tx, revoked.map(i => i.id));
  const seen = new Set<string>();
  for (const { id, eventSponsorId } of revoked) {
    const grant = grants.get(id);
    if (!eventSponsorId || !grant || grant.previous === 'independent' || seen.has(grant.repId)) continue;
    seen.add(grant.repId);
    if ((await liveReceipts(tx, eventSponsorId, grant.repId)).length) continue;
    await tx.eventSponsorRep.updateMany({
      where: { id: grant.repId, eventSponsorId, isSponsorAdmin: true, removedAt: null },
      data: grant.previous === 'booth' ? { isSponsorAdmin: false } : { removedAt: now },
    });
  }
}
