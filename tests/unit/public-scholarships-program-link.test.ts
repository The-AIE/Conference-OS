/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const prisma = vi.hoisted(() => ({ event: { findUnique: vi.fn() } }));
vi.mock('@/lib/db', () => ({ prisma }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...props
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...props }, children),
}));

import ScholarshipPage, {
  generateMetadata,
} from '@/app/(public)/events/[eventSlug]/scholarships/page';
import { scholarshipProgramInfo } from '@/lib/scholarship-program-info';

const LOVELACE_URL =
  'https://allthingsai.org/ai-scholarships#ada-lovelace-scholarship';

async function render(slug: string, name: string) {
  prisma.event.findUnique.mockResolvedValue({
    id: 'evt_1',
    name,
    scholarshipOpen: false,
  });
  return renderToStaticMarkup(
    await ScholarshipPage({ params: Promise.resolve({ eventSlug: slug }) }),
  );
}

describe('public scholarships page description', () => {
  beforeEach(() => prisma.event.findUnique.mockReset());

  it('links All Things AI 2027 to the Ada Lovelace page and states the rules', async () => {
    const html = await render('all-things-ai-2027', 'All Things AI 2027');
    expect(html).toContain(`href="${LOVELACE_URL}"`);
    expect(html).toContain('How the Ada Lovelace Scholarship works');
    expect(html).toContain(
      'full-price conference ticket with the same access as a paid attendee',
    );
    expect(html).toContain('do not include travel, lodging or transportation');
    expect(html).toContain('North Carolina applicants are awarded first');
    expect(html).not.toContain('We believe in making tech events accessible');
  });

  it('puts the rules in the meta description for All Things AI 2027', async () => {
    prisma.event.findUnique.mockResolvedValue({ name: 'All Things AI 2027' });
    const meta = await generateMetadata({
      params: Promise.resolve({ eventSlug: 'all-things-ai-2027' }),
    });
    expect(meta.description).toContain('same access as a paid attendee');
  });

  it('keeps the generic description, with no program link, for other events', async () => {
    const html = await render('other-conf', 'Other Conf');
    expect(html).toContain('We believe in making tech events accessible');
    expect(html).not.toContain(LOVELACE_URL);
    expect(scholarshipProgramInfo('other-conf')).toBeNull();
    expect(scholarshipProgramInfo('constructor')).toBeNull();
  });
});
