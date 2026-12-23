/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { ReactNode } from 'react';
import SiteAdminShell from './site-admin-shell';

/**
 * Render shared site administration navigation without imposing a common permission gate. Each
 * child page enforces the authorization appropriate to its tool.
 */
export default function SiteAdminLayout({ children }: { children: ReactNode }) {
  return <SiteAdminShell>{children}</SiteAdminShell>;
}
