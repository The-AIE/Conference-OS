/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Public-site visual templates (#661).
 *
 * Structure layer (nav weight, hero shape, type ramp, schedule/speaker layout)
 * lives here. Brand tokens stay on Event.theme* and content on EventPageConfig.
 *
 * Persistence without a schema migration: store the chosen id on
 * `Event.features.visual_template` as a string (`"orbit"` | `"broadside"`).
 * Missing / unknown → Orbit so every existing event is unchanged.
 * Feature-flag booleans on the same JSON map are preserved; `parseEventFeatures`
 * already ignores non-boolean values.
 */

export const VISUAL_TEMPLATE_IDS = ['orbit', 'broadside'] as const;

export type VisualTemplateId = (typeof VISUAL_TEMPLATE_IDS)[number];

/** Key inside Event.features JSON. */
export const VISUAL_TEMPLATE_FEATURE_KEY = 'visual_template';

export type VisualTemplateDefinition = {
  id: VisualTemplateId;
  label: string;
  /** One-line organizer-facing pitch. */
  description: string;
  /** Longer art-direction note for the admin chooser. */
  artDirection: string;
  /** Default display font key from THEME_FONTS (optional hint, not forced). */
  preferredDisplayFont: string | null;
  /**
   * Structural markers used by tests and CSS selectors.
   * These must differ between templates — not just palette.
   */
  structure: {
    navVariant: 'compact-dark' | 'editorial-light';
    heroVariant: 'full-bleed-layered' | 'typographic-split';
    speakerCardVariant: 'flip-dense' | 'portrait-editorial';
    scheduleRowVariant: 'dense-grid' | 'timeline-column';
    shellGround: 'dark-mission' | 'ink-on-paper';
  };
};

export const VISUAL_TEMPLATES: Record<VisualTemplateId, VisualTemplateDefinition> =
  {
    orbit: {
      id: 'orbit',
      label: 'Orbit',
      description: 'Mission control — dark ground, dense grids, purposeful motion.',
      artDirection:
        'Conference as mission control. Compact translucent sticky nav, full-bleed layered hero, geometric type with mono meta, dense schedule grids, hover lift. Fits AI, developer, and deep-tech events.',
      preferredDisplayFont: null,
      structure: {
        navVariant: 'compact-dark',
        heroVariant: 'full-bleed-layered',
        speakerCardVariant: 'flip-dense',
        scheduleRowVariant: 'dense-grid',
        shellGround: 'dark-mission',
      },
    },
    broadside: {
      id: 'broadside',
      label: 'Broadside',
      description: 'Publication — light ink-on-paper, magazine grid, minimal motion.',
      artDirection:
        'Conference as publication. Light ground, asymmetric magazine hero, serif display over refined sans UI, generous whitespace, schedule as a timeline column, large speaker portraits. Fits policy, academic, design, and leadership events.',
      preferredDisplayFont: 'lora',
      structure: {
        navVariant: 'editorial-light',
        heroVariant: 'typographic-split',
        speakerCardVariant: 'portrait-editorial',
        scheduleRowVariant: 'timeline-column',
        shellGround: 'ink-on-paper',
      },
    },
  };

export const DEFAULT_VISUAL_TEMPLATE: VisualTemplateId = 'orbit';

export function isVisualTemplateId(value: unknown): value is VisualTemplateId {
  return (
    typeof value === 'string' &&
    (VISUAL_TEMPLATE_IDS as readonly string[]).includes(value)
  );
}

/**
 * Resolve template id from Event.features (or a raw features blob).
 * Default Orbit — existing events keep current look without migration.
 */
export function resolveVisualTemplate(
  features: unknown
): VisualTemplateId {
  if (features == null || typeof features !== 'object' || Array.isArray(features)) {
    return DEFAULT_VISUAL_TEMPLATE;
  }
  const raw = (features as Record<string, unknown>)[VISUAL_TEMPLATE_FEATURE_KEY];
  if (typeof raw !== 'string') return DEFAULT_VISUAL_TEMPLATE;
  const normalized = raw.trim().toLowerCase();
  if (isVisualTemplateId(normalized)) return normalized;
  // Accept enum-style values from a future schema migration.
  if (normalized === 'orbit' || normalized === 'ORBIT'.toLowerCase()) {
    return 'orbit';
  }
  if (normalized === 'broadside' || normalized === 'BROADSIDE'.toLowerCase()) {
    return 'broadside';
  }
  return DEFAULT_VISUAL_TEMPLATE;
}

export function getVisualTemplate(
  id: VisualTemplateId | string | null | undefined
): VisualTemplateDefinition {
  if (isVisualTemplateId(id)) return VISUAL_TEMPLATES[id];
  return VISUAL_TEMPLATES[DEFAULT_VISUAL_TEMPLATE];
}

/**
 * Merge a template selection into an existing Event.features JSON blob.
 * Preserves boolean feature flags and any other keys. Setting Orbit removes
 * the key so the stored default stays implicit.
 */
export function mergeVisualTemplateIntoFeatures(
  existing: unknown,
  template: VisualTemplateId
): Record<string, unknown> {
  const base: Record<string, unknown> =
    existing != null && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};

  if (template === DEFAULT_VISUAL_TEMPLATE) {
    delete base[VISUAL_TEMPLATE_FEATURE_KEY];
  } else {
    base[VISUAL_TEMPLATE_FEATURE_KEY] = template;
  }
  return base;
}

/** data-attribute value for CSS/hooks. */
export function visualTemplateDataAttr(id: VisualTemplateId): string {
  return id;
}

/**
 * Accent authority (#661): Event.themeAccentColor is canonical.
 * EventPageConfig.accentColor is legacy fallback only when Event accent is null.
 * themePrimaryColor is last-resort branding, not a substitute for accent when
 * an Event accent exists.
 */
export function resolveCanonicalAccent(input: {
  themeAccentColor?: string | null;
  pageConfigAccentColor?: string | null;
  themePrimaryColor?: string | null;
  isValidHex: (c: string | null | undefined) => c is string;
}): string | null {
  const eventAccent = input.themeAccentColor?.trim() || null;
  if (input.isValidHex(eventAccent)) return eventAccent;

  const legacy = input.pageConfigAccentColor?.trim() || null;
  if (input.isValidHex(legacy)) return legacy;

  const primary = input.themePrimaryColor?.trim() || null;
  if (input.isValidHex(primary)) return primary;

  return null;
}
