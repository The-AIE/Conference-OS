/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Handshake } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'community-partners',
  name: 'Partners',
  icon: Handshake,
  order: 72,
  group: 'partners',
};

export default registration;
