'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createLogger } from "@/lib/logger";
import { revalidatePath } from 'next/cache';
import type { CreditBodyKind, Prisma } from '@prisma/client';
import { requireEventPermission } from '@/lib/event-permission';
import { prisma } from '@/lib/db';
import { assertNotDemoEvent } from '@/lib/demo-mode-guard';
import {
  generateAttendeeCopy,
  isCreditBodyKind,
  parseCeProgramInput,
  parseCeProgramRoleInput,
  parseCeProviderApprovalInput,
  runCePreflight,
  type CeProgramInput,
  type CeProgramRoleInput,
  type CeProviderApprovalInput,
  type CreditBodyKindValue,
} from '@/lib/ce-readiness';

const log = createLogger("slug-ce-readiness-actions");

interface ActionResult {
  success: boolean;
  error?: string;
  id?: string;
  attendeeCopy?: string;
}

async function resolveEventBySlug(slug: string) {
  return prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
}

function refresh(slug: string) {
  revalidatePath(`/organizer/events/${slug}/ce-readiness`);
}

async function loadProgramForEvent(programId: string, eventId: string) {
  return prisma.ceProgram.findFirst({
    where: { id: programId, eventId },
    include: {
      approvals: true,
      roles: true,
    },
  });
}

function preflightInputFromProgram(
  program: {
    name: string;
    description: string | null;
    attendeeCopy: string | null;
    approvals: {
      body: CreditBodyKind;
      bodyName: string | null;
      status: string;
      providerLegalName: string;
      providerExternalId: string | null;
      activityExternalId: string | null;
      expiresAt: Date | null;
      approvedAt: Date | null;
      evidenceUrl: string | null;
      applicationDeadline: Date | null;
      reportingDeadline: Date | null;
    }[];
    roles: { role: string; email: string }[];
  },
  policiesAcknowledged: boolean
) {
  return {
    name: program.name,
    description: program.description,
    attendeeCopy: program.attendeeCopy,
    policiesAcknowledged,
    hasLearningDesign: Boolean(program.description?.trim()),
    approvals: program.approvals.map((a) => ({
      body: a.body as CreditBodyKindValue,
      bodyName: a.bodyName,
      status: a.status,
      providerLegalName: a.providerLegalName,
      providerExternalId: a.providerExternalId,
      activityExternalId: a.activityExternalId,
      expiresAt: a.expiresAt,
      approvedAt: a.approvedAt,
      evidenceUrl: a.evidenceUrl,
      applicationDeadline: a.applicationDeadline,
      reportingDeadline: a.reportingDeadline,
    })),
    roles: program.roles.map((r) => ({ role: r.role, email: r.email })),
  };
}

export async function createCeProgramAction(
  slug: string,
  eventId: string,
  input: CeProgramInput
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event || event.id !== eventId) {
      return { success: false, error: 'Event not found' };
    }
    await assertNotDemoEvent(event.id);

    const parsed = parseCeProgramInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    const program = await prisma.ceProgram.create({
      data: {
        eventId: event.id,
        name: parsed.value.name,
        description: parsed.value.description,
        status: parsed.value.status,
        attendeeCopy: parsed.value.attendeeCopy,
      },
      select: { id: true },
    });

    refresh(slug);
    return { success: true, id: program.id };
  } catch (error) {
    log.error('createCeProgramAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to create program',
    };
  }
}

export async function updateCeProgramAction(
  slug: string,
  programId: string,
  input: CeProgramInput & { policiesAcknowledged?: boolean }
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const existing = await loadProgramForEvent(programId, event.id);
    if (!existing) return { success: false, error: 'Program not found' };

    const parsed = parseCeProgramInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    // Recompute preflight snapshot on every program save (display only).
    const checks = runCePreflight(
      preflightInputFromProgram(
        {
          ...existing,
          name: parsed.value.name,
          description: parsed.value.description,
          attendeeCopy: parsed.value.attendeeCopy,
        },
        input.policiesAcknowledged === true
      )
    );

    await prisma.ceProgram.update({
      where: { id: programId },
      data: {
        name: parsed.value.name,
        description: parsed.value.description,
        status: parsed.value.status,
        attendeeCopy: parsed.value.attendeeCopy,
        preflightJson: checks as unknown as Prisma.InputJsonValue,
      },
    });

    refresh(slug);
    return { success: true, id: programId };
  } catch (error) {
    log.error('updateCeProgramAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to update program',
    };
  }
}

export async function deleteCeProgramAction(
  slug: string,
  programId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const existing = await prisma.ceProgram.findFirst({
      where: { id: programId, eventId: event.id },
      select: { id: true },
    });
    if (!existing) return { success: false, error: 'Program not found' };

    await prisma.ceProgram.delete({ where: { id: programId } });
    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteCeProgramAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete program',
    };
  }
}

