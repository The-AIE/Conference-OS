/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { EventDirectoryPage } from '@/components/event-directory-page';
import { publicAppUrl } from '@/lib/public-app-url';

export const revalidate = 60;
export const metadata = {
  title: 'Past events',
  alternates: { canonical: publicAppUrl('/past-events') },
};

export default function PastEvents() {
  return <EventDirectoryPage mode="past" />;
}
