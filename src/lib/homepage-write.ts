/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #1970: guarded HomepageSection transactions shared by the organizer actions and the MCP
 * system tools. Each writer owns the serializable transaction, per-row updatedAt guards, and
 * parser idempotence; the caller's resolver runs inside it and decides what to write.
 */

import type { Prisma } from '@prisma/client';
import {
  getHomepageSectionConfigSchema,
  parseHomepageSectionConfig,
  REGISTERED_HOMEPAGE_CONFIG_TYPES,
  type NormalizedHomepageSectionConfig,
} from '@/lib/homepage-config-schema';
import { withSerializableRetry } from '@/lib/prisma-retry';
import {
  HOMEPAGE_SECTION_KEY_PATTERN,
  HOMEPAGE_SECTION_TYPES,
  MIN_HOMEPAGE_SECTION_KEY_LENGTH,
  MAX_HOMEPAGE_SECTION_KEY_LENGTH,
  isHomepageSectionType,
  type HomepageSectionType,
} from '@/lib/homepage-section-types';
import {
  HOMEPAGE_ADMIN_MAX_ROWS,
  type HomepageSavedRow,
} from '@/app/(admin)/organizer/organization/homepage/homepage-order-core';

export const HOMEPAGE_STALE_MESSAGE =
  'These homepage sections changed in another tab. Reload the page before saving.';
const INVALID_CONFIG_MESSAGE = 'Invalid homepage configuration.';
const ORGANIZATION_NOT_FOUND_MESSAGE = 'Organization not found.';

type Failure = { ok: false; code: 'invalid' | 'not_found' | 'stale'; message: string };
type Resolved<T> = ({ ok: true } & T) | Failure;
/** Admin saves name their Organization; system tools write the singleton. */
type Target = { organizationId: string } | 'singleton';
type CurrentRow = { id: string; key: string; type: string; updatedAt: Date };
type CurrentSection = CurrentRow & { isVisible: boolean; orderIndex: number };
type OrderWriteRow = Omit<CurrentRow, 'updatedAt'> & { isVisible: boolean; updatedAt: string };

const STALE: Failure = { ok: false, code: 'stale', message: HOMEPAGE_STALE_MESSAGE };
const INVALID_CONFIG: Failure = { ok: false, code: 'invalid', message: INVALID_CONFIG_MESSAGE };
const SECTION_SELECT = { id: true, key: true, type: true, isVisible: true, orderIndex: true, updatedAt: true } as const;
const ORDER_BY = [{ orderIndex: 'asc' as const }, { key: 'asc' as const }];

class StaleHomepageWriteError extends Error {}

async function inTransaction<T>(
  target: Target,
  fn: (tx: Prisma.TransactionClient, organizationId: string) => Promise<T | Failure>,
): Promise<T | Failure> {
  try {
    return await withSerializableRetry(async (tx): Promise<T | Failure> => {
      const organization =
        target === 'singleton'
          ? await tx.organization.findFirst({ select: { id: true } })
          : await tx.organization.findUnique({ where: { id: target.organizationId }, select: { id: true } });
      if (!organization) return { ok: false, code: 'not_found', message: ORGANIZATION_NOT_FOUND_MESSAGE };
      return fn(tx, organization.id);
    });
  } catch (error) {
    // A guarded write lost its row; the throw rolled the whole transaction back.
    if (error instanceof StaleHomepageWriteError) return STALE;
    throw error;
  }
}

function toPlainConfig(
  config: Readonly<Record<string, unknown>>,
): { value: Prisma.InputJsonObject; json: string } | null {
  try {
    const json = JSON.stringify(config);
    return { value: JSON.parse(json) as Prisma.InputJsonObject, json };
  } catch {
    return null;
  }
}

function toSavedRow<T extends CurrentSection>(row: T) {
  return { ...row, type: row.type as HomepageSavedRow['type'], updatedAt: row.updatedAt.toISOString() };
}

