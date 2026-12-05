'use server';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/db';
import {
  assertNotDemoEvent,
  DemoModeMutationError,
} from '@/lib/demo-mode-guard';
import { requireEventMemberAction } from '@/lib/event-member';
import { createLogger } from '@/lib/logger';
import type { PublicWaiverText } from '@/lib/volunteer-program-core';
import {
  approveVolunteerWaiverVersion,
  createVolunteerWaiverDraft,
  exportVolunteerRoster,
  getOrganizerVolunteerProfile,
  getOrganizerVolunteerProgram,
  grantVolunteerBenefit,
  listVolunteerRoster,
  saveVolunteerProgram,
  selectCurrentVolunteerWaiverVersion,
  setVolunteerBenefitStatus,
  setVolunteerProfileStatus,
  updateOrganizerVolunteerProfile,
} from '@/lib/volunteer-program-service';
import type {
  OrganizerVolunteerProgram,
  ServerOwnedActor,
} from '@/lib/volunteer-program-service';

const log = createLogger('volunteer-program-actions');

const FORBIDDEN =
  'You do not have permission to manage volunteer interest for this event.';
const GENERIC = 'Volunteer interest could not be updated. Please try again.';

export type VolunteerProgramActionFailure = {
  ok: false;
  code: string;
  message: string;
  waiver?: PublicWaiverText;
};

export type VolunteerProgramActionResult<T> =
  | { ok: true; value: T }
  | VolunteerProgramActionFailure;

/** Organizer program DTO with the stored deadline serialized for client props. */
export type ClientOrganizerVolunteerProgram = Omit<
  OrganizerVolunteerProgram,
  'deadline'
> & {
  deadline: string | null;
};

function forbidden(): VolunteerProgramActionFailure {
  return { ok: false, code: 'forbidden', message: FORBIDDEN };
}

function unavailable(): VolunteerProgramActionFailure {
  return { ok: false, code: 'unavailable', message: GENERIC };
}

function fromFailure(result: {
  code: string;
  message: string;
  waiver?: PublicWaiverText;
}): VolunteerProgramActionFailure {
  return {
    ok: false,
    code: result.code,
    message: result.message,
    ...(result.waiver ? { waiver: result.waiver } : {}),
  };
}

function toClientProgram(
  program: OrganizerVolunteerProgram,
): ClientOrganizerVolunteerProgram {
  return {
    enabled: program.enabled,
    signupOpen: program.signupOpen,
    deadline: program.deadline ? program.deadline.toISOString() : null,
    intro: program.intro,
    eligibility: program.eligibility,
    interests: program.interests,
    benefits: program.benefits,
    waiverRequired: program.waiverRequired,
    currentWaiverVersionId: program.currentWaiverVersionId,
    persisted: program.persisted,
    versions: program.versions,
  };
}

/**
 * Permission check owns the actor. Callers cannot supply an actor id.
 * A missing permission returns before any program read or demo lookup.
 */
async function actorFor(eventId: string): Promise<ServerOwnedActor | null> {
  if (typeof eventId !== 'string' || eventId.length === 0) return null;
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return null;
  return { id: access.clerkUserId };
}

async function assertWritable(
  eventId: string,
): Promise<VolunteerProgramActionFailure | null> {
  try {
    await assertNotDemoEvent(eventId);
    return null;
  } catch (error) {
    if (error instanceof DemoModeMutationError) {
      return { ok: false, code: 'demo', message: error.message };
    }
    log.error('volunteer program demo check failed', error, { eventId });
    return unavailable();
  }
}

async function revalidateVolunteerPaths(eventId: string): Promise<void> {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });
  if (!event) return;
  revalidatePath(`/events/${event.slug}/volunteers`);
  revalidatePath(`/organizer/events/${event.slug}/volunteers`);
}

async function readProgram<T>(
  eventId: string,
  load: (actor: ServerOwnedActor) => Promise<
    { ok: true; value: T } | { ok: false; code: string; message: string; waiver?: PublicWaiverText }
  >,
): Promise<VolunteerProgramActionResult<T>> {
  const actor = await actorFor(eventId);
  if (!actor) return forbidden();
  try {
    const result = await load(actor);
    if (!result.ok) return fromFailure(result);
    return { ok: true, value: result.value };
  } catch (error) {
    log.error('volunteer program read failed', error, { eventId });
    return unavailable();
  }
}

