/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/** Normalize Message-ID values and rely on the unique stored ID as the durable inbound replay guard. */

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
