/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { MessageSquare } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'messaging',
  name: 'Messaging',
  icon: MessageSquare,
  order: 110,
  group: 'outreach',
};

export default registration;
