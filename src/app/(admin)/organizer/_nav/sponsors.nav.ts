/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Award } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'sponsorship',
  name: 'Sponsors',
  icon: Award,
  order: 70,
  group: 'partners',
  // #1249 lead-capture token issuance lives under a sibling segment.
  matchSegments: ['/lead-capture'],
};

export default registration;
