/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Radio } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'virtual',
  name: 'Virtual',
  icon: Radio,
  order: 140,
  group: 'operations',
};

export default registration;
