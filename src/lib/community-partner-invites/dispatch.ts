/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { prisma } from "@/lib/db";
import { createLogger } from "@/lib/logger";
import {
  deliveryFence, deliveryPlan, deliverySelect, type DeliveryScope,
} from "@/lib/community-partner-invites/plan";
import { claimOrganizerRetry, claimQueuedOrganizer } from "@/lib/community-partner-invites/claim";
import {
  decideIssueThrottle, expiresAtFrom, invitationPublicMetadata, redeemPathForInvite,
  PARTNER_ONBOARDING_MAX_ISSUES_PER_EMAIL_24H, PARTNER_ONBOARDING_TTL_MS,
} from "@/lib/partner-onboarding-core";
import { createPrismaPartnerOnboardingPorts, type PartnerOnboardingPorts } from "@/lib/partner-onboarding-server";
import { withSerializableRetry } from "@/lib/prisma-retry";

const log = createLogger("community-partner-invite-dispatch");

/** A claim with no invitation bound after this long was interrupted before any provider call. */
export const INTERRUPTED_CLAIM_MS = 10 * 60 * 1000;

export type InviteDispatchPorts = Pick<
  PartnerOnboardingPorts, "origin" | "clerk" | "checkIssueRateLimit" | "sendExistingUserEmail" | "recordIssued"
>;
type Claimed = NonNullable<Awaited<ReturnType<typeof claimQueuedOrganizer>>>;

/**
 * sent: the provider accepted the invitation. covered: the recipient already holds a live or
 * redeemed invitation for this partner, so nothing new was issued. failed: the provider refused
 * and nothing was issued. throttled: an issue limit applies; nothing was issued. unknown: the
 * provider did not answer, so the claim is kept for a person to check. lost: the recipient row
 * changed under the claim (erasure or a later decision) and nothing was written.
 */
export type DispatchOutcome = "sent" | "covered" | "failed" | "throttled" | "unknown" | "lost";

class ClaimLost extends Error {}

/**
 * Only a client-error answer is a definite refusal. A server error, a timeout or no answer at
 * all may follow an invitation the provider did create.
 */
function providerRefused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500;
}

/**
 * An invitation that stands for this partner and mailbox: accepted, or pending with a provider
 * copy. A pending row with no provider copy was never delivered and covers nobody. A sign-in
 * token is stored before its email is sent, so a token alone is not proof of delivery: it covers
 * nobody while the recipient row that owns it is still sending or has failed.
 */
function standingInvite(email: string, link: { id: string; sponsorId: string }, now: Date) {
  return {
    email, sponsorId: link.sponsorId, eventSponsorId: link.id,
    OR: [
      { status: "REDEEMED" as const },
      {
        status: "PENDING" as const, revokedAt: null, expiresAt: { gt: now },
        OR: [
          { clerkInvitationId: { not: null } },
          {
            clerkSignInTokenId: { not: null },
            OR: [
              { communityPartnerOrganizer: { is: null } },
              { communityPartnerOrganizer: { deliveryState: { notIn: ["SENDING" as const, "FAILED" as const] } } },
            ],
          },
        ],
      },
    ],
  };
}

/** Write under the exact claim only. Zero rows means the claim is no longer ours. */
async function finish(row: Claimed, deliveryState: "QUEUED" | "SENT" | "FAILED") {
  const done = await prisma.communityPartnerOrganizer.updateMany({
    where: deliveryFence(row), data: { deliveryState, deliveryClaimedAt: null },
  });
  return done.count === 1;
}

/**
 * Deliver one claimed recipient. The order is fixed: limits, then bind an invitation to the
 * recipient under the claim, then the provider. Nothing reaches the provider for a recipient
 * that is not bound, and a stale worker cannot complete a row that was erased or reclaimed.
 */
