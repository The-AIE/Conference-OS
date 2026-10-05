/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Building2 } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'vendors',
  name: 'Vendors',
  icon: Building2,
  order: 85,
  group: 'partners',
};

export default registration;
