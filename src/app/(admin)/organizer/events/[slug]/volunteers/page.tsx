/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
export const dynamic = 'force-dynamic';

import { notFound } from 'next/navigation';
import { prisma } from '@/lib/db';
import {
  requireEventMemberAction,
  requireEventScopedPageAccess,
} from '@/lib/event-member';
import { createLogger } from '@/lib/logger';
import { countActiveSignups } from '@/lib/volunteers-core';
import {
  getOrganizerVolunteerProgram,
  listVolunteerRoster,
} from '@/lib/volunteer-program-service';
import type { VolunteerRosterPage } from '@/lib/volunteer-program-service';
import type { ClientOrganizerVolunteerProgram } from './program-actions';
import VolunteersWorkspace from './volunteers-workspace';

const log = createLogger('organizer-volunteers-page');
const LOAD_ERROR = 'Volunteer interest could not be loaded.';

interface VolunteersPageProps {
  params: Promise<{ slug: string }>;
}

export default async function VolunteersPage({ params }: VolunteersPageProps) {
  const { slug } = await params;
  const event = await prisma.event.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true, timezone: true },
  });

  if (!event) {
    notFound();
  }

  const access = await requireEventScopedPageAccess(
    slug,
    event.id,
    'event:manage',
    'event:manage',
  );

  const needs = await prisma.volunteerNeed.findMany({
    where: { eventId: event.id },
    orderBy: [{ displayOrder: 'asc' }, { createdAt: 'asc' }],
    include: {
      signups: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          notes: true,
          status: true,
          createdAt: true,
        },
      },
    },
  });

  let program: ClientOrganizerVolunteerProgram | null = null;
  let roster: VolunteerRosterPage | null = null;
  let loadError: string | null = null;
  let rosterError: string | null = null;

  // Demo preview must not read program profiles. The actor comes from the
  // permission check, never from the browser.
  if (access.mode !== 'demo') {
    const member = await requireEventMemberAction(event.id, 'event:manage');
    if (!member?.clerkUserId) {
      log.error('volunteer program page denied after page gate', undefined, {
        eventId: event.id,
      });
      loadError = LOAD_ERROR;
      rosterError = LOAD_ERROR;
    } else {
      const actor = { id: member.clerkUserId };
      try {
        const [programResult, rosterResult] = await Promise.all([
          getOrganizerVolunteerProgram(event.id, actor),
          listVolunteerRoster(event.id, { page: 1, pageSize: 50 }, actor),
        ]);
        if (!programResult.ok) {
          log.error('volunteer program read failed', undefined, {
            eventId: event.id,
            code: programResult.code,
          });
          loadError = LOAD_ERROR;
        } else {
          program = {
            enabled: programResult.value.enabled,
            signupOpen: programResult.value.signupOpen,
            deadline: programResult.value.deadline
              ? programResult.value.deadline.toISOString()
              : null,
            intro: programResult.value.intro,
            eligibility: programResult.value.eligibility,
            interests: programResult.value.interests,
            benefits: programResult.value.benefits,
            waiverRequired: programResult.value.waiverRequired,
            currentWaiverVersionId: programResult.value.currentWaiverVersionId,
            persisted: programResult.value.persisted,
            versions: programResult.value.versions,
          };
        }
        if (!rosterResult.ok) {
          log.error('volunteer roster read failed', undefined, {
            eventId: event.id,
            code: rosterResult.code,
          });
          rosterError = LOAD_ERROR;
        } else {
          roster = rosterResult.value;
        }
      } catch (error) {
        log.error('volunteer program page failed', error, { eventId: event.id });
        program = null;
        roster = null;
        loadError = LOAD_ERROR;
        rosterError = LOAD_ERROR;
      }
    }
  }

  return (
    <VolunteersWorkspace
      eventId={event.id}
      slug={event.slug}
      eventName={event.name}
      timeZone={event.timezone || 'America/New_York'}
      demoPreview={access.mode === 'demo'}
      program={program}
      roster={roster}
      loadError={loadError}
      rosterError={rosterError}
      needs={needs.map((need) => {
        const activeCount = countActiveSignups(need.signups);
        return {
          id: need.id,
          title: need.title,
          description: need.description,
          slotsNeeded: need.slotsNeeded,
          location: need.location,
          startTime: need.startTime ? need.startTime.toISOString() : null,
          endTime: need.endTime ? need.endTime.toISOString() : null,
          displayOrder: need.displayOrder,
          isPublished: need.isPublished,
          activeCount,
          signups: need.signups.map((signup) => ({
            id: signup.id,
            name: signup.name,
            email: signup.email,
            phone: signup.phone,
            notes: signup.notes,
            status: signup.status,
            createdAt: signup.createdAt.toISOString(),
          })),
        };
      })}
    />
  );
}
