/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { RegistrationStatus } from '@prisma/client';

export const WORKSHOP_MATERIAL_KINDS = [
  'handout',
  'prereq',
  'slides',
  'dataset',
  'link',
] as const;

export type WorkshopMaterialKind = (typeof WORKSHOP_MATERIAL_KINDS)[number];

/**
 * Pure gate used by unit tests and the server helper.
 *
 * Ticket access requires a Clerk user id AND a registration for the event
 * whose status is not CANCELLED or DISPUTED. PENDING / GROUP_RESERVED /
 * CONFIRMED / CHECKED_IN all count as holding a ticket for materials unlock.
 */
export function registrationGrantsWorkshopAccess(
  clerkUserId: string | null | undefined,
  registrationStatus: RegistrationStatus | null | undefined
): boolean {
  if (!clerkUserId) return false;
  if (!registrationStatus) return false;
  if (registrationStatus === 'CANCELLED') return false;
  if (registrationStatus === 'DISPUTED') return false;
  return true;
}

export type WorkshopMaterialRecord = {
  id: string;
  title: string;
  description: string | null;
  url: string | null;
  kind: string | null;
  isGated: boolean;
  displayOrder: number;
};

export type PublicWorkshopMaterial = {
  id: string;
  title: string;
  description: string | null;
  kind: string | null;
  isGated: boolean;
  displayOrder: number;
  /** Present only when the viewer may open the material. Never leak gated URLs. */
  url: string | null;
  locked: boolean;
};

/**
 * Project materials for a public viewer. Gated URLs are stripped unless the
 * viewer holds a ticket — never send gated links to non-ticket-holders.
 */
export function projectWorkshopMaterialsForViewer(
  materials: WorkshopMaterialRecord[],
  hasTicket: boolean
): PublicWorkshopMaterial[] {
  return materials
    .slice()
    .sort(
      (a, b) =>
        a.displayOrder - b.displayOrder || a.id.localeCompare(b.id)
    )
    .map((material) => {
      const locked = material.isGated && !hasTicket;
      return {
        id: material.id,
        title: material.title,
        description: material.description,
        kind: material.kind,
        isGated: material.isGated,
        displayOrder: material.displayOrder,
        url: locked ? null : material.url,
        locked,
      };
    });
}

export function workshopMaterialKindLabel(kind: string | null | undefined): string {
  if (!kind) return 'Material';
  switch (kind) {
    case 'handout':
      return 'Handout';
    case 'prereq':
      return 'Prerequisite';
    case 'slides':
      return 'Slides';
    case 'dataset':
      return 'Dataset';
    case 'link':
      return 'Link';
    default:
      return kind.replaceAll('_', ' ');
  }
}
