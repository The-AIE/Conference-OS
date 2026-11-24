/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Parser for the one legacy organizer plan (#1363, #291).
 *
 * Pinned to that plan, not generic:
 * - `dueOffsetFromGate` stamps absolute calendar days (14, 15 and 16 September
 *   2026, 1 October 2026, 27 November 2026, 1 December 2026, 31 March 2027),
 *   fills a missing year with `month <= 3 ? 2027 : 2026` (0-based month), and
 *   defaults `now` to 2026-08-10. A different anchor changes the offsets these
 *   produce but not the calendar days, so passing the anchor in would not make
 *   the parser reusable.
 * - `defaultOrganizerPlanFigureSpecs()` hard-codes this plan's rooms and
 *   section numbers.
 *
 * Organizers never hit this at request time: `scripts/gen-sample-playbook.ts`
 * bakes its output into `src/lib/sample-playbook.json`, and projects reapply
 * those offsets to their own event start. Only the legacy template id still
 * pins 2027-04-18.
 *
 * Known limit: derive gate dates relative to the event start instead of
 * absolute 2026/2027 days.
 *
 * Pure: an HTML string in, sections and tasks out. No Prisma, no filesystem.
 */

import {
  defaultOrganizerPlanFigureSpecs,
  type FigureBinding,
} from './event-plan-figure-core';
import type { PlanSectionPayload, PlanSectionTable } from './event-plan-core';
import {
  anchorUtcMidnight,
  type ProjectTemplateItem,
} from './project-template-core';
import type { ProjectTaskPriorityValue } from './project-task-core';

// Stored in existing databases: project templateId, plan sourceKey, and the
// anchor those due offsets were computed from. The export names say legacy.
// The literals must stay byte-identical, or existing projects lose their
// template match and their due dates shift (#291).

/** Persisted in existing databases; do not change. */
export const LEGACY_ORGANIZER_PLAN_EVENT_START = '2027-04-18';
/** Persisted in existing databases; do not change. */
export const LEGACY_ORGANIZER_PLAN_PLAYBOOK_ID = 'playbook-ata-2027';
/** Persisted in existing databases; do not change. */
export const LEGACY_ORGANIZER_PLAN_SOURCE_KEY = 'ata-2027-organizer-plan'; // gitleaks:allow

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 4000;

const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

export type ImportedPlanTask = {
  sourceNumber: number;
  title: string;
  description: string;
  owner: string;
  gate: string;
  statusLabel: string;
  source: string;
  milestone: string;
  sectionNumber: string | null;
  dueOffsetDays: number;
  priority: ProjectTaskPriorityValue;
  taskStatus: 'TODO' | 'BLOCKED' | 'DONE';
  /** When this row is an earlier duplicate of a later sourceNumber, the later number. */
  supersededBySourceNumber: number | null;
};

export type ImportedOrganizerPlan = {
  title: string;
  theme: string;
  eventStart: string;
  sections: PlanSectionPayload[];
  tasks: ImportedPlanTask[];
  figures: Array<{
    key: string;
    label: string;
    binding: FigureBinding;
    sectionNumbers: string[];
  }>;
};

function decodeEntities(value: string): string {
  // &amp; must decode last: decoding it first turns a double-escaped
  // &amp;lt; into &lt; and then, on the next line, into a live <.
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&ndash;/gi, '–')
    .replace(/&mdash;/gi, '—')
    .replace(/&sect;/gi, '§')
    .replace(/&amp;/gi, '&');
}

function stripTags(html: string): string {
  const withBreaks = html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|h3|tr|td)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return decodeEntities(withBreaks)
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function splitSections(html: string): string[] {
  const out: string[] = [];
  const re = /<section\b[^>]*>([\s\S]*?)<\/section>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    out.push(m[1] ?? '');
  }
  return out;
}

function parseSectionMeta(body: string): { number: string; title: string } | null {
  const num = body.match(/class="secno"[^>]*>([^<]+)</i);
  const title = body.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
  if (!num || !title) return null;
  const sectionNumber = stripTags(num[1] ?? '').padStart(2, '0').slice(0, 8);
  const heading = stripTags(title[1] ?? '').slice(0, 200);
  if (!sectionNumber || !heading) return null;
  return { number: sectionNumber, title: heading };
}

