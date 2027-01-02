/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { readPartnerPageEditor } from '@/lib/partner-page';
import { isSchemaDriftError } from '@/lib/event-sponsor-rollout-read';
import { createLogger } from '@/lib/logger';
import PartnerPageEditorClient from './partner-page-editor-client';

const log = createLogger('partner-page-panel');

export default async function PartnerPagePanel({ actorId, eventSponsorId }: {
  actorId: string; eventSponsorId: string;
}) {
  let initial: Awaited<ReturnType<typeof readPartnerPageEditor>> = null;
  try {
    initial = await readPartnerPageEditor(actorId, eventSponsorId);
  } catch (error) {
    // Temporary: hide draft/status editing when PartnerPage storage is absent.
    if (!isSchemaDriftError(error)) throw error;
    log.warn('Partner page editor unavailable; rendering the portal without draft features');
    return null;
  }
  if (!initial) return null;
  return <PartnerPageEditorClient initial={initial} />;
}
