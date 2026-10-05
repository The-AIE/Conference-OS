/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Newspaper } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'recap',
  name: 'Recap',
  icon: Newspaper,
  order: 58,
  group: 'program',
};

export default registration;
