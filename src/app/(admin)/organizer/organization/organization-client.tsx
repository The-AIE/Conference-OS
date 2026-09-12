'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { toast } from 'sonner';
import type { Organization } from '@prisma/client';
import { saveOrganization } from './actions';
import {
  normalizeOrganizationInput,
  organizationUrlFieldError,
  validateOrganizationInput,
  type OrganizationFieldErrors,
  type OrganizationTextField,
} from '@/lib/organization-form';
import { isServerActionBodySizeError } from '@/lib/url-field-guard';
import { extractUploadRejectionMessage } from '@/lib/project-collab-core';
import { UploadButton } from '@/lib/uploadthing';

/** Favicon aspect-ratio tolerance: within 5% of square is accepted. */
const FAVICON_SQUARE_TOLERANCE = 0.05;

/**
 * Load natural dimensions for a hosted image URL (client-only). Used to
 * surface non-square favicon uploads instead of silently accepting them.
 */
function loadImageNaturalSize(
  url: string
): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // A stalled request never fires load/error, which would otherwise leave
    // the caller's await hanging forever with no toast and no completion.
    const timer = setTimeout(() => {
      img.onload = null;
      img.onerror = null;
      img.src = '';
      reject(new Error('Timed out loading image to check dimensions'));
    }, 8000);
    img.onload = () => {
      clearTimeout(timer);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error('Could not load image to check dimensions'));
    };
    img.src = url;
  });
}

function isApproximatelySquare(
  width: number,
  height: number,
  tolerance = FAVICON_SQUARE_TOLERANCE
): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false;
  }
  const ratio = Math.min(width, height) / Math.max(width, height);
  return ratio >= 1 - tolerance;
}

type OrganizationImageKind = 'logo' | 'favicon' | 'poster' | 'hero';

function imageUploadSuccessMessage(kind: OrganizationImageKind): string {
  if (kind === 'logo') return 'Logo uploaded — save site settings to apply';
  if (kind === 'favicon') return 'Favicon uploaded — save site settings to apply';
  if (kind === 'hero') return 'Hero background uploaded — save site settings to apply';
  return 'Sizzle poster uploaded — save site settings to apply';
}

function imageAllowedContent(kind: OrganizationImageKind): string {
  if (kind === 'favicon') return 'PNG, JPG, or WebP · square · max 4MB';
  return 'PNG, JPG, or WebP · max 4MB';
}

/**
 * UploadThing button that writes a hosted URL into logoUrl / faviconUrl /
 * sizzlePosterUrl controlled state (#1114 / #1212). Manual URL/path entry
 * keeps working unchanged. Never inlines the file as a data URI.
 */
function OrganizationImageUploadButton({
  kind,
  onUploaded,
  disabled = false,
}: {
  kind: OrganizationImageKind;
  onUploaded: (url: string) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className={
        disabled
          ? 'pointer-events-none opacity-50'
          : 'shrink-0 [&_label]:cursor-pointer'
      }
      aria-disabled={disabled || undefined}
    >
      <UploadButton
        endpoint="organizationImage"
        input={{ kind }}
        disabled={disabled}
        onClientUploadComplete={async (res) => {
          const rejectionMessage = extractUploadRejectionMessage(res);
          if (rejectionMessage) {
            toast.error(rejectionMessage);
            return;
          }
          const first = res?.[0];
          const serverData = first?.serverData as
            | { ok?: boolean; url?: string }
            | undefined;
          const url =
            (serverData?.ok !== false && serverData?.url) ||
            first?.ufsUrl ||
            first?.url;
          if (!url || typeof url !== 'string') {
            toast.error('Upload completed but no URL was returned');
            return;
          }

          // Favicon must be square — surface non-square uploads (do not
          // silently accept a stretched tab icon). Manual URL entry is
          // unchanged and may still point at non-square assets.
          if (kind === 'favicon') {
            try {
              const { width, height } = await loadImageNaturalSize(url);
              if (!isApproximatelySquare(width, height)) {
                toast.error(
                  `Favicon should be square (got ${width}×${height}). Upload a square PNG, JPG, or WebP, or paste a URL/path to a square mark.`
                );
                return;
              }
            } catch {
              // If dimensions cannot be read (CORS, transient network),
              // still accept the hosted URL rather than blocking the save —
              // the preview will show whatever was uploaded.
              toast.warning(
                'Could not verify favicon dimensions. Prefer a square PNG, JPG, or WebP.'
              );
            }
          }

          onUploaded(url);
          toast.success(imageUploadSuccessMessage(kind));
        }}
        onUploadError={(error) => {
          toast.error(error.message || 'Upload failed');
        }}
        appearance={{
          button:
            'ut-ready:bg-gray-800 ut-uploading:bg-gray-700 text-xs text-gray-200 rounded-md px-3 py-2 border border-gray-600 hover:bg-gray-700',
          allowedContent: 'text-[10px] text-gray-500',
          container: 'flex flex-col items-start gap-1',
        }}
        content={{
          button({ ready, isUploading }) {
            if (isUploading) return 'Uploading…';
            if (ready) return 'Upload';
            return 'Preparing…';
          },
          allowedContent: imageAllowedContent(kind),
        }}
      />
    </div>
  );
}

