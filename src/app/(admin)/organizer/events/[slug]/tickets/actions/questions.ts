'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { prisma } from "@/lib/db";
import { requireEventPermission } from "@/lib/event-permission";
import type { RegistrationQuestionType } from "@prisma/client";
import { log } from "./_shared";

interface SaveRegistrationQuestionInput {
  id?: string;
  eventId: string;
  label: string;
  helpText?: string;
  type: RegistrationQuestionType;
  options?: string[];
  required: boolean;
  active?: boolean;
  displayOrder: number;
  ticketTypeIds?: string[];
  conditionalQuestionId?: string;
  conditionalEquals?: string;
}

export async function saveRegistrationQuestion(input: SaveRegistrationQuestionInput) {
  try {
    await requireEventPermission('event:manage', { eventId: input.eventId });
    const label = input.label.trim();
    if (!label || label.length > 200) return { error: 'Question label must be 1–200 characters' };
    if (!Number.isInteger(input.displayOrder) || input.displayOrder < 0) {
      return { error: 'Display order must be zero or greater' };
    }
    const options = (input.options ?? []).map((option) => option.trim()).filter(Boolean);
    if (options.length > 50 || options.some((option) => option.length > 200)) {
      return { error: 'Questions support up to 50 options of 200 characters each' };
    }
    if ((input.helpText?.trim().length ?? 0) > 1_000) return { error: 'Help text is too long' };
    if ((input.conditionalEquals?.trim().length ?? 0) > 200) return { error: 'Conditional value is too long' };
    if (['SELECT', 'MULTISELECT'].includes(input.type) && options.length < 2) {
      return { error: 'Select questions require at least two options' };
    }
    const ticketTypeIds = [...new Set(input.ticketTypeIds ?? [])];
    const validTicketCount = await prisma.ticketType.count({
      where: { eventId: input.eventId, id: { in: ticketTypeIds } },
    });
    if (validTicketCount !== ticketTypeIds.length) return { error: 'Invalid ticket targeting' };
    if (input.conditionalQuestionId) {
      if (input.conditionalQuestionId === input.id) return { error: 'A question cannot depend on itself' };
      const parent = await prisma.registrationQuestion.findFirst({
        where: { id: input.conditionalQuestionId, eventId: input.eventId, active: true },
        select: { id: true, conditionalQuestionId: true },
      });
      if (!parent || !input.conditionalEquals?.trim()) {
        return { error: 'Choose a valid condition question and value' };
      }
      if (input.id) {
        const visited = new Set([input.id]);
        let ancestorId: string | null = parent.id;
        while (ancestorId) {
          if (visited.has(ancestorId)) return { error: 'Question conditions cannot form a cycle' };
          visited.add(ancestorId);
          const ancestor: { conditionalQuestionId: string | null } | null =
            await prisma.registrationQuestion.findFirst({
              where: { id: ancestorId, eventId: input.eventId },
              select: { conditionalQuestionId: true },
            });
          ancestorId = ancestor?.conditionalQuestionId ?? null;
        }
      }
    }
    const data = {
      eventId: input.eventId,
      label,
      helpText: input.helpText?.trim() || null,
      type: input.type,
      options,
      required: input.required,
      active: input.active ?? true,
      displayOrder: input.displayOrder,
      ticketTypeIds,
      conditionalQuestionId: input.conditionalQuestionId || null,
      conditionalEquals: input.conditionalEquals?.trim() || null,
    };
    const question = input.id
      ? await prisma.registrationQuestion.updateMany({
          where: { id: input.id, eventId: input.eventId },
          data,
        }).then(async (result) => result.count === 1
          ? prisma.registrationQuestion.findUnique({ where: { id: input.id! } })
          : null)
      : await prisma.registrationQuestion.create({ data });
    if (!question) return { error: 'Question not found' };
    return { data: question };
  } catch (error) {
    log.error('Error saving registration question:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to save registration question' };
  }
}

export async function archiveRegistrationQuestion(id: string, eventId: string) {
  try {
    await requireEventPermission('event:manage', { eventId });
    const result = await prisma.registrationQuestion.updateMany({
      where: { id, eventId },
      data: { active: false },
    });
    if (result.count !== 1) return { error: 'Question not found' };
    return { success: true };
  } catch (error) {
    log.error('Error archiving registration question:', error instanceof Error ? error.message : 'unknown');
    return { error: 'Failed to archive registration question' };
  }
}
