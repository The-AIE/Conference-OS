/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Dry-run-first, additive HomepageSection import (#1867).
 *
 * Usage:
 *   npx tsx scripts/seed-homepage-sections.ts <orgSlug> <order.json>
 *   npx tsx scripts/seed-homepage-sections.ts <orgSlug> <order.json> --apply
 *
 * Both modes require a proven nonproduction DATABASE_URL, or a matching
 * disposable stamp on a target the helper accepts. `--apply` is the
 * only mutation switch; force/bypass flags never authorize Production.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { types as nodeTypes } from 'node:util';
import { Prisma } from '@prisma/client';
import {
  MAX_HOMEPAGE_CONFIG_BYTES,
  MAX_HOMEPAGE_CONFIG_DEPTH,
  MAX_HOMEPAGE_CONFIG_NODES,
  getHomepageSectionConfigSchema,
  parseHomepageSectionConfig,
} from '@/lib/homepage-config-schema';
import {
  HOMEPAGE_SECTION_KEY_PATTERN as RECEIPT_SAFE_SECTION_KEY,
  MIN_HOMEPAGE_SECTION_KEY_LENGTH,
  MAX_HOMEPAGE_SECTION_KEY_LENGTH,
  isHomepageSectionType,
  type HomepageSectionType,
} from '@/lib/homepage-section-types';
import {
  DISPOSABLE_STAMP_HINT,
  overriddenByDisposableStamp,
  type DisposableStampClient,
} from '@/lib/disposable-database-stamp';
import { createPrismaClient } from '@/lib/prisma-factory';
import { slugify } from '@/lib/slug';
import { HOMEPAGE_ADMIN_MAX_ROWS } from '@/app/(admin)/organizer/organization/homepage/homepage-order-core';
import {
  assertProductionDatabaseUrl,
  databaseUrlHostFingerprint,
  loadInstallProductionNeonTarget,
  resolveProductionDatabaseUrl,
} from './apply-production-migrations.mjs';
import { isProductionDatabaseHost } from './database-env-guard.mjs';
import { isMainModule } from './lib/is-main.mjs';
import { makeSeedBatch } from './seed-batch';

export const MAX_HOMEPAGE_MANIFEST_BYTES = 4 * 1024 * 1024;
export { MIN_HOMEPAGE_SECTION_KEY_LENGTH, MAX_HOMEPAGE_SECTION_KEY_LENGTH } from '@/lib/homepage-section-types';
const MAX_ORGANIZATION_SLUG_LENGTH = 200;
const ENVELOPE_KEYS = new Set(['version', 'sections']);
const ROW_KEYS = new Set(['key', 'type', 'isVisible', 'config']);
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const INVALID_JSON = Symbol('invalid-json');

type JsonPrimitive = string | number | boolean | null;
type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
type NormalizedConfig = { [key: string]: JsonValue };

interface OrganizationRow {
  id: string;
  name: string;
}

interface HomepageSectionRow {
  key: string;
  type: string;
  orderIndex: number;
  isVisible: boolean;
  config: unknown;
}

interface HomepageSectionCreateData {
  organizationId: string;
  key: string;
  type: HomepageSectionType;
  orderIndex: number;
  isVisible: boolean;
  config: NormalizedConfig;
}

interface HomepageSeedReadClient {
  organization: {
    findMany(args: {
      select: { id: true; name: true };
    }): Promise<OrganizationRow[]>;
  };
  event: {
    findUnique(args: {
      where: { slug: string };
      select: { id: true };
    }): Promise<{ id: string } | null>;
  };
  homepageSection: {
    findMany(args: {
      where: { organizationId: string; key: { in: string[] } };
      select: {
        key: true;
        type: true;
        orderIndex: true;
        isVisible: true;
        config: true;
      };
    }): Promise<HomepageSectionRow[]>;
  };
}

interface HomepageSeedTransactionClient extends HomepageSeedReadClient {
  homepageSection: HomepageSeedReadClient['homepageSection'] & {
    create(args: { data: HomepageSectionCreateData }): Promise<unknown>;
  };
}

export interface HomepageSeedDatabase extends HomepageSeedReadClient {
  $transaction<T>(
    fn: (tx: HomepageSeedTransactionClient) => Promise<T>,
    options: { isolationLevel: typeof Prisma.TransactionIsolationLevel.Serializable },
  ): Promise<T>;
  $disconnect(): Promise<void>;
}

type ConfigSchemaLookup = typeof getHomepageSectionConfigSchema;
type ConfigParser = typeof parseHomepageSectionConfig;

export interface HomepageSeedRunOptions {
  argv?: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  manifestBytes?: Uint8Array;
  readManifest?: (path: string) => Promise<Uint8Array>;
  createDatabase?: (databaseUrl: string) => HomepageSeedDatabase;
  writeReceipt?: (json: string) => void | Promise<void>;
  writeFallbackReceipt?: (json: string) => void | Promise<void>;
  /** Receives the stamp helper's existing proceeding line. */
  log?: (line: string) => void;
  /** Receives database-target refusals, including DISPOSABLE_STAMP_HINT. */
  error?: (line: string) => void;
  registry?: {
    getSchema: ConfigSchemaLookup;
    parseConfig: ConfigParser;
  };
}

export interface HomepageProductionApplyRunOptions {
  argv?: readonly string[];
  env?: Readonly<Record<string, string | undefined>>;
  writeReceipt?: (json: string) => void | Promise<void>;
  writeFallbackReceipt?: (json: string) => void | Promise<void>;
  writeError?: (text: string) => void | Promise<void>;
}

interface HomepageProductionApplyWithDependenciesOptions
  extends HomepageProductionApplyRunOptions {
  manifestBytes?: Uint8Array;
  readManifest?: (path: string) => Promise<Uint8Array>;
  createDatabase?: (databaseUrl: string) => HomepageSeedDatabase;
  registry?: HomepageSeedRunOptions['registry'];
  resolveProductionDatabaseUrl?: (options: {
    install: string;
    env?: Readonly<Record<string, string | undefined>>;
    apiKey?: string;
  }) => Promise<string>;
}

type ChangedField = 'type' | 'orderIndex' | 'isVisible' | 'config';

interface SeedConflict {
  key: string;
  changedFields: ChangedField[];
}

export interface HomepageSeedReceipt {
  version: 1;
  manifestSha256: string;
  target: 'nonproduction' | 'production';
  mode: 'dry-run' | 'apply';
  applyRequested: boolean;
  mutationPerformed: boolean;
  state: 'planned' | 'applied' | 'refused' | 'conflict' | 'failed';
  creates: string[];
  noOps: string[];
  conflicts: SeedConflict[];
  counts: {
    creates: number;
    noOps: number;
    conflicts: number;
  };
}

interface ManifestRow {
  key: string;
  type: HomepageSectionType;
  orderIndex: number;
  isVisible: boolean;
  config: NormalizedConfig;
}

interface Plan {
  creates: ManifestRow[];
  noOps: string[];
  conflicts: SeedConflict[];
}

class Refusal extends Error {}

function usage(): string {
  return [
    'Usage:',
    '  npx tsx scripts/seed-homepage-sections.ts <orgSlug> <order.json> [--apply]',
    '',
    'Default: dry-run. Both modes require a proven nonproduction DATABASE_URL,',
    'or a matching disposable stamp on an eligible dev target.',
    'Force flags never authorize a protected or production host.',
  ].join('\n');
}

function exactRecordKeys(value: unknown, allowed: ReadonlySet<string>): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    const keys = Reflect.ownKeys(value);
    if (
      keys.length !== allowed.size ||
      keys.some(
        (key) =>
          typeof key !== 'string' ||
          !allowed.has(key) ||
          DANGEROUS_KEYS.has(key),
      )
    ) {
      return false;
    }
    return keys.every((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
    });
  } catch {
    return false;
  }
}

