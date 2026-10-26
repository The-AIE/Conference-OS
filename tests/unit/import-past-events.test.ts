/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  requirePastEventEntry,
  requirePastEventsDocument,
} from '../../scripts/import-past-events.mjs';

const ROOT = path.resolve(__dirname, '../..');

function dryRunPastEvents(document: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'past-events-'));
  const file = path.join(dir, 'past-events.json');
  fs.writeFileSync(file, JSON.stringify(document));
  const result = spawnSync(
    process.execPath,
    ['scripts/import-past-events.mjs', '--dry-run'],
    {
      cwd: ROOT,
      env: { ...process.env, PAST_EVENTS_PATH: file },
      encoding: 'utf8',
    }
  );
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

describe('requirePastEventEntry', () => {
  it('throws when the entry is not an object', () => {
    expect(() => requirePastEventEntry(null)).toThrow(/not an object/);
    expect(() => requirePastEventEntry(['example-conf'])).toThrow(/not an object/);
  });

  it('throws when a required field is missing', () => {
    expect(() =>
      requirePastEventEntry({
        name: 'Example Conf',
        startDate: '2026-03-18',
        endDate: '2026-03-19',
      })
    ).toThrow(/missing name, slug, startDate, or endDate/);
    expect(() =>
      requirePastEventEntry({
        name: '',
        slug: 'example-conf',
        startDate: '2026-03-18',
        endDate: '2026-03-19',
      })
    ).toThrow(/missing name, slug, startDate, or endDate/);
  });

  it('refuses a non-array document and a later bad row before any write', () => {
    expect(() => requirePastEventsDocument({ name: 'Example Conf' })).toThrow(
      /must be a JSON array/
    );
    expect(() => requirePastEventsDocument(null)).toThrow(/must be a JSON array/);
    const good = {
      name: 'Example Conf',
      slug: 'example-conf-2025',
      startDate: '2025-03-18',
      endDate: '2025-03-19',
    };
    expect(() => requirePastEventsDocument([good, { name: 'Broken' }])).toThrow(
      /missing name, slug, startDate, or endDate/
    );
    expect(requirePastEventsDocument([])).toEqual([]);
    expect(requirePastEventsDocument([good])).toEqual([good]);
  });

  it('accepts a complete fictional row', () => {
    expect(() =>
      requirePastEventEntry({
        name: 'Example Conf',
        slug: 'example-conf-2025',
        startDate: '2025-03-18',
        endDate: '2025-03-19',
      })
    ).not.toThrow();
    expect(() =>
      requirePastEventEntry({
        name: 'Example Conf',
        slug: 'example-conf-sameday',
        startDate: '2026-03-18T09:00:00-04:00',
        endDate: '2026-03-18T09:00:00-04:00',
      })
    ).not.toThrow();
  });

  // Mutation: a truthiness-only check accepts each of these and a --dry-run
  // of the malformed file exits 0. Restoring that check must turn these red.
  it('throws when startDate is not a date', () => {
    expect(() =>
      requirePastEventEntry({
        name: 'Example Conf',
        slug: 'example-conf',
        startDate: 'not-a-date',
        endDate: '2026-03-19',
      })
    ).toThrow(/startDate/);
  });

  it('throws when name is not a string', () => {
    expect(() =>
      requirePastEventEntry({
        name: 12,
        slug: 'example-conf',
        startDate: '2026-03-18',
        endDate: '2026-03-19',
      })
    ).toThrow(/name/);
  });

  it('throws when startDate is after endDate', () => {
    expect(() =>
      requirePastEventEntry({
        name: 'Example Conf',
        slug: 'example-conf',
        startDate: '2026-03-20',
        endDate: '2026-03-19',
      })
    ).toThrow(/after endDate/);
  });

  it('throws when a required field is absent', () => {
    expect(() =>
      requirePastEventEntry({
        name: 'Example Conf',
        slug: 'example-conf',
        endDate: '2026-03-19',
      })
    ).toThrow(/startDate/);
  });

  it('dry-run exits non-zero before success when a required date is malformed', () => {
    const result = dryRunPastEvents([
      {
        name: 'Example Conf',
        slug: 'example-conf',
        startDate: 'not-a-date',
        endDate: '2026-03-19',
      },
    ]);
    expect(result.status).not.toBe(0);
    expect(result.stdout ?? '').not.toContain('Dry run complete');
  });
});
