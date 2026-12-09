/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Shared read and partial write for the site-wide announcement strip.
 *
 * Not a server action. The admin action calls it after `requireAdmin()`; the
 * MCP handlers call it after their own API-key check. Validation lives in
 * `site-announcement.ts` and runs before the transaction, so a bad patch
 * writes nothing. Audit, when given, runs in the same transaction: a throw
 * rolls the change back.
 */

import { revalidatePath, revalidateTag } from 'next/cache';
import type { Prisma, SiteAnnouncement } from '@prisma/client';
import { withSerializableRetry, isPrismaSerializationConflict, SERIALIZABLE_CONFLICT } from "@/lib/prisma-retry";
import { prisma } from '@/lib/db';
import {
  EMPTY_SITE_ANNOUNCEMENT,
  parseSiteAnnouncementPatch,
  validateAnnouncementResult,
  type SiteAnnouncementPatch,
  type SiteAnnouncementView,
} from '@/lib/site-announcement';

export const SITE_ANNOUNCEMENT_ID = 'site';
export const SITE_ANNOUNCEMENT_CACHE_TAG = 'site-announcement';

function toView(row: SiteAnnouncement | null): SiteAnnouncementView {
  if (!row) return { ...EMPTY_SITE_ANNOUNCEMENT };
  return {
    enabled: row.enabled,
    headline: row.headline,
    message: row.message,
    detail: row.detail,
    linkLabel: row.linkLabel,
    linkHref: row.linkHref,
    preset: row.preset,
    backgroundColor: row.backgroundColor,
    textColor: row.textColor,
    align: row.align,
  };
}

export async function readSiteAnnouncement(): Promise<SiteAnnouncementView> {
  return toView(await prisma.siteAnnouncement.findUnique({ where: { id: SITE_ANNOUNCEMENT_ID } }));
}

export type SiteAnnouncementCommitResult =
  | { ok: true; announcement: SiteAnnouncementView; before: SiteAnnouncementView }
  | { ok: false; error: string };

export function revalidateSiteAnnouncement(): void {
  try {
    revalidateTag(SITE_ANNOUNCEMENT_CACHE_TAG, { expire: 0 });
    revalidatePath('/', 'layout');
    revalidatePath('/organizer/admin/announcement');
  } catch {
    // Outside a Next request the 60s TTL remains.
  }
}

/** Apply a validated patch to the stored row (created on first save). */
export async function commitSiteAnnouncementPatch(
  patch: SiteAnnouncementPatch,
  options?: {
    audit?: (
      tx: Prisma.TransactionClient,
      snapshot: { before: SiteAnnouncementView; after: SiteAnnouncementView }
    ) => Promise<void>;
  }
): Promise<SiteAnnouncementCommitResult> {
  const result = await withSerializableRetry(
    async (tx): Promise<SiteAnnouncementCommitResult> => {
      const before = toView(await tx.siteAnnouncement.findUnique({ where: { id: SITE_ANNOUNCEMENT_ID } }));
      const merged: SiteAnnouncementView = { ...before, ...patch };
      const problem = validateAnnouncementResult(merged);
      if (problem) return { ok: false, error: problem };
      await tx.siteAnnouncement.upsert({
        where: { id: SITE_ANNOUNCEMENT_ID },
        create: { id: SITE_ANNOUNCEMENT_ID, ...merged },
        update: merged,
      });
      await options?.audit?.(tx, { before, after: merged });
      return { ok: true, announcement: merged, before };
    }
  ).catch((error): SiteAnnouncementCommitResult => {
    if (isPrismaSerializationConflict(error)) return { ok: false, error: SERIALIZABLE_CONFLICT.error };
    throw error;
  });
  if (result.ok) revalidateSiteAnnouncement();
  return result;
}

/** Parse, then commit. The shared entry for the admin action and MCP. */
export async function updateSiteAnnouncement(
  raw: Record<string, unknown>,
  options?: Parameters<typeof commitSiteAnnouncementPatch>[1]
): Promise<SiteAnnouncementCommitResult> {
  const parsed = parseSiteAnnouncementPatch(raw);
  if (!parsed.ok) return parsed;
  return commitSiteAnnouncementPatch(parsed.value, options);
}
