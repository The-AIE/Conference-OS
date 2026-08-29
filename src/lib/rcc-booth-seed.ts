/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Pure parsing/grouping helpers for the Raleigh Convention Center booth
 * inventory seed (#287). Free of Prisma so unit tests need no database;
 * `scripts/seed-rcc-booths.ts` is the only caller that touches the DB.
 *
 * Source: prisma/seed-data/rcc-booth-inventory.csv (columns
 * booth,floor,zone,status,note) derived from the real RCC 2025 expo floor
 * plan. Reuses the same quoted-field CSV splitter as organizer invite
 * import (`splitCsvLine`) rather than a new parser.
 */

import { splitCsvLine } from '@/lib/invite-lists';

const RCC_BOOTH_CSV_HEADER = ['booth', 'floor', 'zone', 'status', 'note'] as const;

export type RccBoothStatus = 'active' | 'retired-prior-vintage';

export type RccBoothRow = {
  /** 1-based line number in the source file, header is line 1. */
  lineNumber: number;
  boothNumber: string;
  floor: number;
  zone: string;
  status: RccBoothStatus;
  note: string | null;
};

export type RccBoothCsvMalformedRow = {
  lineNumber: number;
  reason: string;
};

export type RccBoothCsvParseResult = {
  rows: RccBoothRow[];
  malformed: RccBoothCsvMalformedRow[];
};

function isKnownStatus(value: string): value is RccBoothStatus {
  return value === 'active' || value === 'retired-prior-vintage';
}

/**
 * `splitCsvLine` (shared with organizer invite import) silently closes an
 * unterminated quoted field at end-of-line instead of erroring — a `"note`
 * with no closing quote just becomes the field value `note`, and if that
 * happens to land on the header row it can even pass the header-shape
 * check by accident. Re-scan the line ourselves, using the exact same
 * quote/escape state machine, and report whether it ends mid-quote so
 * callers can fail closed instead of silently accepting a line whose
 * field boundaries were never actually well-formed.
 */
function endsInsideQuotedField(line: string): boolean {
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = false;
        }
      }
    } else if (ch === '"') {
      inQuotes = true;
    }
  }
  return inQuotes;
}

/**
 * Parse the RCC booth CSV. Blank lines are skipped; any row that fails to
 * parse cleanly is reported in `malformed` (by line number) rather than
 * thrown, so one bad row does not stop the whole file from seeding.
 *
 * Fails closed on the file shape: a missing/wrong header, or any duplicate
 * booth number (a physical booth number must be unique across the whole
 * venue regardless of floor), reports every affected line as malformed
 * rather than silently accepting it — a real (albeit unlikely) booth
 * number collision would otherwise leave one `VenueBooth` row with no
 * `BoothSpace` ever pointing back to it (see `seed-rcc-booths.ts`'s
 * `eventId_boothNumber` uniqueness).
 */
export function parseRccBoothCsv(csvText: string): RccBoothCsvParseResult {
  const lines = csvText.split(/\r?\n/);
  const headerLine = lines[0] ?? '';
  const malformed: RccBoothCsvMalformedRow[] = [];

  if (endsInsideQuotedField(headerLine)) {
    return {
      rows: [],
      malformed: [
        {
          lineNumber: 1,
          reason: `Header row has an unterminated quoted field: "${headerLine}".`,
        },
      ],
    };
  }

  const headerFields = splitCsvLine(headerLine).map((f) => f.trim());
  const headerOk =
    headerFields.length === RCC_BOOTH_CSV_HEADER.length &&
    headerFields.every((f, i) => f === RCC_BOOTH_CSV_HEADER[i]);
  if (!headerOk) {
    return {
      rows: [],
      malformed: [
        {
          lineNumber: 1,
          reason: `Expected header "${RCC_BOOTH_CSV_HEADER.join(',')}", got "${headerLine}".`,
        },
      ],
    };
  }

  const parsed: RccBoothRow[] = [];
  const seenAtLine = new Map<string, number>();

  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (lineNumber === 1) return; // header, already validated above
    if (!line.trim()) return; // blank trailing line

    if (endsInsideQuotedField(line)) {
      malformed.push({ lineNumber, reason: 'Unterminated quoted field.' });
      return;
    }

    const fields = splitCsvLine(line);
    if (fields.length !== RCC_BOOTH_CSV_HEADER.length) {
      malformed.push({
        lineNumber,
        reason: `Expected ${RCC_BOOTH_CSV_HEADER.length} columns, got ${fields.length}.`,
      });
      return;
    }

    const [boothRaw, floorRaw, zoneRaw, statusRaw, noteRaw] = fields as [
      string,
      string,
      string,
      string,
      string,
    ];
    const boothNumber = boothRaw.trim();
    const floorTrimmed = floorRaw.trim();
    const zone = zoneRaw.trim();
    const status = statusRaw.trim();
    const note = noteRaw.trim();

    if (!boothNumber) {
      malformed.push({ lineNumber, reason: 'Missing booth number.' });
      return;
    }
    if (!floorTrimmed) {
      malformed.push({ lineNumber, reason: 'Missing floor.' });
      return;
    }
    const floor = Number(floorTrimmed);
    if (!Number.isFinite(floor)) {
      malformed.push({ lineNumber, reason: `Invalid floor "${floorRaw}".` });
      return;
    }
    if (!zone) {
      malformed.push({ lineNumber, reason: 'Missing zone.' });
      return;
    }
    if (!isKnownStatus(status)) {
      malformed.push({ lineNumber, reason: `Unknown status "${statusRaw}".` });
      return;
    }

    const priorLine = seenAtLine.get(boothNumber);
    if (priorLine !== undefined) {
      malformed.push({
        lineNumber,
        reason: `Duplicate booth number "${boothNumber}" (first seen on line ${priorLine}).`,
      });
      return;
    }
    seenAtLine.set(boothNumber, lineNumber);

    parsed.push({
      lineNumber,
      boothNumber,
      floor,
      zone,
      status,
      note: note || null,
    });
  });

  return { rows: parsed, malformed };
}