function parseHtmlTable(tableHtml: string): PlanSectionTable {
  const rows: string[][] = [];
  let headers: string[] = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr: RegExpExecArray | null;
  let first = true;
  while ((tr = trRe.exec(tableHtml))) {
    const cells: string[] = [];
    const cellRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let cell: RegExpExecArray | null;
    while ((cell = cellRe.exec(tr[1] ?? ''))) {
      cells.push(stripTags(cell[1] ?? ''));
    }
    if (cells.length === 0) continue;
    const isGroup = /class="grp"/i.test(tr[0] ?? '');
    if (isGroup) continue;
    if (first && /<th\b/i.test(tr[1] ?? '')) {
      headers = cells;
      first = false;
      continue;
    }
    first = false;
    rows.push(cells);
  }
  return { headers, rows };
}

function extractTables(html: string): PlanSectionTable[] {
  const tables: PlanSectionTable[] = [];
  const re = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const parsed = parseHtmlTable(m[1] ?? '');
    if (parsed.rows.length === 0 && parsed.headers.length === 0) continue;
    tables.push(parsed);
  }
  return tables;
}

function extractProse(html: string): string {
  const withoutTables = html.replace(/<table\b[\s\S]*?<\/table>/gi, '');
  const chunks: string[] = [];
  // `div class="note"` cannot go in this alternation: `\1` would require a
  // closing tag of `</div class="note">`, which never matches. Note-div
  // prose is picked up via the inner `<p>` (or h3/li) instead.
  const blockRe = /<(p|h3|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(withoutTables))) {
    const text = stripTags(m[2] ?? '');
    if (text && !/^\d+$/.test(text)) chunks.push(text);
  }
  return chunks.join('\n\n').slice(0, 80_000);
}

function sectionNumberFromSource(source: string): string | null {
  const m = source.match(/§\s*(\d{1,2})/);
  if (!m) return null;
  return m[1]!.padStart(2, '0');
}

function utcDay(year: number, monthIndex: number, day: number): Date {
  return new Date(Date.UTC(year, monthIndex, day));
}

function offsetFromAnchor(due: Date, anchor: Date): number {
  return Math.round((due.getTime() - anchor.getTime()) / MS_PER_DAY);
}

function lastDayOfMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function parseMonthToken(token: string): number | null {
  const key = token.toLowerCase().replace(/\./g, '');
  return MONTHS[key] ?? null;
}

/**
 * Map a gate string ("15 September", "Oct 2026", "Before CFP") to a due
 * offset against `eventStart`. The plan's hard-coded gates, and month names
 * without a year, resolve to absolute 2026/2027 days (see the module comment);
 * a gate with an explicit year ("May 2029") keeps that year. ISO gates use the
 * date written. Fixed offsets: CFP gates -120, ticket gates -180, `post-event` +30, anything unrecognized
 * -90 so it stays on the runway instead of collapsing onto event day.
 */
export function dueOffsetFromGate(
  gate: string,
  eventStart: Date,
  now: Date = utcDay(2026, 7, 10)
): number {
  const raw = decodeEntities(gate).replace(/\s+/g, ' ').trim();
  const lower = raw.toLowerCase();

  if (!raw || raw === '—' || raw === '-' || raw === 'gate') {
    return -90;
  }

  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const d = utcDay(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return offsetFromAnchor(d, eventStart);
  }

  // Explicit calendar examples from the original plan document and issue.
  if (
    /15 september|sep(?:t(?:ember)?)? 15|sept 15/.test(lower) &&
    !/before/.test(lower)
  ) {
    return offsetFromAnchor(utcDay(2026, 8, 15), eventStart);
  }
  if (/before sep(?:t(?:ember)?)? 15|before 15 september/.test(lower)) {
    return offsetFromAnchor(utcDay(2026, 8, 14), eventStart);
  }
  if (/after sep(?:t(?:ember)?)? 15|right after sep/.test(lower)) {
    return offsetFromAnchor(utcDay(2026, 8, 16), eventStart);
  }
  if (/before cfp closes|close cfp|post-cfp/.test(lower)) {
    return -120;
  }
  if (/before cfp|before 2027 cfp/.test(lower)) {
    return offsetFromAnchor(utcDay(2026, 9, 1), eventStart);
  }
  if (
    /before (?:tier 1|on-sale|tickets? open|the ticket build)/.test(lower)
  ) {
    return -180;
  }
  if (/before april/.test(lower)) {
    return offsetFromAnchor(utcDay(2027, 2, 31), eventStart);
  }
  if (
    /before (?:contract|prospectus|release|brief|launch|purchase|marketing)/.test(
      lower
    )
  ) {
    return offsetFromAnchor(utcDay(2026, 8, 14), eventStart);
  }
  if (/post-event/.test(lower)) {
    return 30;
  }
  if (/this week|overdue|this month/.test(lower)) {
    return offsetFromAnchor(now, eventStart);
  }
  if (/nov 27/.test(lower)) {
    return offsetFromAnchor(utcDay(2026, 10, 27), eventStart);
  }
  if (/dec 1\b/.test(lower)) {
    return offsetFromAnchor(utcDay(2026, 11, 1), eventStart);
  }

  const range = raw.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s*[–\-—]+\s*(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?/i
  );
  if (range) {
    const endMonth = parseMonthToken(range[2] ?? '');
    const year = range[3]
      ? Number(range[3])
      : endMonth != null && endMonth <= 3
        ? 2027
        : 2026;
    if (endMonth != null) {
      const day = Math.min(15, lastDayOfMonth(year, endMonth));
      return offsetFromAnchor(utcDay(year, endMonth, day), eventStart);
    }
  }

  const monthYear = raw.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?(?:\s+(\d{4}))?\b/i
  );
  if (monthYear) {
    const month = parseMonthToken(monthYear[1] ?? '');
    if (month != null) {
      const year = monthYear[2]
        ? Number(monthYear[2])
        : month <= 3
          ? 2027
          : 2026;
      const monthStart = monthYear.index ?? 0;
      const monthToken = monthYear[1] ?? '';
      const before = raw.slice(0, monthStart);
      const after = raw.slice(monthStart + monthToken.length);
      const dayBefore = before.match(/(?:^|[\s,])(\d{1,2})\s*$/);
      // Optional period after an abbreviated month ("Oct. 15"), then a day.
      // `(?!\\d)` keeps "October 2026" from contributing day 20.
      const dayAfter = after.match(/^\.?\s+(\d{1,2})(?!\d)/);
      const dayToken = dayBefore?.[1] ?? dayAfter?.[1];
      const day = dayToken ? Number(dayToken) : 15;
      const clamped = Math.min(Math.max(day, 1), lastDayOfMonth(year, month));
      return offsetFromAnchor(utcDay(year, month, clamped), eventStart);
    }
  }

  return -90;
}

