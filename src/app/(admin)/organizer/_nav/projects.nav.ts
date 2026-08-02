/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
