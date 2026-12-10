'use server';

/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { requireAuthorized } from '@/lib/authz';
import { parseHomepageSectionConfig } from '@/lib/homepage-config-schema';
import { HOMEPAGE_SECTION_TYPES, isHomepageSectionType } from '@/lib/homepage-sections';
// Share guarded homepage transactions with the MCP system tools so both entry points enforce the
// same rules.
import {
  addHomepageSectionByKey,
  HomepageWriteFailure,
  HOMEPAGE_STALE_MESSAGE as STALE_MESSAGE,
  writeHomepageOrder,
  writeHomepageSectionConfig,
} from '@/lib/homepage-write';
import {
  validateHomepageConfigSaveInput,
  type HomepageConfigSaveInput,
} from './homepage-config-admin-core';
import {
  validateHomepageOrderSaveInput,
  type HomepageSavedRow,
} from '@/lib/homepage/order-core';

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

  const result = await writeHomepageOrder(
    { organizationId: parsed.value.organizationId },
    (current) => {
      // Exact set equality rejects omitted rows, unknown ids/keys, type
      // tampering, and cross-organization ids without revealing which row
      // belongs to another organization.
      if (!isSameSnapshot(current, parsed.value.rows)) {
        return { ok: false, code: 'stale', message: STALE_MESSAGE };
      }
      return { ok: true, rows: parsed.value.rows };
    },
  );

  if (result.ok) {
    revalidatePath('/');
    revalidatePath('/organizer/organization/homepage');
  }
  return result;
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

  const result = await writeHomepageSectionConfig(
    { organizationId: parsed.value.organizationId },
    { id: parsed.value.id },
    (current) => {
      if (
        !current ||
        current.key !== parsed.value.key ||
        current.type !== parsed.value.type ||
        current.updatedAt.toISOString() !== parsed.value.updatedAt
      ) {
        return { ok: false, code: 'stale', message: STALE_MESSAGE };
      }

      const normalized = parseHomepageSectionConfig(current.type, parsed.config);
      return { ok: true, section: current, normalized };
    },
  );

  if (result.ok) {
    revalidatePath('/');
    revalidatePath('/organizer/organization/homepage');
  }
  return result;
}

export type AddHomepageSectionResult =
  | { ok: true; created: boolean; key: string; type: string }
  | { ok: false; message: string };

const ADD_SECTION_FAILED = 'The section could not be added. Reload the page and try again.';

/**
 * Append a hidden section without config using the same validation and transaction as the
 * add_homepage_section MCP tool. An existing key of the same type is returned unchanged for
 * idempotence.
 */
export async function addHomepageSection(input: unknown): Promise<AddHomepageSectionResult> {
  await requireAuthorized('organizer:admin', '/organizer/organization/homepage');

  const value =
    input !== null && typeof input === 'object' && !Array.isArray(input)
      ? (input as { key?: unknown; type?: unknown })
      : {};
  try {
    const { created, row } = await addHomepageSectionByKey({ key: value.key, type: value.type });
    if (created) revalidatePath('/organizer/organization/homepage');
    return { ok: true, created, key: row.key, type: row.type };
  } catch (error) {
    // Only deliberate refusals reach the screen; anything else is generic.
    return {
      ok: false,
      message: error instanceof HomepageWriteFailure ? error.message : ADD_SECTION_FAILED,
    };
  }
}

export type { HomepageConfigSaveInput };