export async function dispatchClaimedOrganizer(
  claimed: Claimed,
  scope: DeliveryScope,
  action: "resume" | "retry",
  issuedByUserId: string,
  ports: InviteDispatchPorts = createPrismaPartnerOnboardingPorts(),
): Promise<DispatchOutcome> {
  // Where the recipient returns to when nothing was issued: a first delivery waits in the queue,
  // a retry stays failed with the invitation it already had.
  const unissued = action === "resume" ? "QUEUED" as const : "FAILED" as const;
  const email = claimed.email;

  let existingUser: Awaited<ReturnType<InviteDispatchPorts["clerk"]["findUserByEmail"]>>;
  try {
    existingUser = await ports.clerk.findUserByEmail(email);
  } catch {
    return await finish(claimed, unissued) ? "failed" : "lost";
  }
  // The shared bucket fails closed. A backend error counts as a refusal.
  const allowed = await ports.checkIssueRateLimit(email, new Date()).catch(() => false);
  if (!allowed) return await finish(claimed, unissued) ? "throttled" : "lost";

  const clerkKind = existingUser ? "SIGN_IN_TOKEN" as const : "INVITATION" as const;
  let bound;
  try {
    bound = await withSerializableRetry(async tx => {
      const row = await tx.communityPartnerOrganizer.findFirst({
        where: deliveryFence(claimed), select: deliverySelect,
      });
      const now = new Date();
      // A fresh claim that is still eligible reads as busy. Anything else is not ours to send.
      if (!row || deliveryPlan(row, scope, now, now) !== "busy") throw new ClaimLost();
      const link = row.application.eventSponsor!;

      // One live invitation per partner and mailbox. A second application naming the same person
      // neither revokes that invitation nor issues another.
      const others = row.inviteId ? { id: { not: row.inviteId } } : {};
      const live = await tx.partnerOnboardingInvite.findFirst({
        where: { ...standingInvite(email, link, now), ...others }, select: { id: true },
      });
      // Another recipient row is sending to this mailbox right now and its outcome is not known
      // yet. Issue nothing and decide on a later pass.
      const inFlight = live ? null : await tx.partnerOnboardingInvite.findFirst({
        where: {
          email, sponsorId: link.sponsorId, eventSponsorId: link.id, ...others,
          status: "PENDING", revokedAt: null, expiresAt: { gt: now },
          communityPartnerOrganizer: { deliveryState: "SENDING" },
        },
        select: { id: true },
      });
      const release = async (deliveryState: "QUEUED" | "SENT" | "FAILED") => {
        const done = await tx.communityPartnerOrganizer.updateMany({
          where: deliveryFence(row), data: { deliveryState, deliveryClaimedAt: null },
        });
        if (done.count !== 1) throw new ClaimLost();
      };
      if (live) {
        await release("SENT");
        return { kind: "covered" as const };
      }
      if (inFlight) {
        await release(unissued);
        return { kind: "throttled" as const };
      }
      // The claim checked this limit. Another recipient row for the same mailbox may have issued since.
      const recent = await tx.partnerOnboardingInvite.findMany({
        where: { email, createdAt: { gte: new Date(now.getTime() - PARTNER_ONBOARDING_TTL_MS) } },
        select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: PARTNER_ONBOARDING_MAX_ISSUES_PER_EMAIL_24H,
      });
      if (!decideIssueThrottle({
        recentIssueCount24h: recent.length, lastIssuedAt: recent[0]?.createdAt ?? null, now,
      }).ok) {
        await release(unissued);
        return { kind: "throttled" as const };
      }

      // A failed recipient of another application can still hold a sign-in token whose email and
      // withdrawal both failed. It covers nobody, and it must not stand beside the one issued now.
      const undelivered = await tx.partnerOnboardingInvite.findMany({
        where: {
          email, sponsorId: link.sponsorId, eventSponsorId: link.id, ...others,
          status: "PENDING", revokedAt: null, clerkSignInTokenId: { not: null },
          communityPartnerOrganizer: { deliveryState: "FAILED" },
        },
        select: { id: true, clerkSignInTokenId: true },
      });
      if (undelivered.length > 0) {
        await tx.partnerOnboardingInvite.updateMany({
          where: { id: { in: undelivered.map(stale => stale.id) }, status: "PENDING" },
          data: { status: "REVOKED", revokedAt: now },
        });
      }

      const invite = await tx.partnerOnboardingInvite.create({
        data: {
          sponsorId: link.sponsorId, eventSponsorId: link.id, email, clerkKind,
          expiresAt: expiresAtFrom(now), issuedByUserId,
          // Strictly after the claim, so recovery can tell this invitation from the one a retry started with.
          createdAt: new Date(Math.max(now.getTime(), row.deliveryClaimedAt!.getTime() + 1)),
        },
        select: { id: true },
      });
      const previous = row.invite;
      if (previous && previous.status === "PENDING") {
        await tx.partnerOnboardingInvite.updateMany({
          where: { id: previous.id, status: "PENDING" }, data: { status: "REVOKED", revokedAt: now },
        });
      }
      const rebound = await tx.communityPartnerOrganizer.updateMany({
        where: deliveryFence(row), data: { inviteId: invite.id },
      });
      if (rebound.count !== 1) throw new ClaimLost();
      return {
        kind: "bound" as const,
        inviteId: invite.id,
        eventId: row.application.eventId,
        sponsorId: link.sponsorId,
        previous: previous ? {
          clerkInvitationId: previous.clerkInvitationId, clerkSignInTokenId: previous.clerkSignInTokenId,
        } : null,
        undeliveredTokens: undelivered.map(stale => stale.clerkSignInTokenId!),
        row: await tx.communityPartnerOrganizer.findUniqueOrThrow({ where: { id: row.id }, select: deliverySelect }),
      };
    }, { classifier: "driver" });
  } catch (error) {
    if (error instanceof ClaimLost) return "lost";
    throw error;
  }
  if (bound.kind !== "bound") return bound.kind;

  // The replaced invitation is already revoked in the database. Its provider copy is best effort.
  if (bound.previous?.clerkInvitationId) {
    await ports.clerk.revokeInvitation(bound.previous.clerkInvitationId).catch(() => undefined);
  }
  if (bound.previous?.clerkSignInTokenId) {
    await ports.clerk.revokeSignInToken(bound.previous.clerkSignInTokenId).catch(() => undefined);
  }

  for (const tokenId of bound.undeliveredTokens) {
    await ports.clerk.revokeSignInToken(tokenId).catch(() => undefined);
  }

  const sponsorship = await prisma.eventSponsor.findUnique({
    where: { id: bound.row.application.eventSponsorId! },
    select: { sponsor: { select: { companyName: true } }, event: { select: { name: true } } },
  });
  let issued: { clerkInvitationId: string } | { clerkSignInTokenId: string } | null = null;
  try {
    if (existingUser) {
      const token = await ports.clerk.createSignInToken({
        userId: existingUser.id, expiresInSeconds: Math.floor(PARTNER_ONBOARDING_TTL_MS / 1000),
      });
      issued = { clerkSignInTokenId: token.id };
      await prisma.partnerOnboardingInvite.update({ where: { id: bound.inviteId }, data: issued });
      const redeemUrl = new URL(redeemPathForInvite(bound.inviteId, "SIGN_IN_TOKEN"), ports.origin());
      redeemUrl.searchParams.set("__clerk_ticket", token.token);
      try {
        await ports.sendExistingUserEmail({
          inviteId: bound.inviteId, to: email,
          companyName: sponsorship?.sponsor.companyName ?? "",
          eventName: sponsorship?.event.name ?? null,
          signInUrl: redeemUrl.toString(),
        });
      } catch {
        // The link was never delivered. Withdraw it so a retry can issue a new one.
        const withdrawn = await ports.clerk.revokeSignInToken(token.id).then(() => true, () => false);
        if (withdrawn) {
          await prisma.partnerOnboardingInvite.update({
            where: { id: bound.inviteId }, data: { clerkSignInTokenId: null },
          });
        }
        return await finish(bound.row, "FAILED") ? "failed" : "lost";
      }
    } else {
      const invitation = await ports.clerk.createInvitation({
        email, expiresInDays: 1,
        redirectUrl: new URL(redeemPathForInvite(bound.inviteId, "INVITATION"), ports.origin()).toString(),
        publicMetadata: invitationPublicMetadata({ inviteId: bound.inviteId, sponsorId: bound.sponsorId }),
      });
      issued = { clerkInvitationId: invitation.id };
      await prisma.partnerOnboardingInvite.update({ where: { id: bound.inviteId }, data: issued });
    }
  } catch (error) {
    // Recipient details never reach the log.
    log.error("Community partner invitation was not issued", undefined, {
      name: error instanceof Error ? error.name : "unknown", issued: issued !== null,
    });
    // A refusal before anything was issued is a confirmed failure. Every other case keeps the
    // claim, because the provider may have acted.
    if (!issued && providerRefused(error)) return await finish(bound.row, "FAILED") ? "failed" : "lost";
    return "unknown";
  }

  if (!await finish(bound.row, "SENT")) {
    // Erased or reclaimed while the provider was working. Withdraw what was just issued.
    if ("clerkInvitationId" in issued) await ports.clerk.revokeInvitation(issued.clerkInvitationId).catch(() => undefined);
    else await ports.clerk.revokeSignInToken(issued.clerkSignInTokenId).catch(() => undefined);
    await prisma.partnerOnboardingInvite.updateMany({
      where: { id: bound.inviteId, status: "PENDING" }, data: { status: "REVOKED", revokedAt: new Date() },
    });
    return "lost";
  }
  await ports.recordIssued({
    eventId: bound.eventId, inviteId: bound.inviteId, sponsorId: bound.sponsorId, email,
  }).catch(() => undefined);
  return "sent";
}

