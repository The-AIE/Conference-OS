/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { permanentRedirect } from 'next/navigation';

/**
 * Permanently redirect /events to the directory at `/` so existing links keep working and search
 * ranking follows the canonical URL. Event homes remain at /events/[eventSlug], and the shared
 * listing lives in src/components/events-directory.tsx.
 */
export default function EventsIndexRedirect(): never {
  permanentRedirect('/');
}
