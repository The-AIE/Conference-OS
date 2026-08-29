/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Server-only EventPlan load/materialize (#1363).
 * Auth is the caller's job — this module never opens a default-allow path.
 */

import 'server-only';
import type { Prisma } from '@prisma/client';
import { createLogger } from '@/lib/logger';
import { prisma } from '@/lib/db';
import {
  parsePlanSectionTables,
  parsePlanSectionsJson,
  type EventPlanViewModel,
  type PlanSectionPayload,
} from '@/lib/event-plan-core';
import {
  figureIsUnavailable,
  figureStaleState,
  formatFigureValue,
  parseFigureBinding,
  presentFigureCard,
  resolveFigureBinding,
  type FigureBinding,
  type FigureDependant,
  type FigureResolveInput,
} from '@/lib/event-plan-figure-core';
import type { AnchoredTaskPlan } from '@/lib/project-template-core';

type Tx = Prisma.TransactionClient;

const log = createLogger('event-plan-server');

export type LiveFigureSnapshot = FigureResolveInput;

export async function loadLiveFigureSnapshot(
  eventId: string,
  db: Prisma.TransactionClient | typeof prisma = prisma
): Promise<LiveFigureSnapshot> {
  const [event, ticketTypes] = await Promise.all([
    db.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        totalCapacity: true,
        venueId: true,
      },
    }),
    db.ticketType.findMany({
      where: { eventId },
      select: {
        id: true,
        price: true,
        quantity: true,
        isScholarship: true,
        isComped: true,
      },
    }),
  ]);
  const rooms = event?.venueId
    ? await db.room.findMany({
        where: { venueId: event.venueId },
        select: {
          id: true,
          name: true,
          capacity: true,
          roomType: true,
          isActive: true,
        },
      })
    : [];
  return {
    event: {
      id: eventId,
      totalCapacity: event?.totalCapacity ?? null,
    },
    rooms,
    ticketTypes,
  };
}

export type FigureSpec = {
  key: string;
  label: string;
  binding: FigureBinding;
  sectionNumbers: string[];
};

export function parseFigureSpecs(value: unknown): FigureSpec[] {
  if (!Array.isArray(value)) return [];
  const out: FigureSpec[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const key = typeof row.key === 'string' ? row.key.trim() : '';
    const label = typeof row.label === 'string' ? row.label.trim() : key;
    if (!key) continue;
    const parsed = parseFigureBinding(row.binding);
    if (!parsed.ok) {
      log.warn('Skipping figure spec with unparseable binding', { key, error: parsed.error });
      continue;
    }
    const sectionNumbers = Array.isArray(row.sectionNumbers)
      ? row.sectionNumbers
          .filter((n): n is string => typeof n === 'string')
          .map((n) => n.trim())
          .filter(Boolean)
      : [];
    out.push({ key, label, binding: parsed.binding, sectionNumbers });
  }
  return out;
}

export async function materializeEventPlan(args: {
  tx: Tx;
  eventId: string;
  projectId: string;
  name: string;
  actorId: string | null;
  sourceKey: string | null;
  anchorAt: Date | null;
  markOfRecord: boolean;
  sections: PlanSectionPayload[];
  figures: FigureSpec[];
  snapshot: LiveFigureSnapshot;
  now?: Date;
}): Promise<{ planId: string; sectionIdByNumber: Map<string, string> }> {
  const now = args.now ?? new Date();
  // Revisions are per-event and monotonic. Computed inside the caller's
  // serializable transaction; @@unique([eventId, revision]) backstops any
  // concurrent create that slips past isolation.
  const latest = await args.tx.eventPlan.aggregate({
    where: { eventId: args.eventId },
    _max: { revision: true },
  });
  const plan = await args.tx.eventPlan.create({
    data: {
      eventId: args.eventId,
      projectId: args.projectId,
      name: args.name,
      revision: (latest._max.revision ?? 0) + 1,
      isOfRecord: args.markOfRecord,
      ofRecordAt: args.markOfRecord ? now : null,
      ofRecordByClerkId: args.markOfRecord ? args.actorId : null,
      anchorAt: args.anchorAt,
      sourceKey: args.sourceKey,
      createdByClerkId: args.actorId,
    },
    select: { id: true },
  });

  const sectionIdByNumber = new Map<string, string>();
  for (let i = 0; i < args.sections.length; i++) {
    const section = args.sections[i]!;
    const row = await args.tx.eventPlanSection.create({
      data: {
        planId: plan.id,
        sortOrder: i,
        sectionNumber: section.sectionNumber,
        title: section.title,
        prose: section.prose,
        tablesJson: section.tables as Prisma.InputJsonValue,
      },
      select: { id: true, sectionNumber: true },
    });
    sectionIdByNumber.set(row.sectionNumber, row.id);
  }

  for (const spec of args.figures) {
    const resolved = resolveFigureBinding(spec.binding, args.snapshot);
    const figure = await args.tx.eventPlanFigure.create({
      data: {
        planId: plan.id,
        key: spec.key,
        label: spec.label,
        bindingJson: spec.binding as Prisma.InputJsonValue,
        acknowledgedValue: resolved.value,
        acknowledgedAt: resolved.value == null ? null : now,
        acknowledgedByClerkId: resolved.value == null ? null : args.actorId,
      },
      select: { id: true },
    });
    for (const num of spec.sectionNumbers) {
      const sectionId = sectionIdByNumber.get(num);
      if (!sectionId) continue;
      await args.tx.eventPlanFigureRef.create({
        data: { figureId: figure.id, sectionId },
      });
    }
  }

  return { planId: plan.id, sectionIdByNumber };
}