/**
 * Recover claims that were interrupted before an invitation was bound under them. Binding comes
 * before every provider call, so such a claim never reached the provider. A first delivery goes
 * back to the queue. A retry, which still holds the invitation it started with, goes back to
 * failed so it can be retried. A claim that bound its own invitation is left alone: the provider
 * may have acted and a person has to check it.
 */
export async function requeueInterruptedClaims(eventId?: string, now: Date = new Date(), take = 200) {
  const staleBefore = new Date(now.getTime() - INTERRUPTED_CLAIM_MS);
  // Only claims that can be recovered are selected, oldest first, so claims waiting for a person
  // never crowd them out. An invitation bound under a claim is created strictly after it.
  const recoverable = await prisma.$queryRaw<{ id: string; inviteId: string | null }[]>`
    SELECT o."id", o."inviteId" FROM "CommunityPartnerOrganizer" o
    JOIN "CommunityPartnerApplication" a ON a."id" = o."applicationId"
    LEFT JOIN "PartnerOnboardingInvite" i ON i."id" = o."inviteId"
    WHERE o."deliveryState" = 'SENDING'::"CommunityPartnerDeliveryState"
      AND o."deliveryClaimedAt" < ${staleBefore}
      AND a."status" = 'APPROVED'::"CommunityPartnerApplicationStatus"
      AND (${eventId ?? null}::text IS NULL OR a."eventId" = ${eventId ?? null})
      AND (o."inviteId" IS NULL OR i."createdAt" <= o."deliveryClaimedAt")
    ORDER BY o."deliveryClaimedAt" ASC, o."id" ASC
    LIMIT ${take}`;
  if (recoverable.length === 0) return 0;
  const stale = await prisma.communityPartnerOrganizer.findMany({
    where: { id: { in: recoverable.map(row => row.id) }, deliveryState: "SENDING" }, select: deliverySelect,
  });
  const selected = new Map(recoverable.map(row => [row.id, row.inviteId]));
  let recovered = 0;
  for (const row of stale) {
    // A slow worker may have bound its invitation since the selection. That claim is no longer
    // recoverable: the provider may be about to act on it.
    if (selected.get(row.id) !== row.inviteId) continue;
    const done = await prisma.communityPartnerOrganizer.updateMany({
      // The fence repeats the claim time and invitation that made this row recoverable.
      where: { ...deliveryFence(row), deliveryClaimedAt: { equals: row.deliveryClaimedAt, lt: staleBefore } },
      data: { deliveryState: row.inviteId ? "FAILED" : "QUEUED", deliveryClaimedAt: null },
    });
    recovered += done.count;
  }
  return recovered;
}