/**
 * Atomically replace one Organization's complete homepage order/visibility.
 * `resolve` returns the rows to write in order (array position becomes
 * orderIndex), each guarded on its updatedAt. Never writes section config.
 */
export function writeHomepageOrder(
  target: Target,
  resolve: (current: CurrentRow[], organizationId: string) => Resolved<{ rows: readonly OrderWriteRow[] }>,
) {
  return inTransaction(target, async (tx, organizationId): Promise<Resolved<{ rows: HomepageSavedRow[] }>> => {
    const current = await tx.homepageSection.findMany({
      where: { organizationId },
      select: { id: true, key: true, type: true, updatedAt: true },
      orderBy: ORDER_BY,
      take: HOMEPAGE_ADMIN_MAX_ROWS + 1,
    });
    if (current.length > HOMEPAGE_ADMIN_MAX_ROWS) {
      return { ok: false, code: 'invalid', message: `A homepage can contain at most ${HOMEPAGE_ADMIN_MAX_ROWS} sections.` };
    }

    const resolved = resolve(current, organizationId);
    if (!resolved.ok) return resolved;

    for (const [orderIndex, row] of resolved.rows.entries()) {
      const updated = await tx.homepageSection.updateMany({
        where: { id: row.id, organizationId, key: row.key, type: row.type, updatedAt: new Date(row.updatedAt) },
        data: { orderIndex, isVisible: row.isVisible },
      });
      // A row can change after the snapshot read. Throwing rolls every earlier
      // row update back, so stale saves never partially reorder the homepage.
      if (updated.count !== 1) throw new StaleHomepageWriteError();
    }

    const saved = await tx.homepageSection.findMany({ where: { organizationId }, select: SECTION_SELECT, orderBy: ORDER_BY });
    return { ok: true, rows: saved.map(toSavedRow) };
  });
}

/**
 * Save one section's config without changing its identity, position, or
 * visibility. `resolve` checks the row read in the transaction and returns the
 * registry-normalized config for its stored type.
 */
export function writeHomepageSectionConfig(
  target: Target,
  where: { id: string } | { key: string },
  resolve: (
    current: CurrentSection | null,
  ) => Resolved<{ section: CurrentSection; normalized: NormalizedHomepageSectionConfig | null }>,
) {
  type Saved = Resolved<{ row: HomepageSavedRow & { config: unknown } }>;
  return inTransaction(target, async (tx, organizationId): Promise<Saved> => {
    const read = await tx.homepageSection.findFirst({ where: { ...where, organizationId }, select: SECTION_SELECT });
    const resolved = resolve(read);
    if (!resolved.ok) return resolved;
    const { section: current, normalized } = resolved;

    const plainConfig = normalized ? toPlainConfig(normalized) : null;
    if (!plainConfig) return INVALID_CONFIG;
    // A registry entry must normalize its own persisted output identically.
    const reparsed = parseHomepageSectionConfig(current.type, plainConfig.value);
    const reparsedPlain = reparsed ? toPlainConfig(reparsed) : null;
    if (!reparsedPlain || reparsedPlain.json !== plainConfig.json) return INVALID_CONFIG;

    const { id, key, type, updatedAt } = current;
    const updated = await tx.homepageSection.updateMany({
      where: { id, organizationId, key, type, updatedAt },
      data: { config: plainConfig.value },
    });
    if (updated.count !== 1) throw new StaleHomepageWriteError();

    const saved = await tx.homepageSection.findFirst({ where: { id, organizationId }, select: SECTION_SELECT });
    if (!saved) throw new StaleHomepageWriteError();
    return { ok: true, row: { ...toSavedRow(saved), config: plainConfig.value } };
  });
}

// ── MCP system tools: the Organization singleton's sections, addressed by key ──

/**
 * A refusal written for the person or agent making the change (bad key,
 * unknown type, row cap, conflict). Callers may show its message as-is;
 * any other error is unexpected and should not be echoed (#21). Its name
 * stays "Error" so existing callers and MCP clients see no difference.
 */
export class HomepageWriteFailure extends Error {}

