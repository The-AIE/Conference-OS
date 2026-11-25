/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "../../db";
import { notifyCfpStatusChange } from "../../cfp-comms";
import { eventInScope, type McpAuthContext } from "../../mcp-acl";
import { audit, CFP_STATUSES, reqStr, str } from "../_shared";

export async function listCfpSubmissions(
  params: Record<string, unknown>,
  _ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const status = str(params.status);
  if (status && !(CFP_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`Invalid status. One of: ${CFP_STATUSES.join(", ")}`);
  }
  return prisma.cfpSubmission.findMany({
    where: {
      eventId: evId,
      ...(status ? { status: status as (typeof CFP_STATUSES)[number] } : {}),
    },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
      organization: true,
      talkTitle: true,
      talkFormat: true,
      talkLevel: true,
      status: true,
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function setCfpStatus(params: Record<string, unknown>, ctx: McpAuthContext) {
  const submissionId = reqStr(params, "submissionId");
  const status = reqStr(params, "status");
  if (!(CFP_STATUSES as readonly string[]).includes(status)) {
    throw new Error(`Invalid status. One of: ${CFP_STATUSES.join(", ")}`);
  }
  const notify = params.notify !== false;

  const existing = await prisma.cfpSubmission.findUnique({
    where: { id: submissionId },
    select: {
      eventId: true,
      status: true,
      talkTitle: true,
      email: true,
      firstName: true,
      lastName: true,
      talkFormat: true,
      talkLevel: true,
      event: { select: { name: true, slug: true } },
    },
  });
  if (!existing) throw new Error("CFP submission not found");
  if (!eventInScope(ctx, existing.eventId)) {
    throw new Error("CFP submission is outside this API key's event scope");
  }

  const updated = await prisma.cfpSubmission.update({
    where: { id: submissionId },
    data: { status: status as (typeof CFP_STATUSES)[number] },
    select: { id: true, talkTitle: true, status: true },
  });

  let emailed = false;
  if (notify) {
    const result = await notifyCfpStatusChange(
      {
        submissionId,
        eventId: existing.eventId,
        eventSlug: existing.event.slug,
        email: existing.email,
        firstName: existing.firstName,
        lastName: existing.lastName,
        talkTitle: existing.talkTitle,
        talkFormat: existing.talkFormat,
        talkLevel: existing.talkLevel,
        eventName: existing.event.name,
      },
      status,
      { triggeredBy: ctx.keyId }
    );
    emailed = result.emailed;
  }

  await audit(ctx, "MCP_SET_CFP_STATUS", "cfp_submission", submissionId, {
    eventId: existing.eventId,
    from: existing.status,
    to: status,
    emailed,
  });
  return { ...updated, emailed };
}