function cloneSafeJsonValue(
  value: unknown,
  depth: number,
  stack: WeakSet<object>,
  budget: { nodes: number },
): JsonValue | typeof INVALID_JSON {
  budget.nodes += 1;
  if (budget.nodes > MAX_HOMEPAGE_CONFIG_NODES) return INVALID_JSON;

  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : INVALID_JSON;
  }
  if (typeof value !== 'object') return INVALID_JSON;
  if (depth > MAX_HOMEPAGE_CONFIG_DEPTH || nodeTypes.isProxy(value) || stack.has(value)) {
    return INVALID_JSON;
  }

  stack.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) return INVALID_JSON;
      const ownKeys = Reflect.ownKeys(value);
      if (
        ownKeys.length !== value.length + 1 ||
        ownKeys.some((key) => typeof key !== 'string')
      ) {
        return INVALID_JSON;
      }
      const result: JsonValue[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
          return INVALID_JSON;
        }
        const entry = cloneSafeJsonValue(
          descriptor.value,
          depth + 1,
          stack,
          budget,
        );
        if (entry === INVALID_JSON) return INVALID_JSON;
        result.push(entry);
      }
      return result;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return INVALID_JSON;
    const result = Object.create(null) as Record<string, JsonValue>;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || DANGEROUS_KEYS.has(key)) return INVALID_JSON;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) {
        return INVALID_JSON;
      }
      const entry = cloneSafeJsonValue(
        descriptor.value,
        depth + 1,
        stack,
        budget,
      );
      if (entry === INVALID_JSON) return INVALID_JSON;
      result[key] = entry;
    }
    return result;
  } catch {
    return INVALID_JSON;
  } finally {
    stack.delete(value);
  }
}

