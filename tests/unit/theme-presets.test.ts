/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  THEME_PRESETS,
  THEME_FONTS,
  BUTTON_STYLES,
  getThemePreset,
  matchThemePreset,
  isValidHex,
  buildThemeCss,
  type ThemePresetId,
} from '@/lib/theme';

const EXPECTED_IDS: ThemePresetId[] = ['launchpad', 'dark', 'minimal', 'corporate'];

describe('THEME_PRESETS', () => {
  it('has exactly the four expected preset ids', () => {
    expect(THEME_PRESETS).toHaveLength(4);
    expect(THEME_PRESETS.map((p) => p.id).sort()).toEqual([...EXPECTED_IDS].sort());
  });

  it('uses valid #rrggbb hex for all color fields', () => {
    for (const preset of THEME_PRESETS) {
      expect(isValidHex(preset.themePrimaryColor), `${preset.id} primary`).toBe(true);
      expect(isValidHex(preset.themeAccentColor), `${preset.id} accent`).toBe(true);
      expect(isValidHex(preset.themeDarkBg), `${preset.id} darkBg`).toBe(true);
    }
  });

  it('references known fonts and button styles', () => {
    for (const preset of THEME_PRESETS) {
      expect(THEME_FONTS[preset.themeFont], `${preset.id} font`).toBeDefined();
      expect(BUTTON_STYLES[preset.themeButtonStyle], `${preset.id} button`).toBeDefined();
    }
  });

  it('getThemePreset returns the matching preset or undefined', () => {
    expect(getThemePreset('launchpad')?.label).toBe('Launchpad');
    expect(getThemePreset('corporate')?.id).toBe('corporate');
    expect(getThemePreset('unknown')).toBeUndefined();
  });
});

describe('matchThemePreset', () => {
  it('returns launchpad for known Launchpad colors (case-insensitive hex)', () => {
    const launchpad = getThemePreset('launchpad')!;
    expect(
      matchThemePreset({
        themePrimaryColor: launchpad.themePrimaryColor.toUpperCase(),
        themeAccentColor: launchpad.themeAccentColor,
        themeDarkBg: launchpad.themeDarkBg,
        themeFont: null,
        themeButtonStyle: null,
      })
    ).toBe('launchpad');
  });

  it('matches each preset when all fields align', () => {
    for (const preset of THEME_PRESETS) {
      expect(
        matchThemePreset({
          themePrimaryColor: preset.themePrimaryColor,
          themeAccentColor: preset.themeAccentColor,
          themeDarkBg: preset.themeDarkBg,
          themeFont: preset.themeFont === 'geist' ? null : preset.themeFont,
          themeButtonStyle: preset.themeButtonStyle === 'pill' ? null : preset.themeButtonStyle,
        })
      ).toBe(preset.id);
    }
  });

  it('returns null for arbitrary custom colors', () => {
    expect(
      matchThemePreset({
        themePrimaryColor: '#ff00aa',
        themeAccentColor: '#00ffaa',
        themeDarkBg: '#112233',
        themeFont: 'inter',
        themeButtonStyle: 'rounded',
      })
    ).toBeNull();
  });

  it('returns null when colors are missing', () => {
    expect(
      matchThemePreset({
        themePrimaryColor: null,
        themeAccentColor: null,
        themeDarkBg: null,
        themeFont: null,
        themeButtonStyle: null,
      })
    ).toBeNull();
  });
});

describe('buildThemeCss with presets', () => {
  for (const id of ['dark', 'minimal', 'corporate'] as const) {
    it(`produces non-empty CSS containing primary for ${id}`, () => {
      const preset = getThemePreset(id)!;
      const css = buildThemeCss({
        themePrimaryColor: preset.themePrimaryColor,
        themeAccentColor: preset.themeAccentColor,
        themeDarkBg: preset.themeDarkBg,
        themeFont: preset.themeFont,
        themeButtonStyle: preset.themeButtonStyle,
      });
      expect(css.length).toBeGreaterThan(0);
      expect(css).toContain(preset.themePrimaryColor);
      expect(css).toContain('[data-event-theme]');
    });
  }
});
