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

export type ScheduleSession = Omit<
  Session,
  'startTime' | 'endTime' | 'createdAt'
> & {
  startTime: string | Date;
  endTime: string | Date;
  createdAt: string | Date;
  track: Track | null;
  room: Room | null;
  speakers?: Pick<SessionSpeaker, 'id' | 'name'>[];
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
