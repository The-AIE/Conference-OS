/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Radio } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'media-partners',
  name: 'Media partners',
  icon: Radio,
  // Between Media (61) and CE readiness (62). Fractional so we do not renumber
  // neighboring tabs; registry only requires unique strictly ascending orders.
  order: 61.5,
  group: 'audience',
};

export default registration;
