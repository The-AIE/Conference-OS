'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from 'react';
import { extractUploadRejectionMessage } from '@/lib/project-collab-core';
import { UploadButton } from '@/lib/uploadthing';

export function SpeakerSlidesUploader({
  submissionId,
  expectedUpdatedAt,
  expectedSessionSlidesUrl,
  slidesUrl,
  onUploaded,
}: {
  submissionId: string;
  expectedUpdatedAt: string;
  expectedSessionSlidesUrl: string | null;
  slidesUrl: string;
  onUploaded: (url: string, updatedAt: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium text-gray-700">Upload slides</p>
      {slidesUrl ? (
        <p className="text-sm text-gray-600 [overflow-wrap:anywhere]">
          Current slides: <a className="text-[#0055FF] underline" href={slidesUrl}>{slidesUrl}</a>
        </p>
      ) : (
        <p className="text-sm text-gray-500">No slides file yet.</p>
      )}
      <div className={pending ? 'pointer-events-none opacity-50' : '[&_label]:cursor-pointer'}>
        <UploadButton
          endpoint="speakerSlides"
          input={{ submissionId, expectedUpdatedAt, expectedSessionSlidesUrl }}
          onUploadBegin={() => {
            setPending(true);
            setError(null);
          }}
          onClientUploadComplete={(res) => {
            setPending(false);
            const rejectionMessage = extractUploadRejectionMessage(res);
            if (rejectionMessage) {
              setError(rejectionMessage);
              return;
            }
            const first = res?.[0];
            const serverData = first?.serverData as {
              ok?: boolean; url?: string; updatedAt?: string;
            } | undefined;
            const url = (serverData?.ok !== false && serverData?.url) || first?.ufsUrl || first?.url;
            const updatedAt = serverData?.updatedAt;
            if (!url || typeof url !== 'string' || !updatedAt) {
              setError('Upload completed but no URL was returned');
              return;
            }
            onUploaded(url, updatedAt);
          }}
          onUploadError={(uploadError) => {
            setPending(false);
            setError(uploadError.message || 'Upload failed');
          }}
          content={{
            button({ ready, isUploading }) {
              if (isUploading || pending) return 'Uploading…';
              if (ready) return 'Upload PDF, PPTX, KEY, or ODP';
              return 'Preparing…';
            },
            allowedContent: 'PDF, PPTX, KEY, or ODP · max 50MB',
          }}
        />
      </div>
      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
    </div>
  );
}