function throwFailure(failure: Failure, what: string): never {
  const conflict = `Conflict: ${what} was changed by another write, so its updatedAt no longer matches.`;
  if (failure.code === 'stale') throw new HomepageWriteFailure(`${conflict} Nothing was written; re-read and retry.`);
  const setup = 'No organization exists yet. Complete site setup first.';
  throw new HomepageWriteFailure(failure.message === ORGANIZATION_NOT_FOUND_MESSAGE ? setup : failure.message);
}

/** Validate a new section's identity before any database work. */
export function parseAddHomepageSectionInput(value: { key: unknown; type: unknown }): { key: string; type: HomepageSectionType } {
  const { key, type } = value;
  if (
    typeof key !== 'string' ||
    key.length < MIN_HOMEPAGE_SECTION_KEY_LENGTH ||
    key.length > MAX_HOMEPAGE_SECTION_KEY_LENGTH ||
    !HOMEPAGE_SECTION_KEY_PATTERN.test(key)
  ) {
    throw new HomepageWriteFailure('key must be 1–64 characters of lowercase letters and digits in hyphen-separated words, starting with a letter (for example "home-reel").');
  }
  if (!isHomepageSectionType(type)) {
    throw new HomepageWriteFailure(`Unknown section type "${String(type)}". Valid types: ${HOMEPAGE_SECTION_TYPES.join(', ')}.`);
  }
  return { key, type };
}

/** Append one hidden section to an adopted homepage; matching keys are idempotent. */
export async function addHomepageSectionByKey(input: { key: unknown; type: unknown }) {
  const { key, type } = parseAddHomepageSectionInput(input);
  type Saved = Resolved<{ created: boolean; organizationId: string; row: HomepageSavedRow }>;
  const result = await inTransaction('singleton', async (tx, organizationId): Promise<Saved> => {
    const rows = await tx.homepageSection.findMany({ where: { organizationId }, select: SECTION_SELECT });
    if (rows.length === 0) {
      return { ok: false, code: 'invalid', message: 'This homepage has no sections yet, so adding one would replace the default page. Adopt the homepage first (seed or organizer editor).' };
    }
    const savedRow = (row: CurrentSection, created: boolean): Saved => {
      if (row.type !== type) {
        return { ok: false, code: 'invalid', message: `Section key "${key}" already exists as a ${row.type} section.` };
      }
      return { ok: true, created, organizationId, row: toSavedRow(row) };
    };
    const existing = rows.find((row) => row.key === key);
    if (existing) return savedRow(existing, false);
    if (rows.length >= HOMEPAGE_ADMIN_MAX_ROWS) {
      return { ok: false, code: 'invalid', message: `A homepage can contain at most ${HOMEPAGE_ADMIN_MAX_ROWS} sections.` };
    }
    // ON CONFLICT DO NOTHING keeps the transaction usable for the re-read.
    const inserted = await tx.homepageSection.createMany({
      data: [{ organizationId, key, type, isVisible: false, config: {}, orderIndex: Math.max(...rows.map((row) => row.orderIndex)) + 1 }],
      skipDuplicates: true,
    });
    const row = await tx.homepageSection.findFirst({ where: { organizationId, key }, select: SECTION_SELECT });
    if (!row) {
      return { ok: false, code: 'not_found', message: `Could not read homepage section with key "${key}" after adding it.` };
    }
    return savedRow(row, inserted.count === 1);
  });
  if (!result.ok) throwFailure(result, `homepage section "${key}"`);
  return { created: result.created, organizationId: result.organizationId, row: result.row };
}

