/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure helpers for #787 WebinarJam registrant CSV → VirtualRegistration.
 * Free of Prisma so unit tests need no database. Reuses CSV splitting from
 * invite-lists (same quoted-field rules as organizer invite import).
 */

import { splitCsvLine } from '@/lib/invite-lists';

/** Target fields organizers can map CSV columns onto. */
export const WEBINAR_CSV_TARGET_FIELDS = [
  'email',
  'firstName',
  'lastName',
  'organization',
  'fullName',
  'ignore',
] as const;

export type WebinarCsvTargetField = (typeof WEBINAR_CSV_TARGET_FIELDS)[number];

/** Headers → target field (one header may map to one field; first wins on collision). */
export type WebinarCsvColumnMapping = Record<string, WebinarCsvTargetField>;

export type WebinarCsvRegistrant = {
  email: string;
  firstName: string;
  lastName: string;
  organization: string | null;
};

export type WebinarCsvMalformedRow = {
  lineNumber: number;
  reason: string;
  rawEmail?: string;
};

export type WebinarCsvMappedRow =
  | {
      status: 'ok';
      lineNumber: number;
      registrant: WebinarCsvRegistrant;
    }
  | {
      status: 'malformed';
      lineNumber: number;
      reason: string;
      rawEmail?: string;
    };

export type WebinarCsvParseResult =
  | {
      ok: true;
      headers: string[];
      /** 1-based data line numbers matching the original file (header is line 1). */
      rows: Array<{ lineNumber: number; cells: string[] }>;
    }
  | {
      ok: false;
      error: string;
      code:
        | 'empty'
        | 'too_large'
        | 'bad_encoding'
        | 'no_header'
        | 'no_data_rows';
    };

export type WebinarCsvImportAction = 'new' | 'update' | 'skip' | 'malformed';

export type WebinarCsvPlannedRow =
  | {
      action: 'new' | 'update' | 'skip';
      lineNumber: number;
      registrant: WebinarCsvRegistrant;
      existingId?: string;
      /** Why skip (duplicate in file / unchanged). */
      skipReason?: string;
    }
  | {
      action: 'malformed';
      lineNumber: number;
      reason: string;
      rawEmail?: string;
    };

