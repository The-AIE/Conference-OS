'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ComponentProps } from 'react';
import { PartnerPageEditor } from '@/components/partner-page-editor';
import { publishPartnerPageAction, savePartnerPageAction } from './partner-page-actions';

export default function PartnerPageEditorClient({ initial }: {
  initial: ComponentProps<typeof PartnerPageEditor>['initial'];
}) {
  return <PartnerPageEditor initial={initial} writeAction={async command => {
    if (command.eventSponsorId !== initial.eventSponsorId || command.eventId !== initial.eventId) {
      return { success: false, error: 'This partner page changed. Refresh and try again.' };
    }
    // The existing server actions independently authenticate and scope every write.
    return command.kind === 'save'
      ? savePartnerPageAction(initial.eventSponsorId, command.revision, command.draft)
      : publishPartnerPageAction(initial.eventSponsorId, command.revision);
  }} />;
}
