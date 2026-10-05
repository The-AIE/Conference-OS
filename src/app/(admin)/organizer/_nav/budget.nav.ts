/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Wallet } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'expenses',
  name: 'Budget',
  icon: Wallet,
  order: 80,
  group: 'money',
};

export default registration;
