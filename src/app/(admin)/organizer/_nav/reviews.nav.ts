/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Star } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'reviews',
  name: 'Session Reviews',
  icon: Star,
  order: 55,
  group: 'program',
};

export default registration;
