/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  isoToZonedDateTimeLocal,
  zonedDateTimeLocalToIso,
} from '../../src/app/(admin)/organizer/events/[slug]/volunteers/program-deadline';

const HOST_CASES = [
  ['2027-03-14T01:30', 'America/Los_Angeles', '2027-03-14T09:30:00.000Z'],
  ['2027-03-14T02:30', 'America/New_York', null],
  ['2027-03-14T02:30', 'America/Los_Angeles', null],
  ['2027-11-07T01:30', 'America/New_York', null],
  ['2027-06-01T10:00', 'America/New_York', '2027-06-01T14:00:00.000Z'],
  ['2027-06-01T10:00', 'Asia/Kolkata', '2027-06-01T04:30:00.000Z'],
  ['2027-02-31T10:00', 'America/New_York', null],
  ['2027-06-01T10:00', 'Not/AZone', null],
] as const;

describe('volunteer program deadline timezone', () => {
  it('converts a June New York wall time to EDT UTC', () => {
    expect(zonedDateTimeLocalToIso('2027-06-15T09:00', 'America/New_York')).toBe(
      '2027-06-15T13:00:00.000Z',
    );
  });

  it('converts a January New York wall time to EST UTC', () => {
    expect(zonedDateTimeLocalToIso('2027-01-15T09:00', 'America/New_York')).toBe(
      '2027-01-15T14:00:00.000Z',
    );
  });

  it('round-trips an instant through the event timezone', () => {
    const iso = '2027-06-15T13:00:00.000Z';
    const local = isoToZonedDateTimeLocal(iso, 'America/New_York');
    expect(local).toBe('2027-06-15T09:00');
    expect(zonedDateTimeLocalToIso(local, 'America/New_York')).toBe(iso);
  });

  it('rejects a blank deadline, a gap, and an overlap', () => {
    expect(zonedDateTimeLocalToIso('  ', 'America/New_York')).toBeNull();
    expect(zonedDateTimeLocalToIso('2027-03-14T02:30', 'America/New_York')).toBeNull();
    expect(zonedDateTimeLocalToIso('2027-11-07T01:30', 'America/New_York')).toBeNull();
    expect(zonedDateTimeLocalToIso('2027-03-14T01:30', 'America/Los_Angeles')).toBe(
      '2027-03-14T09:30:00.000Z',
    );
    expect(isoToZonedDateTimeLocal(null, 'America/New_York')).toBe('');
  });

  it('returns the same instant when the host zone is not the event zone', () => {
    const previous = process.env.TZ;
    const moduleUrl = pathToFileURL(
      resolve(
        'src/app/(admin)/organizer/events/[slug]/volunteers/program-deadline.ts',
      ),
    ).href;
    try {
      for (const hostTimeZone of ['UTC', 'America/New_York', 'America/Los_Angeles']) {
        const code = `import { zonedDateTimeLocalToIso as f } from ${JSON.stringify(moduleUrl)}; console.log(JSON.stringify(${JSON.stringify(HOST_CASES)}.map(([value, zone, expected]) => ({ value, zone, expected, actual: f(value, zone) }))));`;
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
          env: { ...process.env, TZ: hostTimeZone },
          encoding: 'utf8',
        });
        expect(result.status, result.stderr).toBe(0);
        const rows = JSON.parse(result.stdout) as Array<{
          value: string;
          zone: string;
          expected: string | null;
          actual: string | null;
        }>;
        for (const row of rows) {
          expect(row.actual, `${hostTimeZone} ${row.zone} ${row.value}`).toBe(row.expected);
        }
      }
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });
});

afterEach(() => {
  process.env.TZ = 'UTC';
});
