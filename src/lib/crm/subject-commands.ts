/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import "server-only";

import { recordCrmActivity } from "@/lib/crm/activity";
import {
  isCrmSubjectKind,
  isValidCrmNoteBody,
  isValidCrmTagName,
  isValidCrmTaskTitle,
  normalizeCrmNoteBody,
  normalizeCrmTagName,
  normalizeCrmTaskTitle,
} from "@/lib/crm/local-core";
import { subjectKindWriteFields } from "@/lib/crm/registry";
import { resolveCrmSubject } from "@/lib/crm/subject";
import { prisma } from "@/lib/db";
import type { CrmSubjectKind } from "@prisma/client";

export type CrmMutationResult<
  T extends Record<string, unknown> = Record<string, unknown>,
> =
  | ({ ok: true; dryRun: true; preview: T } & { applied?: never })
  | ({ ok: true; dryRun: false; applied: T } & { preview?: never })
  | { ok: false; error: string };

export async function assertCrmSubject(
  eventId: string,
  kind: string,
  subjectId: string,
): Promise<{ ok: true; kind: CrmSubjectKind } | { ok: false; error: string }> {
  if (!isCrmSubjectKind(kind)) {
    return { ok: false, error: "Invalid CRM subject kind" };
  }
  const detail = await resolveCrmSubject(eventId, kind, subjectId);
  if (!detail) {
    return { ok: false, error: "Subject not found for this event" };
  }
  return { ok: true, kind: kind as CrmSubjectKind };
}

/**
 * Add a CRM note on a subject. Delegates identity/scoping to resolveCrmSubject.
 * When dryRun is true (default for MCP), validates and returns a preview only.
 */
export async function addCrmNote(input: {
  eventId: string;
  subjectKind: string;
  subjectId: string;
  body: string;
  actorClerkId?: string | null;
  dryRun?: boolean;
}): Promise<
  CrmMutationResult<{
    body: string;
    subjectKind: string;
    subjectId: string;
    noteId?: string;
  }>
> {
  const subject = await assertCrmSubject(
    input.eventId,
    input.subjectKind,
    input.subjectId,
  );
  if (!subject.ok) return { ok: false, error: subject.error };

  if (!isValidCrmNoteBody(input.body)) {
    return { ok: false, error: "Note must be 1–8000 characters" };
  }
  const body = normalizeCrmNoteBody(input.body);
  const dryRun = input.dryRun !== false;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: {
        body,
        subjectKind: subject.kind,
        subjectId: input.subjectId,
      },
    };
  }

  const note = await prisma.crmNote.create({
    data: {
      eventId: input.eventId,
      ...subjectKindWriteFields(subject.kind),
      subjectId: input.subjectId,
      body,
      createdByClerkId: input.actorClerkId ?? null,
    },
    select: { id: true },
  });

  await recordCrmActivity({
    eventId: input.eventId,
    subjectKind: subject.kind,
    subjectId: input.subjectId,
    kind: "note_added",
    summary: "Note added",
    actorClerkId: input.actorClerkId ?? null,
    payload: { noteId: note.id },
  });

  return {
    ok: true,
    dryRun: false,
    applied: {
      noteId: note.id,
      body,
      subjectKind: subject.kind,
      subjectId: input.subjectId,
    },
  };
}

/** Create a CRM task on a subject. dryRun previews without writing. */
export async function addCrmTask(input: {
  eventId: string;
  subjectKind: string;
  subjectId: string;
  title: string;
  dueAtIso?: string | null;
  actorClerkId?: string | null;
  dryRun?: boolean;
}): Promise<
  CrmMutationResult<{
    title: string;
    dueAt: string | null;
    subjectKind: string;
    subjectId: string;
    taskId?: string;
  }>
> {
  const subject = await assertCrmSubject(
    input.eventId,
    input.subjectKind,
    input.subjectId,
  );
  if (!subject.ok) return { ok: false, error: subject.error };

  if (!isValidCrmTaskTitle(input.title)) {
    return { ok: false, error: "Task title must be 1–240 characters" };
  }
  const title = normalizeCrmTaskTitle(input.title);
  let dueAt: Date | null = null;
  if (input.dueAtIso && String(input.dueAtIso).trim()) {
    const parsed = new Date(input.dueAtIso);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, error: "Invalid due date" };
    }
    dueAt = parsed;
  }
  const dryRun = input.dryRun !== false;
  const dueAtIso = dueAt?.toISOString() ?? null;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: {
        title,
        dueAt: dueAtIso,
        subjectKind: subject.kind,
        subjectId: input.subjectId,
      },
    };
  }

  const task = await prisma.crmTask.create({
    data: {
      eventId: input.eventId,
      ...subjectKindWriteFields(subject.kind),
      subjectId: input.subjectId,
      title,
      dueAt,
      createdByClerkId: input.actorClerkId ?? null,
    },
    select: { id: true },
  });

  await recordCrmActivity({
    eventId: input.eventId,
    subjectKind: subject.kind,
    subjectId: input.subjectId,
    kind: "task_created",
    summary: `Task created: ${title}`,
    actorClerkId: input.actorClerkId ?? null,
    payload: { taskId: task.id },
  });

  return {
    ok: true,
    dryRun: false,
    applied: {
      taskId: task.id,
      title,
      dueAt: dueAtIso,
      subjectKind: subject.kind,
      subjectId: input.subjectId,
    },
  };
}

/** Upsert a tag name on a subject for the event. dryRun previews without writing. */
export async function assignCrmTag(input: {
  eventId: string;
  subjectKind: string;
  subjectId: string;
  tagName: string;
  actorClerkId?: string | null;
  dryRun?: boolean;
}): Promise<
  CrmMutationResult<{
    tagName: string;
    subjectKind: string;
    subjectId: string;
    tagId?: string;
  }>
> {
  const subject = await assertCrmSubject(
    input.eventId,
    input.subjectKind,
    input.subjectId,
  );
  if (!subject.ok) return { ok: false, error: subject.error };

  if (!isValidCrmTagName(input.tagName)) {
    return { ok: false, error: "Tag name must be 1–64 characters" };
  }
  const tagName = normalizeCrmTagName(input.tagName);
  const dryRun = input.dryRun !== false;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      preview: {
        tagName,
        subjectKind: subject.kind,
        subjectId: input.subjectId,
      },
    };
  }

  const tag = await prisma.crmTag.upsert({
    where: { eventId_name: { eventId: input.eventId, name: tagName } },
    create: { eventId: input.eventId, name: tagName },
    update: {},
    select: { id: true, name: true },
  });

  await prisma.crmTagAssignment.upsert({
    where: {
      tagId_subjectKind_subjectId: {
        tagId: tag.id,
        subjectKind: subject.kind,
        subjectId: input.subjectId,
      },
    },
    create: {
      tagId: tag.id,
      eventId: input.eventId,
      ...subjectKindWriteFields(subject.kind),
      subjectId: input.subjectId,
    },
    update: {},
  });

  await recordCrmActivity({
    eventId: input.eventId,
    subjectKind: subject.kind,
    subjectId: input.subjectId,
    kind: "tag_added",
    summary: `Tag added: ${tag.name}`,
    actorClerkId: input.actorClerkId ?? null,
    payload: { tagId: tag.id, name: tag.name },
  });

  return {
    ok: true,
    dryRun: false,
    applied: {
      tagId: tag.id,
      tagName: tag.name,
      subjectKind: subject.kind,
      subjectId: input.subjectId,
    },
  };
}
