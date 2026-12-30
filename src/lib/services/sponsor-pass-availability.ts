/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { occupyingInventoryWhere } from "@/app/(public)/events/[eventSlug]/register/inventory-core";
import { evaluateTicketLadders } from "@/lib/ticket-tiers";
import { loadSponsorEntitlements } from "@/lib/sponsor-entitlements";
import { isSponsorTrainingChoice } from "@/lib/services/sponsor-claim-requirements";

/**
 * Remaining links per type. Null preserves the unconfigured legacy picker.
 * The shared budget is computed by #822 in the same transaction on a write.
 * Open links constrain new issuance, but are not sold registrations or holds
 * on public inventory. Redemption still checks the live inventory.
 */
export async function sponsorPassAvailability(
  db: Prisma.TransactionClient,
  scope: { eventId: string; eventSponsorId: string },
  budgetRemaining: number,
) {
  const remaining = new Map<string, number>();
  if (budgetRemaining <= 0) return remaining;
  const resolved = await loadSponsorEntitlements(db, scope);
  if (!resolved) return remaining;
  if (!resolved.tickets.configured) return null;
  const grants = new Map(resolved.tickets.byTicketType.map(t => [t.ticketTypeId, t]));
  if (!grants.size) return remaining;
  const trainingQuestionIds = [...new Set(
    resolved.tickets.byTicketType.flatMap(t => t.limit > 0 && t.requiredTrainingQuestionId !== null
      ? [t.requiredTrainingQuestionId] : []),
  )];

  const { eventId, eventSponsorId } = scope;
  const now = new Date();
  const [event, tickets, registrations, openLinks, issued, trainingQuestions] = await Promise.all([
    db.event.findUnique({ where: { id: eventId }, select: { totalCapacity: true } }),
    db.ticketType.findMany({
      where: { eventId },
      select: {
        id: true, quantity: true, tierGroup: true, tierOrder: true, tierProgressionRule: true,
        saleStartsAt: true, saleEndsAt: true,
      },
    }),
    db.registration.groupBy({
      by: ["ticketTypeId"], where: occupyingInventoryWhere({ eventId }, now), _count: { _all: true },
    }),
    db.sponsorCompTicket.groupBy({
      by: ["ticketTypeId"],
      where: {
        eventId, ticketTypeId: { not: null }, status: { in: ["ALLOCATED", "SENT"] },
        OR: [{ claimTokenExpiresAt: null }, { claimTokenExpiresAt: { gt: now } }],
      },
      _count: { _all: true },
    }),
    db.sponsorCompTicket.groupBy({
      by: ["ticketTypeId"],
      where: { eventId, eventSponsorId, status: { not: "REVOKED" } },
      _count: { _all: true },
    }),
    trainingQuestionIds.length === 0 ? Promise.resolve([]) : db.registrationQuestion.findMany({
      where: { eventId, active: true },
      select: {
        id: true, label: true, helpText: true, type: true, options: true, required: true,
        displayOrder: true, ticketTypeIds: true, conditionalQuestionId: true, conditionalEquals: true,
      },
    }),
  ]);
  if (!event) return remaining;
  const questions = new Map(trainingQuestions.map(q => [q.id, q]));
  const occupied = new Map(registrations.map(r => [r.ticketTypeId, r._count._all]));
  const links = new Map(openLinks.map(r => [r.ticketTypeId, r._count._all]));
  const used = new Map(issued.map(r => [r.ticketTypeId, r._count._all]));
  const eventRoom = event.totalCapacity == null ? Infinity
    : event.totalCapacity - registrations.reduce((n, r) => n + r._count._all, 0)
      - openLinks.reduce((n, r) => n + r._count._all, 0);
  // Only actual registrations advance an inventory ladder, just as at claim.
  const ladder = evaluateTicketLadders(tickets.map(t => ({
    ...t, occupied: occupied.get(t.id) ?? 0,
  })), now);
  for (const t of tickets) {
    const grant = grants.get(t.id);
    if (!grant || grant.limit <= 0) continue;
    // Do not issue an unusable training link after its required choice is
    // disabled, edited to an incompatible type or assigned to another ticket.
    if (grant.requiredTrainingQuestionId !== null &&
        !isSponsorTrainingChoice(questions.get(grant.requiredTrainingQuestionId), t.id, questions)) continue;
    if (t.tierGroup && !ladder.get(t.id)?.purchasable) continue;
    const count = Math.min(
      budgetRemaining, eventRoom,
      grant.limit - (used.get(t.id) ?? 0),
      t.quantity - (occupied.get(t.id) ?? 0) - (links.get(t.id) ?? 0),
    );
    if (count > 0) remaining.set(t.id, count);
  }
  return remaining;
}
