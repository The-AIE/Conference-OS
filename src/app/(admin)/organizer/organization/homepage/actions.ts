'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import { requireAuthorized } from '@/lib/authz';
import { HOMEPAGE_SECTION_TYPES, isHomepageSectionType } from '@/lib/homepage-sections';
import { withSerializableRetry } from '@/lib/prisma-retry';
import {
  HOMEPAGE_ADMIN_MAX_ROWS,
  validateHomepageOrderSaveInput,
  type HomepageSavedRow,
} from './homepage-order-core';

export type SaveHomepageOrderResult =
  | { ok: true; rows: HomepageSavedRow[] }
  | { ok: false; code: 'invalid' | 'not_found' | 'stale'; message: string };

const STALE_MESSAGE =
  'These homepage sections changed in another tab. Reload the page before saving.';

class StaleHomepageOrderError extends Error {
  constructor() {
    super(STALE_MESSAGE);
    this.name = 'StaleHomepageOrderError';
  }
}

function isSameSnapshot(
  current: readonly { id: string; key: string; type: string; updatedAt: Date }[],
  submitted: readonly { id: string; key: string; type: string; updatedAt: string }[],
): boolean {
  if (current.length !== submitted.length) return false;
  const currentById = new Map(current.map((row) => [row.id, row]));
  return submitted.every((row) => {
    const match = currentById.get(row.id);
    return (
      match?.key === row.key &&
      match.type === row.type &&
      match.updatedAt.toISOString() === row.updatedAt
    );
  });
}

/**
 * Atomically replace one Organization's complete homepage order/visibility.
 * The action never accepts or writes section config.
 */
export async function saveHomepageOrder(input: unknown): Promise<SaveHomepageOrderResult> {
  // Authenticate before parsing so unauthorized callers cannot use validation
  // differences as a data oracle.
  await requireAuthorized('organizer:admin', '/organizer/organization/homepage');

  const parsed = validateHomepageOrderSaveInput(
    input,
    isHomepageSectionType,
    HOMEPAGE_SECTION_TYPES,
  );
  if (!parsed.ok) {
    return { ok: false, code: 'invalid', message: parsed.message };
  }

  try {
    const result = await withSerializableRetry(async (tx): Promise<SaveHomepageOrderResult> => {
      const organization = await tx.organization.findUnique({
        where: { id: parsed.value.organizationId },
        select: { id: true },
      });
      if (!organization) {
        return { ok: false, code: 'not_found', message: 'Organization not found.' };
      }

      const current = await tx.homepageSection.findMany({
        where: { organizationId: organization.id },
        select: { id: true, key: true, type: true, updatedAt: true },
        orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
        take: HOMEPAGE_ADMIN_MAX_ROWS + 1,
      });

      if (current.length > HOMEPAGE_ADMIN_MAX_ROWS) {
        return {
          ok: false,
          code: 'invalid',
          message: `A homepage can contain at most ${HOMEPAGE_ADMIN_MAX_ROWS} sections.`,
        };
      }

      // Exact set equality rejects omitted rows, unknown ids/keys, type
      // tampering, and cross-organization ids without revealing which row
      // belongs to another organization.
      if (!isSameSnapshot(current, parsed.value.rows)) {
        return { ok: false, code: 'stale', message: STALE_MESSAGE };
      }

      for (const [orderIndex, row] of parsed.value.rows.entries()) {
        const updated = await tx.homepageSection.updateMany({
          where: {
            id: row.id,
            organizationId: organization.id,
            key: row.key,
            type: row.type,
            updatedAt: new Date(row.updatedAt),
          },
          data: { orderIndex, isVisible: row.isVisible },
        });
        // A row can change after the snapshot read. Throwing here rolls every
        // earlier row update back with the transaction, so stale saves never
        // partially reorder the homepage.
        if (updated.count !== 1) throw new StaleHomepageOrderError();
      }

      const saved = await tx.homepageSection.findMany({
        where: { organizationId: organization.id },
        select: {
          id: true,
          key: true,
          type: true,
          isVisible: true,
          orderIndex: true,
          updatedAt: true,
        },
        orderBy: [{ orderIndex: 'asc' }, { key: 'asc' }],
      });

      return {
        ok: true,
        rows: saved.map((row) => ({
          ...row,
          type: row.type as HomepageSavedRow['type'],
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    });

    if (result.ok) {
      revalidatePath('/');
      revalidatePath('/organizer/organization/homepage');
    }
    return result;
  } catch (error) {
    if (error instanceof StaleHomepageOrderError) {
      return { ok: false, code: 'stale', message: STALE_MESSAGE };
    }
    throw error;
  }
}
