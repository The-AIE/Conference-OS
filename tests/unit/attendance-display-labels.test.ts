/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  attendanceTypeLabel,
  attendanceTypeOptions,
  exceptionKindLabel,
  exceptionStatusLabel,
  exceptionStatusOptions,
} from '../../src/lib/attendance-display-labels';

describe('attendance display labels (#1214)', () => {
  describe('attendanceTypeLabel', () => {
    it('maps known evidence kinds to plain-language labels', () => {
      expect(attendanceTypeLabel('ENTRY_SCAN')).toBe('Arrived (scan badge)');
      expect(attendanceTypeLabel('EXIT_SCAN')).toBe('Left (scan badge)');
      expect(attendanceTypeLabel('CHECKPOINT')).toBe('Mid-session check');
      expect(attendanceTypeLabel('MANUAL')).toBe(
        'Manual entry (lost badge, device issue, etc.)'
      );
    });

    it('falls back to a readable form for unmapped values', () => {
      expect(attendanceTypeLabel('VIRTUAL_JOIN')).toBe('Virtual join');
      expect(attendanceTypeLabel('SOME_NEW_KIND')).toBe('Some new kind');
      expect(attendanceTypeLabel('')).toBe('Unknown');
    });
  });

  describe('exceptionKindLabel', () => {
    it('maps known exception kinds to plain-language labels', () => {
      expect(exceptionKindLabel('OVERLAP')).toBe('In two sessions at once');
      expect(exceptionKindLabel('DUPLICATE')).toBe('Scanned twice');
      expect(exceptionKindLabel('SCAN_AND_LEAVE')).toBe(
        'Left right after scanning in'
      );
      expect(exceptionKindLabel('LATE_ENTRY')).toBe('Arrived late');
      expect(exceptionKindLabel('EARLY_EXIT')).toBe('Left early');
      expect(exceptionKindLabel('IMPOSSIBLE')).toBe('Impossible timing');
      expect(exceptionKindLabel('SIGNUP_NO_SCAN')).toBe(
        'Signed up but never scanned'
      );
    });

    it('falls back to a readable form for unmapped values', () => {
      expect(exceptionKindLabel('BRAND_NEW_FLAG')).toBe('Brand new flag');
    });
  });

  describe('exceptionStatusLabel', () => {
    it('maps status filter values to title-case labels', () => {
      expect(exceptionStatusLabel('OPEN')).toBe('Open');
      expect(exceptionStatusLabel('RESOLVED')).toBe('Resolved');
      expect(exceptionStatusLabel('DISMISSED')).toBe('Dismissed');
      expect(exceptionStatusLabel('ALL')).toBe('All');
    });

    it('falls back for unmapped status values', () => {
      expect(exceptionStatusLabel('PENDING_REVIEW')).toBe('Pending review');
    });
  });

  describe('option lists', () => {
    it('exposes attendance type options with value/label pairs', () => {
      const options = attendanceTypeOptions();
      expect(options.map((o) => o.value)).toEqual([
        'ENTRY_SCAN',
        'EXIT_SCAN',
        'CHECKPOINT',
        'MANUAL',
      ]);
      for (const opt of options) {
        expect(opt.label).toBe(attendanceTypeLabel(opt.value));
        // Values stay enum tokens; labels must not be the raw token.
        expect(opt.label).not.toBe(opt.value);
      }
    });

    it('exposes status filter options with value/label pairs', () => {
      const options = exceptionStatusOptions();
      expect(options.map((o) => o.value)).toEqual([
        'OPEN',
        'RESOLVED',
        'DISMISSED',
        'ALL',
      ]);
      for (const opt of options) {
        expect(opt.label).toBe(exceptionStatusLabel(opt.value));
        expect(opt.label).not.toBe(opt.value);
      }
    });
  });
});
