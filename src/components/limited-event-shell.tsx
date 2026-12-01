'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useEffect, useState, type ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
/** A capability or unlock page cannot leave a reduced persistent root on its destination. */
export function LimitedEventShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const route = `${pathname}?${search}`;
  const [initialRoute] = useState(route);
  const changed = route !== initialRoute;
  useEffect(() => { if (changed) window.location.reload(); }, [changed]);
  return changed ? null : children;
}
