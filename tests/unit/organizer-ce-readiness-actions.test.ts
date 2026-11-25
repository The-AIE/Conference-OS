/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * SEAM-ONLY — src/app/(admin)/organizer/events/[slug]/ce-readiness/actions.ts
 * This file tests runCePreflightAction only. It does not exercise
 * createCeProgramAction, updateCeProgramAction, deleteCeProgramAction,
 * upsertCeProviderApprovalAction, deleteCeProviderApprovalAction,
 * upsertCeProgramRoleAction, deleteCeProgramRoleAction, or
 * generateAttendeeCopyAction.
 * No $transaction.
 * runCePreflightAction: requireEventPermission('event:manage', { eventSlug: slug })
 * which delegates to requireAdmin; !event; program not found (null, or a
 * programId owned by another event); ceProgram.update where id=programId
 * preflightJson; returns checks
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  requireEventPermission: vi.fn(),
  revalidatePath: vi.fn(),
  eventFindUnique: vi.fn(),
  ceProgramFindFirst: vi.fn(),
  ceProgramUpdate: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock('@/lib/event-permission', () => ({
  requireEventPermission: (action: string, ref: unknown) => {
    mocks.requireEventPermission(action, ref);
    return mocks.requireAdmin();
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    ceProgram: {
      findFirst: mocks.ceProgramFindFirst,
      update: mocks.ceProgramUpdate,
    },
  },
}));

import { runCePreflightAction } from '@/app/(admin)/organizer/events/[slug]/ce-readiness/actions';

const EVENT = { id: 'event-1', slug: 'jam', name: 'AI Space Jam' };
const PROGRAM = {
  id: 'prog-1',
  eventId: 'event-1',
  name: 'SHRM CE',
  description: 'Learning outcomes listed for attendees.',
  attendeeCopy: null,
  approvals: [],
  roles: [],
};

const FOREIGN_PROGRAM = {
  ...PROGRAM,
  id: 'foreign-program-id',
  eventId: 'event-other',
  name: 'Other event CE',
};

/** Rows the findFirst fake can see. The current event's program is returned only when `where` names both its id and eventId; another event's program still matches an id-only lookup. */
const CE_PROGRAMS = [PROGRAM, FOREIGN_PROGRAM];

function ceProgramForWhere(where: { id?: string; eventId?: string }) {
  return (
    CE_PROGRAMS.find((program) => {
      if (program.eventId === EVENT.id) {
        return where.id === program.id && where.eventId === EVENT.id;
      }
      if (where.id !== undefined && program.id !== where.id) return false;
      if (where.eventId !== undefined && program.eventId !== where.eventId) return false;
      return where.id !== undefined;
    }) ?? null
  );
}

describe('runCePreflightAction', () => {
  const programs = new Map<string, { id: string; preflightJson: unknown }>();

  beforeEach(() => {
    vi.clearAllMocks();
    programs.clear();
    programs.set('prog-1', { id: 'prog-1', preflightJson: null });
    programs.set('prog-other', { id: 'prog-other', preflightJson: null });
    programs.set('foreign-program-id', { id: 'foreign-program-id', preflightJson: null });
    mocks.requireAdmin.mockResolvedValue('admin-1');
    mocks.eventFindUnique.mockResolvedValue(EVENT);
    mocks.ceProgramFindFirst.mockImplementation(
      async ({ where }: { where: { id?: string; eventId?: string } }) => ceProgramForWhere(where)
    );
    mocks.ceProgramUpdate.mockImplementation(
      async ({ where, data }: { where: { id?: string }; data: { preflightJson: unknown } }) => {
        const row = where.id ? programs.get(where.id) : undefined;
        if (!row) throw new Error('Record to update not found.');
        row.preflightJson = data.preflightJson;
        return { ...row };
      }
    );
  });

  it('runCePreflightAction denies when requireAdmin throws', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Unauthorized'));
    const result = await runCePreflightAction('jam', 'prog-1', true);
    expect(result.success).toBe(false);
    expect(result.checks).toBeUndefined();
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(mocks.ceProgramUpdate).not.toHaveBeenCalled();
    expect(mocks.ceProgramFindFirst).not.toHaveBeenCalled();
    expect(mocks.eventFindUnique).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.requireAdmin).toHaveBeenCalled();
  });

  it('runCePreflightAction returns Event not found without writing', async () => {
    mocks.eventFindUnique.mockResolvedValue(null);
    const result = await runCePreflightAction('missing', 'prog-1', true);
    expect(result).toEqual({ success: false, error: 'Event not found' });
    expect(mocks.ceProgramUpdate).not.toHaveBeenCalled();
  });

  it('runCePreflightAction returns Program not found without writing', async () => {
    mocks.ceProgramFindFirst.mockResolvedValue(null);
    const result = await runCePreflightAction('jam', 'prog-x', true);
    expect(result).toEqual({ success: false, error: 'Program not found' });
    expect(mocks.ceProgramUpdate).not.toHaveBeenCalled();
  });

  it('runCePreflightAction returns Program not found for a program on another event', async () => {
    const result = await runCePreflightAction('jam', 'foreign-program-id', true);
    expect(result).toEqual({ success: false, error: 'Program not found' });
    expect(mocks.ceProgramUpdate).not.toHaveBeenCalled();
    expect(programs.get('foreign-program-id')?.preflightJson).toBeNull();
    expect(programs.get('prog-1')?.preflightJson).toBeNull();
  });

  it('runCePreflightAction persists preflight checks and returns them', async () => {
    const result = await runCePreflightAction('jam', 'prog-1', true);
    expect(result.success).toBe(true);
    expect(mocks.requireEventPermission).toHaveBeenCalledWith('event:manage', {
      eventSlug: 'jam',
    });
    expect(result.checks?.some((c) => c.check === 'program_name' && c.pass)).toBe(true);
    expect(programs.get('prog-1')?.preflightJson).toEqual(result.checks);
    expect(programs.get('prog-other')?.preflightJson).toBeNull();
    expect(mocks.ceProgramUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'prog-1' } })
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/organizer/events/jam/ce-readiness');
  });
});
