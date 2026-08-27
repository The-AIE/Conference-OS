'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import {
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type { Event, EventPageConfig } from '@prisma/client';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  GripVertical,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  EVENT_PAGE_SECTION_LABELS,
  getDefaultSectionConfig,
  resolveSectionEntries,
  type EventPageSectionKey,
  type EventPageSectionRow,
  type SectionConfigEntry,
} from '@/lib/event-page-config';
import { getEventTypeLabel } from '@/lib/event-type';
import { getReadableTextColor } from '@/lib/theme';
import { urlFieldError } from '@/lib/url-field-guard';
import {
  reorderEventPageSections,
  setEventPageSectionVisibility,
  updateEventPageConfig,
  type AttendeeOrganizationDto,
  type EventPageSectionDto,
} from '../actions';
import AttendeeOrganizationsSection from './attendee-organizations';
import { EventImageUploadButton } from './event-image-upload';

interface PublicPageSectionProps {
  event: Event;
  pageConfig: EventPageConfig | null;
  /** #1213: EventPageSection rows when present (canonical order/visibility). */
  pageSections?: EventPageSectionDto[];
  /** #322: curated orgs for the public hero marquee. */
  attendeeOrganizations?: AttendeeOrganizationDto[];
}

function arrayMove<T>(list: T[], from: number, to: number): T[] {
  const next = list.slice();
  const [item] = next.splice(from, 1);
  if (item === undefined) return list;
  next.splice(to, 0, item);
  return next;
}

function SortableSectionRow({
  id,
  disabled,
  children,
}: {
  id: string;
  disabled?: boolean;
  children: (handleProps: {
    attributes: ReturnType<typeof useDraggable>['attributes'];
    listeners: ReturnType<typeof useDraggable>['listeners'];
  }) => ReactNode;
}) {
  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    transform,
    isDragging,
  } = useDraggable({ id, disabled });
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id, disabled });

  const setNodeRef = (node: HTMLElement | null) => {
    setDragRef(node);
    setDropRef(node);
  };

  const style: CSSProperties = {
    transform: transform
      ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
      : undefined,
    opacity: isDragging ? 0.55 : 1,
    outline: isOver ? '1px solid rgb(96 165 250 / 0.55)' : undefined,
  };

  return (
    <li ref={setNodeRef} style={style} className="touch-none">
      {children({ attributes, listeners })}
    </li>
  );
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

function dtoToRows(pageSections: EventPageSectionDto[]): EventPageSectionRow[] {
  return pageSections.map((row) => ({
    sectionKey: row.sectionKey,
    position: row.position,
    isVisible: row.isVisible,
  }));
}

function applySectionDtos(dtos: EventPageSectionDto[]): SectionConfigEntry[] {
  return dtos.map((dto) => ({
    key: dto.sectionKey as EventPageSectionKey,
    visible: dto.isVisible,
  }));
}