/**
 * Worker entry point. Send every queued recipient of one approved application, each on its own
 * claim. One recipient failing never stops the others.
 */
export async function deliverApprovedOrganizers(
  eventId: string,
  applicationId: string,
  ports: InviteDispatchPorts = createPrismaPartnerOnboardingPorts(),
): Promise<Record<DispatchOutcome | "skipped", number>> {
  const tally = { sent: 0, covered: 0, failed: 0, throttled: 0, unknown: 0, lost: 0, skipped: 0 };
  await requeueInterruptedClaims(eventId);
  const application = await prisma.communityPartnerApplication.findFirst({
    where: { id: applicationId, eventId, status: "APPROVED" },
    select: {
      reviewedBy: true,
      organizers: { where: { deliveryState: "QUEUED" }, select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
    },
  });
  if (!application?.reviewedBy) return tally;
  for (const organizer of application.organizers) {
    const scope = { eventId, applicationId, organizerId: organizer.id };
    try {
      const claimed = await claimQueuedOrganizer(scope);
      if (!claimed) { tally.skipped += 1; continue; }
      tally[await dispatchClaimedOrganizer(claimed, scope, "resume", application.reviewedBy, ports)] += 1;
    } catch (error) {
      tally.unknown += 1;
      log.error("Community partner delivery stopped for one recipient", undefined, {
        name: error instanceof Error ? error.name : "unknown",
      });
    }
  }
  return tally;
}

/**
 * Applications that still hold queued recipients, oldest decision first. Pass the last row of one
 * page as `after` to read the next, so applications that stay queued behind an issue limit cannot
 * keep later ones out of a sweep.
 */
export async function listApplicationsAwaitingDelivery(
  take = 50,
  after?: { id: string; reviewedAt: Date | null },
) {
  // Ascending order puts a missing decision time last.
  const later = !after ? {} : after.reviewedAt === null
    ? { reviewedAt: null, id: { gt: after.id } }
    : { OR: [
      { reviewedAt: { gt: after.reviewedAt } },
      { reviewedAt: after.reviewedAt, id: { gt: after.id } },
      { reviewedAt: null },
    ] };
  return prisma.communityPartnerApplication.findMany({
    // Queued recipients only. The sweep recovers interrupted claims into the queue first, and a
    // claim waiting for a person never holds a place in this batch.
    where: {
      status: "APPROVED", event: { demoMode: false }, organizers: { some: { deliveryState: "QUEUED" } },
      ...later,
    },
    select: { id: true, eventId: true, reviewedAt: true }, orderBy: [{ reviewedAt: "asc" }, { id: "asc" }], take,
  });
}

/**
 * Manager entry point. The claim re-authorizes the signed-in manager against the event; the
 * actor passed here is only recorded as the issuer.
 */
export async function retryOrganizerInvite(
  scope: DeliveryScope,
  issuedByUserId: string,
  ports: InviteDispatchPorts = createPrismaPartnerOnboardingPorts(),
): Promise<DispatchOutcome | "refused"> {
  const claimed = await claimOrganizerRetry(scope);
  if (!claimed) return "refused";
  return dispatchClaimedOrganizer(claimed, scope, "retry", issuedByUserId, ports);
}

/** What a manager may see about one recipient. No address, invitation id or provider detail. */
export type DeliveryProgress = {
  organizerId: string;
  status: "waiting" | "sending" | "sent" | "accepted" | "failed" | "expired" | "revoked" | "covered" | "attention";
  canRetry: boolean;
};

/**
 * Per-recipient progress of one approved application. The caller has already authorized the
 * manager for this event. A retry offered here is still subject to the issue limits.
 */
export async function listDeliveryProgress(eventId: string, applicationId: string): Promise<DeliveryProgress[]> {
  const rows = await prisma.communityPartnerOrganizer.findMany({
    where: { applicationId, application: { eventId, status: "APPROVED" } },
    select: deliverySelect, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const now = new Date();
  const staleBefore = new Date(now.getTime() - INTERRUPTED_CLAIM_MS);
  const progress: DeliveryProgress[] = [];
  for (const row of rows) {
    if (!row.deliveryState) continue;
    const plan = deliveryPlan(row, { eventId, applicationId, organizerId: row.id }, now, staleBefore);
    let status: DeliveryProgress["status"] = "attention";
    if (plan === "resume") status = "waiting";
    else if (plan === "busy") status = "sending";
    else if (plan === "sent") status = "sent";
    else if (plan === "redeemed") status = "accepted";
    else if (plan === "revoked") status = "revoked";
    else if (plan === "retry") status = row.deliveryState === "FAILED" ? "failed" : "expired";
    else if (plan === "reconcile" && row.deliveryState === "SENT" && !row.invite && row.application.eventSponsor) {
      // Settled without an invitation of its own: the person already holds one for this partner.
      const link = row.application.eventSponsor;
      const held = await prisma.partnerOnboardingInvite.findFirst({
        where: standingInvite(row.email, link, now), select: { id: true },
      });
      if (held) status = "covered";
    }
    progress.push({ organizerId: row.id, status, canRetry: plan === "retry" });
  }
  return progress;
}
