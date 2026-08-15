/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { crmNameCollision as tsCollision } from '../../src/lib/crm/local-core';
import { crmNameCollision as mjsCollision } from '../../scripts/lib/crm-name-collision.mjs';

const MATRIX: Array<{
  name: string;
  existing: { firstName: string | null; lastName: string | null };
  incoming: { firstName: string | null; lastName: string | null };
  expected: boolean;
}> = [
  {
    name: 'different last names',
    existing: { firstName: 'Ada', lastName: 'Lovelace' },
    incoming: { firstName: 'Ada', lastName: 'Byron' },
    expected: true,
  },
  {
    name: 'same last, different first',
    existing: { firstName: 'Ada', lastName: 'Lovelace' },
    incoming: { firstName: 'Annabella', lastName: 'Lovelace' },
    expected: true,
  },
  {
    name: 'blank incoming vs existing last',
    existing: { firstName: 'Ada', lastName: 'Lovelace' },
    incoming: { firstName: null, lastName: null },
    expected: true,
  },
  {
    name: 'blank both last names',
    existing: { firstName: 'Ada', lastName: null },
    incoming: { firstName: null, lastName: null },
    expected: false,
  },
  {
    name: 'compatible names',
    existing: { firstName: 'Ada', lastName: 'Lovelace' },
    incoming: { firstName: 'Ada', lastName: 'Lovelace' },
    expected: false,
  },
  {
    name: 'case and whitespace',
    existing: { firstName: 'Ada', lastName: 'Lovelace' },
    incoming: { firstName: ' ada ', lastName: 'LOVELACE' },
    expected: false,
  },
  {
    name: 'incoming last only matches',
    existing: { firstName: null, lastName: 'Lovelace' },
    incoming: { firstName: null, lastName: 'Lovelace' },
    expected: false,
  },
];

describe('crmNameCollision TS/mjs parity (#1313 Step G)', () => {
  it.each(MATRIX)('$name', ({ existing, incoming, expected }) => {
    expect(tsCollision(existing, incoming)).toBe(expected);
    expect(mjsCollision(existing, incoming)).toBe(expected);
  });
});
