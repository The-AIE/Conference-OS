/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type {
  CfpStatus,
  Room,
  Session,
  SessionSpeaker,
  TalkFormat,
  Track,
} from '@prisma/client';
import type { CoSpeakerInput } from '@/lib/session-speakers';

/** Lineup edits the session modal sends with a save (panels, co-presenters). */
export type CoSpeakersPayload = { coSpeakers?: CoSpeakerInput[] };

export type WorkshopMaterialSummary = {
  id: string;
  sessionId: string;
  title: string;
  description: string | null;
  url: string | null;
  kind: string | null;
  isGated: boolean;
  displayOrder: number;
  createdAt?: string | Date;
  updatedAt?: string | Date;
};

export type ScheduleSession = Omit<
  Session,
  'startTime' | 'endTime' | 'createdAt' | 'seedBatch' | 'speakerBlurb' | 'speakerClerkUserId'
> & {
  startTime: string | Date;
  endTime: string | Date;
  createdAt: string | Date;
  seedBatch?: string | null;
  /** Optional during additive-schema rollout; absent and null both mean no copy. */
  speakerBlurb?: string | null;
  /** Treat absent and null speakerClerkUserId as unlinked for additive-schema compatibility. */
  speakerClerkUserId?: string | null;
  track: Track | null;
  room: Room | null;
  /**
   * Ordered lineup when the session has more than one speaker (panels and
   * co-presented talks). Fields past id and name are optional so callers that
   * only list names keep type-checking.
   */
  speakers?: Array<
    Pick<SessionSpeaker, 'id' | 'name'> &
      Partial<
        Pick<
          SessionSpeaker,
          'title' | 'company' | 'imageUrl' | 'linkedinUrl' | 'bio' | 'displayOrder'
        >
      > & { seedBatch?: string | null }
  >;
  workshopMaterials?: WorkshopMaterialSummary[];
};

export interface AcceptedTalk {
  id: string;
  talkTitle: string;
  talkAbstract: string;
  talkFormat: TalkFormat;
  trackPreference: string | null;
  firstName: string;
  lastName: string;
  status: CfpStatus;
}