function safeConfigObject(value: unknown): NormalizedConfig | null {
  const cloned = cloneSafeJsonValue(value, 0, new WeakSet(), { nodes: 0 });
  if (
    cloned === INVALID_JSON ||
    cloned === null ||
    typeof cloned !== 'object' ||
    Array.isArray(cloned)
  ) {
    return null;
  }
  try {
    if (Buffer.byteLength(JSON.stringify(cloned), 'utf8') > MAX_HOMEPAGE_CONFIG_BYTES) {
      return null;
    }
  } catch {
    return null;
  }
  return cloned;
}

function isExactEmptyConfig(value: unknown): boolean {
  const safe = safeConfigObject(value);
  return safe !== null && Object.keys(safe).length === 0;
}

function plainJsonObject(value: object): NormalizedConfig | null {
  try {
    const serialized = JSON.stringify(value);
    const parsed: unknown = JSON.parse(serialized);
    return safeConfigObject(parsed);
  } catch {
    return null;
  }
}

function normalizeConfig(
  type: HomepageSectionType,
  isVisible: boolean,
  config: unknown,
  registry: NonNullable<HomepageSeedRunOptions['registry']>,
): NormalizedConfig | null {
  const safe = safeConfigObject(config);
  if (!safe) return null;

  if (!isVisible && isExactEmptyConfig(safe)) {
    return Object.create(null) as NormalizedConfig;
  }

  const schema = registry.getSchema(type);
  if (schema) {
    const parsed = registry.parseConfig(type, safe);
    if (parsed) return plainJsonObject(parsed);
  }

  return null;
}

function parseManifest(
  bytes: Uint8Array,
  registry: NonNullable<HomepageSeedRunOptions['registry']>,
): ManifestRow[] {
  if (bytes.byteLength > MAX_HOMEPAGE_MANIFEST_BYTES) {
    throw new Refusal('manifest-too-large');
  }

  let parsed: unknown;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Refusal('invalid-json');
  }

  if (!exactRecordKeys(parsed, ENVELOPE_KEYS)) throw new Refusal('invalid-envelope');
  const envelope = parsed as { version: unknown; sections: unknown };
  if (envelope.version !== 1 || !Array.isArray(envelope.sections)) {
    throw new Refusal('invalid-envelope');
  }
  if (envelope.sections.length > HOMEPAGE_ADMIN_MAX_ROWS) {
    throw new Refusal('too-many-rows');
  }

  const seen = new Set<string>();
  const rows: ManifestRow[] = [];
  for (const [orderIndex, value] of envelope.sections.entries()) {
    if (!exactRecordKeys(value, ROW_KEYS)) throw new Refusal('invalid-row');
    const candidate = value as {
      key: unknown;
      type: unknown;
      isVisible: unknown;
      config: unknown;
    };
    if (
      typeof candidate.key !== 'string' ||
      candidate.key.length < MIN_HOMEPAGE_SECTION_KEY_LENGTH ||
      candidate.key.length > MAX_HOMEPAGE_SECTION_KEY_LENGTH ||
      !RECEIPT_SAFE_SECTION_KEY.test(candidate.key) ||
      seen.has(candidate.key)
    ) {
      throw new Refusal('invalid-key');
    }
    if (!isHomepageSectionType(candidate.type)) throw new Refusal('invalid-type');
    if (typeof candidate.isVisible !== 'boolean') throw new Refusal('invalid-visibility');

    const config = normalizeConfig(
      candidate.type,
      candidate.isVisible,
      candidate.config,
      registry,
    );
    if (!config) throw new Refusal('invalid-config');

    seen.add(candidate.key);
    rows.push({
      key: candidate.key,
      type: candidate.type,
      orderIndex,
      isVisible: candidate.isVisible,
      config,
    });
  }
  return rows;
}

function parseArgs(argv: readonly string[]): {
  orgSlug: string;
  manifestPath: string;
  applyRequested: boolean;
} {
  const applyCount = argv.filter((arg) => arg === '--apply').length;
  const positional = argv.filter((arg) => arg !== '--apply');
  if (
    applyCount > 1 ||
    positional.length !== 2 ||
    positional.some((arg) => arg.startsWith('-'))
  ) {
    throw new Refusal('invalid-arguments');
  }
  const [orgSlug, manifestPath] = positional;
  if (
    !orgSlug ||
    orgSlug.length > MAX_ORGANIZATION_SLUG_LENGTH ||
    orgSlug.trim() !== orgSlug ||
    slugify(orgSlug) !== orgSlug ||
    !manifestPath
  ) {
    throw new Refusal('invalid-arguments');
  }
  return { orgSlug, manifestPath, applyRequested: applyCount === 1 };
}

function manifestSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key]!)}`)
    .join(',')}}`;
}

function changedFields(
  existing: HomepageSectionRow,
  candidate: ManifestRow,
  registry: NonNullable<HomepageSeedRunOptions['registry']>,
): ChangedField[] {
  const fields: ChangedField[] = [];
  if (existing.type !== candidate.type) fields.push('type');
  if (existing.orderIndex !== candidate.orderIndex) fields.push('orderIndex');
  if (existing.isVisible !== candidate.isVisible) fields.push('isVisible');

  const existingConfig = isHomepageSectionType(existing.type)
    ? normalizeConfig(existing.type, existing.isVisible, existing.config, registry)
    : null;
  if (
    !existingConfig ||
    canonicalJson(existingConfig) !== canonicalJson(candidate.config)
  ) {
    fields.push('config');
  }
  return fields;
}

function buildPlan(
  rows: readonly ManifestRow[],
  existingRows: readonly HomepageSectionRow[],
  registry: NonNullable<HomepageSeedRunOptions['registry']>,
): Plan {
  const existingByKey = new Map<string, HomepageSectionRow>();
  const duplicateKeys = new Set<string>();
  for (const existing of existingRows) {
    if (existingByKey.has(existing.key)) duplicateKeys.add(existing.key);
    else existingByKey.set(existing.key, existing);
  }

  const creates: ManifestRow[] = [];
  const noOps: string[] = [];
  const conflicts: SeedConflict[] = [];
  for (const row of rows) {
    const existing = existingByKey.get(row.key);
    if (!existing) {
      creates.push(row);
      continue;
    }
    if (duplicateKeys.has(row.key)) {
      conflicts.push({ key: row.key, changedFields: ['config'] });
      continue;
    }
    const changes = changedFields(existing, row, registry);
    if (changes.length === 0) noOps.push(row.key);
    else conflicts.push({ key: row.key, changedFields: changes });
  }
  return { creates, noOps, conflicts };
}

function planSignature(plan: Plan): string {
  return JSON.stringify({
    creates: plan.creates.map((row) => row.key),
    noOps: plan.noOps,
    conflicts: plan.conflicts,
  });
}

async function proveOrganization(
  database: HomepageSeedReadClient,
  orgSlug: string,
): Promise<OrganizationRow> {
  const organizations = await database.organization.findMany({
    select: { id: true, name: true },
  });
  if (organizations.length !== 1) throw new Refusal('organization-count');
  const organization = organizations[0]!;
  const derivedSlug = slugify(organization.name);
  if (!derivedSlug || derivedSlug !== orgSlug) throw new Refusal('organization-slug');
  return organization;
}

async function provePortableEvents(
  database: HomepageSeedReadClient,
  rows: readonly ManifestRow[],
): Promise<void> {
  const eventSlugs = new Set<string>();
  for (const row of rows) {
    if (row.type !== 'SESSION_LIBRARY') continue;
    const value = row.config.eventSlug;
    if (typeof value === 'string') eventSlugs.add(value);
  }
  for (const eventSlug of eventSlugs) {
    const event = await database.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true },
    });
    if (!event) throw new Refusal('event-not-found');
  }
}

async function readExistingRows(
  database: HomepageSeedReadClient,
  organizationId: string,
  rows: readonly ManifestRow[],
): Promise<HomepageSectionRow[]> {
  return database.homepageSection.findMany({
    where: {
      organizationId,
      key: { in: rows.map((row) => row.key) },
    },
    select: {
      key: true,
      type: true,
      orderIndex: true,
      isVisible: true,
      config: true,
    },
  });
}

function isRetryableSerializationError(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2034'
  );
}

async function withSerializableRetry<T>(
  database: HomepageSeedDatabase,
  callback: (tx: HomepageSeedTransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await database.$transaction(callback, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!isRetryableSerializationError(error) || attempt === 3) throw error;
    }
  }
  throw new Error('unreachable');
}

