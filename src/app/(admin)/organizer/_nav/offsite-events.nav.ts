/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { MapPinned } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'offsite-events',
  name: 'Offsite',
  icon: MapPinned,
  order: 35,
  group: 'program',
};

export default registration;