/** Sellable/current-layout rows (`status: active` in the CSV). */
export function activeRccBoothRows(rows: RccBoothRow[]): RccBoothRow[] {
  return rows.filter((r) => r.status === 'active');
}

export function retiredRccBoothRows(rows: RccBoothRow[]): RccBoothRow[] {
  return rows.filter((r) => r.status === 'retired-prior-vintage');
}

/** Group rows by floor, preserving source (CSV) order within each floor. */
export function groupRccBoothsByFloor(rows: RccBoothRow[]): Map<number, RccBoothRow[]> {
  const byFloor = new Map<number, RccBoothRow[]>();
  for (const row of rows) {
    const list = byFloor.get(row.floor);
    if (list) {
      list.push(row);
    } else {
      byFloor.set(row.floor, [row]);
    }
  }
  return byFloor;
}

/** Human-readable BoothSpace.notes value combining zone + optional source note. */
export function rccBoothNotes(row: RccBoothRow): string {
  return row.note ? `${row.zone} — ${row.note}` : row.zone;
}

/** Same unknown-size fallback `planVenueBoothInstantiation` uses. Size data is #992 Gap 1, out of scope. */
export const RCC_UNKNOWN_SIZE_LABEL = '10x10';

export type RccBoothSpaceStatus = 'AVAILABLE' | 'RETIRED';

export type RccBoothDesiredRow = {
  boothNumber: string;
  floor: number;
  archived: boolean;
  boothSpaceStatus: RccBoothSpaceStatus;
  notes: string;
  sizeLabel: string;
};

/** Map a CSV row onto the two-layer model: VenueBooth.archived + BoothSpace.status. */
export function desiredRccBooth(row: RccBoothRow): RccBoothDesiredRow {
  const retired = row.status === 'retired-prior-vintage';
  return {
    boothNumber: row.boothNumber,
    floor: row.floor,
    archived: retired,
    boothSpaceStatus: retired ? 'RETIRED' : 'AVAILABLE',
    notes: rccBoothNotes(row),
    sizeLabel: RCC_UNKNOWN_SIZE_LABEL,
  };
}

export type VenueBoothSeedDecision =
  | { action: 'create'; archived: boolean }
  | { action: 'update'; archived: boolean; geometry?: unknown }
  | { action: 'reuse' };

/**
 * Idempotent VenueBooth write plan. Archive is monotonic: a re-run may
 * archive (false→true for retired CSV rows) but never unarchives. An
 * organizer-archived template stays archived even when the CSV row is
 * still `active`; unarchiving is UI-only. Geometry may still update when
 * supplied. sizeLabel is never written on update (Gap 1 is out of scope).
 */
export function planVenueBoothSeedWrite(args: {
  existing: { archived: boolean; geometry: unknown } | null;
  desired: { archived: boolean; geometry?: unknown };
}): VenueBoothSeedDecision {
  if (!args.existing) {
    return { action: 'create', archived: args.desired.archived };
  }

  // Seed may archive; it must never write archived=false over true.
  const nextArchived = args.existing.archived || args.desired.archived;
  const archivedChanged = nextArchived !== args.existing.archived;
  const geometryUpdate =
    args.desired.geometry !== undefined &&
    JSON.stringify(args.existing.geometry) !== JSON.stringify(args.desired.geometry);

  if (!archivedChanged && !geometryUpdate) return { action: 'reuse' };

  return {
    action: 'update',
    archived: nextArchived,
    ...(geometryUpdate ? { geometry: args.desired.geometry } : {}),
  };
}

export type BoothSpaceSeedDecision =
  | { action: 'create'; status: RccBoothSpaceStatus }
  | { action: 'update'; status?: RccBoothSpaceStatus; geometry?: unknown }
  | { action: 'reuse' }
  | { action: 'conflict'; reason: string };

export type BoothSpaceSeedExisting = {
  status: string;
  geometry: unknown;
  eventSponsorId?: string | null;
};

/**
 * True when retiring this row would strand a live hold/assignment or a
 * remaining sponsor link. The seed must leave those rows untouched.
 */