function truncateTitle(full: string): { title: string; rest: string } {
  const text = full.replace(/\s+/g, ' ').trim();
  if (text.length <= MAX_TITLE) return { title: text, rest: '' };
  const sentence = text.split(/(?<=[.!?])\s+/)[0] ?? text;
  if (sentence.length > 0 && sentence.length <= MAX_TITLE) {
    return { title: sentence, rest: text.slice(sentence.length).trim() };
  }
  const cut = text.slice(0, MAX_TITLE);
  const sp = cut.lastIndexOf(' ');
  const title = (sp > 40 ? cut.slice(0, sp) : cut).trim();
  return { title, rest: text.slice(title.length).trim() };
}

function pillStatus(statusHtml: string): {
  label: string;
  taskStatus: ImportedPlanTask['taskStatus'];
  priority: ProjectTaskPriorityValue;
} {
  const label = stripTags(statusHtml).slice(0, 80) || 'open';
  const cls = statusHtml.match(/class="pill\s+([^"]+)"/i)?.[1] ?? '';
  if (/\bp-done\b/.test(cls) || /^done\b/i.test(label)) {
    return { label, taskStatus: 'DONE', priority: 'MEDIUM' };
  }
  if (/\bp-block\b/.test(cls) || /block|overdue|hard date|gates/i.test(label)) {
    return { label, taskStatus: 'BLOCKED', priority: 'HIGH' };
  }
  if (/hard date|blocking|overdue|decide/i.test(label)) {
    return { label, taskStatus: 'TODO', priority: 'HIGH' };
  }
  return { label, taskStatus: 'TODO', priority: 'MEDIUM' };
}

