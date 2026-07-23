/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * #423 SavedSegment filter builder: pure JSON definition parser + compiler
 * that produces Prisma `RegistrationWhereInput` from an allowlisted set of
 * fields/operators. Never accepts arbitrary paths or raw queries — unknown
 * fields/ops fail closed.
 *
 * Schema model `SavedSegment` already lives on main; this module owns the
 * definition shape and server-side compilation used by organizer CRUD and
 * (later) messaging / reports consumers.
 */

import type { Prisma, RegistrationStatus } from '@prisma/client';

// ---------------------------------------------------------------------------
// Operators
// ---------------------------------------------------------------------------

export const SEGMENT_COMPARISON_OPS = [
  'eq',
  'neq',
  'in',
  'not_in',
  'contains',
  'starts_with',
  'is_null',
  'is_not_null',
  'gt',
  'gte',
  'lt',
  'lte',
] as const;

export type SegmentComparisonOp = (typeof SEGMENT_COMPARISON_OPS)[number];

export const SEGMENT_GROUP_OPS = ['and', 'or'] as const;
export type SegmentGroupOp = (typeof SEGMENT_GROUP_OPS)[number];

// ---------------------------------------------------------------------------
// Allowlisted filterable fields (maps 1:1 to Registration columns)
// ---------------------------------------------------------------------------

export type SegmentFieldType = 'string' | 'boolean' | 'enum' | 'datetime';

export interface SegmentFieldSpec {
  type: SegmentFieldType;
  /** Allowed enum values when type === 'enum'. */
  values?: readonly string[];
  /** Operators permitted for this field. */
  ops: readonly SegmentComparisonOp[];
}

const STRING_OPS = [
  'eq',
  'neq',
  'in',
  'not_in',
  'contains',
  'starts_with',
  'is_null',
  'is_not_null',
] as const satisfies readonly SegmentComparisonOp[];

const BOOLEAN_OPS = ['eq'] as const satisfies readonly SegmentComparisonOp[];

const ENUM_OPS = [
  'eq',
  'neq',
  'in',
  'not_in',
] as const satisfies readonly SegmentComparisonOp[];

const DATETIME_OPS = [
  'is_null',
  'is_not_null',
  'gt',
  'gte',
  'lt',
  'lte',
] as const satisfies readonly SegmentComparisonOp[];

export const REGISTRATION_STATUSES = [
  'PENDING',
  'GROUP_RESERVED',
  'CONFIRMED',
  'CANCELLED',
  'CHECKED_IN',
] as const satisfies readonly RegistrationStatus[];

/**
 * Security boundary: only these Registration fields may appear in a segment
 * definition. Adding a field requires an explicit allowlist entry here.
 */
export const SEGMENT_FIELD_SPECS = {
  status: {
    type: 'enum',
    values: REGISTRATION_STATUSES,
    ops: ENUM_OPS,
  },
  ticketTypeId: {
    type: 'string',
    ops: ['eq', 'neq', 'in', 'not_in'] as const,
  },
  email: { type: 'string', ops: STRING_OPS },
  firstName: { type: 'string', ops: STRING_OPS },
  lastName: { type: 'string', ops: STRING_OPS },
  organization: { type: 'string', ops: STRING_OPS },
  jobTitle: { type: 'string', ops: STRING_OPS },
  isScholarship: { type: 'boolean', ops: BOOLEAN_OPS },
  smsConsent: { type: 'boolean', ops: BOOLEAN_OPS },
  checkInAt: { type: 'datetime', ops: DATETIME_OPS },
  createdAt: {
    type: 'datetime',
    ops: ['gt', 'gte', 'lt', 'lte'] as const,
  },
  emailVerifiedAt: { type: 'datetime', ops: DATETIME_OPS },
  phoneVerifiedAt: { type: 'datetime', ops: DATETIME_OPS },
  firstTouchUtmSource: { type: 'string', ops: STRING_OPS },
  lastTouchUtmSource: { type: 'string', ops: STRING_OPS },
} as const satisfies Record<string, SegmentFieldSpec>;

export type SegmentField = keyof typeof SEGMENT_FIELD_SPECS;

export const SEGMENT_FIELDS = Object.keys(
  SEGMENT_FIELD_SPECS
) as SegmentField[];

// ---------------------------------------------------------------------------
// Definition AST
// ---------------------------------------------------------------------------

export interface SegmentCondition {
  field: SegmentField;
  op: SegmentComparisonOp;
  /** Required for all ops except is_null / is_not_null. */
  value?: unknown;
}

export interface SegmentGroup {
  op: SegmentGroupOp;
  conditions: SegmentNode[];
}

