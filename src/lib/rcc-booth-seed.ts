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

export const RCC_BOOTH_CSV_HEADER = ['booth', 'floor', 'zone', 'status', 'note'] as const;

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

/** Only booths sellable/representable today (BoothStatus has no retired concept — see #287 follow-up). */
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
