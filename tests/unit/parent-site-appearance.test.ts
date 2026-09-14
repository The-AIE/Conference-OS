/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { isAllThingsAiParent } from '../../src/lib/parent-site-appearance';

describe('All Things AI parent appearance', () => {
  it.each(['https://allthingsai.org', 'https://allthingsai.org/', 'https://www.allthingsai.org', 'https://staging.allthingsai.org', 'https://ALLTHINGSAI.ORG/about'])(
    'recognizes configured ATA parent %s', (url) => expect(isAllThingsAiParent(url)).toBe(true)
  );
  it.each([null, undefined, '', '/about', 'not a URL', 'http://allthingsai.org', 'https://brand.example.org', 'https://events.allthingsai.org', 'https://allthingsai.org.evil.com', 'https://evilallthingsai.org', 'https://evil.allthingsai.org', 'https://allthingsai.org@evil.com', 'https://evil.com@allthingsai.org', 'https://allthingsai.org:8443', 'https://allthingsai.org.'])(
    'keeps the default appearance for %s', (url) => expect(isAllThingsAiParent(url)).toBe(false)
  );
});
