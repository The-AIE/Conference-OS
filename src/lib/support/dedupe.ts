/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Message-ID dedupe helpers for inbound webhook replays (#877).
 * Resend (and SMTP generally) may redeliver the same email; UNIQUE
 * SupportCaseMessage.messageId is the durable guard — these helpers
 * normalize the id and classify conflict outcomes for pure unit tests.
 */

import { normalizeMessageId } from '@/lib/support/parse';

export type DedupeDecision =
  | { action: 'proceed'; messageId: string }
  | { action: 'skip_duplicate'; messageId: string }
  | { action: 'reject'; reason: 'missing_message_id' };

/**
 * Decide whether an inbound message should be inserted.
 * `existingMessageId` is the row already in the DB (if any) for this Message-ID.
 */
export function decideMessageIdDedupe(input: {
  rawMessageId: string | null | undefined;
  /** True when a SupportCaseMessage with this messageId already exists. */
  alreadyStored: boolean;
}): DedupeDecision {
  const messageId = normalizeMessageId(input.rawMessageId);
  if (!messageId) {
    return { action: 'reject', reason: 'missing_message_id' };
  }
  if (input.alreadyStored) {
    return { action: 'skip_duplicate', messageId };
  }
  return { action: 'proceed', messageId };
}
