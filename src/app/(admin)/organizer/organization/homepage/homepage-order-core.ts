/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { HomepageSectionType } from '@/lib/homepage-sections';

/** Keep this aligned with the public resolver's defensive cap. */
export const HOMEPAGE_ADMIN_MAX_ROWS = 100;

const MAX_ID_LENGTH = 200;
const MAX_KEY_LENGTH = 200;
const MAX_TIMESTAMP_LENGTH = 64;
const ROW_KEYS = new Set(['id', 'key', 'type', 'isVisible', 'updatedAt']);

export interface HomepageOrderInputRow {
  id: string;
  key: string;
  type: HomepageSectionType;
  isVisible: boolean;
  updatedAt: string;
}

export interface HomepageOrderSaveInput {
  organizationId: string;
  rows: HomepageOrderInputRow[];
}

export interface HomepageAdminRow extends HomepageOrderInputRow {
  orderIndex: number;
  config: unknown;
}

export interface HomepageSavedRow extends HomepageOrderInputRow {
  orderIndex: number;
}

export type HomepageOrderValidationResult =
  | { ok: true; value: HomepageOrderSaveInput }
  | { ok: false; message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isExactIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TIMESTAMP_LENGTH) {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

function isBoundedIdentifier(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value
  );
}

/**
 * Parse the Server Action payload as hostile input.
 *
 * The row shape is deliberately exact. In particular, `config` and
 * `orderIndex` are not accepted: config is read-only in this surface, and the
 * array position is the only source of the normalized order written by save.
 */
export function validateHomepageOrderSaveInput(
  input: unknown,
  isKnownType: (value: unknown) => value is HomepageSectionType,
  knownTypeNames: readonly string[],
): HomepageOrderValidationResult {
  if (!isRecord(input)) {
    return { ok: false, message: 'Invalid homepage section payload.' };
  }
  if (!isBoundedIdentifier(input.organizationId, MAX_ID_LENGTH)) {
    return { ok: false, message: 'Invalid organization.' };
  }
  if (!Array.isArray(input.rows)) {
    return { ok: false, message: 'Homepage sections must be a list.' };
  }
  if (input.rows.length > HOMEPAGE_ADMIN_MAX_ROWS) {
    return {
      ok: false,
      message: `A homepage can contain at most ${HOMEPAGE_ADMIN_MAX_ROWS} sections.`,
    };
  }

  const ids = new Set<string>();
  const keys = new Set<string>();
  const rows: HomepageOrderInputRow[] = [];

  for (const candidate of input.rows) {
    if (!isRecord(candidate) || Object.keys(candidate).some((key) => !ROW_KEYS.has(key))) {
      return { ok: false, message: 'Invalid homepage section row.' };
    }
    if (!isBoundedIdentifier(candidate.id, MAX_ID_LENGTH)) {
      return { ok: false, message: 'Every homepage section needs a valid id.' };
    }
    if (!isBoundedIdentifier(candidate.key, MAX_KEY_LENGTH)) {
      return { ok: false, message: 'Every homepage section needs a valid key.' };
    }
    if (!isKnownType(candidate.type)) {
      return {
        ok: false,
        message: `Unknown homepage section type. Supported types: ${knownTypeNames.join(', ')}.`,
      };
    }
    if (typeof candidate.isVisible !== 'boolean') {
      return { ok: false, message: 'Every homepage section needs a visibility value.' };
    }
    if (!isExactIsoTimestamp(candidate.updatedAt)) {
      return { ok: false, message: 'Every homepage section needs a valid version timestamp.' };
    }
    if (ids.has(candidate.id)) {
      return { ok: false, message: 'Homepage section ids must be unique.' };
    }
    if (keys.has(candidate.key)) {
      return { ok: false, message: 'Homepage section keys must be unique.' };
    }
    ids.add(candidate.id);
    keys.add(candidate.key);
    rows.push({
      id: candidate.id,
      key: candidate.key,
      type: candidate.type,
      isVisible: candidate.isVisible,
      updatedAt: candidate.updatedAt,
    });
  }

  return {
    ok: true,
    value: { organizationId: input.organizationId, rows },
  };
}

export function moveHomepageRow(
  rows: readonly HomepageAdminRow[],
  index: number,
  direction: -1 | 1,
): HomepageAdminRow[] {
  const target = index + direction;
  if (index < 0 || index >= rows.length || target < 0 || target >= rows.length) {
    return [...rows];
  }
  const next = [...rows];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next.map((row, orderIndex) => ({ ...row, orderIndex }));
}
