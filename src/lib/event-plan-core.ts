/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Production Hub plan-of-record helpers (#1363).
 *
 * Pure: of-record uniqueness, task supersession, section payload shape.
 * No Prisma / zod.
 */

export const EVENT_PLAN_DOCUMENT_KINDS = [
  'prospectus',
  'letter',
  'quote',
  'other',
] as const;
export type EventPlanDocumentKind = (typeof EVENT_PLAN_DOCUMENT_KINDS)[number];

export type PlanSectionTable = {
  headers: string[];
  rows: string[][];
};

export type PlanSectionPayload = {
  sectionNumber: string;
  title: string;
  prose: string;
  tables: PlanSectionTable[];
};

export type PlanFigureDependant = {
  kind: 'section' | 'task';
  id: string;
  label: string;
};

export type PlanFigureView = {
  id: string;
  key: string;
  label: string;
  value: number | null;
  unit: 'count' | 'cents';
  display: string;
  staleState: 'ok' | 'stale' | 'unacked';
  acknowledgedValue: number | null;
  acknowledgedDisplay: string;
  dependants: PlanFigureDependant[];
};

export type EventPlanViewModel = {
  id: string;
  name: string;
  revision: number;
  isOfRecord: boolean;
  ofRecordAt: string | null;
  ofRecordByClerkId: string | null;
  anchorAt: string | null;
  sourceKey: string | null;
  sections: Array<{
    id: string;
    sectionNumber: string;
    title: string;
    prose: string;
    tables: PlanSectionTable[];
  }>;
  figures: PlanFigureView[];
  documents: Array<{
    id: string;
    title: string;
    kind: string;
    url: string | null;
    notes: string | null;
    generatedAt: string;
  }>;
};

export type OpenWorkTaskLike = {
  id: string;
  supersededById?: string | null;
};

const MAX_SECTION_TITLE = 200;
const MAX_SECTION_PROSE = 80_000;
const MAX_TABLES = 40;
const MAX_TABLE_ROWS = 80;
const MAX_TABLE_COLS = 12;
const MAX_CELL = 2000;

export function isEventPlanDocumentKind(
  value: string | null | undefined
): value is EventPlanDocumentKind {
  return (
    typeof value === 'string' &&
    (EVENT_PLAN_DOCUMENT_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Open work hides superseded tasks; they stay readable when the caller
 * asks for the full set.
 */
export function filterOpenPlanTasks<T extends OpenWorkTaskLike>(
  tasks: readonly T[]
): T[] {
  return tasks.filter((t) => !t.supersededById);
}

/**
 * A task may be superseded by another task on the same project, not by itself.
 * Neither side may already be superseded (no chains, and no cycles, in v1).
 */
export function validateTaskSupersession(input: {
  taskId: string;
  successorId: string;
  tasks: readonly OpenWorkTaskLike[];
}): { ok: true } | { ok: false; error: string } {
  if (input.taskId === input.successorId) {
    return { ok: false, error: 'A task cannot supersede itself' };
  }
  const task = input.tasks.find((t) => t.id === input.taskId);
  const successor = input.tasks.find((t) => t.id === input.successorId);
  if (!task || !successor) {
    return { ok: false, error: 'Both tasks must belong to this project' };
  }
  if (successor.supersededById) {
    return {
      ok: false,
      error: 'The superseding task is itself superseded; pick the live successor',
    };
  }
  if (task.supersededById) {
    return {
      ok: false,
      error: 'This task is already superseded; pick the live task to supersede',
    };
  }
  return { ok: true };
}

/**
 * Membership-only check: `markingId` must refer to a plan in `plans`.
 * Does not enforce of-record uniqueness — the write path unsets other
 * of-record rows in the same transaction.
 */
export function ofRecordMarkIsLegal(
  plans: readonly { id: string; isOfRecord: boolean }[],
  markingId: string
): { ok: true } | { ok: false; error: string } {
  if (!plans.some((p) => p.id === markingId)) {
    return { ok: false, error: 'Plan not found on this event' };
  }
  return { ok: true };
}

export function parsePlanSectionTables(
  value: unknown
): { ok: true; tables: PlanSectionTable[] } | { ok: false; error: string } {
  if (value == null) return { ok: true, tables: [] };
  if (!Array.isArray(value)) {
    return { ok: false, error: 'Section tables must be an array' };
  }
  if (value.length > MAX_TABLES) {
    return { ok: false, error: `A section cannot exceed ${MAX_TABLES} tables` };
  }
  const tables: PlanSectionTable[] = [];
  for (let i = 0; i < value.length; i++) {
    const raw = value[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `Table ${i + 1}: expected an object` };
    }
    const row = raw as Record<string, unknown>;
    const headers = Array.isArray(row.headers)
      ? row.headers.map((h) => String(h ?? '').slice(0, MAX_CELL))
      : [];
    if (headers.length > MAX_TABLE_COLS) {
      return { ok: false, error: `Table ${i + 1}: too many columns` };
    }
    if (!Array.isArray(row.rows)) {
      return { ok: false, error: `Table ${i + 1}: rows must be an array` };
    }
    if (row.rows.length > MAX_TABLE_ROWS) {
      return { ok: false, error: `Table ${i + 1}: too many rows` };
    }
    const rows: string[][] = [];
    for (const r of row.rows) {
      if (!Array.isArray(r)) {
        return { ok: false, error: `Table ${i + 1}: each row must be an array` };
      }
      if (r.length > MAX_TABLE_COLS) {
        return { ok: false, error: `Table ${i + 1}: too many columns` };
      }
      rows.push(r.map((c) => String(c ?? '').slice(0, MAX_CELL)));
    }
    tables.push({ headers, rows });
  }
  return { ok: true, tables };
}

export function parsePlanSectionPayload(
  value: unknown
): { ok: true; section: PlanSectionPayload } | { ok: false; error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'Section must be an object' };
  }
  const row = value as Record<string, unknown>;
  const sectionNumber =
    typeof row.sectionNumber === 'string' ? row.sectionNumber.trim() : '';
  const title = typeof row.title === 'string' ? row.title.trim() : '';
  if (!sectionNumber || sectionNumber.length > 8) {
    return { ok: false, error: 'Section number is required (max 8 chars)' };
  }
  if (!title || title.length > MAX_SECTION_TITLE) {
    return {
      ok: false,
      error: `Section title is required (max ${MAX_SECTION_TITLE} chars)`,
    };
  }
  const prose = typeof row.prose === 'string' ? row.prose : '';
  if (prose.length > MAX_SECTION_PROSE) {
    return { ok: false, error: 'Section prose is too long' };
  }
  const tablesResult = parsePlanSectionTables(row.tables);
  if (!tablesResult.ok) return tablesResult;
  return {
    ok: true,
    section: {
      sectionNumber,
      title,
      prose,
      tables: tablesResult.tables,
    },
  };
}

export function parsePlanSectionsJson(
  value: unknown
): { ok: true; sections: PlanSectionPayload[] } | { ok: false; error: string } {
  if (value == null) return { ok: true, sections: [] };
  if (!Array.isArray(value)) {
    return { ok: false, error: 'Plan sections must be an array' };
  }
  const sections: PlanSectionPayload[] = [];
  for (let i = 0; i < value.length; i++) {
    const parsed = parsePlanSectionPayload(value[i]);
    if (!parsed.ok) {
      return { ok: false, error: `Section ${i + 1}: ${parsed.error}` };
    }
    sections.push(parsed.section);
  }
  return { ok: true, sections };
}