/**
 * Sibling of OrganizationImageUploadButton for the sizzle reel (#1212).
 * Same interaction and styling; hits organizationVideo so MP4/WebM/MOV
 * upload to UploadThing and only the hosted URL is written into the form.
 */
function OrganizationVideoUploadButton({
  onUploaded,
  disabled = false,
}: {
  onUploaded: (url: string) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className={
        disabled
          ? 'pointer-events-none opacity-50'
          : 'shrink-0 [&_label]:cursor-pointer'
      }
      aria-disabled={disabled || undefined}
    >
      <UploadButton
        endpoint="organizationVideo"
        disabled={disabled}
        onClientUploadComplete={async (res) => {
          const rejectionMessage = extractUploadRejectionMessage(res);
          if (rejectionMessage) {
            toast.error(rejectionMessage);
            return;
          }
          const first = res?.[0];
          const serverData = first?.serverData as
            | { ok?: boolean; url?: string }
            | undefined;
          const url =
            (serverData?.ok !== false && serverData?.url) ||
            first?.ufsUrl ||
            first?.url;
          if (!url || typeof url !== 'string') {
            toast.error('Upload completed but no URL was returned');
            return;
          }
          if (/^data:/i.test(url) || /;base64,/i.test(url)) {
            toast.error(
              'Upload returned an inlined file instead of a hosted URL. Try again, or paste an https:// link.'
            );
            return;
          }
          onUploaded(url);
          toast.success('Sizzle reel uploaded — save site settings to apply');
        }}
        onUploadError={(error) => {
          toast.error(error.message || 'Upload failed');
        }}
        appearance={{
          button:
            'ut-ready:bg-gray-800 ut-uploading:bg-gray-700 text-xs text-gray-200 rounded-md px-3 py-2 border border-gray-600 hover:bg-gray-700',
          allowedContent: 'text-[10px] text-gray-500',
          container: 'flex flex-col items-start gap-1',
        }}
        content={{
          button({ ready, isUploading }) {
            if (isUploading) return 'Uploading…';
            if (ready) return 'Upload';
            return 'Preparing…';
          },
          allowedContent: 'MP4, WebM, or MOV · max 32MB',
        }}
      />
    </div>
  );
}

export interface EventOption {
  id: string;
  name: string;
  status: string;
}

interface Props {
  organization: Organization | null;
  events: EventOption[];
}

type FormState = Record<OrganizationTextField, string> & {
  featuredEventId: string;
  sponsorshipInboxEventId: string;
};

