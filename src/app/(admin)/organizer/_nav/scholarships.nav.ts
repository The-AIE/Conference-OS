/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { GraduationCap } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'scholarships',
  name: 'Scholarships',
  icon: GraduationCap,
  order: 60,
  group: 'audience',
};

export default registration;