export function boothSpaceRetireWouldOrphanLink(existing: BoothSpaceSeedExisting): boolean {
  return (
    existing.status === 'HELD' ||
    existing.status === 'ASSIGNED' ||
    Boolean(existing.eventSponsorId)
  );
}

export function boothSpaceRetireConflictReason(existing: BoothSpaceSeedExisting): string {
  const link = existing.eventSponsorId
    ? `eventSponsorId=${existing.eventSponsorId}`
    : 'no sponsor link';
  return (
    `Cannot retire booth while status is ${existing.status} (${link}); ` +
    'resolve the assignment or hold first.'
  );
}

/**
 * Current-state predicate for the retirement CAS write. An unlinked
 * AVAILABLE or BLOCKED row may retire; anything else must miss the
 * updateMany and surface as a conflict.
 */
export const BOOTH_SPACE_RETIRE_CAS_STATUSES = ['AVAILABLE', 'BLOCKED'] as const;

export function boothSpaceRetireCasWhere(id: string): {
  id: string;
  status: { in: Array<(typeof BOOTH_SPACE_RETIRE_CAS_STATUSES)[number]> };
  eventSponsorId: null;
} {
  return {
    id,
    status: { in: [...BOOTH_SPACE_RETIRE_CAS_STATUSES] },
    eventSponsorId: null,
  };
}

export type BoothSpaceRetirementWriter = {
  updateMany: (args: {
    where: ReturnType<typeof boothSpaceRetireCasWhere>;
    data: { status: 'RETIRED' };
  }) => Promise<{ count: number }>;
  findUnique: (args: { where: { id: string } }) => Promise<BoothSpaceSeedExisting | null>;
};

export type BoothSpaceRetirementWriteResult =
  | {
      action: 'updated';
      updated: 1;
      conflicts: [];
      exitCode: undefined;
    }
  | {
      action: 'conflict';
      reason: string;
      updated: 0;
      conflicts: Array<{ boothNumber: string; reason: string }>;
      exitCode: 1;
    };

/**
 * Compare-and-swap retirement write. The static `planBoothSpaceSeedWrite`
 * pre-check is UX; this is the fail-closed guarantee. `updateMany` only
 * matches an unlinked AVAILABLE/BLOCKED row. count === 0 means the row
 * changed between read and write: re-read and surface the same conflict
 * channel as the pre-check (not counted as updated; exit 1 under --apply).
 */
export async function applyBoothSpaceRetirementWrite(args: {
  db: BoothSpaceRetirementWriter;
  id: string;
  boothNumber: string;
}): Promise<BoothSpaceRetirementWriteResult> {
  const updated = await args.db.updateMany({
    where: boothSpaceRetireCasWhere(args.id),
    data: { status: 'RETIRED' },
  });

  if (updated.count === 0) {
    const current = await args.db.findUnique({ where: { id: args.id } });
    const reason = current
      ? boothSpaceRetireConflictReason(current)
      : 'Cannot retire booth; row was not an unlinked AVAILABLE or BLOCKED at write time.';
    return {
      action: 'conflict',
      reason,
      updated: 0,
      conflicts: [{ boothNumber: args.boothNumber, reason }],
      exitCode: 1,
    };
  }

  return { action: 'updated', updated: 1, conflicts: [], exitCode: undefined };
}

/**
 * Idempotent BoothSpace write plan. Creates missing rows. Re-runs may set
 * RETIRED on unlinked AVAILABLE/BLOCKED rows (so 89-92 stay in the DB) and
 * update geometry when supplied. Never clobbers a live AVAILABLE/HELD/
 * ASSIGNED/BLOCKED status on an active (non-retired) booth. Retiring a
 * HELD/ASSIGNED row, or any row with a non-null eventSponsorId, is a
 * conflict: no write, reported for manual resolution.
 */
export function planBoothSpaceSeedWrite(args: {
  existing: BoothSpaceSeedExisting | null;
  desired: { status: RccBoothSpaceStatus; geometry?: unknown };
}): BoothSpaceSeedDecision {
  if (!args.existing) {
    return { action: 'create', status: args.desired.status };
  }

  if (
    args.desired.status === 'RETIRED' &&
    args.existing.status !== 'RETIRED' &&
    boothSpaceRetireWouldOrphanLink(args.existing)
  ) {
    return {
      action: 'conflict',
      reason: boothSpaceRetireConflictReason(args.existing),
    };
  }

  const updates: { status?: RccBoothSpaceStatus; geometry?: unknown } = {};

  if (args.desired.status === 'RETIRED' && args.existing.status !== 'RETIRED') {
    updates.status = 'RETIRED';
  }

  if (
    args.desired.geometry !== undefined &&
    JSON.stringify(args.existing.geometry) !== JSON.stringify(args.desired.geometry)
  ) {
    updates.geometry = args.desired.geometry;
  }

  if (updates.status === undefined && updates.geometry === undefined) {
    return { action: 'reuse' };
  }
  return { action: 'update', ...updates };
}
