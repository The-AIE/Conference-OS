'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * UploadThing-backed screenshot field, shared by the standalone bug
 * reporter and the QA walkthrough panel (both file into the same
 * BugReport table). Manages its own uploading/error state; the caller
 * only sees the resulting URL via `onChange`.
 */

import { useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { toast } from 'sonner';
import { extractUploadRejectionMessage } from '@/lib/project-collab-core';
import { UploadButton } from '@/lib/uploadthing';

export type BugReportScreenshotFieldProps = {
  value: string;
  onChange: (url: string) => void;
  disabled?: boolean;
};

export function BugReportScreenshotField({
  value,
  onChange,
  disabled = false,
}: BugReportScreenshotFieldProps) {
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <span className="mb-1 block text-xs font-medium text-gray-300">
        Screenshot{' '}
        <span className="font-normal text-gray-500">(optional)</span>
      </span>
      {value ? (
        <div className="flex items-start gap-2 rounded-md border border-gray-700 bg-gray-950/60 p-2">
          {/* eslint-disable-next-line @next/next/no-img-element -- UploadThing URL; not a known static asset */}
          <img
            src={value}
            alt="Screenshot preview"
            className="h-16 w-16 shrink-0 rounded object-cover"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-gray-400">
              Screenshot attached
            </p>
            <button
              type="button"
              onClick={() => {
                onChange('');
                setError(null);
              }}
              disabled={disabled || uploading}
              className="mt-1 text-xs text-gray-400 underline-offset-2 hover:text-white hover:underline disabled:opacity-50"
            >
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div
          className={
            disabled ? 'pointer-events-none opacity-50' : '[&_label]:cursor-pointer'
          }
          aria-disabled={disabled || undefined}
        >
          <UploadButton
            endpoint="bugReportScreenshot"
            onUploadBegin={() => {
              setUploading(true);
              setError(null);
            }}
            onClientUploadComplete={(res) => {
              setUploading(false);
              // Surface server-side post-upload rejections instead of
              // silently ignoring `{ ok: false }` (same discipline as
              // event-image / task attachments). Never block the form.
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
                const msg =
                  'Upload completed but no URL was returned. You can still submit without a screenshot.';
                setError(msg);
                toast.error(msg);
                return;
              }
              onChange(url);
              setError(null);
              toast.success('Screenshot uploaded');
            }}
            onUploadError={(uploadError) => {
              // Graceful: upload is optional. Report still submits with
              // title+description alone if UploadThing is unset or fails.
              setUploading(false);
              const msg =
                uploadError.message ||
                'Screenshot upload failed. You can still submit without one.';
              setError(msg);
              toast.error(msg);
            }}
            appearance={{
              button:
                'ut-ready:bg-gray-800 ut-uploading:bg-gray-700 text-xs text-gray-200 rounded-md px-3 py-2 border border-gray-600 hover:bg-gray-700 min-h-11',
              allowedContent: 'text-[10px] text-gray-500',
              container: 'flex flex-col items-start gap-1',
            }}
            content={{
              button({ ready, isUploading }) {
                if (isUploading) return 'Uploading…';
                if (ready) {
                  return (
                    <span className="inline-flex items-center gap-1.5">
                      <ImagePlus className="h-3.5 w-3.5" aria-hidden={true} />
                      Upload screenshot
                    </span>
                  );
                }
                return 'Preparing…';
              },
              allowedContent: 'PNG, JPG, GIF, or WebP · max 8MB',
            }}
          />
        </div>
      )}
      {error ? (
        <p className="mt-1 text-xs text-amber-400/90" role="status">
          {error}
        </p>
      ) : null}
    </div>
  );
}
