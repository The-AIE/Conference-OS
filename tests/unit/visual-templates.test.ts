/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import { isValidHex } from '@/lib/theme';
import {
  DEFAULT_VISUAL_TEMPLATE,
  VISUAL_TEMPLATE_IDS,
  VISUAL_TEMPLATES,
  getVisualTemplate,
  isVisualTemplateId,
  mergeVisualTemplateIntoFeatures,
  resolveCanonicalAccent,
  resolveVisualTemplate,
  visualTemplateDataAttr,
} from '@/lib/visual-templates';
import { parseEventFeatures } from '@/lib/event-features';

describe('visual template registry (#661)', () => {
  it('ships exactly Orbit and Broadside', () => {
    expect(VISUAL_TEMPLATE_IDS).toEqual(['orbit', 'broadside']);
    expect(DEFAULT_VISUAL_TEMPLATE).toBe('orbit');
  });

  it('defines structural diffs on nav, hero, speaker, and schedule', () => {
    const orbit = VISUAL_TEMPLATES.orbit.structure;
    const broadside = VISUAL_TEMPLATES.broadside.structure;

    expect(orbit.navVariant).not.toBe(broadside.navVariant);
    expect(orbit.heroVariant).not.toBe(broadside.heroVariant);
    expect(orbit.speakerCardVariant).not.toBe(broadside.speakerCardVariant);
    expect(orbit.scheduleRowVariant).not.toBe(broadside.scheduleRowVariant);
    expect(orbit.shellGround).not.toBe(broadside.shellGround);

    expect(orbit.navVariant).toBe('compact-dark');
    expect(broadside.navVariant).toBe('editorial-light');
    expect(orbit.heroVariant).toBe('full-bleed-layered');
    expect(broadside.heroVariant).toBe('typographic-split');
    expect(orbit.speakerCardVariant).toBe('flip-dense');
    expect(broadside.speakerCardVariant).toBe('portrait-editorial');
    expect(orbit.scheduleRowVariant).toBe('dense-grid');
    expect(broadside.scheduleRowVariant).toBe('timeline-column');
  });

  it('defaults missing/unknown features to Orbit (existing events unchanged)', () => {
    expect(resolveVisualTemplate(null)).toBe('orbit');
    expect(resolveVisualTemplate(undefined)).toBe('orbit');
    expect(resolveVisualTemplate({})).toBe('orbit');
    expect(resolveVisualTemplate({ sms_suite: true })).toBe('orbit');
    expect(resolveVisualTemplate({ visual_template: 'unknown' })).toBe('orbit');
    expect(resolveVisualTemplate({ visual_template: 'broadside' })).toBe(
      'broadside'
    );
    expect(resolveVisualTemplate({ visual_template: 'BROADSIDE' })).toBe(
      'broadside'
    );
    expect(resolveVisualTemplate({ visual_template: ' orbit ' })).toBe('orbit');
  });

  it('merges template into features without clobbering boolean flags', () => {
    const withBroadside = mergeVisualTemplateIntoFeatures(
      { sms_suite: true, attendee_directory: false },
      'broadside'
    );
    expect(withBroadside).toEqual({
      sms_suite: true,
      attendee_directory: false,
      visual_template: 'broadside',
    });
    // Boolean parser still sees only flags.
    expect(parseEventFeatures(withBroadside)).toEqual({
      sms_suite: true,
      attendee_directory: false,
    });

    // Orbit removes the key so default stays implicit.
    const backToOrbit = mergeVisualTemplateIntoFeatures(withBroadside, 'orbit');
    expect(backToOrbit.visual_template).toBeUndefined();
    expect(backToOrbit.sms_suite).toBe(true);
  });

  it('isVisualTemplateId / getVisualTemplate / data attr helpers', () => {
    expect(isVisualTemplateId('orbit')).toBe(true);
    expect(isVisualTemplateId('broadside')).toBe(true);
    expect(isVisualTemplateId('dark')).toBe(false);
    expect(getVisualTemplate('broadside').label).toBe('Broadside');
    expect(getVisualTemplate('nope').id).toBe('orbit');
    expect(visualTemplateDataAttr('broadside')).toBe('broadside');
  });
});

describe('resolveCanonicalAccent (#661 authority)', () => {
  it('prefers Event.themeAccentColor over EventPageConfig.accentColor', () => {
    expect(
      resolveCanonicalAccent({
        themeAccentColor: '#ef8b39',
        pageConfigAccentColor: '#112233',
        themePrimaryColor: '#307fe2',
        isValidHex,
      })
    ).toBe('#ef8b39');
  });

  it('falls back to legacy page config accent when Event accent is null', () => {
    expect(
      resolveCanonicalAccent({
        themeAccentColor: null,
        pageConfigAccentColor: '#112233',
        themePrimaryColor: '#307fe2',
        isValidHex,
      })
    ).toBe('#112233');
  });

  it('falls back to theme primary, then null', () => {
    expect(
      resolveCanonicalAccent({
        themeAccentColor: null,
        pageConfigAccentColor: 'nope',
        themePrimaryColor: '#307fe2',
        isValidHex,
      })
    ).toBe('#307fe2');

    expect(
      resolveCanonicalAccent({
        themeAccentColor: null,
        pageConfigAccentColor: null,
        themePrimaryColor: null,
        isValidHex,
      })
    ).toBeNull();
  });
});
