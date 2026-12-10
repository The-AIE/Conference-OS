/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { z } from 'zod';
import { createLogger } from '@/lib/logger';
import type { EventPlanViewModel, PlanFigureView } from '@/lib/event-plan-core';
import {
  loadProjectList, loadProjectDetail, listProjectTemplates, loadProjectPlan,
  type ProjectListData, type ProjectDetailData,
} from '@/lib/project-loaders';
import { reqStr, type ToolDescriptor } from './_shared';

const log = createLogger('mcp-projects');
const limitSchema = z.number().int().min(1).max(200);

// The dispatcher owns authorization. An explicitly malformed target must not silently inherit.
function effectiveEvent(params: Record<string, unknown>, eventId: string | null) {
  if (params.eventId !== undefined) reqStr(params, 'eventId');
  return reqStr({ eventId }, 'eventId');
}

async function read<T>(operation: string, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    // Raw messages, stacks and arbitrary error properties can contain subjects or credentials.
    const errorType = error instanceof TypeError ? 'TypeError' : error instanceof Error ? 'Error' : 'unknown';
    log.error('Project data unavailable', undefined, { operation, errorType });
    throw new Error('Project data unavailable');
  }
}

export function toMcpProjectList({ projects, doneByProject }: ProjectListData, limit: number) {
  return { projects: projects.slice(0, limit).map((p) => ({
    id: p.id, name: p.name, description: p.description, color: p.color, status: p.status,
    createdAt: p.createdAt.toISOString(), taskCount: p._count.tasks,
    doneTaskCount: doneByProject.get(p.id) ?? 0,
  })) };
}

export function toMcpProjectDetail({ project: p, tasks, milestones }: ProjectDetailData) {
  return {
    project: {
      id: p.id, name: p.name, description: p.description, status: p.status,
      templateId: p.templateId, playbookAppliedAnchorAt: p.playbookAppliedAnchorAt?.toISOString() ?? null,
    },
    tasks: tasks.map((t) => ({
      id: t.id, title: t.title, description: t.description, status: t.status, priority: t.priority,
      assigneeClerkId: t.assigneeClerkId, milestoneId: t.milestoneId,
      startAt: t.startAt?.toISOString() ?? null, dueAt: t.dueAt?.toISOString() ?? null,
      completedAt: t.completedAt?.toISOString() ?? null, blockedReason: t.blockedReason,
      sortOrder: t.sortOrder, tags: t.tags.map((tag) => tag), createdAt: t.createdAt.toISOString(),
      playbookGenerated: t.playbookGenerated, sectionId: t.sectionId, supersededById: t.supersededById,
      sourceNumber: t.sourceNumber,
      section: t.section ? { sectionNumber: t.section.sectionNumber, title: t.section.title } : null,
    })),
    milestones: milestones.map((m) => ({
      id: m.id, name: m.name, dueAt: m.dueAt?.toISOString() ?? null, status: m.status,
      sortOrder: m.sortOrder, playbookGenerated: m.playbookGenerated,
    })),
  };
}

export type McpEventPlanDto = {
  id: string; name: string; revision: number; isOfRecord: boolean;
  ofRecordAt: string | null; ofRecordByClerkId: string | null; anchorAt: string | null; sourceKey: string | null;
  sections: Array<{
    id: string; sectionNumber: string; title: string; prose: string;
    tables: Array<{ headers: string[]; rows: string[][] }>;
  }>;
  figures: Array<{
    id: string; key: string; label: string; value: number | null; unit: 'count' | 'cents';
    display: string; staleState: 'ok' | 'stale' | 'unacked'; acknowledgedValue: number | null;
    acknowledgedDisplay: string; dependants: Array<{ kind: 'section' | 'task'; id: string; label: string }>;
    meta: string | null; unavailable: boolean;
  }>;
  documents: Array<{ id: string; title: string; kind: string; url: string | null; generatedAt: string }>;
};

type RuntimePlanFigure = PlanFigureView & { meta: string | null; unavailable: boolean };
function isRuntimeFigure(figure: PlanFigureView): figure is RuntimePlanFigure {
  return 'meta' in figure && (figure.meta === null || typeof figure.meta === 'string') &&
    'unavailable' in figure && typeof figure.unavailable === 'boolean';
}

/** The loader's declared type omits two rendered runtime fields; validate them before projecting. */
export function toMcpEventPlan(plan: EventPlanViewModel): McpEventPlanDto {
  return {
    id: plan.id, name: plan.name, revision: plan.revision, isOfRecord: plan.isOfRecord,
    ofRecordAt: plan.ofRecordAt === null ? null : new Date(plan.ofRecordAt).toISOString(),
    ofRecordByClerkId: plan.ofRecordByClerkId,
    anchorAt: plan.anchorAt === null ? null : new Date(plan.anchorAt).toISOString(), sourceKey: plan.sourceKey,
    sections: plan.sections.map((s) => ({
      id: s.id, sectionNumber: s.sectionNumber, title: s.title, prose: s.prose,
      tables: s.tables.map((t) => ({ headers: t.headers.map((v) => v), rows: t.rows.map((r) => r.map((v) => v)) })),
    })),
    figures: plan.figures.map((f) => {
      if (!isRuntimeFigure(f)) throw new Error('Invalid plan figure presentation');
      return {
        id: f.id, key: f.key, label: f.label, value: f.value, unit: f.unit, display: f.display,
        staleState: f.staleState, acknowledgedValue: f.acknowledgedValue, acknowledgedDisplay: f.acknowledgedDisplay,
        dependants: f.dependants.map((d) => ({ kind: d.kind, id: d.id, label: d.label })),
        meta: f.meta, unavailable: f.unavailable,
      };
    }),
    documents: plan.documents.map((d) => ({
      id: d.id, title: d.title, kind: d.kind, url: d.url, generatedAt: new Date(d.generatedAt).toISOString(),
    })),
  };
}

export const listProjects: ToolDescriptor['handler'] = async (params, _ctx, eventId) => {
  const target = effectiveEvent(params, eventId);
  const parsed = limitSchema.safeParse(params.limit === undefined ? 50 : params.limit);
  if (!parsed.success) throw new Error('Invalid limit: expected an integer from 1 to 200');
  return read('list_projects', async () => toMcpProjectList(await loadProjectList(target), parsed.data));
};
export const getProject: ToolDescriptor['handler'] = async (params, _ctx, eventId) => {
  const target = effectiveEvent(params, eventId);
  const projectId = reqStr(params, 'projectId');
  const result = await read('get_project', async () => {
    const data = await loadProjectDetail(target, projectId);
    return data ? toMcpProjectDetail(data) : null;
  });
  if (!result) throw new Error('Project not found');
  return result;
};
export const getProjectTemplates: ToolDescriptor['handler'] = async (params, _ctx, eventId) => {
  effectiveEvent(params, eventId);
  return read('list_project_templates', async () => ({
    templates: (await listProjectTemplates()).map((t) => ({
      id: t.id, name: t.name, description: t.description, itemCount: t.itemCount,
    })),
  }));
};
export const getEventPlan: ToolDescriptor['handler'] = async (params, _ctx, eventId) => {
  const target = effectiveEvent(params, eventId);
  const projectId = reqStr(params, 'projectId');
  const result = await read('get_event_plan', async () => {
    const data = await loadProjectPlan(target, projectId);
    return data ? { plan: data.plan ? toMcpEventPlan(data.plan) : null } : null;
  });
  if (!result) throw new Error('Project not found');
  return result;
};
