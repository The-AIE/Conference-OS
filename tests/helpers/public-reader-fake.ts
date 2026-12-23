/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * In-memory fixture store for the public session readers (#819 reader coverage).
 *
 * Every reader under test queries the same rows through this fake, so a test can
 * change one row (publish, unpublish, schedule back to draft) and ask every reader
 * again. The fake evaluates the subset of Prisma `where`, `select`, `include`,
 * `orderBy`, `skip` and `take` those readers use. Anything else throws, so a reader
 * that starts relying on an operator this fake does not understand fails loudly
 * instead of passing on unfiltered rows.
 */

export type Row = Record<string, unknown>;

type Model =
  | 'event'
  | 'track'
  | 'session'
  | 'sessionSpeaker'
  | 'embedConfig'
  | 'sessionPullQuote'
  | 'room'
  | 'venue'
  | 'empty';

type Relation = {
  model: Model;
  kind: 'one' | 'many';
  /** Field on this row. */
  local: string;
  /** Field on the related row that must equal `local`. */
  foreign: string;
};

const many = (model: Model, foreign: string): Relation => ({ model, kind: 'many', local: 'id', foreign });
const one = (model: Model, local: string): Relation => ({ model, kind: 'one', local, foreign: 'id' });
const none: Relation = { model: 'empty', kind: 'many', local: 'id', foreign: 'id' };
const absent: Relation = { model: 'empty', kind: 'one', local: 'id', foreign: 'id' };

const RELATIONS: Record<Model, Record<string, Relation>> = {
  event: {
    tracks: many('track', 'eventId'),
    sessions: many('session', 'eventId'),
    venue: one('venue', 'venueId'),
    pageConfig: absent,
    faqItems: none,
    ticketTypes: none,
  },
  track: {
    event: one('event', 'eventId'),
    sessions: many('session', 'trackId'),
    room: one('room', 'roomId'),
  },
  session: {
    event: one('event', 'eventId'),
    track: one('track', 'trackId'),
    room: one('room', 'roomId'),
    speakers: many('sessionSpeaker', 'sessionId'),
    virtualSession: absent,
    cfpSubmission: absent,
    signups: none,
    workshopMaterials: none,
  },
  sessionSpeaker: { session: one('session', 'sessionId') },
  embedConfig: { event: one('event', 'eventId') },
  sessionPullQuote: {
    session: one('session', 'sessionId'),
    event: one('event', 'eventId'),
  },
  room: {},
  venue: {},
  empty: {},
};

export type ReaderTables = Record<Exclude<Model, 'empty'>, Row[]>;

export function emptyTables(): ReaderTables {
  return {
    event: [],
    track: [],
    session: [],
    sessionSpeaker: [],
    embedConfig: [],
    sessionPullQuote: [],
    room: [],
    venue: [],
  };
}

let tables: ReaderTables = emptyTables();

/** Replace the store. Rows are copied so a test can mutate its own fixtures freely. */
export function setReaderTables(next: ReaderTables) {
  tables = Object.fromEntries(
    Object.entries(next).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]),
  ) as ReaderTables;
}

export function readerTables(): ReaderTables {
  return tables;
}

/** Apply a committed write to one row, as a publish or unpublish would. */
export function updateReaderRow(model: Exclude<Model, 'empty'>, id: string, patch: Row) {
  const row = tables[model].find((candidate) => candidate.id === id);
  if (!row) throw new Error(`fixture ${model} ${id} does not exist`);
  Object.assign(row, patch);
}

function rowsOf(model: Model): Row[] {
  return model === 'empty' ? [] : tables[model];
}

function unsupported(what: string): never {
  throw new Error(`public-reader-fake does not support ${what}`);
}

