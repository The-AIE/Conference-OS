/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import "server-only";
import { z } from "zod";
import type { IdentityActor } from "@/lib/identity/types";
import type { Prisma } from "@prisma/client";
import { withSerializableRetry } from "@/lib/prisma-retry";
import { sponsorAccessForUser } from "@/lib/sponsor-access";
import { lockSponsorExportAccess } from "@/lib/sponsor-export-access";
import { buildCompClaimPath, issueCompClaimToken } from "@/lib/sponsor-comp-tickets";
import { sponsorClaimRequirements } from "@/lib/services/sponsor-claim-requirements";

const target = {
  eventId: z.string().min(1),
  eventSponsorId: z.string().min(1),
  id: z.string().min(1),
  expectedVersion: z.number().int().nonnegative().max(8640000000000000 - 2),
};
const recipient = {
  email: z.string().trim().toLowerCase().email().max(320),
  name: z.string().trim().min(1).max(100).regex(/^[^\r\n]+$/).nullable(),
};
const command = z.discriminatedUnion("operation", [
  z.object({ ...target, operation: z.literal("assign"), ...recipient }).strict(),
  z.object({ ...target, operation: z.literal("reassign"), ...recipient }).strict(),
  z.object({ ...target, operation: z.literal("resend") }).strict(),
  z.object({ ...target, operation: z.literal("revoke") }).strict(),
]);

type Deliver = (message: { email: string; path: string; beforeProviderSend: () => Promise<boolean> }) => Promise<boolean>;
type Result = "conflict" | "revoked" | "retry" | "sent";

const isolation = { classifier: "driver", exhaustion: "typed" } as const;

/** Server-internal only. Resolve actor from the authenticated session on every call.
 * The transport must keep paths out of logs and return true only for provider acceptance.
 * Reload the seat after every outcome, including a conflict. */
