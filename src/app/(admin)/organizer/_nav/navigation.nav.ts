/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Signpost } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'navigation',
  name: 'Navigation',
  icon: Signpost,
  // Keep this order distinct from the Projects tab at 165 so the navigation registry remains strictly
  // ascending.
  order: 170,
  group: 'operations',
};

export default registration;
