/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { redirect } from 'next/navigation';
import { requireRole } from '@/lib/auth';

export default async function OrganizerDocsPage() {
  await requireRole('admin');
  redirect('/help/organizer');
}
