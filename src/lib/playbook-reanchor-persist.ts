/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Persist the Playbook re-anchor baseline on a legacy project: stamp
 * `playbookAppliedAnchorAt` from the current event start and tag uniquely
 * matched rows as Playbook-generated. Dates are not moved.
 */

import type { Prisma } from '@prisma/client';

export type PlaybookBaselineStore = Pick<
  Prisma.TransactionClient,
  'project' | 'projectTask' | 'projectMilestone'
>;

export async function stampLegacyPlaybookBaseline(
  db: PlaybookBaselineStore,
  args: {
    projectId: string;
    eventStartDate: Date;
    taskIds: readonly string[];
    milestoneIds: readonly string[];
  }
): Promise<void> {
  await db.project.update({
    where: { id: args.projectId },
    data: { playbookAppliedAnchorAt: args.eventStartDate },
  });
  if (args.taskIds.length > 0) {
    await db.projectTask.updateMany({
      where: { id: { in: [...args.taskIds] }, projectId: args.projectId },
      data: { playbookGenerated: true },
    });
  }
  if (args.milestoneIds.length > 0) {
    await db.projectMilestone.updateMany({
      where: { id: { in: [...args.milestoneIds] }, projectId: args.projectId },
      data: { playbookGenerated: true },
    });
  }
}
