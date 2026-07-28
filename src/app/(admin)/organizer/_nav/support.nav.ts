/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { LifeBuoy } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'support',
  name: 'Support',
  icon: LifeBuoy,
  // Between Messaging (110) and Moderation (112) — outreach group.
  order: 111,
  group: 'outreach',
  matchSegments: ['/support/'],
};

export default registration;