async function writeProgram<T>(
  eventId: string,
  run: (actor: ServerOwnedActor) => Promise<
    { ok: true; value: T } | { ok: false; code: string; message: string; waiver?: PublicWaiverText }
  >,
): Promise<VolunteerProgramActionResult<T>> {
  const actor = await actorFor(eventId);
  if (!actor) return forbidden();
  const blocked = await assertWritable(eventId);
  if (blocked) return blocked;
  try {
    const result = await run(actor);
    if (!result.ok) return fromFailure(result);
    // The write is already committed. A cache miss must not look like a failed save.
    const committed = result.value;
    try {
      await revalidateVolunteerPaths(eventId);
    } catch (error) {
      log.error('volunteer program cache invalidation failed', error, { eventId });
    }
    return { ok: true, value: committed };
  } catch (error) {
    log.error('volunteer program write failed', error, { eventId });
    return unavailable();
  }
}

export async function getOrganizerVolunteerProgramAction(
  eventId: string,
): Promise<VolunteerProgramActionResult<ClientOrganizerVolunteerProgram>> {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  const result = await readProgram(eventId, (actor) =>
    getOrganizerVolunteerProgram(eventId, actor),
  );
  if (!result.ok) return result;
  return { ok: true, value: toClientProgram(result.value) };
}

export async function saveVolunteerProgramAction(
  eventId: string,
  input: unknown,
): Promise<VolunteerProgramActionResult<ClientOrganizerVolunteerProgram>> {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  const result = await writeProgram(eventId, (actor) =>
    saveVolunteerProgram(eventId, input, actor),
  );
  if (!result.ok) return result;
  return { ok: true, value: toClientProgram(result.value) };
}

export async function createVolunteerWaiverDraftAction(
  eventId: string,
  input: unknown,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return writeProgram(eventId, (actor) =>
    createVolunteerWaiverDraft(eventId, input, actor),
  );
}

export async function approveVolunteerWaiverVersionAction(
  eventId: string,
  versionId: string,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return writeProgram(eventId, (actor) =>
    approveVolunteerWaiverVersion(eventId, versionId, actor),
  );
}

export async function selectCurrentVolunteerWaiverVersionAction(
  eventId: string,
  versionId: string,
): Promise<VolunteerProgramActionResult<ClientOrganizerVolunteerProgram>> {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  const result = await writeProgram(eventId, (actor) =>
    selectCurrentVolunteerWaiverVersion(eventId, versionId, actor),
  );
  if (!result.ok) return result;
  return { ok: true, value: toClientProgram(result.value) };
}

export async function listVolunteerRosterAction(
  eventId: string,
  query: unknown,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return readProgram(eventId, (actor) =>
    listVolunteerRoster(eventId, query, actor),
  );
}

export async function getOrganizerVolunteerProfileAction(
  eventId: string,
  profileId: string,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return readProgram(eventId, (actor) =>
    getOrganizerVolunteerProfile(eventId, profileId, actor),
  );
}

export async function updateOrganizerVolunteerProfileAction(
  eventId: string,
  profileId: string,
  input: unknown,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return writeProgram(eventId, (actor) =>
    updateOrganizerVolunteerProfile(eventId, profileId, input, actor),
  );
}

export async function setVolunteerProfileStatusAction(
  eventId: string,
  profileId: string,
  status: unknown,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return writeProgram(eventId, (actor) =>
    setVolunteerProfileStatus(eventId, profileId, status, actor),
  );
}

export async function grantVolunteerBenefitAction(
  eventId: string,
  profileId: string,
  benefitKey: unknown,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return writeProgram(eventId, (actor) =>
    grantVolunteerBenefit(eventId, profileId, benefitKey, actor),
  );
}

export async function setVolunteerBenefitStatusAction(
  eventId: string,
  profileId: string,
  benefitKey: unknown,
  status: unknown,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return writeProgram(eventId, (actor) =>
    setVolunteerBenefitStatus(
      eventId,
      profileId,
      benefitKey,
      status,
      actor,
    ),
  );
}

export async function exportVolunteerRosterAction(
  eventId: string,
  query: unknown,
) {
  const access = await requireEventMemberAction(eventId, 'event:manage');
  if (!access?.clerkUserId) return forbidden();
  return readProgram(eventId, (actor) =>
    exportVolunteerRoster(eventId, query, actor),
  );
}