function comparable(value: unknown): unknown {
  return value instanceof Date ? value.getTime() : value;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

function matchScalar(value: unknown, condition: unknown): boolean {
  if (condition === null) return value == null;
  if (condition instanceof Date) return comparable(value) === condition.getTime();
  if (typeof condition !== 'object') return value === condition;

  const ops = condition as Record<string, unknown>;
  const insensitive = ops.mode === 'insensitive';
  for (const [op, operand] of Object.entries(ops)) {
    switch (op) {
      case 'mode':
        break;
      case 'equals':
        if (!matchScalar(value, operand)) return false;
        break;
      case 'in':
        if (!(operand as unknown[]).some((item) => comparable(item) === comparable(value))) return false;
        break;
      case 'notIn':
        if ((operand as unknown[]).some((item) => comparable(item) === comparable(value))) return false;
        break;
      case 'not':
        if (matchScalar(value, operand)) return false;
        break;
      case 'contains': {
        if (typeof value !== 'string') return false;
        const haystack = insensitive ? value.toLowerCase() : value;
        const needle = insensitive ? String(operand).toLowerCase() : String(operand);
        if (!haystack.includes(needle)) return false;
        break;
      }
      case 'lt':
      case 'lte':
      case 'gt':
      case 'gte': {
        if (value == null) return false;
        const left = comparable(value) as number;
        const right = comparable(operand) as number;
        if (op === 'lt' && !(left < right)) return false;
        if (op === 'lte' && !(left <= right)) return false;
        if (op === 'gt' && !(left > right)) return false;
        if (op === 'gte' && !(left >= right)) return false;
        break;
      }
      default:
        unsupported(`scalar operator "${op}"`);
    }
  }
  return true;
}

function related(model: Model, row: Row, relation: Relation): Row[] {
  if (relation.model === 'empty') return [];
  return rowsOf(relation.model).filter(
    (candidate) => row[relation.local] != null && candidate[relation.foreign] === row[relation.local],
  );
}

export function matchWhere(model: Model, row: Row, where: unknown): boolean {
  if (where == null) return true;
  if (typeof where !== 'object') unsupported(`where of type ${typeof where}`);
  for (const [key, condition] of Object.entries(where as Row)) {
    if (condition === undefined) continue;
    if (key === 'AND') {
      if (!asList(condition).every((part) => matchWhere(model, row, part))) return false;
      continue;
    }
    if (key === 'OR') {
      if (!(condition as unknown[]).some((part) => matchWhere(model, row, part))) return false;
      continue;
    }
    if (key === 'NOT') {
      if (asList(condition).some((part) => matchWhere(model, row, part))) return false;
      continue;
    }
    const relation = RELATIONS[model][key];
    if (relation) {
      const rows = related(model, row, relation);
      if (relation.kind === 'one') {
        if (condition === null) {
          if (rows.length > 0) return false;
          continue;
        }
        if (rows.length === 0 || !matchWhere(relation.model, rows[0]!, condition)) return false;
        continue;
      }
      for (const [quantifier, inner] of Object.entries(condition as Row)) {
        const hits = rows.filter((candidate) => matchWhere(relation.model, candidate, inner));
        if (quantifier === 'some' && hits.length === 0) return false;
        else if (quantifier === 'none' && hits.length > 0) return false;
        else if (quantifier === 'every' && hits.length !== rows.length) return false;
        else if (!['some', 'none', 'every'].includes(quantifier)) unsupported(`list filter "${quantifier}"`);
      }
      continue;
    }
    if (!matchScalar(row[key], condition)) return false;
  }
  return true;
}

function orderValue(model: Model, row: Row, key: string, spec: unknown): [unknown, string] {
  if (typeof spec === 'string') return [comparable(row[key]), spec];
  const relation = RELATIONS[model][key];
  if (!relation || relation.kind !== 'one' || typeof spec !== 'object' || spec === null) {
    unsupported(`orderBy on "${key}"`);
  }
  const target = related(model, row, relation)[0];
  const [[innerKey, innerSpec]] = Object.entries(spec as Row);
  if (!target) return [null, String(innerSpec)];
  return orderValue(relation.model, target, innerKey!, innerSpec);
}

function sortRows(model: Model, rows: Row[], orderBy: unknown): Row[] {
  if (orderBy == null) return rows;
  const specs = asList(orderBy).flatMap((spec) => Object.entries(spec as Row));
  return [...rows].sort((a, b) => {
    for (const [key, spec] of specs) {
      const [left, direction] = orderValue(model, a, key, spec);
      const [right] = orderValue(model, b, key, spec);
      if (left === right) continue;
      // PostgreSQL default: NULLS LAST for ascending, NULLS FIRST for descending.
      if (left == null) return direction === 'desc' ? -1 : 1;
      if (right == null) return direction === 'desc' ? 1 : -1;
      const order = (left as number) < (right as number) ? -1 : 1;
      return direction === 'desc' ? -order : order;
    }
    return 0;
  });
}

type QueryArgs = {
  where?: unknown;
  select?: Row;
  include?: Row;
  orderBy?: unknown;
  skip?: number;
  take?: number;
  distinct?: unknown;
};

function projectRelation(model: Model, row: Row, key: string, args: unknown): unknown {
  const relation = RELATIONS[model][key];
  if (!relation) unsupported(`relation "${key}" on ${model}`);
  const nested = (args === true ? {} : args) as QueryArgs;
  if (relation.kind === 'one') {
    const target = related(model, row, relation)[0];
    return target ? project(relation.model, target, nested) : null;
  }
  return runQuery(relation.model, related(model, row, relation), nested);
}

function project(model: Model, row: Row, args: QueryArgs): Row {
  if (args.select && args.include) unsupported('select and include together');
  if (args.select) {
    const out: Row = {};
    for (const [key, value] of Object.entries(args.select)) {
      if (!value) continue;
      if (key === '_count') unsupported('_count');
      if (RELATIONS[model][key]) out[key] = projectRelation(model, row, key, value);
      else if (value === true) out[key] = row[key] ?? null;
      else unsupported(`select value for "${key}"`);
    }
    return out;
  }
  const out: Row = { ...row };
  for (const [key, value] of Object.entries(args.include ?? {})) {
    if (!value) continue;
    out[key] = projectRelation(model, row, key, value);
  }
  return out;
}

function runQuery(model: Model, rows: Row[], args: QueryArgs = {}): Row[] {
  if (args.distinct !== undefined) unsupported('distinct');
  const filtered = sortRows(
    model,
    rows.filter((row) => matchWhere(model, row, args.where)),
    args.orderBy,
  );
  const start = args.skip ?? 0;
  const window = args.take === undefined ? filtered.slice(start) : filtered.slice(start, start + args.take);
  return window.map((row) => project(model, row, args));
}

function delegate(model: Exclude<Model, 'empty'>) {
  return {
    findMany: async (args: QueryArgs = {}) => runQuery(model, rowsOf(model), args),
    findFirst: async (args: QueryArgs = {}) => runQuery(model, rowsOf(model), { ...args, take: 1 })[0] ?? null,
    findUnique: async (args: QueryArgs = {}) => runQuery(model, rowsOf(model), { ...args, take: 1 })[0] ?? null,
  };
}

/** Stand-in for `prisma` from `@/lib/db` covering only the public readers. */
export const readerPrisma = {
  event: delegate('event'),
  track: delegate('track'),
  session: delegate('session'),
  sessionSpeaker: delegate('sessionSpeaker'),
  embedConfig: delegate('embedConfig'),
  sessionPullQuote: delegate('sessionPullQuote'),
  // No fixture speaker is linked to an account, so no profile rows exist.
  userProfile: { findMany: async () => [] },
  // Empty tables the search reader queries alongside sessions and tracks.
  eventSponsor: { findMany: async () => [] },
  faqItem: { findMany: async () => [] },
  eventPolicy: { findMany: async () => [] },
};
