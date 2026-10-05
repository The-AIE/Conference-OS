/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { ShieldAlert } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'moderation',
  name: 'Moderation',
  icon: ShieldAlert,
  order: 112,
  group: 'outreach',
};

export default registration;
