/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { boothStatusLabel } from '../../src/lib/booth-display-labels';

describe('booth display labels (#1600)', () => {
  describe('boothStatusLabel', () => {
    it('maps AVAILABLE to "Available"', () => {
      expect(boothStatusLabel('AVAILABLE')).toBe('Available');
    });

    it('maps HELD and ASSIGNED to "Claimed"', () => {
      expect(boothStatusLabel('HELD')).toBe('Claimed');
      expect(boothStatusLabel('ASSIGNED')).toBe('Claimed');
    });

    it('maps BLOCKED to "Blocked"', () => {
      expect(boothStatusLabel('BLOCKED')).toBe('Blocked');
    });

    it('maps RETIRED to "Retired"', () => {
      expect(boothStatusLabel('RETIRED')).toBe('Retired');
    });

    it('falls back to a readable form for unmapped values', () => {
      expect(boothStatusLabel('SOME_NEW_STATUS')).toBe('Some new status');
      expect(boothStatusLabel('')).toBe('Unknown');
    });
  });
});
