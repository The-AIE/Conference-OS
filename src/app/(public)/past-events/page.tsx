/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { EventDirectoryPage } from '@/components/event-directory-page';

export const revalidate = 60;
export const metadata = { title: 'Past events' };

export default function PastEvents() {
  return <EventDirectoryPage mode="past" />;
}
