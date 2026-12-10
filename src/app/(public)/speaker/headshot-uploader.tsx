'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { extractUploadRejectionMessage } from '@/lib/project-collab-core';
import { UploadButton } from '@/components/uploadthing';
import { updateSubmissionPhoto } from './actions';

function httpsPhotoPreview(value: string | null): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function SpeakerHeadshotUploader({
  submissionId,
  talkTitle,
  photoUrl,
}: {
  submissionId: string;
  talkTitle: string;
  photoUrl: string | null;
}) {
  const router = useRouter();
  const [previewUrl, setPreviewUrl] = useState(photoUrl);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const preview = httpsPhotoPreview(previewUrl);
  const headingId = `speaker-headshot-${submissionId}`;

  async function persist(url: string) {
    setPending(true);
    setError(null);
    try {
      const result = await updateSubmissionPhoto({ submissionId, photoUrl: url });
      if (!result.ok) {
        setError(result.error);
        toast.error(result.error);
        return;
      }
      setPreviewUrl(url);
      toast.success('Headshot saved');
      router.refresh();
    } catch {
      const message =
        'Could not save your headshot. Check your connection and try again.';
      setError(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h3 id={headingId} className="text-base font-semibold text-gray-900">
        Add or replace your headshot
      </h3>
      {talkTitle ? (
        <p className="text-sm text-gray-600">{talkTitle}</p>
      ) : null}
      {preview ? (
        <div className="h-20 w-20 overflow-hidden rounded-full border border-gray-200 bg-gray-50">
          {/* eslint-disable-next-line @next/next/no-img-element -- UploadThing host varies per install */}
          <img src={preview} alt="" className="h-full w-full object-cover" />
        </div>
      ) : (
        <p className="text-sm text-gray-500">No headshot yet.</p>
      )}
      <div
        className={
          pending ? 'pointer-events-none opacity-50' : '[&_label]:cursor-pointer'
        }
        aria-disabled={pending || undefined}
      >
        <UploadButton
          endpoint="speakerHeadshot"
          onClientUploadComplete={(res) => {
            const rejectionMessage = extractUploadRejectionMessage(res);
            if (rejectionMessage) {
              setError(rejectionMessage);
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
              const message = 'Upload completed but no URL was returned';
              setError(message);
              toast.error(message);
              return;
            }
            void persist(url);
          }}
          onUploadError={(uploadError) => {
            const message = uploadError.message || 'Upload failed';
            setError(message);
            toast.error(message);
          }}
          appearance={{
            button:
              'ut-ready:bg-nebula-500 ut-uploading:bg-nebula-600 text-sm font-semibold text-white rounded-lg px-4 py-2 border border-transparent hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2',
            allowedContent: 'text-xs text-gray-500',
            container: 'flex flex-col items-start gap-1',
          }}
          content={{
            button({ ready, isUploading }) {
              if (isUploading || pending) return 'Uploading…';
              if (ready) return 'Add or replace your headshot';
              return 'Preparing…';
            },
            allowedContent: 'PNG, JPG, or WebP · max 4MB',
          }}
        />
      </div>
      {error ? (
        <p className="text-sm text-red-600" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
