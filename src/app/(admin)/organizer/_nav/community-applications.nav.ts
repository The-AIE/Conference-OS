/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { Inbox } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'community-applications',
  name: 'Partner applications',
  icon: Inbox,
  // Directly after Partners (72). Fractional so neighboring tabs keep their numbers.
  order: 72.5,
  group: 'partners',
};

export default registration;
