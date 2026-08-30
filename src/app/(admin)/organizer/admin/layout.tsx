/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import type { ReactNode } from 'react';
import SiteAdminShell from './site-admin-shell';

/**
 * Persistent second-level nav for Site Administration (#1729).
 *
 * Nav chrome only — this layout must not call requireAuthorized or
 * requireAdmin. Each child page keeps its own existing gate (the 12 tools
 * do not share one uniform check).
 */
export default function SiteAdminLayout({ children }: { children: ReactNode }) {
  return <SiteAdminShell>{children}</SiteAdminShell>;
}
