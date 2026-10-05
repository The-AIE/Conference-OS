/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { HandHelping } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'volunteers',
  name: 'Volunteers',
  icon: HandHelping,
  order: 65,
  group: 'audience',
};

export default registration;
