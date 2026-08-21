/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Persist the Playbook applied-anchor on a project. Dates are not moved
 * and rows are never tagged `playbookGenerated` here — title-matching a
 * hand-built task into Playbook provenance is forbidden. Callers must
 * only invoke this as an explicit, hashed baseline (never on a path that
 * reports zero shifts).
 */

import type { Prisma } from '@prisma/client';

export type PlaybookBaselineStore = Pick<
  Prisma.TransactionClient,
  'project' | 'projectTask' | 'projectMilestone'
>;

export async function stampLegacyPlaybookBaseline(
  db: PlaybookBaselineStore,
  {
    projectId,
    eventStartDate,
  }: {
    projectId: string;
    eventStartDate: Date;
    taskIds: readonly string[];
    milestoneIds: readonly string[];
  }
): Promise<void> {
  await db.project.update({
    where: { id: projectId },
    data: { playbookAppliedAnchorAt: eventStartDate },
  });
}
