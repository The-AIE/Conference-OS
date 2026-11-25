/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../db";
import { eventInScope, type McpAuthContext } from "../../mcp-acl";
import { audit, buildPatch, reqStr, str } from "../_shared";

export async function upsertFaq(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
) {
  const evId = eventId ?? reqStr(params, "eventId");
  const id = str(params.id);

  if (id) {
    const existing = await prisma.faqItem.findUnique({
      where: { id },
      select: { eventId: true },
    });
    if (!existing) throw new Error("FAQ item not found");
    if (!eventInScope(ctx, existing.eventId)) {
      throw new Error("FAQ item is outside this API key's event scope");
    }
    const patch = buildPatch(params, {
      question: (v) => str(v),
      answer: (v) => str(v),
      category: (v) => str(v),
      isPublished: (v) => (typeof v === "boolean" ? v : undefined),
      displayOrder: (v) => (typeof v === "number" ? Math.trunc(v) : undefined),
    });
    const updated = await prisma.faqItem.update({
      where: { id },
      data: patch as Prisma.FaqItemUpdateInput,
      select: { id: true, question: true, isPublished: true },
    });
    await audit(ctx, "MCP_UPDATE_FAQ", "faq_item", id, { eventId: evId, patch });
    return updated;
  }

  const created = await prisma.faqItem.create({
    data: {
      eventId: evId,
      question: reqStr(params, "question"),
      answer: reqStr(params, "answer"),
      category: str(params.category),
      isPublished: typeof params.isPublished === "boolean" ? params.isPublished : true,
      displayOrder: typeof params.displayOrder === "number" ? Math.trunc(params.displayOrder) : 0,
    },
    select: { id: true, question: true, isPublished: true },
  });
  await audit(ctx, "MCP_CREATE_FAQ", "faq_item", created.id, { eventId: evId });
  return created;
}
