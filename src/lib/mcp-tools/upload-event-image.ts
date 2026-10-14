/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #2278 MCP tool `upload_event_image`.
 *
 * Limits (real, and out of scope to widen here):
 * - Organization homepage images are not accepted. An event-scoped key
 *   must not gain org-write reach.
 * - Video (hero / sizzle) is not accepted.
 * - `dataBase64` is capped at 3MB decoded. Vercel serverless bodies are
 *   about 4.5MB, so an 8MB image cannot arrive inline. `sourceUrl` is
 *   the path for larger files, up to the per-kind cap (8MB or 4MB).
 * - SVG is never accepted. png / jpeg / webp only, checked by magic bytes.
 *
 * Order: validate inputs and load the event (authorization already ran
 * in the MCP router) → fetch or decode and check bytes → upload →
 * compare-and-swap the one field. When apply is true, the AuditLog row
 * is inserted on that same transaction. If the field write or the audit
 * insert fails, the transaction rolls back and the uploaded object is
 * deleted by its UploadThing key. When apply is false, a failed audit
 * deletes the uploaded object the same way. dryRun uploads nothing.
 */
import { UTApi, UTFile } from 'uploadthing/server';
import {
  EVENT_IMAGE_INLINE_BASE64_MAX_BYTES,
  eventImageInlineTooLargeMessage,
  isAllowedUploadThingUrl,
  isEventImageFieldKind,
  maxBytesForEventImageField,
  validateEventImageBytes,
  type AllowedEventImageContentType,
  type EventImageFieldKind,
} from '@/lib/event-image-upload';
import {
  eventImageFieldTarget,
  writeEventImageField,
  type EventImageAppliedField,
} from '@/lib/event-image-field-write';
import { parseExpectedUpdatedAt } from '@/lib/event-page-config-write';
import {
  defaultLookup,
  fetchRemoteAssetBytes,
  UnsafeRemoteUrlError,
} from '@/lib/ingest-external-images';
import type { McpAuthContext } from '@/lib/mcp-acl';
import { deleteUploadThingFiles } from '@/lib/uploadthing-cleanup';
import { prisma } from '../db';
import { audit } from './_shared';

const SOURCE_ERROR =
  'Provide exactly one image source: sourceUrl (https), or dataBase64 with contentType and filename.';

export type UploadEventImageResult = {
  url: string | null;
  key: string | null;
  bytes: number;
  contentType: AllowedEventImageContentType;
  kind: EventImageFieldKind;
  appliedField: EventImageAppliedField | null;
  updatedAt: string | null;
  dryRun: boolean;
};

