/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  activeRccBoothRows,
  applyBoothSpaceRetirementWrite,
  boothSpaceRetireCasWhere,
  boothSpaceRetireConflictReason,
  desiredRccBooth,
  groupRccBoothsByFloor,
  parseRccBoothCsv,
  planBoothSpaceSeedWrite,
  planVenueBoothSeedWrite,
  rccBoothNotes,
  retiredRccBoothRows,
} from '@/lib/rcc-booth-seed';

const HEADER = 'booth,floor,zone,status,note';

describe('parseRccBoothCsv', () => {
  it('parses quoted zones, plain rows, and optional notes', () => {
    const csv = [
      HEADER,
      '1,3,"East corridor, meeting-room wing",active,',
      '89,4,"4F concourse, far-west wall",retired-prior-vintage,Marked low-traffic',
    ].join('\n');

    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(malformed).toEqual([]);
    expect(rows).toEqual([
      {
        lineNumber: 2,
        boothNumber: '1',
        floor: 3,
        zone: 'East corridor, meeting-room wing',
        status: 'active',
        note: null,
      },
      {
        lineNumber: 3,
        boothNumber: '89',
        floor: 4,
        zone: '4F concourse, far-west wall',
        status: 'retired-prior-vintage',
        note: 'Marked low-traffic',
      },
    ]);
  });

  it('skips blank trailing lines without treating them as malformed', () => {
    const csv = `${HEADER}\n1,3,Zone,active,\n\n`;
    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toHaveLength(1);
    expect(malformed).toEqual([]);
  });

  it('reports malformed rows by line number instead of throwing', () => {
    const csv = [
      HEADER,
      '1,3,Zone,active,', // ok
      '2,notanumber,Zone,active,', // bad floor
      '3,3,Zone,mystery-status,', // bad status
      '4,3,,active,', // missing zone
      ',3,Zone,active,', // missing booth number
    ].join('\n');

    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toHaveLength(1);
    expect(malformed).toEqual([
      { lineNumber: 3, reason: 'Invalid floor "notanumber".' },
      { lineNumber: 4, reason: 'Unknown status "mystery-status".' },
      { lineNumber: 5, reason: 'Missing zone.' },
      { lineNumber: 6, reason: 'Missing booth number.' },
    ]);
  });

  it('reports a row with the wrong column count as malformed', () => {
    const csv = `${HEADER}\n1,3,Zone,active`;
    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toHaveLength(0);
    expect(malformed).toEqual([
      { lineNumber: 2, reason: 'Expected 5 columns, got 4.' },
    ]);
  });

  it('rejects a missing/wrong header instead of guessing column positions', () => {
    const csv = 'zone,floor,booth,status,note\n1,3,Zone,active,';
    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toEqual([]);
    expect(malformed).toEqual([
      {
        lineNumber: 1,
        reason:
          'Expected header "booth,floor,zone,status,note", got "zone,floor,booth,status,note".',
      },
    ]);
  });

  it('rejects an empty floor rather than silently treating it as floor 0', () => {
    const csv = `${HEADER}\n1,,Zone,active,`;
    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toEqual([]);
    expect(malformed).toEqual([{ lineNumber: 2, reason: 'Missing floor.' }]);
  });

  it('rejects a duplicate booth number, even across different floors', () => {
    const csv = [
      HEADER,
      '1,3,Zone A,active,',
      '1,4,Zone B,active,', // same booth number, different floor
    ].join('\n');
    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toHaveLength(1);
    expect(malformed).toEqual([
      { lineNumber: 3, reason: 'Duplicate booth number "1" (first seen on line 2).' },
    ]);
  });

  it('rejects a data row with an unterminated quoted field, even when the swallowed content happens to yield the right column count', () => {
    // Without the unterminated-quote check, splitCsvLine silently closes the
    // dangling quote at end-of-line and this would parse as a clean 5-field
    // row (note="unterminated") instead of being caught.
    const csv = `${HEADER}\n1,3,Zone,active,"unterminated`;
    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toEqual([]);
    expect(malformed).toEqual([
      { lineNumber: 2, reason: 'Unterminated quoted field.' },
    ]);
  });

  it('rejects a data row with an unterminated quoted field that also collapses the column count', () => {
    const csv = `${HEADER}\n1,3,"unterminated,active,`;
    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toEqual([]);
    expect(malformed).toEqual([
      { lineNumber: 2, reason: 'Unterminated quoted field.' },
    ]);
  });

  it('rejects a header row with an unterminated quoted field instead of letting it accidentally pass the header-shape check', () => {
    // Without the check, splitCsvLine silently closes the dangling quote and
    // the resulting fields (['booth','floor','zone','status','note']) would
    // pass the header equality check by accident.
    const csv = 'booth,floor,zone,status,"note\n1,3,Zone,active,';
    const { rows, malformed } = parseRccBoothCsv(csv);
    expect(rows).toEqual([]);
    expect(malformed).toEqual([
      {
        lineNumber: 1,
        reason: 'Header row has an unterminated quoted field: "booth,floor,zone,status,"note".',
      },
    ]);
  });
});

