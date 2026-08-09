'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState } from 'react';
import type { Event, EventPageConfig } from '@prisma/client';
import { ChevronDown, ChevronUp, ExternalLink, Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';
import {
  EVENT_PAGE_SECTION_LABELS,
  getDefaultSectionConfig,
  parseSectionConfig,
  type EventPageSectionKey,
  type SectionConfigEntry,
} from '@/lib/event-page-config';
import { getEventTypeLabel } from '@/lib/event-type';
import { getReadableTextColor } from '@/lib/theme';
import { urlFieldError } from '@/lib/url-field-guard';
import {
  updateEventPageConfig,
  type AttendeeOrganizationDto,
} from '../actions';
import AttendeeOrganizationsSection from './attendee-organizations';
import { EventImageUploadButton } from './event-image-upload';

interface PublicPageSectionProps {
  event: Event;
  pageConfig: EventPageConfig | null;
  /** #322: curated orgs for the public hero marquee. */
  attendeeOrganizations?: AttendeeOrganizationDto[];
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
  const textOnAccent = getReadableTextColor(effective);
  return (
    <div>
      <label className="mb-1 block text-sm font-medium text-gray-300">{label}</label>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="color"
          value={effective}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-12 cursor-pointer rounded border border-gray-600 bg-gray-800"
          aria-label={`${label} color picker`}
        />
        <input
          type="text"
          value={value}
          placeholder={fallback}
          onChange={(e) => onChange(e.target.value)}
          className="w-32 rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          aria-label={`${label} hex value`}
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
        <span
          className="inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold"
          style={{ backgroundColor: effective, color: textOnAccent }}
        >
          AA preview
        </span>
      </div>
      <p className="mt-1 text-xs text-gray-500">
        Text on buttons uses black or white for WCAG-AA contrast.
      </p>
    </div>
  );
}

export default function PublicPageSection({
  event,
  pageConfig,
  attendeeOrganizations = [],
}: PublicPageSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [sections, setSections] = useState<SectionConfigEntry[]>(() =>
    parseSectionConfig(pageConfig?.sections ?? null, event.eventType)
  );
  const [heroHeadline, setHeroHeadline] = useState(
    pageConfig?.heroHeadline ?? ''
  );
  const [heroSubhead, setHeroSubhead] = useState(pageConfig?.heroSubhead ?? '');
  const [heroCtaLabel, setHeroCtaLabel] = useState(
    pageConfig?.heroCtaLabel ?? ''
  );
  const [heroCtaHref, setHeroCtaHref] = useState(pageConfig?.heroCtaHref ?? '');
  const [aboutBody, setAboutBody] = useState(pageConfig?.aboutBody ?? '');
  const [logoUrl, setLogoUrl] = useState(
    pageConfig?.logoUrl ?? event.logoUrl ?? ''
  );
  const [heroImageUrl, setHeroImageUrl] = useState(
    pageConfig?.heroImageUrl ?? event.bannerUrl ?? ''
  );
  // #661: Event.themeAccentColor is canonical; pageConfig.accentColor is legacy.
  const [accentColor, setAccentColor] = useState(
    event.themeAccentColor ??
      pageConfig?.accentColor ??
      event.themePrimaryColor ??
      ''
  );

  const previewHref = useMemo(() => `/events/${event.slug}`, [event.slug]);

  const moveSection = (index: number, direction: -1 | 1) => {
    setSections((prev) => {
      const next = [...prev];
      const target = index + direction;
      if (target < 0 || target >= next.length) return prev;
      const tmp = next[index];
      next[index] = next[target];
      next[target] = tmp;
      return next;
    });
  };

  const toggleVisible = (key: EventPageSectionKey) => {
    setSections((prev) =>
      prev.map((entry) =>
        entry.key === key ? { ...entry, visible: !entry.visible } : entry
      )
    );
  };

  const resetSections = () => {
    // Reset to type-aware defaults (Dinner hides CFP/tracks/sponsors, etc.).
    setSections(getDefaultSectionConfig(event.eventType));
  };

  const handleSave = async () => {
    if (accentColor && !HEX_RE.test(accentColor)) {
      toast.error('Accent color must be a hex value like #ef8b39');
      return;
    }
    // #1209: shared client-safe URL guard — data:/over-length must not leave
    // the browser (Next server-action body limit). Server still validates.
    // Cover every URL column this form posts (logo, hero image, CTA href).
    const logoError = urlFieldError(logoUrl, {
      label: 'Public page logo URL',
      allowSiteRelativePath: false,
    });
    if (logoError) {
      toast.error(logoError);
      return;
    }
    const heroError = urlFieldError(heroImageUrl, {
      label: 'Hero image URL',
      allowSiteRelativePath: false,
    });
    if (heroError) {
      toast.error(heroError);
      return;
    }
    // CTA accepts site-relative paths (`/events/…/register`) as well as https.
    const ctaError = urlFieldError(heroCtaHref, {
      label: 'Primary CTA link',
      allowSiteRelativePath: true,
    });
    if (ctaError) {
      toast.error(ctaError);
      return;
    }
    setIsLoading(true);
    try {
      await updateEventPageConfig(event.id, {
        sections,
        heroHeadline: heroHeadline.trim() || null,
        heroSubhead: heroSubhead.trim() || null,
        heroCtaLabel: heroCtaLabel.trim() || null,
        heroCtaHref: heroCtaHref.trim() || null,
        aboutBody: aboutBody.trim() || null,
        logoUrl: logoUrl.trim() || null,
        heroImageUrl: heroImageUrl.trim() || null,
        accentColor: accentColor.trim() || null,
      });
      toast.success('Public page settings saved');
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : 'Failed to save public page settings'
      );
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-10">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-xl font-semibold text-white">Public page</h2>
          <p className="mt-1 text-sm text-gray-400">
            Control section order and visibility, hero copy, About, and branding
            for the public event landing page. Empty fields fall back to event
            defaults; sections without data never show placeholders. Unconfigured
            section visibility defaults follow this event&apos;s type (
            {getEventTypeLabel(event.eventType)}).
          </p>
        </div>
        <a
          href={previewHref}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-md border border-gray-600 px-3 py-2 text-sm font-medium text-gray-200 transition-colors hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" />
          Preview public page
        </a>
      </div>

      {/* Sections order + visibility */}
      <div>
        <div className="mb-3 flex items-center justify-between gap-3">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
            Sections
          </h3>
          <button
            type="button"
            onClick={resetSections}
            className="text-xs text-gray-500 hover:text-gray-300"
          >
            Reset to {getEventTypeLabel(event.eventType)} defaults
          </button>
        </div>
        <ul className="divide-y divide-gray-700 rounded-lg border border-gray-700 bg-gray-900/50">
          {sections.map((entry, index) => (
            <li
              key={entry.key}
              className="flex items-center gap-3 px-3 py-2.5"
            >
              <div className="flex flex-col">
                <button
                  type="button"
                  onClick={() => moveSection(index, -1)}
                  disabled={index === 0}
                  className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-30"
                  aria-label={`Move ${EVENT_PAGE_SECTION_LABELS[entry.key]} up`}
                >
                  <ChevronUp className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => moveSection(index, 1)}
                  disabled={index === sections.length - 1}
                  className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-30"
                  aria-label={`Move ${EVENT_PAGE_SECTION_LABELS[entry.key]} down`}
                >
                  <ChevronDown className="h-4 w-4" />
                </button>
              </div>
              <span className="min-w-0 flex-1 text-sm font-medium text-white">
                {EVENT_PAGE_SECTION_LABELS[entry.key]}
              </span>
              <button
                type="button"
                onClick={() => toggleVisible(entry.key)}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  entry.visible
                    ? 'bg-blue-600/20 text-blue-200 hover:bg-blue-600/30'
                    : 'bg-gray-800 text-gray-400 hover:bg-gray-700'
                }`}
                aria-pressed={entry.visible}
                aria-label={`${entry.visible ? 'Hide' : 'Show'} ${EVENT_PAGE_SECTION_LABELS[entry.key]}`}
              >
                {entry.visible ? (
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {entry.visible ? 'Visible' : 'Hidden'}
              </button>
            </li>
          ))}
        </ul>
      </div>

      {/* Hero */}
      <div className="space-y-4">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
          Hero
        </h3>
        <div>
          <label
            htmlFor="public-hero-headline"
            className="mb-1 block text-sm font-medium text-gray-300"
          >
            Headline
          </label>
          <input
            id="public-hero-headline"
            type="text"
            value={heroHeadline}
            onChange={(e) => setHeroHeadline(e.target.value)}
            placeholder={event.name}
            className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          />
          <p className="mt-1 text-xs text-gray-500">
            Leave blank to use the event name.
          </p>
        </div>
        <div>
          <label
            htmlFor="public-hero-subhead"
            className="mb-1 block text-sm font-medium text-gray-300"
          >
            Subhead
          </label>
          <textarea
            id="public-hero-subhead"
            value={heroSubhead}
            onChange={(e) => setHeroSubhead(e.target.value)}
            rows={2}
            placeholder={event.description || 'Optional subhead under the title'}
            className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="public-hero-cta-label"
              className="mb-1 block text-sm font-medium text-gray-300"
            >
              Primary CTA label
            </label>
            <input
              id="public-hero-cta-label"
              type="text"
              value={heroCtaLabel}
              onChange={(e) => setHeroCtaLabel(e.target.value)}
              placeholder="Register"
              className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label
              htmlFor="public-hero-cta-href"
              className="mb-1 block text-sm font-medium text-gray-300"
            >
              Primary CTA link
            </label>
            <input
              id="public-hero-cta-href"
              type="text"
              value={heroCtaHref}
              onChange={(e) => setHeroCtaHref(e.target.value)}
              placeholder={`/events/${event.slug}/register`}
              className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
            />
            <p className="mt-1 text-xs text-gray-500">
              Relative path or full https URL. Both label and link are required
              for a custom CTA.
            </p>
          </div>
        </div>
      </div>

      {/* #322: attendee-organization marquee under the hero */}
      <AttendeeOrganizationsSection
        eventId={event.id}
        initialOrgs={attendeeOrganizations}
      />

      {/* About */}
      <div>
        <h3 className="mb-3 text-sm font-semibold uppercase tracking-wide text-gray-400">
          About / intro
        </h3>
        <label
          htmlFor="public-about-body"
          className="mb-1 block text-sm font-medium text-gray-300"
        >
          About body
        </label>
        <textarea
          id="public-about-body"
          value={aboutBody}
          onChange={(e) => setAboutBody(e.target.value)}
          rows={8}
          placeholder={
            'Optional intro block. Supports light markdown: **bold**, *italic*, [links](https://…), lists, and paragraphs.'
          }
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
        />
        <p className="mt-1 text-xs text-gray-500">
          When empty, the About section is omitted (no placeholder). Event
          description still appears in the hero subhead by default.
        </p>
      </div>

      {/* Branding */}
      <div className="space-y-4">
        <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
          Branding
        </h3>
        <div>
          <label
            htmlFor="public-logo-url"
            className="mb-1 block text-sm font-medium text-gray-300"
          >
            Logo URL
          </label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <input
              id="public-logo-url"
              type="url"
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
              placeholder={event.logoUrl || 'https://example.com/logo.png'}
              className="min-w-0 flex-1 rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
            />
            <EventImageUploadButton
              eventId={event.id}
              kind="logo"
              disabled={isLoading}
              onUploaded={setLogoUrl}
            />
          </div>
          <p className="mt-1 text-xs text-gray-500">
            Upload a PNG, JPG, or WebP (max 4MB), or paste an image URL.
          </p>
          {logoUrl && (
            <div
              className="mt-3 inline-block rounded-md p-3"
              style={{ background: '#0b1426' }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={logoUrl} alt="Logo preview" className="h-8 w-auto" />
            </div>
          )}
        </div>
        <div>
          <label
            htmlFor="public-hero-image-url"
            className="mb-1 block text-sm font-medium text-gray-300"
          >
            Hero image / background URL
          </label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
            <input
              id="public-hero-image-url"
              type="url"
              value={heroImageUrl}
              onChange={(e) => setHeroImageUrl(e.target.value)}
              placeholder={event.bannerUrl || 'https://example.com/hero.jpg'}
              className="min-w-0 flex-1 rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
            />
            <EventImageUploadButton
              eventId={event.id}
              kind="hero"
              disabled={isLoading}
              onUploaded={setHeroImageUrl}
            />
          </div>
          <p className="mt-1 text-xs text-gray-500">
            Upload a PNG, JPG, or WebP (max 8MB), or paste an image URL.
          </p>
        </div>
        <ColorField
          label="Accent color"
          value={accentColor}
          fallback="#ef8b39"
          onChange={setAccentColor}
        />
      </div>

      <button
        type="button"
        onClick={handleSave}
        disabled={isLoading}
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
      >
        {isLoading ? 'Saving…' : 'Save public page'}
      </button>
    </div>
  );
}
