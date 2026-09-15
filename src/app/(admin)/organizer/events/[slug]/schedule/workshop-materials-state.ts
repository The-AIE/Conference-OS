/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { WorkshopMaterialSummary } from './schedule-types';

/**
 * #2001: the workshop materials the session modal shows, read from the
 * builder's session list rather than the modal's own `session` object. Adding
 * or removing a material updates only the list, so the modal's form draft is
 * never re-initialized. Falls back to the modal's session when the list no
 * longer has it; undefined when no session is open.
 */
export function modalWorkshopMaterials(
  sessions: readonly { id: string; workshopMaterials?: WorkshopMaterialSummary[] }[],
  modalSession: { id: string; workshopMaterials?: WorkshopMaterialSummary[] } | undefined,
): WorkshopMaterialSummary[] | undefined {
  if (!modalSession) return undefined;
  const listed = sessions.find((session) => session.id === modalSession.id);
  return (listed ?? modalSession).workshopMaterials;
}
