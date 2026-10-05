/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { FileText } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'cfp',
  name: 'CFP',
  icon: FileText,
  order: 50,
  group: 'program',
};

export default registration;
