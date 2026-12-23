'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import WebinarCsvImportPanel from './webinar-csv-import-panel';
import { VirtualModeSection } from './components/virtual-mode-section';
import { VirtualRegistrationsModal } from './components/virtual-registrations-modal';
import { VirtualSessionModal } from './components/virtual-session-modal';
import { VirtualSessionsSection } from './components/virtual-sessions-section';
import type { VirtualManagerEvent } from './virtual-manager-types';
import {
  useVirtualManagerController,
  type BeehiivWebinarUiStatus,
} from './use-virtual-manager-controller';

interface VirtualManager {
  event: VirtualManagerEvent;
  beehiivStatus: BeehiivWebinarUiStatus;
  /** Event-level link-only setting; enabled by default. */
  linkOnly: boolean;
}

export default function VirtualManagerComponent({
  event,
  beehiivStatus,
  linkOnly: initialLinkOnly,
}: VirtualManager) {
  const controller = useVirtualManagerController({ event, initialLinkOnly });

  return (
    <div className="space-y-8">
      <VirtualModeSection controller={controller} />
      <VirtualSessionsSection controller={controller} event={event} />
      <VirtualSessionModal
        beehiivStatus={beehiivStatus}
        controller={controller}
      />
      <VirtualRegistrationsModal controller={controller} />

      {controller.csvImportVirtualSessionId && (
        <WebinarCsvImportPanel
          slug={event.slug}
          virtualSessionId={controller.csvImportVirtualSessionId}
          sessionTitle={controller.csvImportSessionTitle}
          open={controller.showCsvImport}
          onClose={controller.handleCloseCsvImport}
          onImported={controller.handleCsvImported}
        />
      )}
    </div>
  );
}
