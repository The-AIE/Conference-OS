/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import 'server-only';

/**
 * Inbound attachment handling (#877).
 * Fetch signed download URLs from Resend, re-upload to UploadThing, store
 * only the resulting URL metadata — never blobs in Postgres.
 */

import { UTApi } from 'uploadthing/server';

export type StoredAttachmentRef = {
  filename: string;
  contentType: string;
  url: string;
  sizeBytes: number | null;
  resendAttachmentId?: string;
};

export type InboundAttachmentMeta = {
  id: string;
  filename?: string | null;
  contentType?: string | null;
  downloadUrl: string;
  sizeBytes?: number | null;
};

function isUploadThingConfigured(): boolean {
  return Boolean(process.env.UPLOADTHING_TOKEN?.trim());
}

/** Allow only https Resend attachment/download hosts (SSRF defense). */
export function isAllowedResendDownloadUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return (
      host === 'resend.com' ||
      host.endsWith('.resend.com') ||
      host === 'amazonaws.com' ||
      host.endsWith('.amazonaws.com')
    );
  } catch {
    return false;
  }
}

/**
 * Upload attachment files to UploadThing by remote URL.
 * Returns empty array when UploadThing is not configured (refs still empty;
 * callers may keep Resend download URLs only for short-lived recovery).
 */
export async function storeInboundAttachments(
  attachments: readonly InboundAttachmentMeta[]
): Promise<StoredAttachmentRef[]> {
  if (attachments.length === 0) return [];
  if (!isUploadThingConfigured()) {
    // Fail soft: store nothing rather than Resend expiring URLs as permanent.
    console.warn(
      'UPLOADTHING_TOKEN unset; skipping support inbound attachment storage'
    );
    return [];
  }

  const utapi = new UTApi();
  const stored: StoredAttachmentRef[] = [];

  for (const att of attachments) {
    if (!att.downloadUrl?.trim()) continue;
    // SSRF guard: only Resend-signed download hosts (never arbitrary user URLs).
    if (!isAllowedResendDownloadUrl(att.downloadUrl)) {
      console.error(
        'Rejected support attachment download URL (host not allowlisted)'
      );
      continue;
    }
    const filename =
      (att.filename && att.filename.trim()) || `attachment-${att.id}`;
    try {
      const result = await utapi.uploadFilesFromUrl({
        url: att.downloadUrl,
        name: filename,
      });
      if (!result || result.error || !result.data) {
        console.error(
          'UploadThing upload failed for support attachment',
          result?.error?.message ?? 'unknown'
        );
        continue;
      }
      const data = result.data;
      stored.push({
        filename: data.name || filename,
        contentType:
          data.type || att.contentType || 'application/octet-stream',
        url: data.ufsUrl || data.url,
        sizeBytes: data.size ?? att.sizeBytes ?? null,
        resendAttachmentId: att.id,
      });
    } catch (err) {
      console.error(
        'UploadThing upload threw for support attachment',
        err instanceof Error ? err.name : 'unknown'
      );
    }
  }

  return stored;
}

/**
 * List attachment download URLs from Resend receiving API and map to meta.
 */
export async function listResendAttachmentDownloads(input: {
  resend: {
    emails: {
      receiving: {
        attachments: {
          list: (opts: {
            emailId: string;
          }) => Promise<{
            data: {
              data?: Array<{
                id: string;
                filename?: string;
                content_type?: string;
                download_url?: string;
                size?: number;
              }>;
            } | null;
            error: { message?: string } | null;
          }>;
        };
      };
    };
  };
  emailId: string;
}): Promise<InboundAttachmentMeta[]> {
  const { data, error } = await input.resend.emails.receiving.attachments.list({
    emailId: input.emailId,
  });
  if (error || !data?.data) {
    if (error) {
      console.error(
        'Resend list receiving attachments failed',
        error.message ?? 'unknown'
      );
    }
    return [];
  }
  const out: InboundAttachmentMeta[] = [];
  for (const a of data.data) {
    if (!a.download_url) continue;
    out.push({
      id: a.id,
      filename: a.filename ?? null,
      contentType: a.content_type ?? null,
      downloadUrl: a.download_url,
      sizeBytes: a.size ?? null,
    });
  }
  return out;
}
