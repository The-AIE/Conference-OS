/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { SiteChromeConfig } from '@/lib/site-chrome-config';

/** SVG color matrix from the install file. Renders nothing when unset. */
export function ParentSiteWordmarkFilter({
  filter,
}: {
  filter: SiteChromeConfig['header']['wordmarkFilter'];
}) {
  if (!filter) return null;
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
      <defs>
        <filter id={filter.id} colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values={filter.matrix} />
        </filter>
      </defs>
    </svg>
  );
}