function parseMasterTaskTable(
  sectionHtml: string,
  eventStart: Date
): ImportedPlanTask[] {
  const tableMatch = sectionHtml.match(/<table\b[^>]*>([\s\S]*?)<\/table>/i);
  if (!tableMatch) return [];
  const body = tableMatch[1] ?? '';
  const tasks: ImportedPlanTask[] = [];
  let milestone = 'Program';
  const trRe = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
  let tr: RegExpExecArray | null;
  while ((tr = trRe.exec(body))) {
    const attrs = tr[1] ?? '';
    const inner = tr[2] ?? '';
    if (/\bgrp\b/.test(attrs) || /class="grp"/i.test(tr[0] ?? '')) {
      const label = stripTags(inner);
      if (label) milestone = label.slice(0, 160);
      continue;
    }
    const cells: string[] = [];
    const cellRe = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let cell: RegExpExecArray | null;
    while ((cell = cellRe.exec(inner))) {
      cells.push(cell[1] ?? '');
    }
    if (cells.length < 5) continue;
    const num = Number(stripTags(cells[0] ?? '').replace(/[^\d]/g, ''));
    if (!Number.isInteger(num) || num < 1) continue;
    const fullText = stripTags(cells[1] ?? '');
    if (!fullText) continue;
    const { title, rest } = truncateTitle(fullText);
    const owner = stripTags(cells[2] ?? '').slice(0, 120);
    const gate = stripTags(cells[3] ?? '');
    const status = pillStatus(cells[4] ?? '');
    const source = stripTags(cells[5] ?? '');
    const extra = [rest, owner ? `Owner: ${owner}` : '', gate ? `Gate: ${gate}` : '', source ? `Source: ${source}` : '']
      .filter(Boolean)
      .join('\n');
    tasks.push({
      sourceNumber: num,
      title,
      description: extra.slice(0, MAX_DESCRIPTION),
      owner,
      gate,
      statusLabel: status.label,
      source,
      milestone,
      sectionNumber: sectionNumberFromSource(source),
      dueOffsetDays: dueOffsetFromGate(gate, eventStart),
      priority: status.priority,
      taskStatus: status.taskStatus,
      supersededBySourceNumber: null,
    });
  }
  return markSupersededDuplicates(tasks);
}

function markSupersededDuplicates(tasks: ImportedPlanTask[]): ImportedPlanTask[] {
  const lastIndexByNumber = new Map<number, number>();
  tasks.forEach((t, i) => lastIndexByNumber.set(t.sourceNumber, i));
  return tasks.map((t, i) => {
    const last = lastIndexByNumber.get(t.sourceNumber);
    if (last != null && last !== i) {
      return { ...t, supersededBySourceNumber: t.sourceNumber };
    }
    return t;
  });
}

function isMasterTaskSection(meta: { number: string; title: string }): boolean {
  return meta.number === '14' || /master task/i.test(meta.title);
}

/**
 * Read the one legacy organizer plan, anchored at
 * `LEGACY_ORGANIZER_PLAN_EVENT_START`. Not reusable for another event year;
 * see the module comment.
 */
export function parseOrganizerPlan(
  html: string
): { ok: true; plan: ImportedOrganizerPlan } | { ok: false; error: string } {
  if (typeof html !== 'string' || html.length < 200) {
    return { ok: false, error: 'Organizer plan HTML is missing or too short' };
  }
  const anchor = anchorUtcMidnight(LEGACY_ORGANIZER_PLAN_EVENT_START);
  if (!anchor) {
    return { ok: false, error: 'Organizer plan event start is not a valid date' };
  }

  const title =
    stripTags(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? '') ||
    'Organizer plan';
  const theme = stripTags(html.match(/class="theme"[^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '');

  const sections: PlanSectionPayload[] = [];
  let tasks: ImportedPlanTask[] = [];
  let sawMasterTaskSection = false;

  for (const body of splitSections(html)) {
    const meta = parseSectionMeta(body);
    if (!meta) continue;
    const master = isMasterTaskSection(meta);
    if (master) {
      if (sawMasterTaskSection) {
        return {
          ok: false,
          error:
            'Multiple master-task sections found; the organizer plan must have exactly one',
        };
      }
      sawMasterTaskSection = true;
      tasks = parseMasterTaskTable(body, anchor);
    }
    const tables = master ? [] : extractTables(body);
    const prose = extractProse(body);
    sections.push({
      sectionNumber: meta.number,
      title: meta.title,
      prose,
      tables,
    });
  }

  if (sections.length === 0) {
    return { ok: false, error: 'No plan sections found in the HTML' };
  }
  if (tasks.length === 0) {
    return { ok: false, error: 'No master-list tasks found in the HTML' };
  }

  return {
    ok: true,
    plan: {
      title,
      theme,
      eventStart: LEGACY_ORGANIZER_PLAN_EVENT_START,
      sections,
      tasks,
      figures: defaultOrganizerPlanFigureSpecs(),
    },
  };
}

export function importedTasksToTemplateItems(
  tasks: readonly ImportedPlanTask[]
): ProjectTemplateItem[] {
  return tasks
    .filter((t) => t.supersededBySourceNumber == null)
    .map((t) => {
      const item: ProjectTemplateItem = {
        title: t.title,
        dueOffsetDays: t.dueOffsetDays,
        milestone: t.milestone,
        priority: t.priority,
        ...(t.description ? { description: t.description } : {}),
        ...(t.sectionNumber ? { sectionNumber: t.sectionNumber } : {}),
        ...(t.sourceNumber ? { sourceNumber: t.sourceNumber } : {}),
      };
      return item;
    });
}
