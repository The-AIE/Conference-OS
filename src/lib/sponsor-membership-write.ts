/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import type { EventSponsorRep, Prisma } from '@prisma/client';

type Tx = Pick<Prisma.TransactionClient, 'auditLog' | 'partnerOnboardingInvite' | 'eventSponsorRep' | '$queryRaw'>;
type ReceiptTx = Pick<Tx, 'auditLog' | 'partnerOnboardingInvite'>;
type ReleaseTx = ReceiptTx & Partial<Pick<Tx, 'eventSponsorRep' | '$queryRaw'>>;
type Previous = 'independent' | 'booth' | 'none';
type Receipt = {
  repId: string;
  previous: Previous;
  removedThrough: number;
  staffAdded: boolean;
  boothOperator: string | null;
};
const receiptType = {
  actorId: 'partner-onboarding',
  action: 'sponsor.invitation_granted', entityType: 'PartnerOnboardingInvite',
} as const;

// An API grant or a backfill can also have null addedByUserId. Only a receipt
// written with the claim can establish ownership of the change to a rep.
// The invitation itself retains the issuer, account and redemption time.
async function receipts(tx: ReceiptTx, ids: string[], repId?: string) {
  const result = new Map<string, Receipt>();
  if (!ids.length) return result;
  const rows = await tx.auditLog.findMany({
    where: {
      ...receiptType, actorType: 'SYSTEM', entityId: { in: ids },
      ...(repId ? { diff: { path: ['repId'], equals: repId } } : {}),
    },
    select: { entityId: true, diff: true },
  });
  for (const { entityId, diff } of rows) {
    if (!diff || typeof diff !== 'object' || Array.isArray(diff) ||
        typeof diff.repId !== 'string' || typeof diff.removedThrough !== 'number' ||
        (diff.previous !== 'independent' && diff.previous !== 'booth' && diff.previous !== 'none') ||
        typeof diff.staffAdded !== 'boolean' || (diff.staffAdded && diff.previous !== 'independent') ||
        (diff.boothOperator !== null && (diff.previous !== 'booth' || typeof diff.boothOperator !== 'string')) ||
        result.has(entityId)) throw new Error('Invalid sponsor invitation history');
    result.set(entityId, {
      repId: diff.repId, previous: diff.previous, removedThrough: diff.removedThrough,
      staffAdded: diff.staffAdded, boothOperator: diff.boothOperator,
    });
  }
  return result;
}

// The retained row id alone is insufficient. An independent staff re-add
// has its own attribution. Moving an existing staff id between accounts
// does not, by itself, change the source of an independent assignment.
function matches(rep: EventSponsorRep | null, receipt: Receipt) {
  return rep?.id === receipt.repId && rep.isSponsorAdmin && !rep.removedAt &&
    (rep.addedByUserId != null) === receipt.staffAdded;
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
  return matches(rep, receipt);
}

// The same invitation can be revoked first and anonymized later. Record
// exactly one release, even if another assignment subsequently reuses the
// rep row. A writer that only revoked the invite has no such marker.
async function retireReceipts(tx: ReceiptTx, ids: string[]) {
  if (!ids.length) return new Set<string>();
  const created = await tx.auditLog.createManyAndReturn({
    data: ids.map(entityId => ({
      ...receiptType, actorType: 'SYSTEM' as const, action: 'sponsor.invitation_released',
      id: 'sponsor.invitation_released:' + entityId, entityId,
    })),
    select: { entityId: true }, skipDuplicates: true,
  });
  return new Set(created.map(record => record.entityId));
}

async function liveReceipts(tx: ReceiptTx, eventSponsorId: string, repId: string) {
  const invites = await tx.partnerOnboardingInvite.findMany({
    where: { eventSponsorId, status: 'REDEEMED', revokedAt: null, clerkUserId: { not: null } },
    select: { id: true },
  });
  return [...await receipts(tx, invites.map(i => i.id), repId)];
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

  // Carry the original role across overlapping invitations. A removed,
  // demoted or independently reassigned rep starts a new history.
  const active = live.find(([, grant]) => matches(prior, grant))?.[1];
  const stale = live.filter(([, grant]) => !matches(prior, grant)).map(([id]) => id);
  if (stale.length) {
    await tx.partnerOnboardingInvite.updateMany({
      where: { id: { in: stale }, status: 'REDEEMED' },
      data: { status: 'REVOKED', revokedAt: now },
    });
    await retireReceipts(tx, stale);
  }
  const previous: Previous = !prior || prior.removedAt ? 'none'
    : !prior.isSponsorAdmin ? 'booth' : active?.previous ?? 'independent';
  // The operator belongs to the prior booth role only. Invitation grants
  // always use null and restore that original attribution on demotion.
  const boothOperator = previous === 'booth' ? (active ? active.boothOperator : prior?.addedByUserId ?? null) : null;
  let rep = prior;
  if (!prior) {
    [rep] = await tx.eventSponsorRep.createManyAndReturn({
      data: [{ ...pair, isSponsorAdmin: true, addedByUserId: null }], skipDuplicates: true,
    });
  } else if (prior.removedAt || !prior.isSponsorAdmin) {
    rep = await tx.eventSponsorRep.update({
      where, data: { isSponsorAdmin: true, removedAt: null, addedByUserId: null },
    });
  }
  if (!rep) throw new Error('Sponsor membership unavailable');
  await tx.auditLog.create({ data: {
    ...receiptType, actorType: 'SYSTEM', entityId: invite.id,
    diff: { repId: rep.id, previous, removedThrough, staffAdded: rep.addedByUserId != null, boothOperator },
  } });
  return true;
}

/** Only unwind changes this invite made. Completed or time-expired wizards
 * can still own active memberships until the contact is removed. */
export async function releaseSponsorMemberships(
  tx: ReleaseTx, revoked: { id: string; eventSponsorId: string | null }[],
) {
  const grants = await receipts(tx, revoked.map(i => i.id));
  if (!grants.size) return new Set<string>();
  // Erasure exposes a narrower view of the same Prisma transaction.
  // Verify both capabilities before creating any release marker.
  if (typeof tx.eventSponsorRep?.updateMany !== 'function' || typeof tx.$queryRaw !== 'function') {
    throw new Error('Incomplete sponsor release transaction');
  }
  const released = await retireReceipts(tx, [...grants.keys()]);
  const seen = new Set<string>();
  let removedAt: Date | undefined;
  for (const { id, eventSponsorId } of revoked) {
    const grant = grants.get(id);
    if (!released.has(id) || !eventSponsorId || !grant || grant.previous === 'independent' || seen.has(grant.repId)) continue;
    seen.add(grant.repId);
    const live = await liveReceipts(tx, eventSponsorId, grant.repId);
    if (live.some(([, other]) => !other.staffAdded)) continue;
    // Use the same database clock and precision as invite.createdAt.
    if (grant.previous === 'none' && !removedAt) {
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT CURRENT_TIMESTAMP(3) AS "now"`;
      removedAt = clock.now;
    }
    await tx.eventSponsorRep.updateMany({
      where: { id: grant.repId, eventSponsorId, isSponsorAdmin: true, removedAt: null, addedByUserId: null },
      data: grant.previous === 'booth'
        ? { isSponsorAdmin: false, addedByUserId: grant.boothOperator }
        : { removedAt },
    });
  }
  return released;
}
