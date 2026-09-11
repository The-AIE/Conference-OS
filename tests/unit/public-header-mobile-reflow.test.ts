/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * WCAG 1.4.10 Reflow. On 2026-09-10 the public header's 240px brand logo
 * pushed /events/all-things-ai-2027 to 457px wide at 360–414px viewports,
 * with the menu button off-screen. Capping the logo at 35vw below `sm` was
 * measured to fit at 360, 375, 390 and 414px. The browser-level gate is
 * tests/e2e/responsive.spec.ts; this pins the fix in source.
 */
const source = readFileSync(
  join(process.cwd(), 'src/app/(public)/public-layout-client.tsx'),
  'utf8',
);

describe('public header mobile reflow', () => {
  it('caps the brand logo to the viewport below sm and keeps the desktop cap', () => {
    const logo = source.match(/<img\s+src=\{brandLogoUrl\}[\s\S]*?className="([^"]+)"/);
    expect(logo).not.toBeNull();
    const classes = logo![1].split(/\s+/);
    expect(classes).toContain('max-w-[35vw]');
    expect(classes).toContain('sm:max-w-[15rem]');
    expect(classes).not.toContain('max-w-[15rem]');
    expect(classes).toContain('object-contain');
  });
});