export async function upsertCeProviderApprovalAction(
  slug: string,
  programId: string,
  input: CeProviderApprovalInput,
  approvalId?: string | null
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const program = await loadProgramForEvent(programId, event.id);
    if (!program) return { success: false, error: 'Program not found' };

    const parsed = parseCeProviderApprovalInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    if (approvalId) {
      const row = await prisma.ceProviderApproval.findFirst({
        where: { id: approvalId, programId: program.id },
        select: { id: true },
      });
      if (!row) return { success: false, error: 'Approval not found' };

      await prisma.ceProviderApproval.update({
        where: { id: approvalId },
        data: {
          body: parsed.value.body,
          bodyName: parsed.value.bodyName,
          providerLegalName: parsed.value.providerLegalName,
          providerExternalId: parsed.value.providerExternalId,
          activityExternalId: parsed.value.activityExternalId,
          status: parsed.value.status,
          approvedAt: parsed.value.approvedAt,
          expiresAt: parsed.value.expiresAt,
          applicationDeadline: parsed.value.applicationDeadline,
          reportingDeadline: parsed.value.reportingDeadline,
          evidenceUrl: parsed.value.evidenceUrl,
          notes: parsed.value.notes,
        },
      });
      refresh(slug);
      return { success: true, id: approvalId };
    }

    const created = await prisma.ceProviderApproval.create({
      data: {
        programId: program.id,
        body: parsed.value.body,
        bodyName: parsed.value.bodyName,
        providerLegalName: parsed.value.providerLegalName,
        providerExternalId: parsed.value.providerExternalId,
        activityExternalId: parsed.value.activityExternalId,
        status: parsed.value.status,
        approvedAt: parsed.value.approvedAt,
        expiresAt: parsed.value.expiresAt,
        applicationDeadline: parsed.value.applicationDeadline,
        reportingDeadline: parsed.value.reportingDeadline,
        evidenceUrl: parsed.value.evidenceUrl,
        notes: parsed.value.notes,
      },
      select: { id: true },
    });

    refresh(slug);
    return { success: true, id: created.id };
  } catch (error) {
    log.error('upsertCeProviderApprovalAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to save approval',
    };
  }
}

export async function deleteCeProviderApprovalAction(
  slug: string,
  approvalId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const row = await prisma.ceProviderApproval.findFirst({
      where: { id: approvalId, program: { eventId: event.id } },
      select: { id: true },
    });
    if (!row) return { success: false, error: 'Approval not found' };

    await prisma.ceProviderApproval.delete({ where: { id: approvalId } });
    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteCeProviderApprovalAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to delete approval',
    };
  }
}

export async function upsertCeProgramRoleAction(
  slug: string,
  programId: string,
  input: CeProgramRoleInput,
  roleId?: string | null
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const program = await loadProgramForEvent(programId, event.id);
    if (!program) return { success: false, error: 'Program not found' };

    const parsed = parseCeProgramRoleInput(input);
    if (!parsed.ok) return { success: false, error: parsed.error };

    if (roleId) {
      const row = await prisma.ceProgramRole.findFirst({
        where: { id: roleId, programId: program.id },
        select: { id: true },
      });
      if (!row) return { success: false, error: 'Role assignment not found' };

      await prisma.ceProgramRole.update({
        where: { id: roleId },
        data: {
          role: parsed.value.role,
          email: parsed.value.email,
          name: parsed.value.name,
          clerkUserId: parsed.value.clerkUserId,
        },
      });
      refresh(slug);
      return { success: true, id: roleId };
    }

    const created = await prisma.ceProgramRole.create({
      data: {
        programId: program.id,
        role: parsed.value.role,
        email: parsed.value.email,
        name: parsed.value.name,
        clerkUserId: parsed.value.clerkUserId,
      },
      select: { id: true },
    });

    refresh(slug);
    return { success: true, id: created.id };
  } catch (error) {
    log.error('upsertCeProgramRoleAction failed:', error);
    const message =
      error instanceof Error && error.message.includes('Unique constraint')
        ? 'That role is already assigned to this email.'
        : error instanceof Error
          ? error.message
          : 'Failed to save role';
    return { success: false, error: message };
  }
}

export async function deleteCeProgramRoleAction(
  slug: string,
  roleId: string
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    await assertNotDemoEvent(event.id);

    const row = await prisma.ceProgramRole.findFirst({
      where: { id: roleId, program: { eventId: event.id } },
      select: { id: true },
    });
    if (!row) return { success: false, error: 'Role assignment not found' };

    await prisma.ceProgramRole.delete({ where: { id: roleId } });
    refresh(slug);
    return { success: true };
  } catch (error) {
    log.error('deleteCeProgramRoleAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to delete role',
    };
  }
}

export async function runCePreflightAction(
  slug: string,
  programId: string,
  policiesAcknowledged: boolean
): Promise<ActionResult & { checks?: ReturnType<typeof runCePreflight> }> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };

    const program = await loadProgramForEvent(programId, event.id);
    if (!program) return { success: false, error: 'Program not found' };

    const checks = runCePreflight(
      preflightInputFromProgram(program, policiesAcknowledged)
    );

    await prisma.ceProgram.update({
      where: { id: programId },
      data: { preflightJson: checks as unknown as Prisma.InputJsonValue },
    });

    refresh(slug);
    return { success: true, checks };
  } catch (error) {
    log.error('runCePreflightAction failed:', error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Failed to run preflight',
    };
  }
}

export async function generateAttendeeCopyAction(
  slug: string,
  programId: string,
  save: boolean
): Promise<ActionResult> {
  try {
    await requireEventPermission('event:manage', { eventSlug: slug });
    const event = await resolveEventBySlug(slug);
    if (!event) return { success: false, error: 'Event not found' };
    if (save) await assertNotDemoEvent(event.id);

    const program = await loadProgramForEvent(programId, event.id);
    if (!program) return { success: false, error: 'Program not found' };

    const copy = generateAttendeeCopy({
      programName: program.name,
      eventName: event.name,
      approvals: program.approvals
        .filter((a) => isCreditBodyKind(a.body))
        .map((a) => ({
          body: a.body as CreditBodyKindValue,
          bodyName: a.bodyName,
          status: a.status,
          expiresAt: a.expiresAt,
        })),
      completionCriteria: program.description,
    });

    if (save) {
      await prisma.ceProgram.update({
        where: { id: programId },
        data: { attendeeCopy: copy },
      });
      refresh(slug);
    }

    return { success: true, attendeeCopy: copy };
  } catch (error) {
    log.error('generateAttendeeCopyAction failed:', error);
    return {
      success: false,
      error:
        error instanceof Error ? error.message : 'Failed to generate attendee copy',
    };
  }
}
