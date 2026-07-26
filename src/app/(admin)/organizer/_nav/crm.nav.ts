/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { ContactRound } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'crm',
  name: 'CRM',
  icon: ContactRound,
  // Between CFP (50) and Session Reviews (55) — must stay unique vs other tabs.
  order: 52,
  group: 'audience',
  matchSegments: ['/crm/'],
};

export default registration;
