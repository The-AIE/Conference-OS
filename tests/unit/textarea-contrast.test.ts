/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Textarea } from '@/components/ui/textarea';

describe('Textarea contrast surface', () => {
  it('renders an opaque background so automated contrast checks can resolve it', () => {
    const markup = renderToStaticMarkup(createElement(Textarea, { defaultValue: 'Visible copy' }));
    const className = markup.match(/class="([^"]+)"/)?.[1]?.split(/\s+/) ?? [];

    expect(className).toContain('bg-background');
    expect(className).not.toContain('bg-transparent');
    expect(className.some((token) => /^dark:bg-[^/]+\/\d+$/.test(token))).toBe(false);
  });
});
