/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import 'server-only';
import { readPartnerPageEditor } from '@/lib/partner-page';
import PartnerPageEditorClient from './partner-page-editor-client';

export default async function PartnerPagePanel({ actorId, eventSponsorId }: {
  actorId: string; eventSponsorId: string;
}) {
  const initial = await readPartnerPageEditor(actorId, eventSponsorId);
  if (!initial) return null;
  return <PartnerPageEditorClient initial={initial} />;
}
