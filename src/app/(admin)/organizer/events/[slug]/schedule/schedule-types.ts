/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type {
  CfpStatus,
  Room,
  Session,
  SessionSpeaker,
  TalkFormat,
  Track,
} from '@prisma/client';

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
  /** #2001: optional during additive-schema rollout; absent and null both mean unlinked. */
  speakerClerkUserId?: string | null;
  track: Track | null;
  room: Room | null;
  speakers?: Array<
    Pick<SessionSpeaker, 'id' | 'name'> & { seedBatch?: string | null }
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
