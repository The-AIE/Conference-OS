/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import "server-only";
import type { PrismaClient, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { appError } from "@/lib/errors";
import { withSerializableRetry, withSerializableRetryWithClient } from "@/lib/prisma-retry";
import { updateEventSponsorCustomBenefits } from "@/lib/event-sponsor-custom-benefits";
import { boothPurchaseIds, boothRestriction, boothSponsorSelect, expiredHold } from "@/lib/sponsor-booth-eligibility";
import { requireEventId, requireRecordId } from "./sponsorship-guards";
import { sponsorshipPublicError } from "./sponsorship-public-errors";

const BOOTH_HOLD_MINUTES = 30;
const retry = { exhaustion: "typed", classifier: "driver" } as const;
/** Structured failure when a mutation targets a terminal RETIRED BoothSpace. */
export const BOOTH_RETIRED_ERROR_MESSAGE = "Booth is retired and read-only";

export class BoothRetiredError extends Error {
  readonly code = "BOOTH_RETIRED" as const;
  constructor() {
    super(BOOTH_RETIRED_ERROR_MESSAGE);
    this.name = "BoothRetiredError";
  }
}

export function throwIfBoothRetired(status: string): void {
  if (status === "RETIRED") {
    throw new BoothRetiredError();
  }
}


function validateIds(eventId: string, eventSponsorId: string, boothId: string) {
  requireEventId(eventId);
  requireRecordId(eventSponsorId, "Sponsorship");
  requireRecordId(boothId, "Booth");
}

async function eligibleBooth(tx: Prisma.TransactionClient, eventId: string, eventSponsorId: string, boothId: string) {
  const es = await tx.eventSponsor.findFirst({
    where: { id: eventSponsorId, eventId },
    select: boothSponsorSelect,
  });
  if (!es) throw new Error("Sponsorship not found for this event.");
  const existing = await tx.boothSpace.findFirst({
    where: { eventSponsorId, eventId, status: "ASSIGNED" },
  });
  if (existing) {
    throw sponsorshipPublicError.existingBooth(existing.boothNumber);
  }

  const booth = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
  if (!booth) throw new Error("Booth not found for this event.");
  throwIfBoothRetired(booth.status);
  const reason = boothRestriction(es, booth);
  if (reason === "size") throw sponsorshipPublicError.boothAllowance(es.tier.boothSizeOptions);
  if (reason === "tier") throw sponsorshipPublicError.boothReserved();
  if (reason) throw appError("ERR_API_001", { message: "This booth is unavailable for your sponsorship." });
  return booth;
}

function boothIsClaimable(booth: { status: string; heldUntil: Date | null; eventSponsorId: string | null }, eventSponsorId: string) {
  if (booth.status === "AVAILABLE") return true;
  if (booth.status === "HELD" && booth.eventSponsorId === eventSponsorId) return true;
  return expiredHold(booth, new Date());
}

/**
 * Place a 30-minute hold on a booth. Transactional & conflict-safe:
 * a concurrent claim of the same booth loses. Any prior un-confirmed hold
 * by the same sponsor is released.
 */
export async function holdBooth(eventId: string, eventSponsorId: string, boothId: string) {
  return holdBoothWithClient(prisma, eventId, eventSponsorId, boothId);
}

export async function holdBoothWithClient(client: Pick<PrismaClient, "$transaction">, eventId: string, eventSponsorId: string, boothId: string) {
  validateIds(eventId, eventSponsorId, boothId);
  return withSerializableRetryWithClient(client, async (tx) => {
    const booth = await eligibleBooth(tx, eventId, eventSponsorId, boothId);
    if (!boothIsClaimable(booth, eventSponsorId)) {
      throw sponsorshipPublicError.boothTaken(booth.boothNumber);
    }

    // Release any prior hold by this sponsor
    await tx.boothSpace.updateMany({
      where: { eventSponsorId, eventId, status: "HELD", id: { not: boothId } },
      data: { status: "AVAILABLE", eventSponsorId: null, heldUntil: null },
    });

    const heldUntil = new Date(Date.now() + BOOTH_HOLD_MINUTES * 60 * 1000);
    const updated = await tx.boothSpace.updateMany({
      where: {
        id: boothId,
        eventId,
        OR: [
          { status: "AVAILABLE" },
          { status: "HELD", eventSponsorId },
          { status: "HELD", heldUntil: { lte: new Date() } },
        ],
      },
      data: { status: "HELD", eventSponsorId, heldUntil },
    });
    if (updated.count === 0) {
      const current = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
      if (!current) throw new Error("Booth not found for this event.");
      throwIfBoothRetired(current.status);
      throw sponsorshipPublicError.boothTaken(booth.boothNumber);
    }
    return tx.boothSpace.findFirstOrThrow({ where: { id: boothId, eventId } });
  }, retry);
}

/** Confirm the held booth → ASSIGNED, and denormalize onto EventSponsor. */
export async function confirmBooth(eventId: string, eventSponsorId: string, boothId: string) {
  validateIds(eventId, eventSponsorId, boothId);
  return withSerializableRetry(async (tx) => {
    const booth = await eligibleBooth(tx, eventId, eventSponsorId, boothId);
    const updated = await tx.boothSpace.updateMany({
      where: { id: boothId, eventId, eventSponsorId, status: "HELD", heldUntil: { gt: new Date() } },
      data: { status: "ASSIGNED", heldUntil: null },
    });
    if (updated.count === 0) {
      const current = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
      if (!current) throw new Error("Booth not found for this event.");
      throwIfBoothRetired(current.status);
      throw appError("ERR_API_001", { message: "Your hold expired or the booth was released. Pick again." });
    }
    const sponsor = await tx.eventSponsor.updateMany({
      where: { id: eventSponsorId, eventId },
      data: { boothNumber: booth.boothNumber, boothLocation: `${booth.sizeLabel} booth ${booth.boothNumber}` },
    });
    if (sponsor.count !== 1) throw new Error("Sponsorship not found for this event.");
    return { ...booth, status: "ASSIGNED" as const, heldUntil: null };
  }, retry);
}

export async function releaseBooth(eventId: string, boothId: string, owner?: { eventSponsorId: string }) {
  requireEventId(eventId);
  requireRecordId(boothId, "Booth");
  if (owner) requireRecordId(owner.eventSponsorId, "Sponsorship");
  return withSerializableRetry(async (tx) => {
    const booth = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
    if (!booth) throw new Error("Booth not found for this event.");
    throwIfBoothRetired(booth.status);
    if (owner && (owner.eventSponsorId !== booth.eventSponsorId || !["HELD", "ASSIGNED"].includes(booth.status))) {
      throw appError("ERR_API_001", { message: "That booth is not yours to release." });
    }
    const updated = await tx.boothSpace.updateMany({
      where: { id: boothId, eventId, status: booth.status, eventSponsorId: booth.eventSponsorId },
      data: { status: "AVAILABLE", eventSponsorId: null, heldUntil: null },
    });
    if (updated.count !== 1) {
      const current = await tx.boothSpace.findFirst({ where: { id: boothId, eventId } });
      if (!current) throw new Error("Booth not found for this event.");
      throwIfBoothRetired(current.status);
      throw new Error("Booth could not be released.");
    }
    if (booth.eventSponsorId && booth.status === "ASSIGNED") {
      await tx.eventSponsor.updateMany({
        where: { id: booth.eventSponsorId, eventId },
        data: { boothNumber: null, boothLocation: null },
      });
    }
    return tx.boothSpace.findFirstOrThrow({ where: { id: boothId, eventId } });
  }, retry);
}

/** Organizer-only purchase designation. Never infer a grant from payment or a label. */
export async function setBoothPurchaseAccess(
  eventId: string, eventSponsorId: string, purchaseId: string, enabled: boolean,
) {
  requireEventId(eventId);
  requireRecordId(eventSponsorId, "Sponsorship");
  requireRecordId(purchaseId, "Purchase");
  if (typeof enabled !== "boolean") throw new Error("Invalid booth grant.");
  await updateEventSponsorCustomBenefits(eventId, eventSponsorId, async ({ current, tx }) => {
    const purchase = await tx.eventSponsorAddOn.findFirst({
      where: { id: purchaseId, eventSponsorId, addOn: { eventId } },
      select: { id: true },
    });
    if (!purchase) throw appError("ERR_API_001", { message: "Purchase not found for this sponsorship." });
    if (current != null && (typeof current !== "object" || Array.isArray(current))) {
      throw new Error("Unexpected custom benefits format.");
    }
    const benefits: Record<string, unknown> = { ...current };
    const ids = new Set(boothPurchaseIds(current));
    if (enabled) ids.add(purchase.id);
    else ids.delete(purchase.id);
    if (ids.size) benefits.boothPurchaseIds = [...ids];
    else delete benefits.boothPurchaseIds;
    return { customBenefits: Object.keys(benefits).length ? benefits : null, result: undefined };
  }, { exhaustion: "typed" });
}
