/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Idempotent seed of curated Playbook templates (#973).
 * Safe to call from page load / actions — upserts by stable id.
 */

import { prisma } from '@/lib/db';
import { ALL_CURATED_PROJECT_TEMPLATES } from '@/lib/project-template-defaults';
import { Prisma } from '@prisma/client';

export type ProjectTemplateListRow = {
  id: string;
  name: string;
  description: string | null;
  itemCount: number;
};

/** Process-local guard: skip redundant upserts after a successful seed. */
let seeded = false;

/**
 * Ensure curated defaults exist; return all templates ordered for the picker.
 */
export async function ensureAndListProjectTemplates(): Promise<
  ProjectTemplateListRow[]
> {
  if (!seeded) {
    for (const tpl of ALL_CURATED_PROJECT_TEMPLATES) {
      const sectionsJson = tpl.sections
        ? (tpl.sections as Prisma.InputJsonValue)
        : Prisma.DbNull;
      const figuresJson = tpl.figures
        ? (tpl.figures as Prisma.InputJsonValue)
        : Prisma.DbNull;
      await prisma.projectTemplate.upsert({
        where: { id: tpl.id },
        create: {
          id: tpl.id,
          name: tpl.name,
          description: tpl.description,
          itemsJson: tpl.items,
          sectionsJson,
          figuresJson,
          createdByClerkId: null,
        },
        update: {
          // Keep name/description/items in sync with the code catalog so
          // product improvements ship without a migration. Organizer-authored
          // templates use other ids and are never touched here.
          name: tpl.name,
          description: tpl.description,
          itemsJson: tpl.items,
          sectionsJson,
          figuresJson,
        },
      });
    }
    seeded = true;
  }

  const rows = await prisma.projectTemplate.findMany({
    orderBy: [{ name: 'asc' }],
    select: {
      id: true,
      name: true,
      description: true,
      itemsJson: true,
    },
  });

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    itemCount: Array.isArray(row.itemsJson) ? row.itemsJson.length : 0,
  }));
}
