/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { GraduationCap } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'ce-readiness',
  name: 'CE readiness',
  icon: GraduationCap,
  order: 62,
  group: 'operations',
};

export default registration;
