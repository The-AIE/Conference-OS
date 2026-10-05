/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { FolderKanban } from 'lucide-react';
import type { OrganizerNavRegistration } from './types';

const registration: OrganizerNavRegistration = {
  segment: 'projects',
  name: 'Projects',
  icon: FolderKanban,
  order: 165,
  matchSegments: ['/projects'],
  group: 'operations',
};

export default registration;
