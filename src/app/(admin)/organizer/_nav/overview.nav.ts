/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { LayoutDashboard } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: '',
  name: 'Overview',
  icon: LayoutDashboard,
  order: 10,
  isRoot: true,
  matchSegments: ['/analytics'],
};

export default registration;
