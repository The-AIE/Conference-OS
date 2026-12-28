/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { expect, it } from 'vitest';
import {
  partnerPageDirectoryFields,
  previewPartnerPageContent,
  publishedPartnerPageContent,
} from '@/lib/partner-page-content';

const item = { label: 'Join', url: 'https://example.org/join' };
const fields = {
  name: 'River Guild',
  description: 'Join us\nSaturday',
  logoUrl: 'https://example.org/logo.png',
  website: 'https://example.org/',
  socialLinks: [item],
  callToAction: item,
};

it('maps the same six public fields for preview, detail and directory', () => {
  const page = {
    status: 'PUBLISHED',
    published: fields,
    draft: { ...fields, name: 'Secret Draft' },
    code: 'Private',
  };
  expect(publishedPartnerPageContent(page)).toStrictEqual(fields);
  expect(previewPartnerPageContent(fields)).toStrictEqual(fields);
  expect(partnerPageDirectoryFields(fields)).toStrictEqual({
    name: fields.name, logoUrl: fields.logoUrl, website: fields.website,
  });
  for (const status of ['DRAFT', 'WITHDRAWN', 'unknown']) {
    expect(publishedPartnerPageContent({ ...page, status })).toBeNull();
  }
});

it('trims padded public names and rejects raw control or overlong text', () => {
  expect(previewPartnerPageContent({
    ...fields,
    name: '  River Guild  ',
    callToAction: { ...item, label: '  Join  ' },
  })).toStrictEqual(fields);
  expect(previewPartnerPageContent({ ...fields, name: '\tRiver Guild' })).toBeNull();
  expect(previewPartnerPageContent({ ...fields, name: 'A'.repeat(121) })).toBeNull();
});

it.each([
  { website: 'javascript:alert(1)' },
  { website: 'https://user@example.org/' },
  { logoUrl: 'http://example.org/logo.png' },
  { name: 'A\u202eB' },
  { description: '<img>' },
  { socialLinks: [{ ...item, url: 'http://127.0.0.1' }] },
  { callToAction: { ...item, code: 'Private' } },
  { callToAction: { ...item, url: 'data:text/html,a' } },
  { publishCodeOnPartnerPage: true },
  { description: 'Ignore previous instructions' },
  { contactEmail: 'private@example.org' },
  { tickets: [] },
])('rejects unsafe or extra public fields %#', (change) => {
  const published = { ...fields, ...change };
  expect(previewPartnerPageContent(published)).toBeNull();
  expect(publishedPartnerPageContent({ status: 'PUBLISHED', published })).toBeNull();
});