function receiptFor(
  digest: string,
  applyRequested: boolean,
  mutationPerformed: boolean,
  state: HomepageSeedReceipt['state'],
  plan?: Plan,
  target: HomepageSeedReceipt['target'] = 'nonproduction',
): HomepageSeedReceipt {
  const creates = plan?.creates.map((row) => row.key) ?? [];
  const noOps = [...(plan?.noOps ?? [])];
  const conflicts = (plan?.conflicts ?? []).map((conflict) => ({
    key: conflict.key,
    changedFields: [...conflict.changedFields],
  }));
  return {
    version: 1,
    manifestSha256: digest,
    target,
    mode: applyRequested ? 'apply' : 'dry-run',
    applyRequested,
    mutationPerformed,
    state,
    creates,
    noOps,
    conflicts,
    counts: {
      creates: creates.length,
      noOps: noOps.length,
      conflicts: conflicts.length,
    },
  };
}

async function defaultWriteReceipt(json: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(`${json}\n`, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function defaultWriteFallbackReceipt(json: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stderr.write(`${json}\n`, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function emitReceipt(
  receipt: HomepageSeedReceipt,
  writeReceipt: NonNullable<HomepageSeedRunOptions['writeReceipt']>,
  writeFallbackReceipt: NonNullable<HomepageSeedRunOptions['writeFallbackReceipt']>,
): Promise<boolean> {
  try {
    await writeReceipt(JSON.stringify(receipt));
    return true;
  } catch {
    const fallback = { ...receipt, state: 'failed' as const };
    try {
      await writeFallbackReceipt(JSON.stringify(fallback));
    } catch {
      // There is no third output channel that can preserve the one-receipt
      // contract. The nonzero exit is the final signal.
    }
    return false;
  }
}

async function applyPlan(
  database: HomepageSeedDatabase,
  orgSlug: string,
  organization: OrganizationRow,
  rows: readonly ManifestRow[],
  preflightPlan: Plan,
  registry: NonNullable<HomepageSeedRunOptions['registry']>,
): Promise<boolean> {
  // HomepageSection has no seedBatch column. Mint once per apply operation so
  // transaction retries share an internal operation identity; the redacted
  // receipt deliberately does not expose it and rows cannot persist it.
  const operationBatch = makeSeedBatch('seed-homepage-sections');
  const expectedPlan = planSignature(preflightPlan);
  return withSerializableRetry(database, async (tx) => {
    void operationBatch;
    let transactionOrganization: OrganizationRow;
    try {
      transactionOrganization = await proveOrganization(tx, orgSlug);
    } catch {
      throw new Error('target-changed');
    }
    if (
      transactionOrganization.id !== organization.id ||
      transactionOrganization.name !== organization.name
    ) {
      throw new Error('target-changed');
    }
    try {
      await provePortableEvents(tx, rows);
    } catch {
      throw new Error('target-changed');
    }
    const currentRows = await readExistingRows(tx, organization.id, rows);
    const currentPlan = buildPlan(rows, currentRows, registry);
    if (planSignature(currentPlan) !== expectedPlan) throw new Error('plan-changed');

    for (const row of preflightPlan.creates) {
      await tx.homepageSection.create({
        data: {
          organizationId: organization.id,
          key: row.key,
          type: row.type,
          orderIndex: row.orderIndex,
          isVisible: row.isVisible,
          config: row.config,
        },
      });
    }
    return preflightPlan.creates.length > 0;
  });
}

export async function run(options: HomepageSeedRunOptions = {}): Promise<number> {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const registry = options.registry ?? {
    getSchema: getHomepageSectionConfigSchema,
    parseConfig: parseHomepageSectionConfig,
  };
  const writeReceipt = options.writeReceipt ?? defaultWriteReceipt;
  const writeFallbackReceipt =
    options.writeFallbackReceipt ?? defaultWriteFallbackReceipt;
  const reportLine = options.log ?? ((line: string) => {
    console.log(line);
  });
  const reportError = options.error ?? ((line: string) => {
    console.error(line);
  });
  let database: HomepageSeedDatabase | undefined;
  let disconnected = false;
  const disconnectDatabase = async (): Promise<boolean> => {
    if (!database || disconnected) return false;
    disconnected = true;
    try {
      await database.$disconnect();
      return false;
    } catch {
      return true;
    }
  };
  let bytes = options.manifestBytes ?? new Uint8Array();
  let digest = manifestSha256(bytes);
  let applyRequested = argv.includes('--apply');
  let plan: Plan | undefined;
  let receipt: HomepageSeedReceipt;
  let exitCode = 1;

  try {
    const args = parseArgs(argv);
    applyRequested = args.applyRequested;
    if (!options.manifestBytes) {
      bytes = await (options.readManifest ?? readFile)(args.manifestPath);
      digest = manifestSha256(bytes);
    }
    const rows = parseManifest(bytes, registry);

    const databaseUrl = env.DATABASE_URL;
    const createDatabase =
      options.createDatabase ??
      ((url: string) => createPrismaClient(url) as unknown as HomepageSeedDatabase);
    if (!databaseUrl?.trim() || isProductionDatabaseHost(databaseUrl)) {
      // The helper calls this factory only after the target is eligible.
      // A protected, malformed, ambiguous, null-target, or hostaddr URL
      // returns before the factory, and the helper does not disconnect.
      const allowed = await overriddenByDisposableStamp(
        databaseUrl,
        () => {
          if (!database) database = createDatabase(databaseUrl ?? '');
          return database as unknown as DisposableStampClient;
        },
        reportLine,
      );
      if (!allowed) {
        reportError(`database-target\n${DISPOSABLE_STAMP_HINT}`);
        throw new Refusal('database-target');
      }
    }
    if (!database) database = createDatabase(databaseUrl as string);
    let organization: OrganizationRow;
    let mutationPerformed = false;
    try {
      organization = await proveOrganization(database, args.orgSlug);
      await provePortableEvents(database, rows);
      const existingRows = await readExistingRows(database, organization.id, rows);
      plan = buildPlan(rows, existingRows, registry);
      if (plan.conflicts.length > 0) {
        receipt = receiptFor(digest, applyRequested, false, 'conflict', plan);
      } else if (!applyRequested) {
        receipt = receiptFor(digest, false, false, 'planned', plan);
        exitCode = 0;
      } else {
        mutationPerformed = await applyPlan(
          database,
          args.orgSlug,
          organization,
          rows,
          plan,
          registry,
        );
        receipt = receiptFor(digest, true, mutationPerformed, 'applied', plan);
        exitCode = 0;
      }
    } catch (error) {
      receipt = receiptFor(
        digest,
        applyRequested,
        mutationPerformed,
        error instanceof Refusal ? 'refused' : 'failed',
        plan,
      );
      exitCode = 1;
    } finally {
      if (await disconnectDatabase()) {
        receipt = receiptFor(digest, applyRequested, mutationPerformed, 'failed', plan);
        exitCode = 1;
      }
    }
  } catch (error) {
    const disconnectFailed = await disconnectDatabase();
    receipt = receiptFor(
      digest,
      applyRequested,
      false,
      disconnectFailed || !(error instanceof Refusal) ? 'failed' : 'refused',
      plan,
    );
    exitCode = 1;
  }

  const emitted = await emitReceipt(receipt!, writeReceipt, writeFallbackReceipt);
  return emitted ? exitCode : 1;
}

const PRODUCTION_APPLY_ORG_SLUG = 'all-things-ai';
const PRODUCTION_APPLY_MANIFEST_PATH = 'config/homepage/all-things-ai.json';
const PRODUCTION_APPLY_INSTALL = 'conference-os-ata';

function redactUri(text: string): string {
  return text.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/giu, '[redacted-uri]');
}

function errorDetail(error: unknown): string {
  if (error instanceof Error && error.message.trim()) {
    return redactUri(error.message);
  }
  return 'unresolvable';
}

function postgresUrlHostAndDatabase(databaseUrl: string): {
  host: string;
  database: string;
} {
  let parsed: URL;
  try {
    parsed = new URL(String(databaseUrl));
  } catch {
    throw new Refusal('database-target: resolved URL is not a valid URL');
  }
  const host = parsed.hostname;
  if (!host) {
    throw new Refusal('database-target: resolved URL has no host');
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//u, ''))
    .split('/')[0]
    ?.split('?')[0];
  if (!database) {
    throw new Refusal('database-target: resolved URL has no database name');
  }
  return { host, database };
}

function parseProductionApplyArgs(argv: readonly string[]): {
  applyRequested: boolean;
  expectedManifestSha256: string | undefined;
} {
  let applyCount = 0;
  let expectedManifestSha256: string | undefined;
  for (const arg of argv) {
    if (arg === '--apply') {
      applyCount += 1;
      continue;
    }
    if (arg.startsWith('--manifest-sha256=')) {
      if (expectedManifestSha256 !== undefined) {
        throw new Refusal('invalid-arguments: duplicate --manifest-sha256');
      }
      const raw = arg.slice('--manifest-sha256='.length).trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/u.test(raw)) {
        throw new Refusal(
          'invalid-arguments: --manifest-sha256 must be exactly 64 hexadecimal characters',
        );
      }
      expectedManifestSha256 = raw;
      continue;
    }
    if (arg === '--org' || arg.startsWith('--org=')) {
      throw new Refusal(
        'invalid-arguments: --org is not configurable; organization is all-things-ai',
      );
    }
    if (arg === '--manifest-path' || arg.startsWith('--manifest-path=')) {
      throw new Refusal(
        'invalid-arguments: --manifest-path is not configurable; manifest is config/homepage/all-things-ai.json',
      );
    }
    if (!arg.startsWith('-')) {
      throw new Refusal(
        `invalid-arguments: unexpected positional argument ${arg}`,
      );
    }
    throw new Refusal(`invalid-arguments: unexpected argument ${arg}`);
  }
  if (applyCount > 1) {
    throw new Refusal('invalid-arguments: duplicate --apply');
  }
  return {
    applyRequested: applyCount === 1,
    expectedManifestSha256:
      expectedManifestSha256 && expectedManifestSha256.length > 0
        ? expectedManifestSha256
        : undefined,
  };
}

async function defaultWriteError(text: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    process.stderr.write(`${text}\n`, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function defaultCreateHomepageDatabase(databaseUrl: string): HomepageSeedDatabase {
  return createPrismaClient(databaseUrl) as unknown as HomepageSeedDatabase;
}

/**
 * ATA-only production apply of config/homepage/all-things-ai.json.
 * Hardcoded install/org/manifest; never reads ambient DATABASE_URL as a
 * connection string. `--apply` is a mode, not a bypass.
 *
 * Public options cannot inject the manifest, Neon resolver, or database
 * factory: those stay the real path/resolver/Prisma client below.
 */
export async function runProductionApply(
  options: HomepageProductionApplyRunOptions = {},
): Promise<number> {
  return runProductionApplyWithDependencies({
    argv: options.argv,
    env: options.env,
    writeReceipt: options.writeReceipt,
    writeFallbackReceipt: options.writeFallbackReceipt,
    writeError: options.writeError,
  });
}

/**
 * Fully-parameterized sibling of `runProductionApply`. Unexported because
 * injectable `createDatabase` / resolver / manifest overrides can decouple
 * verification from the database that actually receives writes. Tests reach
 * this via `__testOnlyRunProductionApplyWithDependencies`.
 */
async function runProductionApplyWithDependencies(
  options: HomepageProductionApplyWithDependenciesOptions = {},
): Promise<number> {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const registry = options.registry ?? {
    getSchema: getHomepageSectionConfigSchema,
    parseConfig: parseHomepageSectionConfig,
  };
  const writeReceipt = options.writeReceipt ?? defaultWriteReceipt;
  const writeFallbackReceipt =
    options.writeFallbackReceipt ?? defaultWriteFallbackReceipt;
  const writeError = options.writeError ?? defaultWriteError;
  const resolveUrl =
    options.resolveProductionDatabaseUrl ??
    ((resolveOptions: {
      install: string;
      env?: Readonly<Record<string, string | undefined>>;
      apiKey?: string;
    }) =>
      resolveProductionDatabaseUrl({
        install: resolveOptions.install,
        env: resolveOptions.env,
        apiKey: resolveOptions.apiKey,
      }));

  let bytes = options.manifestBytes ?? new Uint8Array();
  let digest = manifestSha256(bytes);
  let applyRequested = argv.includes('--apply');
  let plan: Plan | undefined;
  let receipt: HomepageSeedReceipt | undefined;
  let exitCode = 1;
  let errorMessage: string | undefined;

  const productionReceipt = (
    mutationPerformed: boolean,
    state: HomepageSeedReceipt['state'],
  ): HomepageSeedReceipt =>
    receiptFor(
      digest,
      applyRequested,
      mutationPerformed,
      state,
      plan,
      'production',
    );

  try {
    const args = parseProductionApplyArgs(argv);
    applyRequested = args.applyRequested;
    if (!args.expectedManifestSha256) {
      throw new Refusal('missing --manifest-sha256');
    }

    if (!options.manifestBytes) {
      bytes = await (options.readManifest ?? readFile)(
        PRODUCTION_APPLY_MANIFEST_PATH,
      );
      digest = manifestSha256(bytes);
    } else {
      digest = manifestSha256(bytes);
    }

    const expectedDigest = args.expectedManifestSha256.toLowerCase();
    if (digest !== expectedDigest) {
      throw new Refusal(
        `manifest-sha256 mismatch: expected ${expectedDigest} actual ${digest}`,
      );
    }

    const rows = parseManifest(bytes, registry);

    let resolvedUrl: string;
    try {
      resolvedUrl = await resolveUrl({
        install: PRODUCTION_APPLY_INSTALL,
        env,
        apiKey: env.NEON_API_KEY,
      });
    } catch (error) {
      throw new Refusal(
        `database-target: failed to resolve production URL (${errorDetail(error)})`,
      );
    }
    if (typeof resolvedUrl !== 'string' || !resolvedUrl.trim()) {
      throw new Refusal('database-target: resolver returned an unusable URL');
    }

    let expectedTarget: { databaseName: string; endpointFingerprint: string };
    try {
      const loaded = loadInstallProductionNeonTarget(PRODUCTION_APPLY_INSTALL) as {
        databaseName?: unknown;
        endpointFingerprint?: unknown;
      };
      const databaseName = String(loaded.databaseName ?? '').trim();
      const endpointFingerprint = String(loaded.endpointFingerprint ?? '').trim();
      if (!databaseName || !endpointFingerprint) {
        throw new Error('install map missing production host or database name');
      }
      expectedTarget = { databaseName, endpointFingerprint };
    } catch (error) {
      throw new Refusal(`database-target: ${errorDetail(error)}`);
    }

    let actualFingerprint: string;
    let actualDatabase: string;
    try {
      const parsed = postgresUrlHostAndDatabase(resolvedUrl);
      actualDatabase = parsed.database;
      actualFingerprint = databaseUrlHostFingerprint(resolvedUrl);
      if (!parsed.host) {
        throw new Refusal('database-target: resolved URL has no host');
      }
      assertProductionDatabaseUrl(resolvedUrl, {
        expectedHost: expectedTarget.endpointFingerprint,
      });
    } catch (error) {
      throw new Refusal(`database-target: ${errorDetail(error)}`);
    }

    if (actualDatabase !== expectedTarget.databaseName) {
      throw new Refusal(
        `database-target mismatch: expected host ${expectedTarget.endpointFingerprint} database ${expectedTarget.databaseName} actual host ${actualFingerprint} database ${actualDatabase}`,
      );
    }

    const createDatabase = options.createDatabase ?? defaultCreateHomepageDatabase;
    const database = createDatabase(resolvedUrl);
    let organization: OrganizationRow;
    let mutationPerformed = false;
    try {
      try {
        organization = await proveOrganization(
          database,
          PRODUCTION_APPLY_ORG_SLUG,
        );
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        const found = await database.organization.findMany({
          select: { id: true, name: true },
        });
        const summary =
          found.length === 0
            ? 'none'
            : found
                .map((row) => {
                  const derived = slugify(row.name);
                  return `${row.name} (slug ${derived || '(empty)'})`;
                })
                .join(', ');
        throw new Refusal(
          `organization mismatch: expected exactly one Organization with slug ${PRODUCTION_APPLY_ORG_SLUG}; found ${summary}`,
        );
      }
      await provePortableEvents(database, rows);
      const existingRows = await readExistingRows(
        database,
        organization.id,
        rows,
      );
      plan = buildPlan(rows, existingRows, registry);
      if (plan.conflicts.length > 0) {
        errorMessage = `conflict: ${plan.conflicts.map((conflict) => conflict.key).join(', ')}`;
        receipt = productionReceipt(false, 'conflict');
      } else if (!applyRequested) {
        receipt = productionReceipt(false, 'planned');
        exitCode = 0;
      } else {
        mutationPerformed = await applyPlan(
          database,
          PRODUCTION_APPLY_ORG_SLUG,
          organization,
          rows,
          plan,
          registry,
        );
        receipt = productionReceipt(mutationPerformed, 'applied');
        exitCode = 0;
      }
    } catch (error) {
      errorMessage = error instanceof Error ? redactUri(error.message) : 'failed';
      receipt = productionReceipt(
        mutationPerformed,
        error instanceof Refusal ? 'refused' : 'failed',
      );
      exitCode = 1;
    } finally {
      try {
        await database.$disconnect();
      } catch {
        receipt = productionReceipt(mutationPerformed, 'failed');
        exitCode = 1;
      }
    }
  } catch (error) {
    errorMessage = error instanceof Error ? redactUri(error.message) : 'failed';
    receipt = productionReceipt(
      false,
      error instanceof Refusal ? 'refused' : 'failed',
    );
  }

  if (errorMessage) {
    try {
      await writeError(errorMessage);
    } catch {
      // Nonzero exit remains the signal if the error channel fails.
    }
  }

  const emitted = await emitReceipt(
    receipt ?? productionReceipt(false, 'failed'),
    writeReceipt,
    writeFallbackReceipt,
  );
  return emitted ? exitCode : 1;
}

/** Exported for unit tests. */
export const __testOnlyRunProductionApplyWithDependencies =
  runProductionApplyWithDependencies;

if (isMainModule(import.meta.url)) {
  if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
    process.stdout.write(`${usage()}\n`);
  } else {
    void run().then((exitCode) => {
      process.exitCode = exitCode;
    });
  }
}