function optBool(value: unknown, fallback: boolean, key: string): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean`);
  return value;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * https is required before any DNS lookup or fetch. `parseFetchableUrl`
 * still allows http: for the ingest job; this tool does not.
 */
function assertHttpsSourceUrl(raw: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('sourceUrl must be a valid absolute https URL');
  }
  if (url.protocol !== 'https:') {
    throw new Error(
      'sourceUrl must use https. http and other schemes are rejected before any DNS lookup or fetch. Use an https URL.'
    );
  }
}

function estimatedBase64Bytes(compact: string): number {
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0;
  return Math.floor((compact.length * 3) / 4) - padding;
}

function decodeInlineImage(raw: string): Uint8Array {
  const compact = raw.replace(/\s+/g, '');
  if (!compact) throw new Error('dataBase64 is empty');
  if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(compact)) {
    throw new Error('dataBase64 is not valid base64');
  }
  const estimated = estimatedBase64Bytes(compact);
  if (estimated <= 0) throw new Error('dataBase64 is empty');
  if (estimated > EVENT_IMAGE_INLINE_BASE64_MAX_BYTES) {
    throw new Error(eventImageInlineTooLargeMessage(estimated));
  }
  const decoded = Buffer.from(compact, 'base64');
  if (decoded.byteLength !== estimated) {
    throw new Error('dataBase64 could not be decoded');
  }
  if (decoded.byteLength > EVENT_IMAGE_INLINE_BASE64_MAX_BYTES) {
    throw new Error(eventImageInlineTooLargeMessage(decoded.byteLength));
  }
  return decoded;
}

function safeFilename(name: string, contentType: AllowedEventImageContentType): string {
  const ext =
    contentType === 'image/jpeg' ? 'jpg' : contentType === 'image/webp' ? 'webp' : 'png';
  const stem =
    name
      .replace(/\.(png|jpe?g|webp)$/iu, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'event-image';
  return `${stem}.${ext}`;
}

function filenameFromUrl(url: string, contentType: AllowedEventImageContentType): string {
  let base = 'event-image';
  try {
    const last = new URL(url).pathname.split('/').filter(Boolean).pop();
    if (last) base = last;
  } catch {
    // keep default
  }
  return safeFilename(base, contentType);
}

type PreparedImage = {
  bytes: Uint8Array;
  contentType: AllowedEventImageContentType;
  filename: string;
};

async function prepareImage(args: {
  kind: EventImageFieldKind;
  sourceUrl?: string;
  dataBase64?: string;
  contentType?: string;
  filename?: string;
}): Promise<PreparedImage> {
  const hasUrl = args.sourceUrl !== undefined;
  const hasBytes = args.dataBase64 !== undefined;
  if (hasUrl === hasBytes) throw new Error(SOURCE_ERROR);
  if (hasUrl && (args.contentType !== undefined || args.filename !== undefined)) {
    throw new Error(SOURCE_ERROR);
  }
  if (hasBytes && (args.contentType === undefined || args.filename === undefined)) {
    throw new Error(SOURCE_ERROR);
  }

  if (args.sourceUrl) {
    assertHttpsSourceUrl(args.sourceUrl);
    let fetched;
    try {
      fetched = await fetchRemoteAssetBytes(
        args.sourceUrl,
        { fetch: globalThis.fetch, lookup: defaultLookup },
        {
          maxBytes: maxBytesForEventImageField(args.kind),
          httpsOnly: true,
          accept: 'image/png,image/jpeg,image/webp,*/*;q=0.1',
          userAgent: 'ConferenceOS-upload-event-image/1.0',
        }
      );
    } catch (error) {
      if (error instanceof UnsafeRemoteUrlError) {
        throw new Error(error.message);
      }
      throw error;
    }
    const checked = validateEventImageBytes({
      kind: args.kind,
      bytes: fetched.bytes,
      declaredContentType: fetched.headerContentType,
    });
    if (!checked.ok) throw new Error(checked.error);
    return {
      bytes: fetched.bytes,
      contentType: checked.contentType,
      filename: filenameFromUrl(fetched.finalUrl, checked.contentType),
    };
  }

  const decoded = decodeInlineImage(args.dataBase64 ?? '');
  const checked = validateEventImageBytes({
    kind: args.kind,
    bytes: decoded,
    declaredContentType: args.contentType,
  });
  if (!checked.ok) throw new Error(checked.error);
  return {
    bytes: decoded,
    contentType: checked.contentType,
    filename: safeFilename(args.filename ?? 'event-image', checked.contentType),
  };
}

type UploadedImage = { url: string; key: string };

async function uploadImage(image: PreparedImage): Promise<UploadedImage> {
  if (!process.env.UPLOADTHING_TOKEN?.trim()) {
    throw new Error('UPLOADTHING_TOKEN is not set; refusing to upload');
  }
  const utapi = new UTApi();
  const file = new UTFile([Buffer.from(image.bytes)], image.filename, {
    type: image.contentType,
  });
  const result = await utapi.uploadFiles(file);
  const one = Array.isArray(result) ? result[0] : result;
  if (!one || one.error || !one.data) {
    throw new Error(one?.error?.message ?? 'UploadThing upload failed');
  }
  const url = one.data.ufsUrl || one.data.url;
  const key = one.data.key;
  if (!url || !key) {
    if (typeof key === 'string' && key.trim()) {
      await rejectUploaded(key, new Error('UploadThing did not return a file URL'));
    }
    throw new Error(
      'UploadThing did not return a file URL and key; refusing to apply an image we cannot clean up'
    );
  }
  if (!isAllowedUploadThingUrl(url)) {
    await rejectUploaded(
      key,
      new Error('UploadThing returned a URL that is not an allowed UploadThing host')
    );
  }
  return { url, key };
}

async function rejectUploaded(key: string, cause: unknown): Promise<never> {
  const message = cause instanceof Error ? cause.message : 'upload_event_image failed';
  let cleanupNote = '';
  try {
    const result = await deleteUploadThingFiles([key]);
    if (!result.deleted || result.orphanedKeys.length > 0) {
      const orphan = result.orphanedKeys.join(',') || key;
      cleanupNote = ` UploadThing cleanup failed; orphaned key: ${orphan}.`;
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : 'unknown error';
    cleanupNote = ` UploadThing cleanup failed; orphaned key: ${key}. ${detail}`;
  }
  const base = message.replace(/\.$/u, '');
  throw new Error(cleanupNote ? `${base}.${cleanupNote}` : message);
}

async function revalidateEventPage(slug: string): Promise<void> {
  try {
    const { revalidatePath } = await import('next/cache');
    revalidatePath(`/events/${slug}`);
    revalidatePath(`/organizer/events/${slug}/settings`);
  } catch {
    // ISR fallback covers it.
  }
}

export async function uploadEventImageTool(
  params: Record<string, unknown>,
  ctx: McpAuthContext,
  eventId: string | null
): Promise<UploadEventImageResult> {
  if (!eventId) throw new Error('eventId is required');
  const kindRaw = nonEmptyString(params.kind);
  if (!kindRaw || !isEventImageFieldKind(kindRaw)) {
    throw new Error(
      'kind must be one of hero, heroPoster, logo, banner, sizzlePoster. Organization homepage images are not accepted by this tool.'
    );
  }
  const kind: EventImageFieldKind = kindRaw;
  const apply = optBool(params.apply, true, 'apply');
  const dryRun = optBool(params.dryRun, false, 'dryRun');

  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      updatedAt: true,
      pageConfig: { select: { id: true, updatedAt: true } },
    },
  });
  if (!event) throw new Error('Event not found');

  const target = eventImageFieldTarget(kind);
  const readAt =
    target.store === 'event' ? event.updatedAt : (event.pageConfig?.updatedAt ?? null);
  let expectedUpdatedAt: Date | null;
  if (params.expectedUpdatedAt === undefined) {
    expectedUpdatedAt = readAt;
  } else if (
    params.expectedUpdatedAt === null ||
    typeof params.expectedUpdatedAt === 'string'
  ) {
    expectedUpdatedAt = parseExpectedUpdatedAt(params.expectedUpdatedAt);
  } else {
    throw new Error('expectedUpdatedAt must be an ISO timestamp or null.');
  }

  const image = await prepareImage({
    kind,
    sourceUrl: nonEmptyString(params.sourceUrl),
    dataBase64: nonEmptyString(params.dataBase64),
    contentType: nonEmptyString(params.contentType),
    filename: nonEmptyString(params.filename),
  });

  if (dryRun) {
    return {
      url: null,
      key: null,
      bytes: image.bytes.byteLength,
      contentType: image.contentType,
      kind,
      appliedField: null,
      updatedAt: null,
      dryRun: true,
    };
  }

  const uploaded = await uploadImage(image);

  if (!apply) {
    // No field row to roll back. A failed audit deletes the uploaded object
    // before the error is returned to the caller.
    await audit(ctx, 'MCP_UPLOAD_EVENT_IMAGE', 'event', event.id, {
      eventId: event.id,
      kind,
      url: uploaded.url,
      key: uploaded.key,
      bytes: image.bytes.byteLength,
      contentType: image.contentType,
      appliedField: null,
    }).catch((error: unknown) => rejectUploaded(uploaded.key, error));
    return {
      url: uploaded.url,
      key: uploaded.key,
      bytes: image.bytes.byteLength,
      contentType: image.contentType,
      kind,
      appliedField: null,
      updatedAt: null,
      dryRun: false,
    };
  }

  const written = await writeEventImageField({
    eventId: event.id,
    kind,
    url: uploaded.url,
    expectedUpdatedAt,
    // Same transaction as the field write. An audit rejection rolls the
    // URL back; the catch below then deletes the UploadThing object.
    audit: {
      ctx,
      action: 'MCP_UPLOAD_EVENT_IMAGE',
      diff: (committed) => ({
        eventId: event.id,
        kind,
        url: uploaded.url,
        key: uploaded.key,
        bytes: image.bytes.byteLength,
        contentType: image.contentType,
        appliedField: committed.appliedField,
      }),
    },
  }).catch((error: unknown) => rejectUploaded(uploaded.key, error));

  await revalidateEventPage(event.slug);

  return {
    url: uploaded.url,
    key: uploaded.key,
    bytes: image.bytes.byteLength,
    contentType: image.contentType,
    kind,
    appliedField: written.appliedField,
    updatedAt: written.updatedAt.toISOString(),
    dryRun: false,
  };
}
