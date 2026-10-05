/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Calendar } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'schedule',
  name: 'Schedule',
  icon: Calendar,
  order: 30,
  group: 'program',
};

export default registration;