export async function loadResolvedEventPlan(args: {
  eventId: string;
  projectId: string;
}): Promise<EventPlanViewModel | null> {
  const plan = await prisma.eventPlan.findUnique({
    where: { projectId: args.projectId },
    include: {
      sections: { orderBy: { sortOrder: 'asc' } },
      figures: {
        include: {
          refs: {
            include: {
              section: { select: { id: true, title: true, sectionNumber: true } },
              task: { select: { id: true, title: true } },
            },
          },
        },
      },
      documents: { orderBy: { generatedAt: 'desc' } },
    },
  });
  if (!plan || plan.eventId !== args.eventId) return null;

  const snapshot = await loadLiveFigureSnapshot(args.eventId);

  const figures: EventPlanViewModel['figures'] = [];
  for (const figure of plan.figures) {
    const parsed = parseFigureBinding(figure.bindingJson);
    if (!parsed.ok) {
      log.warn('Dropping figure with unparseable stored binding', {
        figureId: figure.id,
        planId: plan.id,
        error: parsed.error,
      });
      continue;
    }
    const resolved = resolveFigureBinding(parsed.binding, snapshot);
    const unavailable = figureIsUnavailable(resolved);
    const card = presentFigureCard(parsed.binding, resolved, figure.label);
    const dependants: FigureDependant[] = [];
    for (const ref of figure.refs) {
      if (ref.section) {
        dependants.push({
          kind: 'section',
          id: ref.section.id,
          label: `§${ref.section.sectionNumber} ${ref.section.title}`,
        });
      }
      if (ref.task) {
        dependants.push({
          kind: 'task',
          id: ref.task.id,
          label: ref.task.title,
        });
      }
    }
    const row = {
      id: figure.id,
      key: figure.key,
      label: card.displayLabel,
      value: resolved.value,
      unit: resolved.unit,
      display: card.display,
      staleState: figureStaleState(resolved.value, figure.acknowledgedValue, {
        unavailable,
      }),
      acknowledgedValue: figure.acknowledgedValue,
      acknowledgedDisplay: formatFigureValue(
        figure.acknowledgedValue,
        resolved.unit
      ),
      dependants,
      meta: card.meta,
      unavailable: card.unavailable,
      unavailableRoomSet: card.unavailableRoomSet,
    };
    figures.push(row);
  }

  return {
    id: plan.id,
    name: plan.name,
    revision: plan.revision,
    isOfRecord: plan.isOfRecord,
    ofRecordAt: plan.ofRecordAt ? plan.ofRecordAt.toISOString() : null,
    ofRecordByClerkId: plan.ofRecordByClerkId,
    anchorAt: plan.anchorAt ? plan.anchorAt.toISOString() : null,
    sourceKey: plan.sourceKey,
    sections: plan.sections.map((section) => {
      const tables = parsePlanSectionTables(section.tablesJson);
      return {
        id: section.id,
        sectionNumber: section.sectionNumber,
        title: section.title,
        prose: section.prose,
        tables: tables.ok ? tables.tables : [],
      };
    }),
    figures,
    documents: plan.documents.map((doc) => ({
      id: doc.id,
      title: doc.title,
      kind: doc.kind,
      url: doc.url,
      notes: doc.notes,
      generatedAt: doc.generatedAt.toISOString(),
    })),
  };
}

export function sectionIdForTask(
  task: AnchoredTaskPlan,
  sectionIdByNumber: Map<string, string>
): string | null {
  if (!task.sectionNumber) return null;
  return sectionIdByNumber.get(task.sectionNumber) ?? null;
}

export { parsePlanSectionsJson };
