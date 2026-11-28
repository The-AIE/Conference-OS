/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Keep the message-length constant in a client-safe module because attendee-messages.ts reaches
 * server-only rate limiting through sendEmail. Client imports must not pull that delivery
 * dependency graph into their bundle.
 */
export const ATTENDEE_MESSAGE_MAX_BODY = 2_000;
