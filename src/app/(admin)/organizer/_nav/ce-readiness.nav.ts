/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
