'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, useState } from 'react';
import { toast } from 'sonner';
import { UploadButton } from '@/lib/uploadthing';
import { extractUploadRejectionMessage } from '@/lib/project-collab-core';
import {
  applyHostedImageUrlInput,
  hostedImageHint,
  type EventImageKind,
} from '@/lib/hosted-image-field';

export type HostedImageFieldProps = {
  eventId: string;
  /**
   * UploadThing `eventImage` kind. Logo is 4MB (sponsor/partner default).
   * Banner/hero are 8MB so #1209 / #1212 can adopt this field later.
   */
  kind?: EventImageKind;
  value: string;
  onChange: (url: string) => void;
  id?: string;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
  inputClassName?: string;
  hint?: string;
};

const DEFAULT_INPUT_CLASS =
  'min-w-0 flex-1 rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none';

/**
 * Shared hosted-image control (#1220): URL paste stays usable; upload is
 * additive and writes the UploadThing HTTPS URL into the same field.
 * Failed uploads and rejected schemes leave the prior value intact.
 */
export function HostedImageField({
  eventId,
  kind = 'logo',
  value,
  onChange,
  id,
  label = 'Logo',
  placeholder = 'https://…',
  disabled = false,
  inputClassName,
  hint,
}: HostedImageFieldProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const [fieldError, setFieldError] = useState<string | null>(null);
  const describedBy = fieldError ? `${hintId} ${errorId}` : hintId;
  const helpText = hint ?? hostedImageHint(kind);

  const applyNext = (next: string) => {
    const result = applyHostedImageUrlInput(value, next);
    if (result.rejected) {
      setFieldError(result.error);
      toast.error(result.error);
      return;
    }
    setFieldError(null);
    onChange(result.value);
  };

  const previewable = value.trim() && !fieldError;

  return (
    <div className="space-y-1">
      <label htmlFor={inputId} className="block text-sm text-gray-300">
        {label}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
        <input
          id={inputId}
          type="url"
          value={value}
          disabled={disabled}
          placeholder={placeholder}
          aria-describedby={describedBy}
          aria-invalid={fieldError ? true : undefined}
          onChange={(e) => applyNext(e.target.value)}
          className={inputClassName ?? DEFAULT_INPUT_CLASS}
        />
        <div
          className={
            disabled
              ? 'pointer-events-none opacity-50'
              : 'shrink-0 [&_label]:cursor-pointer'
          }
          aria-disabled={disabled || undefined}
        >
          <UploadButton
            endpoint="eventImage"
            input={{ eventId, kind }}
            onClientUploadComplete={(res) => {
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
              const result = applyHostedImageUrlInput(value, url);
              if (result.rejected) {
                setFieldError(result.error);
                toast.error(result.error);
                return;
              }
              setFieldError(null);
              onChange(result.value);
              toast.success(
                kind === 'logo'
                  ? 'Logo uploaded'
                  : kind === 'hero'
                    ? 'Hero image uploaded'
                    : 'Banner uploaded'
              );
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
              allowedContent: 'PNG, JPG, or WebP',
            }}
          />
        </div>
      </div>
      <p id={hintId} className="text-xs text-gray-500">
        {helpText}
      </p>
      {fieldError ? (
        <p id={errorId} role="alert" className="text-xs text-red-300">
          {fieldError}
        </p>
      ) : null}
      {previewable ? (
        <div className="mt-2 inline-block rounded-md bg-gray-950 p-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={value.trim()}
            alt=""
            className="h-8 w-auto max-w-[12rem] object-contain"
          />
        </div>
      ) : null}
    </div>
  );
}