export async function changeSponsorPass(actor: IdentityActor, input: unknown, deliver: Deliver): Promise<Result> {
  const parsed = command.safeParse(input);
  if (!parsed.success || !actor.id) return "conflict";
  const data = parsed.data;
  const { eventId, eventSponsorId, id, expectedVersion } = data;
  const scope = { id, eventId, eventSponsorId };
  const grant = actor.role === "admin" ? undefined :
    (await sponsorAccessForUser(actor.id, actor.email, { id: eventSponsorId, eventId }))
      .find(row => row.id === eventSponsorId && row.eventId === eventId);
  if (!grant && actor.role !== "admin") return "conflict";

  async function authorized(tx: Prisma.TransactionClient) {
    const current = await lockSponsorExportAccess(tx, eventSponsorId, actor, grant);
    return current?.id === eventSponsorId && current.eventId === eventId;
  }
  async function audit(tx: Prisma.TransactionClient, action: string) {
    await tx.auditLog.create({ data: {
      actorType: "HUMAN", actorId: actor.id, entityType: "SponsorCompTicket",
      entityId: id, action: "sponsor_pass." + action, diff: { eventId, eventSponsorId },
    } });
  }

  async function eligible(tx: Prisma.TransactionClient, ticketTypeId: string) {
    const ticket = await tx.ticketType.findFirst({ where: { id: ticketTypeId, eventId }, select: { id: true } });
    if (!ticket) return false;
    const questions = await tx.registrationQuestion.findMany({
      where: { eventId, active: true },
      select: { id: true, label: true, helpText: true, type: true, options: true, required: true,
        displayOrder: true, ticketTypeIds: true, conditionalQuestionId: true, conditionalEquals: true },
    });
    return Boolean(await sponsorClaimRequirements(tx, { eventId, eventSponsorId, ticketTypeId }, questions));
  }

  const pending = await withSerializableRetry(async tx => {
    if (!await authorized(tx)) return null;
    const seat = await tx.sponsorCompTicket.findFirst({
      where: { ...scope, updatedAt: new Date(expectedVersion), status: { in: ["ALLOCATED", "SENT"] },
        claimedByRegistrationId: null, claimedByEmail: null },
      select: {
        status: true, claimTokenHash: true, claimTokenExpiresAt: true, ticketTypeId: true,
        assigneeEmail: true, assigneeName: true, event: { select: { slug: true } },
      },
    });
    if (!seat) return null;
    const where = {
      ...scope, updatedAt: new Date(expectedVersion), status: seat.status,
      claimTokenHash: seat.claimTokenHash, claimedByRegistrationId: null, claimedByEmail: null,
      claimTokenExpiresAt: seat.claimTokenExpiresAt, ticketTypeId: seat.ticketTypeId,
    };
    // Never let two writes in the same millisecond share the form version.
    const updatedAt = new Date(Math.max(Date.now(), expectedVersion + 1));
    if (data.operation === "revoke") {
      const revoked = await tx.sponsorCompTicket.updateMany({ where, data: { status: "REVOKED", updatedAt } });
      if (revoked.count !== 1) return null;
      await audit(tx, "revoke");
      return { revoked: true } as const;
    }
    if ((data.operation === "assign") !== (seat.assigneeEmail === null)) return null;
    const email = data.operation === "resend" ? seat.assigneeEmail : data.email;
    const name = data.operation === "resend" ? seat.assigneeName : data.name;
    if (!email || !recipient.email.safeParse(email).success || !seat.ticketTypeId) return null;
    const ticketTypeId = seat.ticketTypeId;
    if (!await eligible(tx, ticketTypeId)) return null;
    const expiresAt = seat.claimTokenExpiresAt;
    if (expiresAt && expiresAt.getTime() <= Date.now()) return null;
    const issued = issueCompClaimToken({ expiresAt });
    const changed = await tx.sponsorCompTicket.updateMany({
      where,
      data: { status: "ALLOCATED", claimTokenHash: issued.tokenHash, updatedAt,
        assigneeName: name, assigneeEmail: email, lastSentAt: null },
    });
    if (changed.count !== 1) return null;
    await audit(tx, data.operation);
    if (expiresAt && expiresAt.getTime() <= Date.now()) throw new Error("Pass expired during assignment.");
    return { revoked: false, updatedAt, email, ticketTypeId, expiresAt, tokenHash: issued.tokenHash,
      slug: seat.event.slug, path: buildCompClaimPath(seat.event.slug, issued.token) } as const;
  }, isolation);
  if (!pending) return "conflict";
  if (pending.revoked) return "revoked";

  // No provider work in the transaction or its retry loop.
  if (pending.expiresAt && pending.expiresAt.getTime() <= Date.now()) return "conflict";
  const outstanding = {
    ...scope, updatedAt: pending.updatedAt, ticketTypeId: pending.ticketTypeId,
    status: "ALLOCATED", claimTokenHash: pending.tokenHash, claimTokenExpiresAt: pending.expiresAt,
    assigneeEmail: pending.email, lastSentAt: null, claimedByRegistrationId: null, claimedByEmail: null,
  } as const;
  // The configured provider can wait for a slot. Recheck after that wait,
  // immediately before the request, then independently on the receipt.
  const beforeProviderSend = () => withSerializableRetry(async tx => {
    if (!await authorized(tx)) return false;
    const fresh = await tx.sponsorCompTicket.findFirst({
      where: outstanding, select: { event: { select: { slug: true } } },
    });
    if (!fresh || fresh.event.slug !== pending.slug || !await eligible(tx, pending.ticketTypeId)) return false;
    return !pending.expiresAt || pending.expiresAt.getTime() > Date.now();
  }, isolation);
  let accepted = false;
  try {
    accepted = await deliver({ email: pending.email, path: pending.path, beforeProviderSend }) === true;
  } catch {
    // Provider exceptions may include the raw link. Keep the seat retryable.
  }
  return withSerializableRetry<Result>(async tx => {
    if (!await authorized(tx)) return "conflict";
    const now = new Date();
    if (pending.expiresAt && pending.expiresAt <= now) return "conflict";
    const updatedAt = new Date(Math.max(now.getTime(), pending.updatedAt.getTime() + 1));
    const receipt = await tx.sponsorCompTicket.updateMany({
      where: outstanding,
      data: accepted ? { status: "SENT", lastSentAt: now, updatedAt } : { updatedAt },
    });
    if (receipt.count !== 1) return "conflict";
    await audit(tx, accepted ? "sent" : "delivery_failed");
    return accepted ? "sent" : "retry";
  }, isolation);
}
