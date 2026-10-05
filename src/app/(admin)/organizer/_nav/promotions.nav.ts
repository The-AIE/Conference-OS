/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Megaphone } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'promotions',
  name: 'Promotions',
  icon: Megaphone,
  order: 115,
  group: 'outreach',
};

export default registration;
