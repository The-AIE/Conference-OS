/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Signpost } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'navigation',
  name: 'Navigation',
  icon: Signpost,
  // 170, not 165: #970's Projects tab (projects.nav.ts, PR #1019) also uses
  // 165. Two tabs sharing an order value breaks the registry's
  // strictly-ascending invariant in tests/unit/organizer-nav-registry.test.ts,
  // and neither PR's CI can catch it alone — each is only ever tested against
  // a main that lacks the other.
  order: 170,
  group: 'operations',
};

export default registration;
