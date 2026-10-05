/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
