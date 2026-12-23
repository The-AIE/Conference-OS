/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { WorkshopMaterialSummary } from './schedule-types';

/**
 * Read workshop materials from the builder's session list without reinitializing the modal draft.
 * Fall back to the modal's saved materials when missing from the list, or undefined when no session
 * is open.
 */
export function modalWorkshopMaterials(
  sessions: readonly { id: string; workshopMaterials?: WorkshopMaterialSummary[] }[],
  modalSession: { id: string; workshopMaterials?: WorkshopMaterialSummary[] } | undefined,
): WorkshopMaterialSummary[] | undefined {
  if (!modalSession) return undefined;
  const listed = sessions.find((session) => session.id === modalSession.id);
  return (listed ?? modalSession).workshopMaterials;
}