function initialState(org: Organization | null): FormState {
  const v = (x: string | null | undefined) => x ?? '';
  return {
    name: v(org?.name),
    tagline: v(org?.tagline),
    logoUrl: v(org?.logoUrl),
    markSvgUrl: v(org?.markSvgUrl),
    faviconUrl: v(org?.faviconUrl),
    location: v(org?.location),
    blurb: v(org?.blurb),
    parentSiteUrl: v(org?.parentSiteUrl),
    parentSiteName: v(org?.parentSiteName),
    heroHeadline: v(org?.heroHeadline),
    heroSubhead: v(org?.heroSubhead),
    sizzleVideoUrl: v(org?.sizzleVideoUrl),
    sizzlePosterUrl: v(org?.sizzlePosterUrl),
    heroBackgroundImageUrl: v(org?.heroBackgroundImageUrl),
    heroBackgroundVideoUrl: v(org?.heroBackgroundVideoUrl),
    heroBackgroundPosterUrl: v(org?.heroBackgroundPosterUrl),
    contactEmail: v(org?.contactEmail),
    newsletterUrl: v(org?.newsletterUrl),
    linkedinUrl: v(org?.linkedinUrl),
    youtubeUrl: v(org?.youtubeUrl),
    xUrl: v(org?.xUrl),
    instagramUrl: v(org?.instagramUrl),
    facebookUrl: v(org?.facebookUrl),
    featuredEventId: v(org?.featuredEventId),
    sponsorshipInboxEventId: v(org?.sponsorshipInboxEventId),
  };
}