function toConfigUpdatedAtIso(
  value: Date | string | null | undefined
): string | null {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

export default function PublicPageSection({
  event,
  pageConfig,
  pageSections = [],
  attendeeOrganizations = [],
}: PublicPageSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [sectionsPending, setSectionsPending] = useState(false);
  // #1267: OCC token for EventPageConfig.updatedAt — advanced after every
  // successful sections write so a stale full-form save cannot clobber a
  // newer reorder (and vice versa across tabs once the server re-checks).
  const [configUpdatedAt, setConfigUpdatedAt] = useState<string | null>(() =>
    toConfigUpdatedAtIso(pageConfig?.updatedAt)
  );
  const [sections, setSections] = useState<SectionConfigEntry[]>(() =>
    resolveSectionEntries(
      dtoToRows(pageSections),
      pageConfig?.sections ?? null,
      event.eventType
    )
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
  // #1182: optional hero BACKGROUND video + poster (EventPageConfig columns).
  const [heroVideoUrl, setHeroVideoUrl] = useState(
    pageConfig?.heroVideoUrl ?? ''
  );
  const [heroPosterUrl, setHeroPosterUrl] = useState(
    pageConfig?.heroPosterUrl ?? ''
  );
  // #661: Event.themeAccentColor is canonical; pageConfig.accentColor is legacy.
  const [accentColor, setAccentColor] = useState(
    event.themeAccentColor ??
      pageConfig?.accentColor ??
      event.themePrimaryColor ??
      ''
  );
  // #917: per-event sizzle reel (Event columns, not EventPageConfig).
  const [sizzleVideoUrl, setSizzleVideoUrl] = useState(
    event.sizzleVideoUrl ?? ''
  );
  const [sizzlePosterUrl, setSizzlePosterUrl] = useState(
    event.sizzlePosterUrl ?? ''
  );

  // Full-form save and section mutations must not interleave in this tab.
  // State drives disabled UI; ref serializes same-tick double-fires before re-render.
  const mutationBusy = isLoading || sectionsPending;
  const mutationInFlightRef = useRef(false);

  const previewHref = useMemo(() => `/events/${event.slug}`, [event.slug]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    // KeyboardSensor + move-up/down buttons keep reorder usable without a mouse.
    useSensor(KeyboardSensor)
  );

  const beginMutation = (): boolean => {
    if (mutationInFlightRef.current) return false;
    mutationInFlightRef.current = true;
    return true;
  };

  const endMutation = () => {
    mutationInFlightRef.current = false;
  };

  const persistOrder = async (next: SectionConfigEntry[]) => {
    if (!beginMutation()) return;
    const previous = sections;
    const previousUpdatedAt = configUpdatedAt;
    setSections(next);
    setSectionsPending(true);
    try {
      const saved = await reorderEventPageSections(
        event.id,
        next.map((entry) => entry.key),
        configUpdatedAt
      );
      setSections(applySectionDtos(saved.sections));
      setConfigUpdatedAt(saved.configUpdatedAt);
    } catch (error) {
      setSections(previous);
      setConfigUpdatedAt(previousUpdatedAt);
      toast.error(
        error instanceof Error ? error.message : 'Failed to reorder sections'
      );
    } finally {
      setSectionsPending(false);
      endMutation();
    }
  };

  const moveSection = (index: number, direction: -1 | 1) => {
    if (mutationInFlightRef.current || mutationBusy) return;
    const target = index + direction;
    if (target < 0 || target >= sections.length) return;
    void persistOrder(arrayMove(sections, index, target));
  };

  const onSectionDragEnd = (eventDrag: DragEndEvent) => {
    if (mutationInFlightRef.current || mutationBusy) return;
    const { active, over } = eventDrag;
    if (!over || active.id === over.id) return;
    const from = sections.findIndex((entry) => entry.key === active.id);
    const to = sections.findIndex((entry) => entry.key === over.id);
    if (from < 0 || to < 0 || from === to) return;
    void persistOrder(arrayMove(sections, from, to));
  };

  const toggleVisible = async (key: EventPageSectionKey) => {
    if (!beginMutation()) return;
    const previous = sections;
    const previousUpdatedAt = configUpdatedAt;
    const entry = sections.find((s) => s.key === key);
    if (!entry) {
      endMutation();
      return;
    }
    const nextVisible = !entry.visible;
    setSections((prev) =>
      prev.map((s) => (s.key === key ? { ...s, visible: nextVisible } : s))
    );
    setSectionsPending(true);
    try {
      const saved = await setEventPageSectionVisibility(
        event.id,
        key,
        nextVisible,
        configUpdatedAt
      );
      setSections(applySectionDtos(saved.sections));
      setConfigUpdatedAt(saved.configUpdatedAt);
    } catch (error) {
      setSections(previous);
      setConfigUpdatedAt(previousUpdatedAt);
      toast.error(
        error instanceof Error
          ? error.message
          : 'Failed to update section visibility'
      );
    } finally {
      setSectionsPending(false);
      endMutation();
    }
  };

  const resetSections = async () => {
    if (!beginMutation()) return;
    const defaults = getDefaultSectionConfig(event.eventType);
    const previous = sections;
    const previousUpdatedAt = configUpdatedAt;
    setSections(defaults);
    setSectionsPending(true);
    try {
      // Full write (order + type-aware visibility), not just reorder keys.
      const saved = await updateEventPageConfig(event.id, {
        sections: defaults,
        heroHeadline: heroHeadline.trim() || null,
        heroSubhead: heroSubhead.trim() || null,
        heroCtaLabel: heroCtaLabel.trim() || null,
        heroCtaHref: heroCtaHref.trim() || null,
        aboutBody: aboutBody.trim() || null,
        logoUrl: logoUrl.trim() || null,
        heroImageUrl: heroImageUrl.trim() || null,
        heroVideoUrl: heroVideoUrl.trim() || null,
        heroPosterUrl: heroPosterUrl.trim() || null,
        accentColor: accentColor.trim() || null,
        sizzleVideoUrl: sizzleVideoUrl.trim() || null,
        sizzlePosterUrl: sizzlePosterUrl.trim() || null,
        expectedUpdatedAt: configUpdatedAt,
      });
      setConfigUpdatedAt(toConfigUpdatedAtIso(saved.updatedAt));
      toast.success('Sections reset to defaults');
    } catch (error) {
      setSections(previous);
      setConfigUpdatedAt(previousUpdatedAt);
      toast.error(
        error instanceof Error ? error.message : 'Failed to reset sections'
      );
    } finally {
      setSectionsPending(false);
      endMutation();
    }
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
    // #917: sizzle media — site-relative seeded paths or https.
    const sizzleVideoError = urlFieldError(sizzleVideoUrl, {
      label: 'Sizzle reel URL',
      allowSiteRelativePath: true,
    });
    if (sizzleVideoError) {
      toast.error(sizzleVideoError);
      return;
    }
    const sizzlePosterError = urlFieldError(sizzlePosterUrl, {
      label: 'Sizzle poster URL',
      allowSiteRelativePath: true,
    });
    if (sizzlePosterError) {
      toast.error(sizzlePosterError);
      return;
    }
    // #1182: hero background video + poster — site-relative seeded paths or https.
    const heroVideoError = urlFieldError(heroVideoUrl, {
      label: 'Hero background video URL',
      allowSiteRelativePath: true,
    });
    if (heroVideoError) {
      toast.error(heroVideoError);
      return;
    }
    const heroPosterError = urlFieldError(heroPosterUrl, {
      label: 'Hero background poster URL',
      allowSiteRelativePath: true,
    });
    if (heroPosterError) {
      toast.error(heroPosterError);
      return;
    }
    // #1267: do not start a full-form save while section mutations are in flight.
    if (!beginMutation()) return;
    setIsLoading(true);
    try {
      const saved = await updateEventPageConfig(event.id, {
        sections,
        heroHeadline: heroHeadline.trim() || null,
        heroSubhead: heroSubhead.trim() || null,
        heroCtaLabel: heroCtaLabel.trim() || null,
        heroCtaHref: heroCtaHref.trim() || null,
        aboutBody: aboutBody.trim() || null,
        logoUrl: logoUrl.trim() || null,
        heroImageUrl: heroImageUrl.trim() || null,
        heroVideoUrl: heroVideoUrl.trim() || null,
        heroPosterUrl: heroPosterUrl.trim() || null,
        accentColor: accentColor.trim() || null,
        sizzleVideoUrl: sizzleVideoUrl.trim() || null,
        sizzlePosterUrl: sizzlePosterUrl.trim() || null,
        expectedUpdatedAt: configUpdatedAt,
      });
      setConfigUpdatedAt(toConfigUpdatedAtIso(saved.updatedAt));
      toast.success('Public page settings saved');
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : 'Failed to save public page settings'
      );
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "public-page",
      });
    } finally {
      setIsLoading(false);
      endMutation();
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

      {/* Sections order + visibility (#1213) */}
      <div>
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
              Sections
            </h3>
            <p className="mt-1 text-xs text-gray-500">
              Drag the grip handle to reorder, or use Move up / Move down.
              Changes save immediately and drive the public event page.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void resetSections()}
            disabled={mutationBusy}
            className="text-xs text-gray-500 hover:text-gray-300 disabled:opacity-50"
          >
            Reset to {getEventTypeLabel(event.eventType)} defaults
          </button>
        </div>
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={onSectionDragEnd}
        >
          <ul
            className="divide-y divide-gray-700 rounded-lg border border-gray-700 bg-gray-900/50"
            aria-label="Public page sections"
          >
            {sections.map((entry, index) => {
              const label = EVENT_PAGE_SECTION_LABELS[entry.key];
              return (
                <SortableSectionRow
                  key={entry.key}
                  id={entry.key}
                  disabled={mutationBusy}
                >
                  {({ attributes, listeners }) => (
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      <button
                        type="button"
                        className="shrink-0 cursor-grab rounded p-1.5 text-gray-500 hover:bg-gray-800 hover:text-gray-300 active:cursor-grabbing disabled:opacity-30"
                        aria-label={`Drag to reorder ${label}`}
                        disabled={mutationBusy}
                        {...attributes}
                        {...listeners}
                      >
                        <GripVertical className="h-4 w-4" aria-hidden="true" />
                      </button>
                      <div className="flex flex-col">
                        <button
                          type="button"
                          onClick={() => moveSection(index, -1)}
                          disabled={index === 0 || mutationBusy}
                          className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-30"
                          aria-label={`Move ${label} up`}
                        >
                          <ChevronUp className="h-4 w-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveSection(index, 1)}
                          disabled={
                            index === sections.length - 1 || mutationBusy
                          }
                          className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-30"
                          aria-label={`Move ${label} down`}
                        >
                          <ChevronDown className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </div>
                      <span
                        className={`min-w-0 flex-1 text-sm font-medium ${
                          entry.visible ? 'text-white' : 'text-gray-500'
                        }`}
                      >
                        {label}
                      </span>
                      <button
                        type="button"
                        onClick={() => void toggleVisible(entry.key)}
                        disabled={mutationBusy}
                        className={`inline-flex min-h-9 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
                          entry.visible
                            ? 'bg-blue-600/20 text-blue-200 hover:bg-blue-600/30'
                            : 'bg-gray-800 text-gray-400 hover:bg-gray-700'
                        }`}
                        aria-pressed={entry.visible}
                        aria-label={`${entry.visible ? 'Hide' : 'Show'} ${label}`}
                      >
                        {entry.visible ? (
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {entry.visible ? 'Visible' : 'Hidden'}
                      </button>
                    </div>
                  )}
                </SortableSectionRow>
              );
            })}
          </ul>
        </DndContext>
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

      {/* #917: Sizzle reel (Event.sizzleVideoUrl / sizzlePosterUrl) */}
      <div className="space-y-4">
        <div>
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
            Sizzle reel
          </h3>
          <p className="mt-1 text-xs text-gray-500">
            Click-to-play film on the public event page. Leave blank and the
            Sizzle reel section is omitted (no placeholder, no org-level
            fallback). Toggle visibility under Sections above.
          </p>
        </div>
        <div>
          <label
            htmlFor="public-sizzle-video-url"
            className="mb-1 block text-sm font-medium text-gray-300"
          >
            Video URL
          </label>
          <input
            id="public-sizzle-video-url"
            type="text"
            value={sizzleVideoUrl}
            onChange={(e) => setSizzleVideoUrl(e.target.value)}
            placeholder={`/events/${event.slug}/sizzle.mp4`}
            className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          />
          <p className="mt-1 text-xs text-gray-500">
            Site-relative path (e.g. /events/…/sizzle.mp4) or full https URL.
          </p>
        </div>
        <div>
          <label
            htmlFor="public-sizzle-poster-url"
            className="mb-1 block text-sm font-medium text-gray-300"
          >
            Poster image URL
          </label>
          <input
            id="public-sizzle-poster-url"
            type="text"
            value={sizzlePosterUrl}
            onChange={(e) => setSizzlePosterUrl(e.target.value)}
            placeholder={`/events/${event.slug}/sizzle-poster.jpg`}
            className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          />
          <p className="mt-1 text-xs text-gray-500">
            Optional still shown before click-to-play. Same path or https rules
            as the video URL.
          </p>
          {sizzlePosterUrl.trim() ? (
            <div className="mt-3 max-w-md overflow-hidden rounded-md border border-gray-700">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={sizzlePosterUrl.trim()}
                alt="Sizzle poster preview"
                className="aspect-video w-full object-cover"
              />
            </div>
          ) : null}
        </div>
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
        {/* #1182: optional hero BACKGROUND video (autoplay muted loop) + poster */}
        <div>
          <label
            htmlFor="public-hero-video-url"
            className="mb-1 block text-sm font-medium text-gray-300"
          >
            Hero background video URL
          </label>
          <input
            id="public-hero-video-url"
            type="text"
            value={heroVideoUrl}
            onChange={(e) => setHeroVideoUrl(e.target.value)}
            placeholder={`/events/${event.slug}/hero.mp4`}
            className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          />
          <p className="mt-1 text-xs text-gray-500">
            Optional. Autoplays muted and looped behind the hero — but only when
            the visitor has not asked for reduced motion and is not on a phone /
            data-saver, where the poster (or hero image) shows instead. Keep it
            small (a few MB, ~10s loop). Site-relative path or full https URL.
          </p>
        </div>
        <div>
          <label
            htmlFor="public-hero-poster-url"
            className="mb-1 block text-sm font-medium text-gray-300"
          >
            Hero background video poster URL
          </label>
          <input
            id="public-hero-poster-url"
            type="text"
            value={heroPosterUrl}
            onChange={(e) => setHeroPosterUrl(e.target.value)}
            placeholder={`/events/${event.slug}/hero-poster.jpg`}
            className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          />
          <p className="mt-1 text-xs text-gray-500">
            Still shown before the video plays and whenever it is suppressed.
            Falls back to the hero image when blank. Same path / https rules.
          </p>
          {heroPosterUrl.trim() ? (
            <div className="mt-3 max-w-md overflow-hidden rounded-md border border-gray-700">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={heroPosterUrl.trim()}
                alt="Hero poster preview"
                className="aspect-video w-full object-cover"
              />
            </div>
          ) : null}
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
        disabled={mutationBusy}
        className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
      >
        {isLoading ? 'Saving…' : 'Save public page'}
      </button>
    </div>
  );
}
