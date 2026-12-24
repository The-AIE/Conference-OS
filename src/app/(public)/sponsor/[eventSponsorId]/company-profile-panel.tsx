'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Building2, Pencil, Upload } from 'lucide-react';
import { companyFields, companyLogo, companyProfile, previewLogo } from '@/lib/sponsor-company-profile';
import { useUploadThing } from '@/lib/uploadthing';
import { saveCompanyProfileAction } from './company-actions';

interface Props {
  eventSponsorId: string;
  eventName: string;
  eventLogoUrl: string | null;
  company: { companyName: string; website: string | null; description: string | null; logoUrl: string | null };
  uploadsEnabled: boolean;
}

const field = 'mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm font-normal text-gray-900 focus:border-[#0055FF]';
const label = 'block text-sm font-medium text-gray-800';

function Logo({ name, src, alt }: { name: string; src: string | null; alt: string }) {
  return (
    <div className="mt-2 flex min-h-20 items-center justify-center rounded-lg border border-gray-200 bg-white p-3">
      {src ? (
        // Public artwork can be hosted on a sponsor's own domain.
        // eslint-disable-next-line @next/next/no-img-element
        <img alt={alt} src={src} referrerPolicy="no-referrer" className="h-14 w-full object-contain" />
      ) : <strong className="text-center text-lg">{name}</strong>}
    </div>
  );
}

export default function CompanyProfilePanel({
  eventSponsorId, eventName, eventLogoUrl, company, uploadsEnabled,
}: Props) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, save] = useTransition();
  const [uploading, upload] = useTransition();
  const { startUpload } = useUploadThing('sponsorCompanyLogo');
  const initial = {
    companyName: company.companyName, website: company.website ?? '',
    description: company.description ?? '', logoUrl: company.logoUrl ?? '',
  };
  const [draft, setDraft] = useState(initial);
  const name = draft.companyName.trim() || 'Company name';
  const website = companyFields.shape.website.safeParse(draft.website).data;
  const changed = draft.logoUrl !== initial.logoUrl;
  const logo = changed ? (companyLogo.safeParse(draft.logoUrl).data ?? null) : company.logoUrl;
  const shared = previewLogo(name, logo);

  function stage(file: File) {
    setError('');
    upload(async () => {
      try {
        const result = await startUpload([file], { eventSponsorId });
        const data = result?.[0]?.serverData;
        if (data?.ok && companyLogo.safeParse(data.url).data) {
          setDraft(prev => ({ ...prev, logoUrl: data.url }));
          return;
        }
      } catch {
        // Provider messages may contain internal details.
      }
      setError('Upload failed. Check your access and choose a PNG, JPEG or WebP up to 4 MB.');
    });
  }

  function submit() {
    const { companyName, website, description } = draft;
    const input = changed ? draft : { companyName, website, description };
    const parsed = companyProfile.safeParse(input);
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    setError('');
    save(async () => {
      try {
        const result = await saveCompanyProfileAction(eventSponsorId, input);
        if (!result.success) return setError(result.error);
        setSaved(true);
        setEditing(false);
        router.refresh();
      } catch {
        setError('Could not save your company profile. Please try again.');
      }
    });
  }

  return (
    <section className="mt-8 rounded-xl border border-gray-200 bg-white p-4 text-gray-900 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold">
          <Building2 size={19} aria-hidden="true" /> Company profile
        </h2>
        {!editing && (
          <button type="button" onClick={() => {
            setSaved(false);
            setDraft(initial);
            setEditing(true);
          }} className="flex items-center gap-2 rounded-md border border-gray-300 px-3 py-2 text-sm font-medium hover:bg-gray-50">
            <Pencil size={14} aria-hidden="true" /> Edit profile
          </button>
        )}
      </div>
      <p className="mt-2 text-sm text-gray-600">
        Changes apply to all events. Events with their own logo keep it.
      </p>
      {saved && <p role="status" className="mt-2 text-sm text-emerald-700">Company profile saved.</p>}
      {editing && (
        <form className="mt-5" onSubmit={event => {
          event.preventDefault();
          if (!saving && !uploading) submit();
        }}>
          <fieldset disabled={saving || uploading} className="grid min-w-0 gap-6 md:grid-cols-2">
            <div className="min-w-0 space-y-4">
              <label className={label}>Company name
                <input required maxLength={120} className={field} value={draft.companyName}
                  onChange={e => setDraft({ ...draft, companyName: e.target.value })} />
              </label>
              <label className={label}>Website
                <input type="url" placeholder="https://example.com" className={field} value={draft.website}
                  onChange={e => setDraft({ ...draft, website: e.target.value })} />
              </label>
              <label className={label}>Description
                <textarea rows={4} className={field} value={draft.description}
                  onChange={e => setDraft({ ...draft, description: e.target.value })} />
              </label>
              <label className={label}>Company logo URL
                <input inputMode="url" placeholder="https://example.com/logo.png" className={field} value={draft.logoUrl}
                  onChange={e => setDraft({ ...draft, logoUrl: e.target.value })} />
              </label>
              {uploadsEnabled && (
                <div>
                  <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-gray-300 px-3 py-2 text-sm font-medium hover:bg-gray-50 focus-within:ring-2">
                    <Upload size={15} aria-hidden="true" /> {uploading ? 'Uploading…' : 'Upload logo'}
                    <input className="sr-only" type="file" accept="image/png,image/jpeg,image/webp"
                      onChange={e => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) stage(file);
                      }} />
                  </label>
                  <p className="mt-1 text-xs text-gray-600">PNG, JPEG or WebP up to 4 MB</p>
                </div>
              )}
            </div>
            <aside className="min-w-0 rounded-xl bg-gray-50 p-4 [overflow-wrap:anywhere] sm:p-5" aria-label="Public preview">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-600">Public preview</h3>
              <p className="mt-4 text-sm font-medium">Shared company logo</p>
              <Logo name={name} src={shared} alt="Shared company logo" />
              <h4 className="mt-4 text-lg font-semibold">{name}</h4>
              {website && <p className="text-sm text-[#0055FF]">{website}</p>}
              <p className="mt-2 whitespace-pre-line text-sm text-gray-700">{draft.description.trim()}</p>
              <div className="mt-5 border-t border-gray-200 pt-4">
                <p className="text-sm font-medium">{eventName}</p>
                <p className="text-xs text-gray-600">{eventLogoUrl ? 'Keeps its event logo' : 'Uses the shared company logo'}</p>
                <Logo name={name} src={previewLogo(name, eventLogoUrl || logo)} alt="Current event logo" />
              </div>
            </aside>
          </fieldset>
          {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
          <div className="mt-5 flex flex-wrap gap-3">
            <button type="submit" disabled={saving || uploading} className="rounded-md bg-[#0055FF] px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
              {saving ? 'Saving…' : 'Save changes'}
            </button>
            <button type="button" disabled={saving || uploading} onClick={() => { setEditing(false); setError(''); }}
              className="rounded-md px-3 py-2 text-sm font-medium hover:bg-gray-50">Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}
