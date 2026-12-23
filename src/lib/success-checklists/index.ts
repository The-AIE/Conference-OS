/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Expose role-based success checklists as pure builders; pages load database state and every
 * completion flag derives from real data.
 */

export {
  computeChecklistProgress,
  finalizeChecklist,
  filterChecklistForEventPhase,
  morningBriefRoleToSuccessRole,
  hasTimestamp,
  presentText,
  type SuccessChecklistRole,
  type ChecklistPhase,
  type SuccessChecklistItem,
  type SuccessChecklist,
  type MorningBriefRoleLike,
} from './types';

export {
  buildAttendeeSuccessChecklist,
  type AttendeeSuccessInput,
} from './attendee';

export {
  buildSpeakerSuccessChecklist,
  type SpeakerSuccessInput,
} from './speaker';

export {
  buildSponsorSuccessChecklist,
  type SponsorSuccessInput,
} from './sponsor';

export {
  buildOrganizerSuccessChecklist,
  type OrganizerSuccessInput,
} from './organizer';

import {
  buildAttendeeSuccessChecklist,
  type AttendeeSuccessInput,
} from './attendee';
import {
  buildSpeakerSuccessChecklist,
  type SpeakerSuccessInput,
} from './speaker';
import {
  buildSponsorSuccessChecklist,
  type SponsorSuccessInput,
} from './sponsor';
import {
  buildOrganizerSuccessChecklist,
  type OrganizerSuccessInput,
} from './organizer';
import type { SuccessChecklist, SuccessChecklistRole } from './types';

export type SuccessChecklistInputs = {
  attendee: AttendeeSuccessInput;
  speaker: SpeakerSuccessInput;
  sponsor: SponsorSuccessInput;
  organizer: OrganizerSuccessInput;
};

/**
 * Dispatch to the role-specific builder. Caller must pass the matching input bag.
 */
export function buildSuccessChecklistForRole(
  role: SuccessChecklistRole,
  inputs: SuccessChecklistInputs
): SuccessChecklist {
  switch (role) {
    case 'attendee':
      return buildAttendeeSuccessChecklist(inputs.attendee);
    case 'speaker':
      return buildSpeakerSuccessChecklist(inputs.speaker);
    case 'sponsor':
      return buildSponsorSuccessChecklist(inputs.sponsor);
    case 'organizer':
      return buildOrganizerSuccessChecklist(inputs.organizer);
    default: {
      const _exhaustive: never = role;
      throw new Error(`Unknown success checklist role: ${_exhaustive}`);
    }
  }
}
