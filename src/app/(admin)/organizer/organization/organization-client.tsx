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
  validateOrganizationInput,
  type OrganizationFieldErrors,
  type OrganizationTextField,
} from '@/lib/organization-form';

export interface EventOption {
  id: string;
  name: string;
  status: string;
}

interface Props {
  organization: Organization | null;
  events: EventOption[];
}

type FormState = Record<OrganizationTextField, string> & { featuredEventId: string };

function initialState(org: Organization | null): FormState {
  const v = (x: string | null | undefined) => x ?? '';
  return {
    name: v(org?.name),
    tagline: v(org?.tagline),
    logoUrl: v(org?.logoUrl),
    faviconUrl: v(org?.faviconUrl),
    location: v(org?.location),
    blurb: v(org?.blurb),
    heroHeadline: v(org?.heroHeadline),
    heroSubhead: v(org?.heroSubhead),
    sizzleVideoUrl: v(org?.sizzleVideoUrl),
    sizzlePosterUrl: v(org?.sizzlePosterUrl),
    contactEmail: v(org?.contactEmail),
    newsletterUrl: v(org?.newsletterUrl),
    linkedinUrl: v(org?.linkedinUrl),
    youtubeUrl: v(org?.youtubeUrl),
    xUrl: v(org?.xUrl),
    instagramUrl: v(org?.instagramUrl),
    facebookUrl: v(org?.facebookUrl),
    featuredEventId: v(org?.featuredEventId),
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
        help: 'Full URL (https://…) or a site path such as /brand/space-jam-lockup.svg. Do not paste an inlined image (data:…); host the file and use its URL.',
        placeholder: '/brand/space-jam-lockup.svg',
      },
      {
        key: 'faviconUrl',
        label: 'Favicon / square mark URL',
        help: 'Site-wide tab icon (homepage and non-event pages). Square PNG/SVG as a URL or site path — not an inlined data: image. Per-event icons come from each event logo under Branding. Leave blank for the default ConferenceOS icons.',
        placeholder: '/brand/space-jam-mark.svg',
      },
      { key: 'location', label: 'Location', placeholder: 'Low Earth Orbit · 408 km' },
      { key: 'blurb', label: 'Footer blurb', multiline: true, help: 'One or two sentences under the logo in the footer.' },
    ],
  },
  {
    title: 'Homepage',
    hint: 'The hero leads with the featured event. Leave the headline blank to use the event’s own name.',
    fields: [
      { key: 'heroHeadline', label: 'Hero headline', help: 'Overrides the event name in the hero.' },
      { key: 'heroSubhead', label: 'Hero subhead', multiline: true, help: 'Overrides the event description.' },
      { key: 'sizzleVideoUrl', label: 'Sizzle reel URL', help: 'Leave blank and the reel section hides itself.' },
      {
        key: 'sizzlePosterUrl',
        label: 'Sizzle poster image URL',
        help: 'HTTPS URL or site path to a poster image. Inlined data: images are not supported.',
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
    if (key !== 'featuredEventId' && errors[key as OrganizationTextField]) {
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
      // Match only genuine body-size signals. "Failed to find Server Action"
      // also fires on a stale client or deployment mismatch — saves with no
      // image URL at all — and blaming an oversized image there sends the
      // organizer chasing the wrong field (CodeRabbit, #1209).
      if (/\b413\b|body exceeded|(?:body|payload).{0,20}too large/i.test(message)) {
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
