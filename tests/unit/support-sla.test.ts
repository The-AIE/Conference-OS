/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { evaluateSupportSlaState } from '@/lib/support/sla';
import { evaluateSlaBreach } from '@/lib/support/rules';

const createdAt = '2026-08-28T10:00:00.000Z';

describe('canonical support SLA state (#1602)', () => {
  it('treats equality as breached and shares the result with alert evaluation', () => {
    const input = {
      status: 'OPEN',
      createdAt,
      firstResponseAt: null,
      slaMinutes: 60,
      now: '2026-08-28T11:00:00.000Z',
    };

    expect(evaluateSupportSlaState(input)).toEqual({
      breached: true,
      overdueMinutes: 0,
      dueAt: new Date('2026-08-28T11:00:00.000Z'),
    });
    expect(
      evaluateSlaBreach({ ...input, alreadyAlerted: false }),
    ).toEqual({ breach: true, overdueMinutes: 0 });
  });

  it('does not breach PENDING, responded, or non-positive SLA cases', () => {
    expect(
      evaluateSupportSlaState({
        status: 'PENDING',
        createdAt,
        firstResponseAt: null,
        slaMinutes: 60,
        now: '2026-08-28T20:00:00.000Z',
      }),
    ).toEqual({
      breached: false,
      reason: 'status_not_open',
      dueAt: null,
    });
    expect(
      evaluateSupportSlaState({
        status: 'OPEN',
        createdAt,
        firstResponseAt: '2026-08-28T10:30:00.000Z',
        slaMinutes: 60,
        now: '2026-08-28T20:00:00.000Z',
      }).breached,
    ).toBe(false);
    expect(
      evaluateSupportSlaState({
        status: 'OPEN',
        createdAt,
        firstResponseAt: null,
        slaMinutes: 0,
        now: '2026-08-28T20:00:00.000Z',
      }).breached,
    ).toBe(false);
  });

  it('keeps state breached after an alert while the alert wrapper is idempotent', () => {
    const input = {
      status: 'OPEN',
      createdAt,
      firstResponseAt: null,
      slaMinutes: 60,
      now: '2026-08-28T12:00:00.000Z',
    };

    expect(evaluateSupportSlaState(input).breached).toBe(true);
    expect(evaluateSlaBreach({ ...input, alreadyAlerted: true })).toEqual({
      breach: false,
      reason: 'already_alerted',
    });
  });
});
