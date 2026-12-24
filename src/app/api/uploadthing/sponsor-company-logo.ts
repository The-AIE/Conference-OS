/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createUploadthing } from 'uploadthing/next';
import { UploadThingError } from 'uploadthing/server';
import { z } from 'zod';
import { getCurrentUser, isClerkConfigured } from '@/lib/auth';
import {
  EVENT_IMAGE_UPLOADTHING_ROUTES, isAllowedUploadThingUrl, validateEventImageUploadCandidate,
} from '@/lib/event-image-upload';
import { companyLogoAccess } from '@/lib/sponsor-company-access';
import { isUploadThingConfigured } from '@/lib/uploadthing-cleanup';

const denied = { ok: false, error: 'The company logo upload was not accepted.' } as const;

// A completed invite no longer authorizes wizard uploads. Check the member
// both before signing and before returning a candidate URL for their draft.
export const sponsorCompanyLogo = createUploadthing()(EVENT_IMAGE_UPLOADTHING_ROUTES)
  .input(z.object({ eventSponsorId: z.string().trim().min(1).max(128) }).strict())
  .middleware(async ({ input, files }) => {
    const user = isClerkConfigured && isUploadThingConfigured() ? await getCurrentUser() : null;
    if (!user) throw new UploadThingError('Unauthorized');
    const candidate = validateEventImageUploadCandidate(files, 'logo');
    if (!candidate.ok) throw new UploadThingError(candidate.error);
    const target = await companyLogoAccess(input.eventSponsorId, user.id);
    if (!target) throw new UploadThingError('Unauthorized');
    return { actorId: user.id, eventSponsorId: input.eventSponsorId, ...target };
  })
  .onUploadComplete(async ({ metadata, file }) => {
    const { actorId, eventSponsorId, sponsorId, eventId } = metadata;
    const target = await companyLogoAccess(eventSponsorId, actorId);
    // A replay can refer to artwork already in use. Never delete it on rejection.
    if (!target || target.eventId !== eventId || target.sponsorId !== sponsorId) return denied;
    const url = file.ufsUrl || file.url;
    if (!validateEventImageUploadCandidate([file], 'logo').ok || !isAllowedUploadThingUrl(url)) {
      return denied;
    }
    return { ok: true as const, url };
  });
