/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #1248 sponsored press-credential slot quota.
 *
 * Quota = sum of SponsorBenefit.quantity for press-credential benefit lines
 * in the EventSponsor's *effective* benefit set (tier ∪ add-on grants).
 * Usage = MediaRegistration rows linked via sponsoringEventSponsorId in
 * SUBMITTED or APPROVED status (DENIED frees the slot).
 *
 * Consumption is atomic: count + insert run inside one interactive
 * transaction that locks the EventSponsor row (SELECT … FOR UPDATE). A
 * partial unique index on (sponsoringEventSponsorId, lower(email)) for
 * active statuses makes same-email retries idempotent at the DB level.
 */

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { isPressCredentialBenefitName } from '@/lib/media-partner-application';
import { computeEffectiveBenefits } from '@/lib/sponsorship-effective-benefits';

export type PressSlotQuota = {
  eventSponsorId: string;
  quota: number;
  used: number;
  remaining: number;
};

const ACTIVE_SLOT_STATUSES = ['SUBMITTED', 'APPROVED'] as const;

type BenefitRow = {
  id: string;
  tierId: string;
  name: string;
  description: string;
  quantity: number | null;
  displayOrder: number;
  alsoGrantedByAddOnIds: string[];
};

/**
 * Pure: sum press-credential quantities from an effective-benefit list.
 * quantity null = free-text / uncountable → contributes 0.
 */
export function sumPressCredentialQuota(
  benefits: ReadonlyArray<{ name: string; quantity: number | null }>
): number {
  let quota = 0;
  for (const b of benefits) {
    if (isPressCredentialBenefitName(b.name) && b.quantity != null) {
      quota += b.quantity;
    }
  }
  return quota;
}

/**
 * Pure model of concurrent slot claims under an exclusive lock.
 * Each attempt reads the current used count, then either consumes or
 * rejects. Used by unit tests to prove N+1 cannot oversell.
 */
export function simulateConcurrentPressSlotClaims(input: {
  quota: number;
  attempts: number;
  /** Optional: treat attempt i as a retry of an earlier email key. */
  emailKeys?: string[];
}): {
  accepted: number;
  rejected: number;
  used: number;
  results: Array<'accepted' | 'rejected' | 'idempotent'>;
} {
  const results: Array<'accepted' | 'rejected' | 'idempotent'> = [];
  let used = 0;
  const claimedEmails = new Set<string>();
  let accepted = 0;
  let rejected = 0;
  for (let i = 0; i < input.attempts; i += 1) {
    const key = input.emailKeys?.[i] ?? `email-${i}`;
    if (claimedEmails.has(key)) {
      results.push('idempotent');
      continue;
    }
    if (used >= input.quota) {
      results.push('rejected');
      rejected += 1;
      continue;
    }
    claimedEmails.add(key);
    used += 1;
    accepted += 1;
    results.push('accepted');
  }
  return { accepted, rejected, used, results };
}

async function loadEffectivePressBenefits(
  eventSponsorId: string,
  tx: Prisma.TransactionClient | typeof prisma = prisma
): Promise<{ benefits: BenefitRow[]; exists: boolean }> {
  const es = await tx.eventSponsor.findUnique({
    where: { id: eventSponsorId },
    select: {
      id: true,
      eventId: true,
      tier: {
        select: {
          benefitItems: {
            select: {
              id: true,
              tierId: true,
              name: true,
              description: true,
              quantity: true,
              displayOrder: true,
              alsoGrantedByAddOnIds: true,
            },
          },
        },
      },
      addOns: { select: { addOnId: true } },
    },
  });
  if (!es) {
    return { benefits: [], exists: false };
  }

  const eventTiers = await tx.sponsorTier.findMany({
    where: { eventId: es.eventId },
    select: {
      benefitItems: {
        select: {
          id: true,
          tierId: true,
          name: true,
          description: true,
          quantity: true,
          displayOrder: true,
          alsoGrantedByAddOnIds: true,
        },
      },
    },
  });
  const eventBenefits = eventTiers.flatMap((t) => t.benefitItems);
  const effective = computeEffectiveBenefits(
    es.tier.benefitItems,
    eventBenefits,
    es.addOns.map((a) => a.addOnId)
  );
  return { benefits: effective, exists: true };
}

/**
 * Count sponsored press slots granted by effective benefit quantity on this
 * EventSponsor (tier ∪ add-on grants).
 */
export async function getSponsoredPressSlotQuota(
  eventSponsorId: string
): Promise<PressSlotQuota> {
  const { benefits, exists } = await loadEffectivePressBenefits(eventSponsorId);
  if (!exists) {
    return { eventSponsorId, quota: 0, used: 0, remaining: 0 };
  }

  const quota = sumPressCredentialQuota(benefits);
  const used = await prisma.mediaRegistration.count({
    where: {
      sponsoringEventSponsorId: eventSponsorId,
      status: { in: [...ACTIVE_SLOT_STATUSES] },
    },
  });

  return {
    eventSponsorId,
    quota,
    used,
    remaining: Math.max(0, quota - used),
  };
}

export type PressSlotClaimResult =
  | { ok: true; remaining: number }
  | { ok: false; error: string; quota: number; used: number };