export type WebinarCsvImportPlan = {
  rows: WebinarCsvPlannedRow[];
  counts: {
    new: number;
    updated: number;
    skipped: number;
    malformed: number;
    totalDataRows: number;
  };
  headers: string[];
  mapping: WebinarCsvColumnMapping;
  /** True when no header was recognized as email (mapping may still be fixed by user). */
  missingEmailColumn: boolean;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_CSV_CHARS = 2_000_000;
const NAME_MAX = 200;
const ORG_MAX = 300;

/** WebinarJam export + common spreadsheet aliases (normalized lowercase). */
const DEFAULT_ALIASES: Record<
  Exclude<WebinarCsvTargetField, 'ignore'>,
  string[]
> = {
  email: [
    'email',
    'e-mail',
    'email address',
    'emailaddress',
    'registrant email',
    'registrantemail',
    'user email',
    'attendee email',
  ],
  firstName: [
    'first name',
    'firstname',
    'first_name',
    'given name',
    'given_name',
    'fname',
  ],
  lastName: [
    'last name',
    'lastname',
    'last_name',
    'surname',
    'family name',
    'family_name',
    'lname',
  ],
  organization: [
    'organization',
    'organisation',
    'company',
    'company name',
    'company_name',
    'org',
    'employer',
  ],
  fullName: [
    'name',
    'full name',
    'full_name',
    'registrant name',
    'attendee name',
    'participant name',
  ],
};

export function normalizeWebinarEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidWebinarEmail(email: string): boolean {
  const n = normalizeWebinarEmail(email);
  return n.length > 0 && n.length <= 320 && EMAIL_RE.test(n);
}

function normalizeHeaderKey(header: string): string {
  return header.replace(/^\uFEFF/, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Detect binary / non-text payloads. Null bytes and a high ratio of
 * replacement characters indicate bad encoding for a CSV import.
 */
export function detectBadCsvEncoding(text: string): string | null {
  if (!text) return null;
  if (text.includes('\u0000')) {
    return 'File contains null bytes; expected UTF-8 CSV text.';
  }
  // U+FFFD appears when decoding invalid UTF-8 sequences as replacement chars.
  const sample = text.slice(0, 8_000);
  if (sample.length === 0) return null;
  let replacements = 0;
  for (const ch of sample) {
    if (ch === '\uFFFD') replacements += 1;
  }
  if (replacements >= 3 && replacements / sample.length > 0.01) {
    return 'File appears to use an unsupported encoding; re-export as UTF-8 CSV.';
  }
  return null;
}

/**
 * Parse CSV text into headers + data rows with original 1-based line numbers.
 * Strips UTF-8 BOM. Unknown/extra columns are kept (mapping decides ignore).
 */
export function parseWebinarCsvDocument(csvText: string): WebinarCsvParseResult {
  if (csvText == null || typeof csvText !== 'string') {
    return { ok: false, error: 'CSV is empty', code: 'empty' };
  }
  if (csvText.length > MAX_CSV_CHARS) {
    return {
      ok: false,
      error: 'CSV is too large (max ~2MB)',
      code: 'too_large',
    };
  }

  const encodingError = detectBadCsvEncoding(csvText);
  if (encodingError) {
    return { ok: false, error: encodingError, code: 'bad_encoding' };
  }

  const text = csvText.replace(/^\uFEFF/, '').trim();
  if (!text) {
    return { ok: false, error: 'CSV is empty', code: 'empty' };
  }

  // Preserve blank lines for accurate line numbers: split on \n after \r\n normalize.
  const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const nonEmptyIndexes: number[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (rawLines[i]!.trim().length > 0) nonEmptyIndexes.push(i);
  }
  if (nonEmptyIndexes.length === 0) {
    return { ok: false, error: 'CSV is empty', code: 'empty' };
  }

  const headerLineIndex = nonEmptyIndexes[0]!;
  const headerLine = rawLines[headerLineIndex]!;
  const headers = splitCsvLine(headerLine).map((h) =>
    h.replace(/^\uFEFF/, '').trim()
  );
  if (headers.length === 0 || headers.every((h) => !h)) {
    return {
      ok: false,
      error: 'CSV header row is missing',
      code: 'no_header',
    };
  }

  const rows: Array<{ lineNumber: number; cells: string[] }> = [];
  for (let i = 1; i < nonEmptyIndexes.length; i++) {
    const idx = nonEmptyIndexes[i]!;
    const line = rawLines[idx]!;
    rows.push({
      lineNumber: idx + 1, // 1-based in original file
      cells: splitCsvLine(line).map((c) => c.trim()),
    });
  }

  if (rows.length === 0) {
    return {
      ok: false,
      error: 'CSV has a header but no data rows',
      code: 'no_data_rows',
    };
  }

  return { ok: true, headers, rows };
}

/**
 * Suggest a column mapping for WebinarJam-style exports.
 * Unknown headers default to `ignore` (not fatal).
 */
export function suggestWebinarColumnMapping(
  headers: string[]
): WebinarCsvColumnMapping {
  const mapping: WebinarCsvColumnMapping = {};
  const claimed = new Set<Exclude<WebinarCsvTargetField, 'ignore'>>();

  for (const header of headers) {
    const key = normalizeHeaderKey(header);
    let matched: Exclude<WebinarCsvTargetField, 'ignore'> | null = null;
    for (const field of Object.keys(DEFAULT_ALIASES) as Array<
      Exclude<WebinarCsvTargetField, 'ignore'>
    >) {
      if (claimed.has(field)) continue;
      if (DEFAULT_ALIASES[field].includes(key)) {
        matched = field;
        break;
      }
    }
    if (matched) {
      mapping[header] = matched;
      claimed.add(matched);
    } else {
      mapping[header] = 'ignore';
    }
  }

  // Prefer explicit first/last over fullName when both exist.
  if (claimed.has('firstName') && claimed.has('lastName')) {
    for (const [h, f] of Object.entries(mapping)) {
      if (f === 'fullName') mapping[h] = 'ignore';
    }
  }

  return mapping;
}

export function mappingHasEmailColumn(mapping: WebinarCsvColumnMapping): boolean {
  return Object.values(mapping).includes('email');
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function splitFullName(full: string): { firstName: string; lastName: string } {
  const cleaned = full.trim().replace(/\s+/g, ' ');
  if (!cleaned) return { firstName: '', lastName: '' };
  const space = cleaned.indexOf(' ');
  if (space < 0) return { firstName: cleaned, lastName: '' };
  return {
    firstName: cleaned.slice(0, space),
    lastName: cleaned.slice(space + 1),
  };
}

/**
 * Apply column mapping to parsed rows. Malformed rows keep line numbers.
 * Within-file email duplicates: first wins; later rows still map as ok
 * (plan step marks them skip).
 */
export function mapWebinarCsvRows(
  headers: string[],
  rows: Array<{ lineNumber: number; cells: string[] }>,
  mapping: WebinarCsvColumnMapping
): WebinarCsvMappedRow[] {
  const headerIndex = new Map<string, number>();
  headers.forEach((h, i) => headerIndex.set(h, i));

  const fieldToHeader = new Map<WebinarCsvTargetField, string>();
  for (const [header, field] of Object.entries(mapping)) {
    if (field === 'ignore') continue;
    if (!fieldToHeader.has(field)) fieldToHeader.set(field, header);
  }

  const readField = (
    cells: string[],
    field: WebinarCsvTargetField
  ): string => {
    const header = fieldToHeader.get(field);
    if (!header) return '';
    const idx = headerIndex.get(header);
    if (idx == null) return '';
    return (cells[idx] ?? '').trim();
  };

  const out: WebinarCsvMappedRow[] = [];
  for (const row of rows) {
    const rawEmail = readField(row.cells, 'email');
    if (!rawEmail) {
      out.push({
        status: 'malformed',
        lineNumber: row.lineNumber,
        reason: 'Missing email',
      });
      continue;
    }
    if (!isValidWebinarEmail(rawEmail)) {
      out.push({
        status: 'malformed',
        lineNumber: row.lineNumber,
        reason: 'Invalid email',
        rawEmail: rawEmail.slice(0, 120),
      });
      continue;
    }

    let firstName = clip(readField(row.cells, 'firstName'), NAME_MAX);
    let lastName = clip(readField(row.cells, 'lastName'), NAME_MAX);
    const fullName = readField(row.cells, 'fullName');
    if ((!firstName || !lastName) && fullName) {
      const split = splitFullName(fullName);
      if (!firstName) firstName = clip(split.firstName, NAME_MAX);
      if (!lastName) lastName = clip(split.lastName, NAME_MAX);
    }

    // Schema requires non-null strings; empty names are allowed as "".
    if (!firstName && !lastName) {
      const local = normalizeWebinarEmail(rawEmail).split('@')[0] || 'Registrant';
      firstName = clip(local, NAME_MAX);
      lastName = '';
    } else if (!firstName) {
      firstName = lastName;
      lastName = '';
    }

    const orgRaw = readField(row.cells, 'organization');
    out.push({
      status: 'ok',
      lineNumber: row.lineNumber,
      registrant: {
        email: normalizeWebinarEmail(rawEmail),
        firstName,
        lastName,
        organization: orgRaw ? clip(orgRaw, ORG_MAX) : null,
      },
    });
  }
  return out;
}

export type ExistingVirtualRegistrant = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  organization: string | null;
};

function registrantUnchanged(
  existing: ExistingVirtualRegistrant,
  next: WebinarCsvRegistrant
): boolean {
  const orgA = (existing.organization ?? '').trim();
  const orgB = (next.organization ?? '').trim();
  return (
    existing.firstName.trim() === next.firstName.trim() &&
    existing.lastName.trim() === next.lastName.trim() &&
    orgA === orgB
  );
}

/**
 * Build an import plan: new / update / skip / malformed with counts.
 * Upsert key is normalized email (matches @@unique [virtualSessionId, email]).
 * Re-importing an identical file is all skips (no-ops).
 */
export function planWebinarCsvImport(input: {
  headers: string[];
  mapping: WebinarCsvColumnMapping;
  mappedRows: WebinarCsvMappedRow[];
  existing: ExistingVirtualRegistrant[];
}): WebinarCsvImportPlan {
  const existingByEmail = new Map<string, ExistingVirtualRegistrant>();
  for (const row of input.existing) {
    existingByEmail.set(normalizeWebinarEmail(row.email), row);
  }

  const seenInFile = new Set<string>();
  const planned: WebinarCsvPlannedRow[] = [];
  let newCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let malformedCount = 0;

  for (const mapped of input.mappedRows) {
    if (mapped.status === 'malformed') {
      malformedCount += 1;
      planned.push({
        action: 'malformed',
        lineNumber: mapped.lineNumber,
        reason: mapped.reason,
        rawEmail: mapped.rawEmail,
      });
      continue;
    }

    const { registrant, lineNumber } = mapped;
    if (seenInFile.has(registrant.email)) {
      skippedCount += 1;
      planned.push({
        action: 'skip',
        lineNumber,
        registrant,
        skipReason: 'duplicate_in_file',
      });
      continue;
    }
    seenInFile.add(registrant.email);

    const existing = existingByEmail.get(registrant.email);
    if (!existing) {
      newCount += 1;
      planned.push({ action: 'new', lineNumber, registrant });
      continue;
    }

    if (registrantUnchanged(existing, registrant)) {
      skippedCount += 1;
      planned.push({
        action: 'skip',
        lineNumber,
        registrant,
        existingId: existing.id,
        skipReason: 'unchanged',
      });
      continue;
    }

    updatedCount += 1;
    planned.push({
      action: 'update',
      lineNumber,
      registrant,
      existingId: existing.id,
    });
  }

  return {
    rows: planned,
    counts: {
      new: newCount,
      updated: updatedCount,
      skipped: skippedCount,
      malformed: malformedCount,
      totalDataRows: input.mappedRows.length,
    },
    headers: input.headers,
    mapping: input.mapping,
    missingEmailColumn: !mappingHasEmailColumn(input.mapping),
  };
}

/**
 * End-to-end pure path: parse → map → plan (for tests and server actions).
 */
export function buildWebinarCsvImportPlan(input: {
  csvText: string;
  existing: ExistingVirtualRegistrant[];
  mapping?: WebinarCsvColumnMapping | null;
}):
  | { ok: true; plan: WebinarCsvImportPlan }
  | { ok: false; error: string; code: string } {
  const parsed = parseWebinarCsvDocument(input.csvText);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error, code: parsed.code };
  }

  const mapping =
    input.mapping && Object.keys(input.mapping).length > 0
      ? input.mapping
      : suggestWebinarColumnMapping(parsed.headers);

  // If user mapping omitted email and defaults also fail, still plan so UI can
  // show missing-email + all rows malformed rather than hard-fail only on commit.
  const mappedRows = mapWebinarCsvRows(parsed.headers, parsed.rows, mapping);
  const plan = planWebinarCsvImport({
    headers: parsed.headers,
    mapping,
    mappedRows,
    existing: input.existing,
  });

  if (plan.missingEmailColumn) {
    return {
      ok: false,
      error:
        'No email column found. Map a column to Email (WebinarJam exports use "Email").',
      code: 'missing_email_column',
    };
  }

  return { ok: true, plan };
}

export function webinarCsvTargetFieldLabel(field: WebinarCsvTargetField): string {
  switch (field) {
    case 'email':
      return 'Email';
    case 'firstName':
      return 'First name';
    case 'lastName':
      return 'Last name';
    case 'organization':
      return 'Organization';
    case 'fullName':
      return 'Full name (split)';
    case 'ignore':
      return 'Ignore';
    default:
      return field;
  }
}