describe('the committed RCC booth CSV fixture (prisma/seed-data/rcc-booth-inventory.csv)', () => {
  const csvPath = path.join(
    process.cwd(),
    'prisma',
    'seed-data',
    'rcc-booth-inventory.csv'
  );
  const csvText = readFileSync(csvPath, 'utf-8');
  const { rows, malformed } = parseRccBoothCsv(csvText);

  it('parses with zero malformed rows', () => {
    expect(malformed).toEqual([]);
  });

  it('has exactly 86 booths: 82 active, 4 retired', () => {
    expect(rows).toHaveLength(86);
    expect(activeRccBoothRows(rows)).toHaveLength(82);
    expect(retiredRccBoothRows(rows)).toHaveLength(4);
  });

  it('retires exactly booths 89-92, per D9', () => {
    expect(retiredRccBoothRows(rows).map((r) => r.boothNumber).sort()).toEqual([
      '89',
      '90',
      '91',
      '92',
    ]);
  });

  it('only uses floors 3 and 4', () => {
    expect([...new Set(rows.map((r) => r.floor))].sort()).toEqual([3, 4]);
  });

  it('has globally unique booth numbers', () => {
    const numbers = rows.map((r) => r.boothNumber);
    expect(new Set(numbers).size).toBe(numbers.length);
  });
});

describe('activeRccBoothRows / retiredRccBoothRows', () => {
  const csv = [
    HEADER,
    '1,3,Zone A,active,',
    '2,4,Zone B,retired-prior-vintage,gone',
    '3,4,Zone C,active,',
  ].join('\n');
  const { rows } = parseRccBoothCsv(csv);

  it('splits active from retired', () => {
    expect(activeRccBoothRows(rows).map((r) => r.boothNumber)).toEqual(['1', '3']);
    expect(retiredRccBoothRows(rows).map((r) => r.boothNumber)).toEqual(['2']);
  });
});

describe('groupRccBoothsByFloor', () => {
  it('groups by floor and preserves source order within each floor', () => {
    const csv = [
      HEADER,
      '1,3,Zone A,active,',
      '2,4,Zone B,active,',
      '3,3,Zone C,active,',
    ].join('\n');
    const { rows } = parseRccBoothCsv(csv);
    const byFloor = groupRccBoothsByFloor(rows);
    expect([...byFloor.keys()].sort()).toEqual([3, 4]);
    expect(byFloor.get(3)!.map((r) => r.boothNumber)).toEqual(['1', '3']);
    expect(byFloor.get(4)!.map((r) => r.boothNumber)).toEqual(['2']);
  });
});