const SECTIONS: Array<{
  title: string;
  hint: string;
  fields: Array<{
    key: OrganizationTextField;
    label: string;
    help?: string;
    multiline?: boolean;
    placeholder?: string;
  }>;
}> = [
  {
    title: 'Identity',
    hint: 'Shown in the site nav, footer and page titles.',
    fields: [
      { key: 'name', label: 'Site name', help: 'Required. Appears wherever the site names itself.', placeholder: 'AI Space Jam' },
      { key: 'tagline', label: 'Tagline', help: 'Site copy, not part of the logo lockup.', placeholder: 'The Spacial AI Community' },
      {
        key: 'logoUrl',
        label: 'Logo URL',
        help: 'Upload a PNG/JPG/WebP, or paste a full URL (https://…) / site path such as /brand/space-jam-lockup.svg. Do not paste an inlined image (data:…).',
        placeholder: '/brand/space-jam-lockup.svg',
      },
      {
        key: 'markSvgUrl',
        label: 'Vector mark URL',
        help: 'Paste a full URL (https://…) or site path to the organization mark. SVG is supported here as an external image URL; file upload is intentionally unavailable for SVG.',
        placeholder: '/brand/space-jam-mark.svg',
      },
      {
        key: 'faviconUrl',
        label: 'Favicon / square mark URL',
        help: 'Site-wide tab icon (homepage and non-event pages). Upload a square PNG/JPG/WebP, or paste a URL/path to a square mark (SVG still works via path, e.g. /brand/space-jam-mark.svg). Not an inlined data: image. Per-event icons come from each event logo under Branding. Leave blank for the default ConferenceOS icons.',
        placeholder: '/brand/space-jam-mark.svg',
      },
      { key: 'location', label: 'Location', placeholder: 'Low Earth Orbit · 408 km' },
      { key: 'blurb', label: 'Footer blurb', multiline: true, help: 'One or two sentences under the logo in the footer.' },
    ],
  },
  {
    title: 'Parent site',
    hint: 'Optional. When this site belongs to a larger brand site, every public page shows a thin bar for that brand above the header, and the logo links to it.',
    fields: [
      {
        key: 'parentSiteName',
        label: 'Parent site name',
        help: 'Labels the parent bar for screen readers and the logo as "<name> home". Blank uses the site name.',
        placeholder: 'Example Brand',
      },
      {
        key: 'parentSiteUrl',
        label: 'Parent site URL',
        help: 'Full https:// address of the parent brand site. Leave blank to keep a single header. Edit the bar’s links under Navigation → Parent site bar.',
        placeholder: 'https://example.org',
      },
    ],
  },
  {
    title: 'Homepage',
    hint: 'The hero leads with the featured event. Leave the headline blank to use the event’s own name.',
    fields: [
      { key: 'heroHeadline', label: 'Hero headline', help: 'Overrides the event name in the hero.' },
      { key: 'heroSubhead', label: 'Hero subhead', multiline: true, help: 'Overrides the event description.' },
      {
        key: 'sizzleVideoUrl',
        label: 'Sizzle reel URL',
        help: 'Upload an MP4, WebM, or MOV (max 32MB), or paste a full URL / site path such as /events/ai-space-jam/sizzle.mp4. Leave blank and the reel section hides itself. Do not paste an inlined video (data:…).',
        placeholder: '/events/ai-space-jam/sizzle.mp4',
      },
      {
        key: 'sizzlePosterUrl',
        label: 'Sizzle poster image URL',
        help: 'Upload a PNG/JPG/WebP, or paste a full URL (https://…) / site path such as /events/ai-space-jam/sizzle-poster.jpg. Inlined data: images are not supported.',
        placeholder: '/events/ai-space-jam/sizzle-poster.jpg',
      },
      {
        key: 'heroBackgroundImageUrl',
        label: 'Hero background image URL',
        help: 'Renders full-bleed behind the hero headline. Upload a PNG/JPG/WebP, or paste a full URL / site path. Leave all three hero-background fields blank to keep the default animated starfield.',
        placeholder: '/brand/hero-bg.jpg',
      },
      {
        key: 'heroBackgroundVideoUrl',
        label: 'Hero background video URL',
        help: 'Optional. Autoplays muted and looped behind the hero, only when the visitor has not asked for reduced motion and is not on a phone / data-saver — otherwise the poster (or image) shows. Upload an MP4/WebM/MOV (keep it small — a few MB, ~10s loop), or paste a full URL / site path.',
        placeholder: '/brand/hero-bg.mp4',
      },
      {
        key: 'heroBackgroundPosterUrl',
        label: 'Hero background video poster URL',
        help: 'Still frame shown before the video plays and whenever it is suppressed (reduced motion / mobile). Falls back to the hero background image when blank. Upload a PNG/JPG/WebP or paste a URL / site path.',
        placeholder: '/brand/hero-bg-poster.jpg',
      },
    ],
  },
  {
    title: 'Contact & social',
    hint: 'Each link appears only when filled in — blank means the icon is omitted, not broken.',
    fields: [
      { key: 'contactEmail', label: 'Contact email', placeholder: 'hello@example.com' },
      { key: 'newsletterUrl', label: 'Newsletter URL' },
      { key: 'linkedinUrl', label: 'LinkedIn' },
      { key: 'youtubeUrl', label: 'YouTube' },
      { key: 'xUrl', label: 'X' },
      { key: 'instagramUrl', label: 'Instagram' },
      { key: 'facebookUrl', label: 'Facebook' },
    ],
  },
];

