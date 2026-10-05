/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { ClipboardList } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'reports',
  name: 'Reports',
  icon: ClipboardList,
  order: 120,
  group: 'operations',
};

export default registration;