/** Parse set_homepage_order `sections` before any database work. */
export function parseHomepageOrderEntries(value: unknown): { key: string; isVisible: boolean }[] {
  if (!Array.isArray(value) || value.length > HOMEPAGE_ADMIN_MAX_ROWS) {
    throw new Error(`sections must be an array of at most ${HOMEPAGE_ADMIN_MAX_ROWS} { key, isVisible } entries.`);
  }
  const seen = new Set<string>();
  return value.map((entry: unknown, index) => {
    const { key, isVisible, ...extra } = (entry ?? {}) as Record<string, unknown>;
    const exact = typeof entry === 'object' && Object.keys(extra).length === 0;
    if (!exact || typeof key !== 'string' || key === '' || typeof isVisible !== 'boolean') {
      throw new Error(`sections[${index}] must be exactly { key: string, isVisible: boolean }.`);
    }
    if (seen.has(key)) throw new Error(`Duplicate section key "${key}" in sections.`);
    seen.add(key);
    return { key, isVisible };
  });
}

/** Replace the singleton's full order by key; omitted or unknown keys never write. */
export async function setHomepageOrderByKey(entries: readonly { key: string; isVisible: boolean }[]) {
  let organizationId = '';
  // A serialization retry reruns this resolver. Pin the first read so a retry
  // can't adopt a competing write's timestamps and overwrite that write.
  let firstRead: Map<string, number> | null = null;
  const result = await writeHomepageOrder('singleton', (current, orgId) => {
    organizationId = orgId;
    const stamps = new Map(current.map((row) => [row.key, row.updatedAt.getTime()]));
    if (!firstRead) firstRead = stamps;
    else if (stamps.size !== firstRead.size || [...stamps].some(([key, at]) => firstRead!.get(key) !== at)) return STALE;
    const byKey = new Map(current.map((row) => [row.key, row]));
    const sent = new Set(entries.map((entry) => entry.key));
    const unknown = entries.filter((entry) => !byKey.has(entry.key)).map((entry) => entry.key);
    const omitted = current.filter((row) => !sent.has(row.key)).map((row) => row.key);
    if (unknown.length > 0 || omitted.length > 0) {
      const message = [
        unknown.length > 0 ? `Unknown section keys: ${unknown.join(', ')}.` : '',
        omitted.length > 0 ? `Omitted section keys: ${omitted.join(', ')}.` : '',
        'Send every existing section exactly once, in display order.',
      ];
      return { ok: false, code: 'invalid', message: message.filter(Boolean).join(' ') };
    }
    const rows = entries.map(({ key, isVisible }) => ({ ...byKey.get(key)!, isVisible }));
    return { ok: true, rows: rows.map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })) };
  });
  if (!result.ok) throwFailure(result, 'a homepage section');
  const rows = result.rows.map(({ key, type, orderIndex, isVisible, updatedAt }) => ({ key, type, orderIndex, isVisible, updatedAt }));
  return { organizationId, rows };
}

/** Replace one singleton section's config by key. A null expectedUpdatedAt pins to the first row read. */
export async function updateHomepageSectionConfigByKey(key: string, config: unknown, expectedUpdatedAt: Date | null) {
  let storedType = '';
  // Without expectedUpdatedAt, pin the first read; a serialization retry must still match it.
  let pinned = expectedUpdatedAt ? expectedUpdatedAt.getTime() : null;
  const result = await writeHomepageSectionConfig('singleton', { key }, (current) => {
    if (!current) return { ok: false, code: 'not_found', message: `No homepage section with key "${key}".` };
    storedType = current.type;
    if (!getHomepageSectionConfigSchema(current.type)) {
      const editable = REGISTERED_HOMEPAGE_CONFIG_TYPES.join(', ');
      const message = `Section "${key}" is a ${current.type} section, which is display-only and has no config schema. Config-editable types: ${editable}.`;
      return { ok: false, code: 'invalid', message };
    }
    if (pinned === null) pinned = current.updatedAt.getTime();
    if (current.updatedAt.getTime() !== pinned) return STALE;
    return { ok: true, section: current, normalized: parseHomepageSectionConfig(current.type, config) };
  });
  if (!result.ok && result.message === INVALID_CONFIG_MESSAGE) {
    const shape = getHomepageSectionConfigSchema(storedType)?.acceptedShape;
    throw new Error(`config is not a valid ${storedType} section config. Accepted shape: ${shape}`);
  }
  if (!result.ok) throwFailure(result, `homepage section "${key}"`);
  return result.row;
}
