/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Ticket } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'tickets',
  name: 'Tickets',
  icon: Ticket,
  order: 40,
  group: 'audience',
  // Registrations and discount codes live as sibling routes with TicketingNav
  // sub-tabs; keep the Tickets sidebar entry active on those paths.
  matchSegments: ['/registrations', '/discount-codes'],
};

export default registration;