/**
 * Assert a new sponsored MediaRegistration can be linked to this partner.
 * When eventSponsorId is null/undefined, always ok (independent #791 flow).
 * Read-only check — production writes must use {@link claimSponsoredPressSlot}.
 */
export async function assertSponsoredPressSlotAvailable(
  eventSponsorId: string | null | undefined
): Promise<PressSlotClaimResult> {
  if (!eventSponsorId) {
    // Independent #791 journalist flow — no partner quota applies.
    return { ok: true, remaining: Number.MAX_SAFE_INTEGER };
  }

  const stats = await getSponsoredPressSlotQuota(eventSponsorId);
  if (stats.quota <= 0) {
    return {
      ok: false,
      error:
        'This media partner has no sponsored press-credential slots configured.',
      quota: stats.quota,
      used: stats.used,
    };
  }
  if (stats.used >= stats.quota) {
    return {
      ok: false,
      error: `Sponsored press-credential slots are full (${stats.used}/${stats.quota}).`,
      quota: stats.quota,
      used: stats.used,
    };
  }
  return { ok: true, remaining: stats.remaining - 1 };
}

export type SponsoredPressSlotCreateData = {
  eventId: string;
  firstName: string;
  lastName: string;
  email: string;
  outlet: string;
  roleTitle: string;
  portfolioUrl: string | null;
  coverageIntent: string;
  datesAttending: string;
};

export type ClaimSponsoredPressSlotResult =
  | {
      ok: true;
      application: {
        id: string;
        firstName: string;
        lastName: string;
        outlet: string;
      };
      /** True when an existing active row for this partner+email was reused. */
      idempotent: boolean;
    }
  | { ok: false; error: string };

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/**
 * Atomically consume one sponsored press-credential slot.
 *
 * - Locks EventSponsor (SELECT … FOR UPDATE) so concurrent counts serialize.
 * - Uses effective benefits (tier ∪ add-on grants) for the quota total.
 * - Same partner + email with an active status is idempotent (returns existing).
 * - Partial unique index is the DB-level backstop for retry races.
 */
export async function claimSponsoredPressSlot(input: {
  eventSponsorId: string;
  data: SponsoredPressSlotCreateData;
}): Promise<ClaimSponsoredPressSlotResult> {
  const emailNormalized = input.data.email.trim().toLowerCase();

  try {
    return await prisma.$transaction(
      async (tx) => {
        // Serialize concurrent consumers on this partner row.
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "EventSponsor"
          WHERE id = ${input.eventSponsorId}
          FOR UPDATE
        `;
        if (locked.length === 0) {
          return {
            ok: false as const,
            error: 'Invalid media partner for sponsored press credentials.',
          };
        }

        // Idempotent retry: same partner + email already holds an active slot.
        const existing = await tx.mediaRegistration.findFirst({
          where: {
            sponsoringEventSponsorId: input.eventSponsorId,
            status: { in: [...ACTIVE_SLOT_STATUSES] },
            email: { equals: emailNormalized, mode: 'insensitive' },
          },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            outlet: true,
          },
        });
        if (existing) {
          return {
            ok: true as const,
            application: existing,
            idempotent: true,
          };
        }

        const { benefits, exists } = await loadEffectivePressBenefits(
          input.eventSponsorId,
          tx
        );
        if (!exists) {
          return {
            ok: false as const,
            error: 'Invalid media partner for sponsored press credentials.',
          };
        }

        const quota = sumPressCredentialQuota(benefits);
        if (quota <= 0) {
          return {
            ok: false as const,
            error:
              'This media partner has no sponsored press-credential slots configured.',
          };
        }

        const used = await tx.mediaRegistration.count({
          where: {
            sponsoringEventSponsorId: input.eventSponsorId,
            status: { in: [...ACTIVE_SLOT_STATUSES] },
          },
        });
        if (used >= quota) {
          return {
            ok: false as const,
            error: `Sponsored press-credential slots are full (${used}/${quota}).`,
          };
        }

        const application = await tx.mediaRegistration.create({
          data: {
            eventId: input.data.eventId,
            firstName: input.data.firstName,
            lastName: input.data.lastName,
            email: input.data.email.trim(),
            outlet: input.data.outlet,
            roleTitle: input.data.roleTitle,
            portfolioUrl: input.data.portfolioUrl,
            coverageIntent: input.data.coverageIntent,
            datesAttending: input.data.datesAttending,
            sponsoringEventSponsorId: input.eventSponsorId,
            status: 'SUBMITTED',
          },
          select: {
            id: true,
            firstName: true,
            lastName: true,
            outlet: true,
          },
        });

        return {
          ok: true as const,
          application,
          idempotent: false,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
        maxWait: 5_000,
        timeout: 10_000,
      }
    );
  } catch (error) {
    // Concurrent retry of the same email can race past the findFirst and hit
    // the partial unique index — treat as idempotent success.
    if (isUniqueConstraintError(error)) {
      const existing = await prisma.mediaRegistration.findFirst({
        where: {
          sponsoringEventSponsorId: input.eventSponsorId,
          status: { in: [...ACTIVE_SLOT_STATUSES] },
          email: { equals: emailNormalized, mode: 'insensitive' },
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          outlet: true,
        },
      });
      if (existing) {
        return { ok: true, application: existing, idempotent: true };
      }
    }
    throw error;
  }
}
