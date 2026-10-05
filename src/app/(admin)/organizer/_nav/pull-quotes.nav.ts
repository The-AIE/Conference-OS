/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Quote } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'pull-quotes',
  name: 'Pull Quotes',
  icon: Quote,
  order: 56,
  group: 'program',
};

export default registration;
