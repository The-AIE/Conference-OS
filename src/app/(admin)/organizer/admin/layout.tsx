/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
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
