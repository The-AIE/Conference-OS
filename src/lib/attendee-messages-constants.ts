/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Client-safe constants split out of `attendee-messages.ts` (#1607).
 *
 * `attendee-messages.ts` imports `sendEmail` (`@/lib/resend`), which now
 * transitively reaches `@/lib/rate-limit` for the shared send pacer.
 * `rate-limit.ts` has top-level `server-only`/`next/headers` imports, so
 * any Client Component importing anything at all from `attendee-messages.ts`
 * pulls that whole module graph into the client bundle. `compose-form.tsx`
 * only ever needed this one constant -- give it its own file so a client
 * import can't drag the server-only send path along with it.
 */
export const ATTENDEE_MESSAGE_MAX_BODY = 2_000;
