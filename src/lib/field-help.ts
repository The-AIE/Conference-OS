/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Field-level contextual help registry (docs-as-data).
 *
 * Keyed by form/section + field id (`form.field` or `form.section.field`).
 * Adding help for a field = adding one entry here; components only render
 * `<FieldHelp fieldKey="..." />` and wire `aria-describedby`.
 *
 * `learnMoreKey` is a feature id from `getContextualHelpByFeature` so "Learn
 * more" reuses the existing contextual-help panel (#219) instead of a second
 * docs surface.
 */

export const FIELD_HELP_HINT_MAX_LENGTH = 150;

export interface FieldHelpEntry {
  /** Short progressive-disclosure hint (plain active language, ≤ ~150 chars). */
  hint: string;
  /**
   * Optional deep-link into the route/feature help panel
   * (`getContextualHelpByFeature` feature id).
   */
  learnMoreKey?: string;
}

/**
 * Registry of field help. Phase 1 covers organizer Event Settings proof fields;
 * phases 2–3 expand coverage across remaining forms.
 */
export const FIELD_HELP = {
  'event-settings.name': {
    hint: 'Public name shown on the event site, tickets, and emails. Keep it short and recognizable.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.slug': {
    hint: 'URL segment for this event (for example /events/my-summit). Changing it breaks existing links.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.status': {
    hint: 'Draft stays private. Publish when the public page and registration should go live.',
    learnMoreKey: 'event-settings',
  },
  'event-settings.totalCapacity': {
    hint: 'Hard cap on confirmed tickets for the whole event. Leave empty for no overall limit.',
    learnMoreKey: 'event-operations',
  },
  'event-settings.ticketSaleOpen': {
    hint: 'When on, the public site accepts ticket purchases. Turn off to pause sales without deleting types.',
    learnMoreKey: 'event-operations',
  },
  'event-settings.cfpOpen': {
    hint: 'When on, speakers can submit proposals. Turn off to close intake while you review.',
    learnMoreKey: 'event-program',
  },
  'event-settings.cfpCloseDate': {
    hint: 'Last day you accept proposals. Show this date on the CFP page so speakers plan ahead.',
    learnMoreKey: 'event-program',
  },
  'event-settings.supportEmail': {
    hint: 'Fallback contact when the AI agent is off or escalates. Visitors see this email for help.',
    learnMoreKey: 'organizer-api',
  },
} as const satisfies Record<string, FieldHelpEntry>;

export type FieldHelpKey = keyof typeof FIELD_HELP;

export function isFieldHelpKey(key: string): key is FieldHelpKey {
  return Object.prototype.hasOwnProperty.call(FIELD_HELP, key);
}

export function getFieldHelp(key: string): FieldHelpEntry | null {
  if (!isFieldHelpKey(key)) return null;
  return FIELD_HELP[key];
}

/** Stable DOM id for `aria-describedby` on the associated control. */
export function fieldHelpDescribedById(fieldKey: string): string {
  return `field-help-${fieldKey.replace(/[^a-zA-Z0-9_-]+/g, '-')}`;
}

export function listFieldHelpEntries(): ReadonlyArray<{
  key: string;
  entry: FieldHelpEntry;
}> {
  return Object.entries(FIELD_HELP).map(([key, entry]) => ({ key, entry }));
}
