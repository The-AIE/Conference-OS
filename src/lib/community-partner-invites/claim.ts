/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { eventMemberAllows, getEventMemberAccess, requireEventMemberAction, type EventMemberAccess } from "@/lib/event-member";
import { resolveFreshCurrentIdentity } from "@/lib/identity/fresh";
import {
  deliveryFence, deliveryPlan, deliverySelect, type DeliveryScope,
} from "@/lib/community-partner-invites/plan";
import {
  decideIssueThrottle, isPartnerOnboardingWizardEnabled,
  PARTNER_ONBOARDING_MAX_ISSUES_PER_EMAIL_24H, PARTNER_ONBOARDING_TTL_MS,
} from "@/lib/partner-onboarding-core";
import { withSerializableRetry } from "@/lib/prisma-retry";

// Internal claim only. No provider calls, invite creation or rate bucket
// consumption in the retryable transaction. Revalidate at binding, then
// apply the existing fail-closed issue bucket before any provider effect.
async function claim(
  scope: DeliveryScope,
  action: "resume" | "retry",
  manager?: EventMemberAccess,
) {
  if (!isPartnerOnboardingWizardEnabled() || (action === "retry" && !manager)) return null;
  async function managerStillAuthorized() {
    if (!manager) return false;
    // The original gate may have read a request-memoized Clerk profile.
    // Recheck the provider subject and current role / primary verification,
    // not merely the same cached profile, before the delivery claim.
    const current = await getEventMemberAccess(scope.eventId, resolveFreshCurrentIdentity, { linkIdentity: false });
    return current !== null && eventMemberAllows(current, "event:manage") &&
      current.clerkUserId === manager.clerkUserId &&
      (manager.kind === "global_admin"
        ? current.kind === "global_admin"
        : current.kind === "member" && current.memberId === manager.memberId);
  }
  return withSerializableRetry(async tx => {
    // A manual retry is a new manager decision, not a committed queue resume.
    // Match #885's grant lock/recheck: missing, revoked, demoted or reassigned
    // membership must deny before reading the recipient or claiming delivery.
    if (manager?.kind === "member") {
      const held = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "EventMember"
        WHERE "id" = ${manager.memberId} AND "eventId" = ${scope.eventId} FOR SHARE`;
      if (held.length !== 1 || !await managerStillAuthorized()) return null;
    } else if (manager && !await managerStillAuthorized()) {
      return null;
    }
    const row = await tx.communityPartnerOrganizer.findFirst({
      where: {
        id: scope.organizerId, applicationId: scope.applicationId,
        application: { eventId: scope.eventId, status: "APPROVED" },
      },
      select: deliverySelect,
    });
    const now = new Date();
    // A claim never takes over SENDING, whatever the age of that lease.
    if (!row || deliveryPlan(row, scope, now, now) !== action) return null;

    const recent = await tx.partnerOnboardingInvite.findMany({
      where: { email: row.email, createdAt: { gte: new Date(now.getTime() - PARTNER_ONBOARDING_TTL_MS) } },
      select: { createdAt: true }, orderBy: { createdAt: "desc" }, take: PARTNER_ONBOARDING_MAX_ISSUES_PER_EMAIL_24H,
    });
    if (!decideIssueThrottle({
      recentIssueCount24h: recent.length, lastIssuedAt: recent[0]?.createdAt ?? null, now,
    }).ok) return null;

    // A global role is external to PostgreSQL and cannot be held by this lock.
    // Recheck just before the write; the remaining provider window belongs to
    // the later binding/dispatch implementation, not this claim.
    if (manager?.kind === "global_admin" && !await managerStillAuthorized()) return null;
    const won = await tx.communityPartnerOrganizer.updateMany({
      where: deliveryFence(row),
      data: { deliveryState: "SENDING", deliveryClaimedAt: now },
    });
    if (won.count !== 1) return null;
    return tx.communityPartnerOrganizer.findUniqueOrThrow({
      where: { id: row.id }, select: deliverySelect,
    });
  }, { classifier: "driver" });
}

// Worker entry point for the committed queue only. Never expose as a server action.
export function claimQueuedOrganizer(scope: DeliveryScope) {
  return claim(scope, "resume");
}

// Manager entry point. No actor, event permission or time from the client.
export async function claimOrganizerRetry(scope: DeliveryScope) {
  if (!scope || [scope.eventId, scope.applicationId, scope.organizerId].some(
    id => typeof id !== "string" || !id.trim()
  )) return null;
  const actor = await requireEventMemberAction(scope.eventId, "event:manage", { linkIdentity: false });
  if (!actor?.clerkUserId?.trim()) return null;
  return claim(scope, "retry", actor);
}
