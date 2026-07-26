/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { ClipboardCheck } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'attendance',
  name: 'Attendance',
  icon: ClipboardCheck,
  order: 63,
  group: 'audience',
};

export default registration;
