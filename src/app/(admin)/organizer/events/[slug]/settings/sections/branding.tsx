'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import type { Event } from '@prisma/client';
import { updateBranding } from '../actions';
import { toast } from 'sonner';
import {
  THEME_FONTS,
  BUTTON_STYLES,
  THEME_PRESETS,
  matchThemePreset,
  type ThemePreset,
} from '@/lib/theme';
import { urlFieldError } from '@/lib/url-field-guard';
import {
  VISUAL_TEMPLATES,
  VISUAL_TEMPLATE_IDS,
  resolveVisualTemplate,
  type VisualTemplateId,
} from '@/lib/visual-templates';
import { buildEventSegmentIcons } from '@/lib/event-favicon';
import type { SiteIcons } from '@/lib/site-favicon';

interface BrandingSectionProps {
  siteIcons?: SiteIcons | null;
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

export default function BrandingSection({ event, siteIcons }: BrandingSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [logoUrl, setLogoUrl] = useState(event.logoUrl || '');
  /** Optional square mark used only for the tab icon; empty = generate from logo. */
  const [faviconSourceUrl, setFaviconSourceUrl] = useState(event.logoUrl || '');
  const [faviconMode, setFaviconMode] = useState<'from-logo' | 'custom'>('from-logo');
  const [primary, setPrimary] = useState(event.themePrimaryColor || '');
  const [accent, setAccent] = useState(event.themeAccentColor || '');
  const [darkBg, setDarkBg] = useState(event.themeDarkBg || '');
  const [font, setFont] = useState(event.themeFont || 'geist');
  const [buttonStyle, setButtonStyle] = useState(event.themeButtonStyle || 'pill');
  const [visualTemplate, setVisualTemplate] = useState<VisualTemplateId>(() =>
    resolveVisualTemplate(event.features)
  );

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

    // #1209: reject data:/over-length logo URLs client-side before the action
    // (same shared guard as org settings + event details banner).
    const logoUrlError = urlFieldError(logoUrl, {
      label: 'Logo URL',
      allowSiteRelativePath: true,
    });
    if (logoUrlError) {
      toast.error(logoUrlError);
      return;
    }
    if (faviconMode === 'custom') {
      const faviconError = urlFieldError(faviconSourceUrl, {
        label: 'Favicon URL',
        allowSiteRelativePath: true,
      });
      if (faviconError) {
        toast.error(faviconError);
        return;
      }
    }

    // No Event.faviconUrl column: custom square mark is stored as logoUrl when
    // the organizer chooses "dedicated favicon" without a separate header logo,
    // or they keep a square logo that works for both. Prefer from-logo mode.
    let logoToSave = logoUrl.trim() || null;
    if (faviconMode === 'custom') {
      const custom = faviconSourceUrl.trim();
      if (!custom) {
        toast.error('Enter a square image URL for the dedicated favicon, or switch to “From logo”.');
        return;
      }
      // Dedicated mark becomes the logo source for icon generation. If they also
      // set a wordmark logo above, keep the wordmark (header) and warn that the
      // tab icon still follows logo until a favicon field ships.
      if (!logoToSave) {
        logoToSave = custom;
      } else if (custom !== logoToSave) {
        // Store the dedicated mark as logoUrl so /events/[slug]/icon uses it.
        // Wordmarks for the landing page can still live on EventPageConfig.logoUrl.
        logoToSave = custom;
        toast.message('Saved square mark as the event logo (tab icon source). Set Public page → Logo if you still need a wide wordmark on the landing page.');
      }
    }

    setIsLoading(true);
    try {
      await updateBranding(event.id, {
        logoUrl: logoToSave,
        themePrimaryColor: primary || null,
        themeAccentColor: accent || null,
        themeDarkBg: darkBg || null,
        themeFont: font === 'geist' ? null : font,
        themeButtonStyle: buttonStyle === 'pill' ? null : buttonStyle,
        visualTemplate,
      });
      toast.success('Branding updated');
    } catch (error) {
      toast.error('Failed to update branding');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "branding",
      });
    } finally {
      setIsLoading(false);
    }
  };

  // Same URLs the public event <head> uses — never hand-roll a second path (#1752).
  const segmentIcons = buildEventSegmentIcons(event.slug);
  const iconPreviewSrc = segmentIcons.shortcut[0].url;
  const applePreviewSrc = segmentIcons.apple[0].url;
  const effectiveLogo = logoUrl.trim();

  return (
    <div className="space-y-8">
      <div>
        <h2 className="text-xl font-semibold text-white">Branding & Theme</h2>
        <p className="mt-1 text-sm text-gray-400">
          Logo, favicon, colors, typography, and button styling for this event&apos;s public pages.
        </p>
      </div>

      {/* Logo */}
      <div>
        <label className="mb-1 block text-sm font-medium text-gray-300">
          Logo URL (SVG or PNG)
        </label>
        <input
          type="text"
          value={logoUrl}
          onChange={(e) => setLogoUrl(e.target.value)}
          placeholder="https://example.com/logo.svg or /events/my-event/logo.svg"
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
        />
        <p className="mt-1 text-xs text-gray-500">
          Shown in the public site header. SVG recommended; transparent PNG also works.
          Height displays at 32px. Site paths like <code className="text-gray-400">/events/…/logo.svg</code> are allowed.
        </p>
        {logoUrl && (
          <div className="mt-3 inline-block rounded-md bg-space-900 p-3" style={{ background: '#0b1426' }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logoUrl} alt="Logo preview" className="h-8 w-auto" />
          </div>
        )}
      </div>

      {/* Official shared site icons are edited in organization settings. */}
      {siteIcons ? (
        <div className="rounded-lg border border-gray-700 bg-gray-800/50 p-4">
          <h3 className="text-sm font-medium text-gray-200">Favicon / tab icon</h3>
          <p className="mt-1 text-sm text-gray-300">
            This event uses the All Things AI site favicon. Update it in{' '}
            <a href="/organizer/organization" className="text-blue-300 underline">site settings</a>.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element -- exact favicon preview */}
          <img
            src={siteIcons.icon.find((icon) => icon.sizes === '32x32')?.url ?? siteIcons.icon[0].url}
            width={32} height={32} alt="Site favicon preview" className="mt-3"
          />
        </div>
      ) : (
      /* Favicon (#746) — generated from logo; no schema field */
      <div className="rounded-lg border border-gray-700 bg-gray-800/50 p-4">
        <h3 className="text-sm font-medium text-gray-200">Favicon / tab icon</h3>
        <p className="mt-1 text-xs text-gray-500">
          Public event pages serve a per-event favicon at{' '}
          <code className="text-gray-400">/events/{event.slug}/icon</code>
          {' '}(32 / 192 / 512) and an Apple touch icon (180). Generated from the
          logo with a square crop when set; otherwise a letter mark from the event name.
        </p>

        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Favicon source">
          <button
            type="button"
            onClick={() => {
              setFaviconMode('from-logo');
              setFaviconSourceUrl(logoUrl);
            }}
            aria-pressed={faviconMode === 'from-logo'}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
              faviconMode === 'from-logo'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
            }`}
          >
            Generate from logo
          </button>
          <button
            type="button"
            onClick={() => setFaviconMode('custom')}
            aria-pressed={faviconMode === 'custom'}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
              faviconMode === 'custom'
                ? 'bg-blue-600 text-white'
                : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
            }`}
          >
            Dedicated square mark
          </button>
        </div>

        {faviconMode === 'custom' && (
          <div className="mt-3">
            <label htmlFor="favicon-source-url" className="mb-1 block text-sm font-medium text-gray-300">
              Square mark URL
            </label>
            <input
              id="favicon-source-url"
              type="text"
              value={faviconSourceUrl}
              onChange={(e) => setFaviconSourceUrl(e.target.value)}
              placeholder="https://example.com/mark.png or /brand/mark.svg"
              className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
            />
            <p className="mt-1 text-xs text-gray-500">
              Prefer a square PNG/SVG. Saved as this event&apos;s logo URL so the dynamic
              favicon route can use it without a schema change. For a wide header wordmark,
              set Public page → Logo after saving.
            </p>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-end gap-4">
          <div>
            <p className="mb-1 text-xs font-medium text-gray-400">Live tab icon preview</p>
            <div
              className="flex h-12 w-12 items-center justify-center overflow-hidden rounded-md border border-gray-600"
              style={{ background: darkBg && HEX_RE.test(darkBg) ? darkBg : '#18181b' }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                key={`${iconPreviewSrc}:${effectiveLogo}:${faviconMode}`}
                src={iconPreviewSrc}
                alt="Generated favicon preview"
                width={32}
                height={32}
                className="h-8 w-8"
              />
            </div>
          </div>
          <div>
            <p className="mb-1 text-xs font-medium text-gray-400">Apple touch (180)</p>
            <div className="flex h-14 w-14 items-center justify-center overflow-hidden rounded-xl border border-gray-600 bg-gray-900">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={applePreviewSrc}
                alt="Apple touch icon preview"
                width={48}
                height={48}
                className="h-12 w-12"
              />
            </div>
          </div>
          {!effectiveLogo && faviconMode === 'from-logo' && (
            <p className="text-xs text-amber-400/90">
              No logo yet — public pages use a letter mark until you set one.
            </p>
          )}
        </div>
      </div>

      )}

      {/* #661 visual template chooser — structural art direction, not colors. */}
      <div>
        <h3 className="text-sm font-medium text-gray-300">Visual template</h3>
        <p className="mt-1 text-xs text-gray-500">
          Two distinct art directions for the public site. Brand colors below still
          apply inside the chosen template. Default is Orbit (current look).
        </p>
        <div
          className="mt-3 grid gap-3 sm:grid-cols-2"
          role="radiogroup"
          aria-label="Visual template"
          data-testid="visual-template-picker"
        >
          {VISUAL_TEMPLATE_IDS.map((id) => {
            const def = VISUAL_TEMPLATES[id];
            const selected = visualTemplate === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setVisualTemplate(id)}
                className={`rounded-lg border p-4 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900 ${
                  selected
                    ? 'border-blue-500 bg-gray-800/80 ring-1 ring-blue-500/40'
                    : 'border-gray-600 bg-gray-800 hover:border-gray-500'
                }`}
              >
                <div className="text-sm font-semibold text-white">{def.label}</div>
                <p className="mt-1 text-xs text-gray-400">{def.description}</p>
                <p className="mt-2 text-[11px] leading-relaxed text-gray-500">
                  {def.artDirection}
                </p>
                <ul className="mt-3 space-y-0.5 text-[11px] text-gray-500">
                  <li>Nav: {def.structure.navVariant}</li>
                  <li>Hero: {def.structure.heroVariant}</li>
                  <li>Speakers: {def.structure.speakerCardVariant}</li>
                  <li>Schedule: {def.structure.scheduleRowVariant}</li>
                </ul>
              </button>
            );
          })}
        </div>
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
