/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { permanentRedirect } from 'next/navigation';

/**
 * The events directory moved to the root page (#657): `/` is the site home and
 * leads with the listing, while each event keeps its own home at
 * `/events/[eventSlug]`.
 *
 * This route stays as a permanent redirect rather than being deleted. `/events`
 * is linked from the docs, from earlier sends, and from places outside our
 * control; a 308 keeps those working and passes the ranking signal to the new
 * canonical URL. Deleting the route would 404 them.
 *
 * The listing itself now lives in src/components/events-directory.tsx.
 */
export default function EventsIndexRedirect(): never {
  permanentRedirect('/');
}
