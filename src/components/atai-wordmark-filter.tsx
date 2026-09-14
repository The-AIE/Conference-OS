/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/** Recolors only the official header wordmark; alpha and orange stay intact. */
export function AtaiWordmarkFilter() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute' }}>
      <defs>
        <filter id="atai-header-wordmark" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="0.76990132 0.00000000 0.96479972 0.00000000 0.00000000 -0.14228324 1.00000000 0.59659113 0.00000000 0.00000000 -0.03223605 0.00000000 1.13516518 0.00000000 0.00000000 0 0 0 1 0" />
        </filter>
      </defs>
    </svg>
  );
}
