'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Event } from '@prisma/client';
import { updateBranding } from '../actions';
import { toast } from 'sonner';
import {
  THEME_FONTS,
  BUTTON_STYLES,
  THEME_PRESETS,
  matchThemePreset,
  type ThemePreset,
} from '@/lib/theme';

interface BrandingSectionProps {
  event: Event;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function ColorField({
  label,
  value,
  fallback,
  onChange,
}: {
  label: string;
  value: string;
  fallback: string;
  onChange: (v: string) => void;
}) {
  const effective = HEX_RE.test(value) ? value : fallback;
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-gray-300">{label}</label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          value={effective}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-12 cursor-pointer rounded border border-gray-600 bg-gray-800"
        />
        <input
          type="text"
          value={value}
          placeholder={fallback}
          onChange={(e) => onChange(e.target.value)}
          className="w-32 rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            className="text-xs text-gray-500 hover:text-gray-300"
          >
            Reset
          </button>
        )}
      </div>
    </div>
  );
}

export default function BrandingSection({ event }: BrandingSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [logoUrl, setLogoUrl] = useState(event.logoUrl || '');
  const [primary, setPrimary] = useState(event.themePrimaryColor || '');
  const [accent, setAccent] = useState(event.themeAccentColor || '');
  const [darkBg, setDarkBg] = useState(event.themeDarkBg || '');
  const [font, setFont] = useState(event.themeFont || 'geist');
  const [buttonStyle, setButtonStyle] = useState(event.themeButtonStyle || 'pill');

  const selectedPresetId = matchThemePreset({
    themePrimaryColor: primary || null,
    themeAccentColor: accent || null,
    themeDarkBg: darkBg || null,
    themeFont: font === 'geist' ? null : font,
    themeButtonStyle: buttonStyle === 'pill' ? null : buttonStyle,
  });

  const applyPreset = (preset: ThemePreset) => {
    setPrimary(preset.themePrimaryColor);
    setAccent(preset.themeAccentColor);
    setDarkBg(preset.themeDarkBg);
    setFont(preset.themeFont);
    setButtonStyle(preset.themeButtonStyle);
  };

  const handleSave = async () => {
    for (const [label, v] of [
      ['Primary color', primary],
      ['Accent color', accent],
      ['Dark background', darkBg],
    ] as const) {
      if (v && !HEX_RE.test(v)) {
        toast.error(`${label} must be a hex value like #307fe2`);
        return;
      }
    }
    setIsLoading(true);
    try {
      await updateBranding(event.id, {
        logoUrl: logoUrl.trim() || null,
        themePrimaryColor: primary || null,
        themeAccentColor: accent || null,
        themeDarkBg: darkBg || null,
        themeFont: font === 'geist' ? null : font,
        themeButtonStyle: buttonStyle === 'pill' ? null : buttonStyle,
      });
      toast.success('Branding updated');
    } catch (error) {
      toast.error('Failed to update branding');
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xl font-semibold text-white">Branding & Theme</h2>
        <p className="mt-1 text-sm text-gray-400">
          Logo, colors, typography, and button styling for this event&apos;s public pages.
        </p>
      </div>

      {/* Logo */}
      <div>
        <label className="mb-1 block text-sm font-medium text-gray-300">
          Logo URL (SVG or PNG)
        </label>
        <input
          type="url"
          value={logoUrl}
          onChange={(e) => setLogoUrl(e.target.value)}
          placeholder="https://example.com/logo.svg"
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
        />
        <p className="mt-1 text-xs text-gray-500">
          Shown in the public site header. SVG recommended; transparent PNG also works.
          Height displays at 32px.
        </p>
        {logoUrl && (
          <div className="mt-3 inline-block rounded-md bg-space-900 p-3" style={{ background: '#0b1426' }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logoUrl} alt="Logo preview" className="h-8 w-auto" />
          </div>
        )}
      </div>

      {/* Theme library */}
      <div>
        <h3 className="text-sm font-medium text-gray-300">Theme presets</h3>
        <p className="mt-1 text-xs text-gray-500">
          Start from a preset, then tweak colors, font, and buttons below. Changes apply when you
          save branding.
        </p>
        <div
          className="mt-3 grid gap-3 sm:grid-cols-2"
          role="group"
          aria-label="Theme presets"
        >
          {THEME_PRESETS.map((preset) => {
            const selected = selectedPresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                aria-pressed={selected}
                className={`rounded-lg border p-4 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900 ${
                  selected
                    ? 'border-blue-500 bg-gray-800/80 ring-1 ring-blue-500/40'
                    : 'border-gray-600 bg-gray-800 hover:border-gray-500'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white">{preset.label}</div>
                    <p className="mt-0.5 text-xs text-gray-400">{preset.description}</p>
                  </div>
                  <div className="flex shrink-0 gap-1" aria-hidden="true">
                    {[
                      preset.themePrimaryColor,
                      preset.themeAccentColor,
                      preset.themeDarkBg,
                    ].map((hex) => (
                      <span
                        key={hex}
                        className="h-5 w-5 rounded-full border border-gray-500/60"
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                    ))}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Colors */}
      <div className="grid gap-6 sm:grid-cols-3">
        <ColorField label="Primary color" value={primary} fallback="#307fe2" onChange={setPrimary} />
        <ColorField label="Accent color" value={accent} fallback="#ef8b39" onChange={setAccent} />
        <ColorField label="Dark background" value={darkBg} fallback="#0b1426" onChange={setDarkBg} />
      </div>

      {/* Font */}
      <div className="grid gap-6 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-300">Font</label>
          <select
            value={font}
            onChange={(e) => setFont(e.target.value)}
            className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          >
            {Object.entries(THEME_FONTS).map(([key, f]) => (
              <option key={key} value={key}>
                {f.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium text-gray-300">Button style</label>
          <select
            value={buttonStyle}
            onChange={(e) => setButtonStyle(e.target.value)}
            className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          >
            {Object.entries(BUTTON_STYLES).map(([key, b]) => (
              <option key={key} value={key}>
                {b.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <button
        onClick={handleSave}
        disabled={isLoading}
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
      >
        {isLoading ? 'Saving…' : 'Save Branding'}
      </button>
    </div>
  );
}