describe('desiredRccBooth + seed write plans (#992)', () => {
  it('maps retired-prior-vintage rows to archived VenueBooth + RETIRED BoothSpace', () => {
    const csv = `${HEADER}\n89,4,Zone,retired-prior-vintage,gone`;
    const [row] = parseRccBoothCsv(csv).rows;
    expect(desiredRccBooth(row!)).toEqual({
      boothNumber: '89',
      floor: 4,
      archived: true,
      boothSpaceStatus: 'RETIRED',
      notes: 'Zone — gone',
      sizeLabel: '10x10',
    });
  });

  it('maps active rows to unarchived VenueBooth + AVAILABLE BoothSpace', () => {
    const csv = `${HEADER}\n1,3,Zone,active,`;
    const [row] = parseRccBoothCsv(csv).rows;
    expect(desiredRccBooth(row!).archived).toBe(false);
    expect(desiredRccBooth(row!).boothSpaceStatus).toBe('AVAILABLE');
  });

  it('plans create / reuse / archived-flag update for VenueBooth without touching sizeLabel', () => {
    expect(
      planVenueBoothSeedWrite({
        existing: null,
        desired: { archived: true },
      })
    ).toEqual({ action: 'create', archived: true });

    expect(
      planVenueBoothSeedWrite({
        existing: { archived: true, geometry: null },
        desired: { archived: true },
      })
    ).toEqual({ action: 'reuse' });

    expect(
      planVenueBoothSeedWrite({
        existing: { archived: false, geometry: null },
        desired: { archived: true },
      })
    ).toEqual({ action: 'update', archived: true });
  });

  it('updates VenueBooth geometry on re-run only when geometry is supplied', () => {
    const geom = { x: 1, y: 2, w: 3, h: 4 };
    expect(
      planVenueBoothSeedWrite({
        existing: { archived: false, geometry: null },
        desired: { archived: false, geometry: geom },
      })
    ).toEqual({ action: 'update', archived: false, geometry: geom });

    expect(
      planVenueBoothSeedWrite({
        existing: { archived: false, geometry: geom },
        desired: { archived: false },
      })
    ).toEqual({ action: 'reuse' });
  });

  it('never unarchives an organizer-archived template when the CSV row is still active', () => {
    // Trigger: seed created active booth → organizer archived it → seed re-run
    // with unchanged active CSV must not write archived=false.
    expect(
      planVenueBoothSeedWrite({
        existing: { archived: true, geometry: null },
        desired: { archived: false },
      })
    ).toEqual({ action: 'reuse' });
  });

  it('may still update geometry on an archived booth without unarchiving it', () => {
    const geom = { x: 1, y: 2, w: 3, h: 4 };
    expect(
      planVenueBoothSeedWrite({
        existing: { archived: true, geometry: null },
        desired: { archived: false, geometry: geom },
      })
    ).toEqual({ action: 'update', archived: true, geometry: geom });
  });

  it('creates RETIRED BoothSpace rows and does not clobber a live assignment', () => {
    expect(
      planBoothSpaceSeedWrite({
        existing: null,
        desired: { status: 'RETIRED' },
      })
    ).toEqual({ action: 'create', status: 'RETIRED' });

    expect(
      planBoothSpaceSeedWrite({
        existing: { status: 'AVAILABLE', geometry: null },
        desired: { status: 'RETIRED' },
      })
    ).toEqual({ action: 'update', status: 'RETIRED' });

    expect(
      planBoothSpaceSeedWrite({
        existing: { status: 'ASSIGNED', geometry: null },
        desired: { status: 'AVAILABLE' },
      })
    ).toEqual({ action: 'reuse' });

    expect(
      planBoothSpaceSeedWrite({
        existing: { status: 'RETIRED', geometry: null },
        desired: { status: 'RETIRED' },
      })
    ).toEqual({ action: 'reuse' });
  });

  it('refuses to retire an ASSIGNED booth with a sponsor link (conflict, no change)', () => {
    // Trigger: booth 89 is ASSIGNED with eventSponsorId → seed desired RETIRED
    // must not write RETIRED (or geometry); surface a conflict instead.
    const decision = planBoothSpaceSeedWrite({
      existing: {
        status: 'ASSIGNED',
        geometry: null,
        eventSponsorId: 'es_sponsor_1',
      },
      desired: { status: 'RETIRED' },
    });
    expect(decision).toEqual({
      action: 'conflict',
      reason: expect.stringMatching(/ASSIGNED/i),
    });
    expect(decision).not.toMatchObject({ status: 'RETIRED' });
  });

  it('refuses to retire a HELD booth or any row with a remaining sponsor link', () => {
    expect(
      planBoothSpaceSeedWrite({
        existing: { status: 'HELD', geometry: null, eventSponsorId: 'es_hold_1' },
        desired: { status: 'RETIRED' },
      })
    ).toMatchObject({ action: 'conflict' });

    expect(
      planBoothSpaceSeedWrite({
        existing: { status: 'AVAILABLE', geometry: null, eventSponsorId: 'es_stale_1' },
        desired: { status: 'RETIRED' },
      })
    ).toMatchObject({ action: 'conflict' });

    expect(
      planBoothSpaceSeedWrite({
        existing: { status: 'BLOCKED', geometry: null },
        desired: { status: 'RETIRED' },
      })
    ).toEqual({ action: 'update', status: 'RETIRED' });
  });

  it('CAS race: pre-check passes, updateMany count 0, conflict surfaced, not counted, exit 1 under --apply', async () => {
    // Trigger: AVAILABLE + unlinked at the static read, then a sponsor
    // holds/assigns before the write so the CAS matches 0 rows.
    const existing = {
      status: 'AVAILABLE',
      geometry: null,
      eventSponsorId: null,
    };
    const plan = planBoothSpaceSeedWrite({
      existing,
      desired: { status: 'RETIRED' },
    });
    expect(plan).toEqual({ action: 'update', status: 'RETIRED' });

    const raced = {
      status: 'ASSIGNED',
      geometry: null,
      eventSponsorId: 'es_sponsor_1',
    };
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const findUnique = vi.fn().mockResolvedValue(raced);

    const result = await applyBoothSpaceRetirementWrite({
      db: { updateMany, findUnique },
      id: 'booth_89',
      boothNumber: '89',
    });

    expect(updateMany).toHaveBeenCalledWith({
      where: boothSpaceRetireCasWhere('booth_89'),
      data: { status: 'RETIRED' },
    });
    expect(findUnique).toHaveBeenCalledWith({ where: { id: 'booth_89' } });
    expect(result.action).toBe('conflict');
    expect(result.updated).toBe(0);
    expect(result.conflicts).toEqual([
      { boothNumber: '89', reason: boothSpaceRetireConflictReason(raced) },
    ]);
    expect(result.exitCode).toBe(1);
  });

  it('positive: AVAILABLE unlinked row genuinely retires when updateMany count is 1', async () => {
    const existing = {
      status: 'AVAILABLE',
      geometry: null,
      eventSponsorId: null,
    };
    const plan = planBoothSpaceSeedWrite({
      existing,
      desired: { status: 'RETIRED' },
    });
    expect(plan).toEqual({ action: 'update', status: 'RETIRED' });

    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const findUnique = vi.fn();

    const result = await applyBoothSpaceRetirementWrite({
      db: { updateMany, findUnique },
      id: 'booth_89',
      boothNumber: '89',
    });

    expect(updateMany).toHaveBeenCalledWith({
      where: boothSpaceRetireCasWhere('booth_89'),
      data: { status: 'RETIRED' },
    });
    expect(findUnique).not.toHaveBeenCalled();
    expect(result).toEqual({
      action: 'updated',
      updated: 1,
      conflicts: [],
      exitCode: undefined,
    });
  });

  it('records booths 89-92 from the committed CSV as RETIRED desired rows', () => {
    const csvPath = path.join(
      process.cwd(),
      'prisma',
      'seed-data',
      'rcc-booth-inventory.csv'
    );
    const { rows } = parseRccBoothCsv(readFileSync(csvPath, 'utf-8'));
    const retired = retiredRccBoothRows(rows).map(desiredRccBooth);
    expect(retired.map((r) => r.boothNumber).sort()).toEqual(['89', '90', '91', '92']);
    expect(retired.every((r) => r.archived && r.boothSpaceStatus === 'RETIRED')).toBe(
      true
    );
  });
});

describe('rccBoothNotes', () => {
  it('is just the zone when there is no note', () => {
    const [row] = parseRccBoothCsv(`${HEADER}\n1,3,Zone A,active,`).rows;
    expect(rccBoothNotes(row!)).toBe('Zone A');
  });

  it('appends the note when present', () => {
    const [row] = parseRccBoothCsv(`${HEADER}\n1,3,Zone A,active,heads up`).rows;
    expect(rccBoothNotes(row!)).toBe('Zone A — heads up');
  });
});
