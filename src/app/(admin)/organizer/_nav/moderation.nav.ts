/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { ShieldAlert } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'moderation',
  name: 'Moderation',
  icon: ShieldAlert,
  order: 112,
  group: 'outreach',
};

export default registration;
