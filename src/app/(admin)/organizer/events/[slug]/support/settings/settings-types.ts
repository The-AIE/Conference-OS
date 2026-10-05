/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { SupportCasePriorityName } from '@/lib/support/workflow-config';

export type QueueRow = {
  id: string;
  name: string;
  slug: string;
  inboundAddress: string | null;
  slaMinutes: number | null;
  defaultPriority: SupportCasePriorityName;
  isDefault: boolean;
  sortOrder: number;
  caseCount: number;
  csatEnabled: boolean;
  autoAckEnabled: boolean;
  autoAckTemplate: string;
};

export type RuleRow = {
  id: string;
  queueId: string;
  queueName: string;
  matchKind: string;
  matchValue: string;
  priority: number;
  enabled: boolean;
};

export const MATCH_KINDS = [
  { value: 'TO_ADDRESS', label: 'To address' },
  { value: 'FROM_DOMAIN', label: 'From domain' },
  { value: 'FROM_EMAIL', label: 'From email' },
  { value: 'SUBJECT_KEYWORD', label: 'Subject keyword' },
] as const;
