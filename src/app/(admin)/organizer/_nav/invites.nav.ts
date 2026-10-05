/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { MailPlus } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'invites',
  name: 'Invites',
  icon: MailPlus,
  order: 45,
  group: 'audience',
};

export default registration;
