/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Award } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'sponsorship',
  name: 'Sponsors',
  icon: Award,
  order: 70,
  group: 'partners',
  // Include the sibling lead-capture segment so token issuance selects the Sponsors tab.
  matchSegments: ['/lead-capture'],
};

export default registration;
