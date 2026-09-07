'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { revalidatePath } from 'next/cache';
import type { Prisma } from '@prisma/client';
import { requireAuthorized } from '@/lib/authz';
import { parseHomepageSectionConfig } from '@/lib/homepage-config-schema';
import { HOMEPAGE_SECTION_TYPES, isHomepageSectionType } from '@/lib/homepage-sections';
import { withSerializableRetry } from '@/lib/prisma-retry';
import {
  validateHomepageConfigSaveInput,
  type HomepageConfigSaveInput,
} from './homepage-config-admin-core';
import {
  HOMEPAGE_ADMIN_MAX_ROWS,
  validateHomepageOrderSaveInput,
  type HomepageSavedRow,
} from './homepage-order-core';

export type SaveHomepageOrderResult =
  | { ok: true; rows: HomepageSavedRow[] }
  | { ok: false; code: 'invalid' | 'not_found' | 'stale'; message: string };

export interface HomepageSavedConfigRow {
  id: string;
  key: string;
  type: HomepageSavedRow['type'];
  isVisible: boolean;
  orderIndex: number;
  updatedAt: string;
  config: unknown;
}

export type SaveHomepageConfigResult =
  | { ok: true; row: HomepageSavedConfigRow }
  | { ok: false; code: 'invalid' | 'not_found' | 'stale'; message: string };

const STALE_MESSAGE =
  'These homepage sections changed in another tab. Reload the page before saving.';

class StaleHomepageOrderError extends Error {
  constructor() {
    super(STALE_MESSAGE);
    this.name = 'StaleHomepageOrderError';
  }
}

class StaleHomepageConfigError extends Error {
  constructor() {
    super(STALE_MESSAGE);
    this.name = 'StaleHomepageConfigError';
  }
}

function toPlainConfig(
  config: Readonly<Record<string, unknown>>,
): { value: Prisma.InputJsonObject; json: string } | null {
  try {
    const json = JSON.stringify(config);
    const value = JSON.parse(json) as Prisma.InputJsonObject;
    return { value, json };
  } catch {
    return null;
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

/**
 * Validate and save one section's config without changing its identity,
 * position, or visibility.
 */
export async function saveHomepageConfig(input: unknown): Promise<SaveHomepageConfigResult> {
  // Keep authorization ahead of every request read and validation branch.
  await requireAuthorized('organizer:admin', '/organizer/organization/homepage');

  const parsed = validateHomepageConfigSaveInput(input);
  if (!parsed.ok) {
    return { ok: false, code: 'invalid', message: 'Invalid homepage configuration.' };
  }

  try {
    const result = await withSerializableRetry(
      async (tx): Promise<SaveHomepageConfigResult> => {
        const organization = await tx.organization.findUnique({
          where: { id: parsed.value.organizationId },
          select: { id: true },
        });
        if (!organization) {
          return { ok: false, code: 'not_found', message: 'Organization not found.' };
        }

        const current = await tx.homepageSection.findFirst({
          where: {
            id: parsed.value.id,
            organizationId: organization.id,
          },
          select: {
            id: true,
            key: true,
            type: true,
            isVisible: true,
            orderIndex: true,
            updatedAt: true,
          },
        });
        if (
          !current ||
          current.key !== parsed.value.key ||
          current.type !== parsed.value.type ||
          current.updatedAt.toISOString() !== parsed.value.updatedAt
        ) {
          return { ok: false, code: 'stale', message: STALE_MESSAGE };
        }

        const normalized = parseHomepageSectionConfig(current.type, parsed.config);
        if (!normalized) {
          return { ok: false, code: 'invalid', message: 'Invalid homepage configuration.' };
        }

        const plainConfig = toPlainConfig(normalized);
        if (!plainConfig) {
          return { ok: false, code: 'invalid', message: 'Invalid homepage configuration.' };
        }

        // A registry entry must normalize its own persisted output identically.
        const reparsed = parseHomepageSectionConfig(current.type, plainConfig.value);
        const reparsedPlain = reparsed ? toPlainConfig(reparsed) : null;
        if (!reparsedPlain || reparsedPlain.json !== plainConfig.json) {
          return { ok: false, code: 'invalid', message: 'Invalid homepage configuration.' };
        }

        const updated = await tx.homepageSection.updateMany({
          where: {
            id: current.id,
            organizationId: organization.id,
            key: current.key,
            type: current.type,
            updatedAt: current.updatedAt,
          },
          data: { config: plainConfig.value },
        });
        if (updated.count !== 1) throw new StaleHomepageConfigError();

        const saved = await tx.homepageSection.findFirst({
          where: { id: current.id, organizationId: organization.id },
          select: {
            id: true,
            key: true,
            type: true,
            isVisible: true,
            orderIndex: true,
            updatedAt: true,
          },
        });
        if (!saved) throw new StaleHomepageConfigError();

        return {
          ok: true,
          row: {
            ...saved,
            type: saved.type as HomepageSavedConfigRow['type'],
            updatedAt: saved.updatedAt.toISOString(),
            config: plainConfig.value,
          },
        };
      },
    );

    if (result.ok) {
      revalidatePath('/');
      revalidatePath('/organizer/organization/homepage');
    }
    return result;
  } catch (error) {
    if (error instanceof StaleHomepageConfigError) {
      return { ok: false, code: 'stale', message: STALE_MESSAGE };
    }
    throw error;
  }
}

export type { HomepageConfigSaveInput };
