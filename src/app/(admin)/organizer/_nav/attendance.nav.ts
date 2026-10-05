/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
