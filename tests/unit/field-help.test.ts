/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  FIELD_HELP,
  FIELD_HELP_HINT_MAX_LENGTH,
  fieldHelpDescribedById,
  getFieldHelp,
  isFieldHelpKey,
  listFieldHelpEntries,
} from '../../src/lib/field-help';
import { getContextualHelpByFeature } from '../../src/lib/contextual-help';

describe('field help registry', () => {
  it('exposes well-formed entries for every registered key', () => {
    const entries = listFieldHelpEntries();
    expect(entries.length).toBeGreaterThanOrEqual(5);

    for (const { key, entry } of entries) {
      expect(key).toMatch(/^[a-z0-9]+(?:[.-][a-zA-Z0-9]+)+$/);
      expect(typeof entry.hint).toBe('string');
      expect(entry.hint.trim().length).toBeGreaterThan(0);
      expect(entry.hint.length).toBeLessThanOrEqual(FIELD_HELP_HINT_MAX_LENGTH);
      if (entry.learnMoreKey !== undefined) {
        expect(entry.learnMoreKey.length).toBeGreaterThan(0);
        expect(getContextualHelpByFeature(entry.learnMoreKey)).not.toBeNull();
      }
    }
  });

  it('looks up known keys and rejects unknown ones', () => {
    expect(isFieldHelpKey('event-settings.name')).toBe(true);
    expect(getFieldHelp('event-settings.name')?.hint).toContain('Public name');
    expect(isFieldHelpKey('event-settings.not-a-field')).toBe(false);
    expect(getFieldHelp('event-settings.not-a-field')).toBeNull();
    expect(getFieldHelp('../../secret')).toBeNull();
  });

  it('builds stable, CSS-safe describedby ids', () => {
    expect(fieldHelpDescribedById('event-settings.name')).toBe(
      'field-help-event-settings-name'
    );
    expect(fieldHelpDescribedById('event-settings.totalCapacity')).toBe(
      'field-help-event-settings-totalCapacity'
    );
  });

  it('covers the phase-1 event settings proof fields', () => {
    const required = [
      'event-settings.name',
      'event-settings.slug',
      'event-settings.status',
      'event-settings.totalCapacity',
      'event-settings.ticketSaleOpen',
      'event-settings.cfpOpen',
      'event-settings.cfpCloseDate',
      'event-settings.supportEmail',
    ] as const;

    for (const key of required) {
      expect(FIELD_HELP[key]).toBeDefined();
      expect(FIELD_HELP[key].hint.length).toBeLessThanOrEqual(FIELD_HELP_HINT_MAX_LENGTH);
    }
  });
});