export default function OrganizationClient({ organization, events }: Props) {
  const [form, setForm] = useState<FormState>(() => initialState(organization));
  const [errors, setErrors] = useState<OrganizationFieldErrors>({});
  const [saving, setSaving] = useState(false);

  const set = (key: keyof FormState, value: string) => {
    setForm((f) => ({ ...f, [key]: value }));
    if (
      key !== 'featuredEventId' &&
      key !== 'sponsorshipInboxEventId' &&
      errors[key as OrganizationTextField]
    ) {
      setErrors((e) => ({ ...e, [key]: undefined }));
    }
  };

  const onSave = async () => {
    setSaving(true);
    setErrors({});
    // Client-side first (#1209): a multi-MB data: URI in logo/favicon/poster
    // exceeds Next's default 1MB server-action body limit, so the action never
    // runs and the organizer only saw a generic failure. Reject here with the
    // same pure validator the server uses.
    const clientErrors = validateOrganizationInput(form);
    if (Object.keys(clientErrors).length > 0) {
      setErrors(clientErrors);
      toast.error('Some fields need attention.');
      setSaving(false);
      return;
    }
    try {
      const result = await saveOrganization(form);
      if (result.ok) {
        toast.success('Site settings saved. The homepage now reflects these values.');
      } else if (result.errors) {
        setErrors(result.errors);
        toast.error('Some fields need attention.');
      } else {
        toast.error(result.message ?? 'Could not save.');
      }
    } catch (error) {
      // Body-size and similar transport failures still surface if something
      // slips past client validation; prefer a specific recovery hint.
      const message = error instanceof Error ? error.message : '';
      // Match only genuine body-size signals via the shared helper. Stale
      // "Failed to find Server Action" is not body-size (#1209).
      if (isServerActionBodySizeError(message)) {
        toast.error(
          'One of the image URL fields is too large to save. Use an https:// URL or site path, not an inlined image.'
        );
      } else {
        toast.error('Could not save. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      {SECTIONS.map((section) => (
        <section key={section.title} className="rounded-lg border border-gray-700 bg-gray-800 p-6">
          <h2 className="text-lg font-semibold text-white">{section.title}</h2>
          <p className="mt-1 text-sm text-gray-400">{section.hint}</p>

          <div className="mt-5 grid gap-5 sm:grid-cols-2">
            {section.fields.map((f) => {
              const err = errors[f.key];
              const previewUrl =
                f.key === 'markSvgUrl'
                  ? organizationUrlFieldError(form[f.key]) === undefined
                    ? normalizeOrganizationInput({ markSvgUrl: form[f.key] }).markSvgUrl
                    : null
                  : form[f.key].trim() || null;
              const describedBy = [
                f.help ? `${f.key}-help` : null,
                err ? `${f.key}-error` : null,
              ].filter(Boolean).join(' ') || undefined;
              return (
                <div key={f.key} className={f.multiline ? 'sm:col-span-2' : undefined}>
                  <label htmlFor={f.key} className="block text-sm font-medium text-gray-200">
                    {f.label}
                    {f.key === 'name' && <span className="ml-1 text-red-400" aria-hidden={true}>*</span>}
                  </label>
                  {f.multiline ? (
                    <textarea
                      id={f.key}
                      rows={3}
                      value={form[f.key]}
                      onChange={(e) => set(f.key, e.target.value)}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={describedBy}
                      className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                    />
                  ) : f.key === 'logoUrl' ||
                    f.key === 'faviconUrl' ||
                    f.key === 'sizzlePosterUrl' ||
                    f.key === 'sizzleVideoUrl' ||
                    f.key === 'heroBackgroundImageUrl' ||
                    f.key === 'heroBackgroundPosterUrl' ||
                    f.key === 'heroBackgroundVideoUrl' ? (
                    <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-start">
                      <input
                        id={f.key}
                        type="text"
                        value={form[f.key]}
                        placeholder={f.placeholder}
                        onChange={(e) => set(f.key, e.target.value)}
                        aria-invalid={err ? true : undefined}
                        aria-describedby={describedBy}
                        className="w-full min-w-0 flex-1 rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                      />
                      {f.key === 'sizzleVideoUrl' ||
                      f.key === 'heroBackgroundVideoUrl' ? (
                        <OrganizationVideoUploadButton
                          disabled={saving}
                          onUploaded={(url) => {
                            set(f.key, url);
                            if (errors[f.key]) {
                              setErrors((e) => ({ ...e, [f.key]: undefined }));
                            }
                          }}
                        />
                      ) : (
                        <OrganizationImageUploadButton
                          kind={
                            f.key === 'logoUrl'
                              ? 'logo'
                              : f.key === 'faviconUrl'
                                ? 'favicon'
                                : f.key === 'heroBackgroundImageUrl' ||
                                    f.key === 'heroBackgroundPosterUrl'
                                  ? 'hero'
                                  : 'poster'
                          }
                          disabled={saving}
                          onUploaded={(url) => {
                            set(f.key, url);
                            if (errors[f.key]) {
                              setErrors((e) => ({ ...e, [f.key]: undefined }));
                            }
                          }}
                        />
                      )}
                    </div>
                  ) : (
                    <input
                      id={f.key}
                      type="text"
                      value={form[f.key]}
                      placeholder={f.placeholder}
                      onChange={(e) => set(f.key, e.target.value)}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={describedBy}
                      className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                    />
                  )}
                  {f.help && (
                    <p id={`${f.key}-help`} className="mt-1 text-xs text-gray-500">{f.help}</p>
                  )}
                  {(f.key === 'logoUrl' ||
                    f.key === 'markSvgUrl' ||
                    f.key === 'sizzlePosterUrl' ||
                    f.key === 'heroBackgroundImageUrl' ||
                    f.key === 'heroBackgroundPosterUrl') &&
                  previewUrl ? (
                    <div className="mt-2 flex h-10 max-w-xs items-center overflow-hidden rounded border border-gray-600 bg-gray-900 px-2">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={previewUrl}
                        alt=""
                        className="max-h-8 max-w-full object-contain"
                      />
                    </div>
                  ) : null}
                  {f.key === 'faviconUrl' && (
                    <div className="mt-2 flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={() => {
                          if (!form.logoUrl.trim()) {
                            toast.error('Set a logo first, then copy it as the favicon.');
                            return;
                          }
                          set('faviconUrl', form.logoUrl.trim());
                          toast.success('Favicon set from logo. Save site settings to apply.');
                        }}
                        className="rounded-md border border-gray-600 bg-gray-900 px-2.5 py-1 text-xs font-medium text-gray-200 hover:border-gray-500 hover:bg-gray-800"
                      >
                        Use logo as favicon
                      </button>
                      {form.faviconUrl.trim() ? (
                        <div className="flex h-8 w-8 items-center justify-center overflow-hidden rounded border border-gray-600 bg-gray-900">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={form.faviconUrl.trim()}
                            alt=""
                            className="h-6 w-6 object-contain"
                          />
                        </div>
                      ) : null}
                    </div>
                  )}
                  {err && (
                    <p id={`${f.key}-error`} role="alert" className="mt-1 text-xs text-red-400">{err}</p>
                  )}
                </div>
              );
            })}

            {section.title === 'Homepage' && (
              <div className="sm:col-span-2">
                <label htmlFor="featuredEventId" className="block text-sm font-medium text-gray-200">
                  Featured event
                </label>
                <select
                  id="featuredEventId"
                  value={form.featuredEventId}
                  onChange={(e) => set('featuredEventId', e.target.value)}
                  aria-describedby="featuredEventId-help"
                  className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                >
                  <option value="">None — use the next upcoming event</option>
                  {events.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.status.toLowerCase()})
                    </option>
                  ))}
                </select>
                <p id="featuredEventId-help" className="mt-1 text-xs text-gray-500">
                  With none selected the hero falls back to the soonest upcoming event.
                </p>

                <label
                  htmlFor="sponsorshipInboxEventId"
                  className="mt-5 block text-sm font-medium text-gray-200"
                >
                  Sponsors inbox default event
                </label>
                <select
                  id="sponsorshipInboxEventId"
                  value={form.sponsorshipInboxEventId}
                  onChange={(e) => set('sponsorshipInboxEventId', e.target.value)}
                  aria-describedby="sponsorshipInboxEventId-help"
                  className="mt-1 w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
                >
                  <option value="">None — fail closed when routing is ambiguous</option>
                  {events.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.status.toLowerCase()})
                    </option>
                  ))}
                </select>
                <p id="sponsorshipInboxEventId-help" className="mt-1 text-xs text-gray-500">
                  Distinct from the featured homepage event. Used only when inbound
                  Sponsors mail has no +event-slug alias and no unique open deal.
                </p>
              </div>
            )}
          </div>
        </section>
      ))}

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onSave}
          disabled={saving}
          className="rounded-md bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60"
        >
          {saving ? 'Saving…' : 'Save site settings'}
        </button>
        <p className="text-sm text-gray-500">Changes appear on the public homepage immediately.</p>
      </div>
    </div>
  );
}