export type SegmentNode = SegmentCondition | SegmentGroup;

export function isSegmentGroup(node: SegmentNode): node is SegmentGroup {
  return (
    typeof node === 'object' &&
    node !== null &&
    'op' in node &&
    (node.op === 'and' || node.op === 'or') &&
    Array.isArray((node as SegmentGroup).conditions)
  );
}

// ---------------------------------------------------------------------------
// Parse / validate
// ---------------------------------------------------------------------------

export type SegmentParseResult =
  | { ok: true; value: SegmentGroup }
  | { ok: false; error: string };

const MAX_DEPTH = 8;
const MAX_CONDITIONS = 50;
const MAX_IN_LIST = 100;
const MAX_STRING_LEN = 500;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSegmentField(value: string): value is SegmentField {
  return Object.prototype.hasOwnProperty.call(SEGMENT_FIELD_SPECS, value);
}

function isComparisonOp(value: string): value is SegmentComparisonOp {
  return (SEGMENT_COMPARISON_OPS as readonly string[]).includes(value);
}

function parseDateValue(value: unknown, field: string): Date | string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return d;
  }
  throw new Error(`Field "${field}" expects an ISO date string`);
}

function normalizeString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`Field "${field}" expects a string value`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Field "${field}" value must not be empty`);
  }
  if (trimmed.length > MAX_STRING_LEN) {
    throw new Error(`Field "${field}" value is too long`);
  }
  return trimmed;
}

function normalizeStringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`Field "${field}" expects a non-empty list`);
  }
  if (value.length > MAX_IN_LIST) {
    throw new Error(`Field "${field}" list is too large (max ${MAX_IN_LIST})`);
  }
  return value.map((item) => normalizeString(item, field));
}

function normalizeBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`Field "${field}" expects a boolean`);
  }
  return value;
}

function normalizeEnumValue(
  value: unknown,
  field: SegmentField,
  allowed: readonly string[]
): string {
  const s = normalizeString(value, field);
  if (!allowed.includes(s)) {
    throw new Error(`Field "${field}" has an invalid value`);
  }
  return s;
}

function normalizeEnumList(
  value: unknown,
  field: SegmentField,
  allowed: readonly string[]
): string[] {
  return normalizeStringList(value, field).map((item) => {
    if (!allowed.includes(item)) {
      throw new Error(`Field "${field}" has an invalid value`);
    }
    return item;
  });
}

/**
 * Validate and normalize a leaf condition against the allowlist.
 * Throws with a human-readable error on failure.
 */
export function parseSegmentCondition(raw: unknown): SegmentCondition {
  if (!isPlainObject(raw)) {
    throw new Error('Each condition must be an object');
  }
  if ('conditions' in raw) {
    throw new Error('Nested groups must use op "and" or "or"');
  }

  const fieldRaw = raw.field;
  const opRaw = raw.op;
  if (typeof fieldRaw !== 'string' || !isSegmentField(fieldRaw)) {
    throw new Error(
      typeof fieldRaw === 'string'
        ? `Field "${fieldRaw}" is not filterable`
        : 'Condition is missing a field'
    );
  }
  if (typeof opRaw !== 'string' || !isComparisonOp(opRaw)) {
    throw new Error(
      typeof opRaw === 'string'
        ? `Operator "${opRaw}" is not supported`
        : 'Condition is missing an operator'
    );
  }

  const spec = SEGMENT_FIELD_SPECS[fieldRaw];
  if (!(spec.ops as readonly string[]).includes(opRaw)) {
    throw new Error(
      `Operator "${opRaw}" is not allowed for field "${fieldRaw}"`
    );
  }

  const needsValue = opRaw !== 'is_null' && opRaw !== 'is_not_null';
  if (!needsValue) {
    return { field: fieldRaw, op: opRaw };
  }

  if (!('value' in raw) || raw.value === undefined) {
    throw new Error(`Field "${fieldRaw}" requires a value for operator "${opRaw}"`);
  }

  let value: unknown = raw.value;

  switch (spec.type) {
    case 'string': {
      if (opRaw === 'in' || opRaw === 'not_in') {
        value = normalizeStringList(raw.value, fieldRaw);
      } else {
        value = normalizeString(raw.value, fieldRaw);
      }
      break;
    }
    case 'boolean': {
      value = normalizeBoolean(raw.value, fieldRaw);
      break;
    }
    case 'enum': {
      const allowed = spec.values ?? [];
      if (opRaw === 'in' || opRaw === 'not_in') {
        value = normalizeEnumList(raw.value, fieldRaw, allowed);
      } else {
        value = normalizeEnumValue(raw.value, fieldRaw, allowed);
      }
      break;
    }
    case 'datetime': {
      value = parseDateValue(raw.value, fieldRaw);
      break;
    }
    default: {
      // Exhaustiveness — should be unreachable with the allowlist.
      throw new Error(`Field "${fieldRaw}" has an unsupported type`);
    }
  }

  return { field: fieldRaw, op: opRaw, value };
}

function parseNode(raw: unknown, depth: number, counter: { n: number }): SegmentNode {
  if (depth > MAX_DEPTH) {
    throw new Error(`Filter definition exceeds max nesting depth (${MAX_DEPTH})`);
  }
  if (!isPlainObject(raw)) {
    throw new Error('Filter nodes must be objects');
  }

  // Group: { op: 'and'|'or', conditions: [...] }
  if (raw.op === 'and' || raw.op === 'or') {
    if (!Array.isArray(raw.conditions)) {
      throw new Error(`Group "${raw.op}" requires a conditions array`);
    }
    if (raw.conditions.length === 0) {
      throw new Error(`Group "${raw.op}" must contain at least one condition`);
    }
    const children: SegmentNode[] = [];
    for (const child of raw.conditions) {
      counter.n += 1;
      if (counter.n > MAX_CONDITIONS) {
        throw new Error(
          `Filter definition exceeds max condition count (${MAX_CONDITIONS})`
        );
      }
      children.push(parseNode(child, depth + 1, counter));
    }
    return { op: raw.op, conditions: children };
  }

  // Leaf condition
  counter.n += 1;
  if (counter.n > MAX_CONDITIONS) {
    throw new Error(
      `Filter definition exceeds max condition count (${MAX_CONDITIONS})`
    );
  }
  return parseSegmentCondition(raw);
}

/**
 * Parse and validate a JSON filter definition. Top-level must be a group
 * (`and` / `or`) so definitions stay composable for messaging consumers.
 */
export function parseSegmentDefinition(raw: unknown): SegmentParseResult {
  try {
    if (raw == null) {
      return { ok: false, error: 'Filter definition is required' };
    }
    if (!isPlainObject(raw)) {
      return { ok: false, error: 'Filter definition must be an object' };
    }
    if (raw.op !== 'and' && raw.op !== 'or') {
      return {
        ok: false,
        error: 'Filter definition must start with an "and" or "or" group',
      };
    }
    const node = parseNode(raw, 0, { n: 0 });
    if (!isSegmentGroup(node)) {
      return {
        ok: false,
        error: 'Filter definition must start with an "and" or "or" group',
      };
    }
    return { ok: true, value: node };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid filter definition',
    };
  }
}

// ---------------------------------------------------------------------------
// Compiler → Prisma.RegistrationWhereInput
// ---------------------------------------------------------------------------

function compileCondition(
  condition: SegmentCondition
): Prisma.RegistrationWhereInput {
  const { field, op, value } = condition;
  const spec = SEGMENT_FIELD_SPECS[field];

  // Null checks — map to Prisma null / { not: null }
  if (op === 'is_null') {
    return { [field]: null } as Prisma.RegistrationWhereInput;
  }
  if (op === 'is_not_null') {
    return { [field]: { not: null } } as Prisma.RegistrationWhereInput;
  }

  switch (op) {
    case 'eq':
      return { [field]: value } as Prisma.RegistrationWhereInput;
    case 'neq':
      return { [field]: { not: value } } as Prisma.RegistrationWhereInput;
    case 'in':
      return { [field]: { in: value as string[] } } as Prisma.RegistrationWhereInput;
    case 'not_in':
      return {
        [field]: { notIn: value as string[] },
      } as Prisma.RegistrationWhereInput;
    case 'contains':
      return {
        [field]: {
          contains: value as string,
          mode: 'insensitive',
        },
      } as Prisma.RegistrationWhereInput;
    case 'starts_with':
      return {
        [field]: {
          startsWith: value as string,
          mode: 'insensitive',
        },
      } as Prisma.RegistrationWhereInput;
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (spec.type !== 'datetime') {
        throw new Error(`Operator "${op}" is only valid for date fields`);
      }
      return {
        [field]: { [op]: value },
      } as Prisma.RegistrationWhereInput;
    }
    default: {
      // Exhaustiveness guard
      const _exhaustive: never = op;
      throw new Error(`Unsupported operator: ${_exhaustive}`);
    }
  }
}

function compileNode(node: SegmentNode): Prisma.RegistrationWhereInput {
  if (isSegmentGroup(node)) {
    const children = node.conditions.map(compileNode);
    if (node.op === 'and') {
      // Flatten single-child groups for cleaner where clauses.
      if (children.length === 1) return children[0]!;
      return { AND: children };
    }
    if (children.length === 1) return children[0]!;
    return { OR: children };
  }
  return compileCondition(node);
}

/**
 * Compile a validated (or raw) filter definition into a Prisma
 * `RegistrationWhereInput`. Rejects unknown fields/ops — never builds
 * dynamic paths from user input.
 *
 * Does **not** inject `eventId`; callers must scope with
 * `buildSegmentRegistrationWhere(eventId, definition)`.
 */
export function compileSegmentFilter(
  definition: unknown
): Prisma.RegistrationWhereInput {
  const parsed = parseSegmentDefinition(definition);
  if (!parsed.ok) {
    throw new Error(parsed.error);
  }
  return compileNode(parsed.value);
}

/**
 * Event-scoped where clause ready for `prisma.registration.findMany/count`.
 * Always ANDs the compiled filter with `{ eventId }` so a segment can never
 * leak across events.
 */
export function buildSegmentRegistrationWhere(
  eventId: string,
  definition: unknown
): Prisma.RegistrationWhereInput {
  if (!eventId || typeof eventId !== 'string') {
    throw new Error('eventId is required');
  }
  const filter = compileSegmentFilter(definition);
  // Empty-ish filter still scopes to the event.
  const keys = Object.keys(filter);
  if (keys.length === 0) {
    return { eventId };
  }
  return {
    AND: [{ eventId }, filter],
  };
}

/**
 * Human-readable field labels for the organizer filter builder UI.
 */
export const SEGMENT_FIELD_LABELS: Record<SegmentField, string> = {
  status: 'Registration status',
  ticketTypeId: 'Ticket type',
  email: 'Email',
  firstName: 'First name',
  lastName: 'Last name',
  organization: 'Organization',
  jobTitle: 'Job title',
  isScholarship: 'Scholarship',
  smsConsent: 'SMS consent',
  checkInAt: 'Check-in time',
  createdAt: 'Registered at',
  emailVerifiedAt: 'Email verified at',
  phoneVerifiedAt: 'Phone verified at',
  firstTouchUtmSource: 'First-touch UTM source',
  lastTouchUtmSource: 'Last-touch UTM source',
};

export const SEGMENT_OP_LABELS: Record<SegmentComparisonOp, string> = {
  eq: 'is',
  neq: 'is not',
  in: 'is any of',
  not_in: 'is none of',
  contains: 'contains',
  starts_with: 'starts with',
  is_null: 'is empty',
  is_not_null: 'is not empty',
  gt: 'after',
  gte: 'on or after',
  lt: 'before',
  lte: 'on or before',
};

/** Max length for a saved segment name. */
export const MAX_SEGMENT_NAME_LENGTH = 120;

export function normalizeSegmentName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_SEGMENT_NAME_LENGTH) return null;
  return trimmed;
}

// ---------------------------------------------------------------------------
// People-query list pagination (#471)
// ---------------------------------------------------------------------------

/**
 * Server-side page size for the organizer people-query match list.
 * Never return the full registration table client-side (B29 scale bar).
 */
export const SEGMENT_MATCH_PAGE_SIZE = 25;

/** Hard ceiling so a bad client cannot request huge windows. */
export const SEGMENT_MATCH_MAX_PAGE = 10_000;

/**
 * Normalize a 1-based page number for segment match queries.
 * Invalid / non-positive values become 1; fractional values floor.
 */
export function normalizeSegmentMatchPage(page: unknown): number {
  const n =
    typeof page === 'number'
      ? page
      : typeof page === 'string' && page.trim()
        ? Number(page)
        : NaN;
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(SEGMENT_MATCH_MAX_PAGE, Math.floor(n));
}

export function segmentMatchPageCount(
  total: number,
  pageSize: number = SEGMENT_MATCH_PAGE_SIZE
): number {
  if (!Number.isFinite(total) || total <= 0) return 0;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return 0;
  return Math.ceil(total / pageSize);
}

/**
 * Clamp page so it never exceeds the last page for a given total.
 * Empty result sets always resolve to page 1.
 */
export function clampSegmentMatchPage(
  page: unknown,
  total: number,
  pageSize: number = SEGMENT_MATCH_PAGE_SIZE
): number {
  const requested = normalizeSegmentMatchPage(page);
  const pages = segmentMatchPageCount(total, pageSize);
  if (pages <= 0) return 1;
  return Math.min(requested, pages);
}

/**
 * Offset for Prisma `skip` given a clamped 1-based page.
 */
export function segmentMatchSkip(
  page: number,
  pageSize: number = SEGMENT_MATCH_PAGE_SIZE
): number {
  const p = normalizeSegmentMatchPage(page);
  return (p - 1) * pageSize;
}
