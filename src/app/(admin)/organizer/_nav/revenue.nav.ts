/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { TrendingUp } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'revenue',
  name: 'Revenue',
  icon: TrendingUp,
  order: 90,
  group: 'money',
};

export default registration;
