/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { IdCard } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'speaker-cards',
  name: 'Speaker Cards',
  icon: IdCard,
  order: 57,
  group: 'program',
};

export default registration;
