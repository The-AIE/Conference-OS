/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import programExample from "../../config/examples/scholarship-programs.example.json";
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('@/lib/logger', () => ({ createLogger: () => log }));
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
  'https://organizer.example.invalid/scholarships';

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

beforeEach(() => { vi.stubEnv('NODE_ENV', 'test'); vi.stubEnv('NEXT_PUBLIC_APP_ENV', 'test'); vi.stubEnv('SCHOLARSHIP_PROGRAMS_JSON', JSON.stringify(programExample)); });
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('public scholarships page description', () => {
  beforeEach(() => prisma.event.findUnique.mockReset());

  it('links Example Conf 2027 to the Example page and states the rules', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const html = await render('example-conf-2027', 'Example Conf 2027');
    expect(html).toContain(programExample['example-conf-2027'].terms);
    expect(html).toContain(`href="${LOVELACE_URL}"`);
    expect(html).toContain('How the Example Scholarship works');
    expect(html).toContain(
      'full-price conference ticket with the same access as a paid attendee',
    );
    expect(html).toContain('do not include travel, lodging or transportation');
    expect(html).toContain('Example Region applicants are awarded first');
    expect(html).not.toContain('We believe in making tech events accessible');
    expect(html).toContain(programExample['example-conf-2027'].workshopAccess);
  });

  it('puts the rules in the meta description for Example Conf 2027', async () => {
    prisma.event.findUnique.mockResolvedValue({ name: 'Example Conf 2027' });
    const meta = await generateMetadata({
      params: Promise.resolve({ eventSlug: 'example-conf-2027' }),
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

 it('missing and invalid operator configuration keep the generic description', async () => {
   for (const raw of ['', '{', '{"example-conf-2027":{"url":"javascript:alert(1)"}}']) {
     vi.stubEnv('SCHOLARSHIP_PROGRAMS_JSON', raw);
     const html = await render('example-conf-2027', 'Example Conf');
     expect(html).toContain('We believe in making tech events accessible');
     expect(html).not.toContain('organizer.example.invalid');
     expect(scholarshipProgramInfo('example-conf-2027')).toBeNull();
   }
 });

 it('invalid workshop access uses generic copy instead of rendering unvalidated configuration', async () => {
   vi.stubEnv('SCHOLARSHIP_PROGRAMS_JSON', JSON.stringify({
     'example-conf-2027': { ...programExample['example-conf-2027'], workshopAccess: 123 },
   }));
   const html = await render('example-conf-2027', 'Example Conf');
   expect(html).toContain('Access to all sessions and workshops');
   expect(html).not.toContain('training workshop access depends');
 });
it("scholarship configuration validates once per raw value and production refuses missing copy", async () => {
  const { scholarshipDecisionTiming } = await import("@/lib/scholarship-program-info");
  vi.stubEnv("NODE_ENV", "production");
  for (const raw of [undefined, "{", '{}', '{"example-conf-2027":{}}', JSON.stringify({ "example-conf-2027": { ...programExample["example-conf-2027"], workshopAccess: undefined } })]) {
    vi.stubEnv("SCHOLARSHIP_PROGRAMS_JSON", raw);
    expect(() => scholarshipProgramInfo("example-conf-2027")).toThrow("Scholarship program information is unavailable.");
    expect(() => scholarshipDecisionTiming("example-conf-2027")).toThrow("Scholarship program information is unavailable.");
    await expect(render("example-conf-2027", "Example Conf")).rejects.toThrow("Scholarship program information is unavailable.");
  }
});
it("scholarship validation and sanitized logging are memoized by raw configuration", () => {
  vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("SCHOLARSHIP_PROGRAMS_JSON", "invalid-json");
  log.error.mockClear(); const parse = vi.spyOn(JSON, "parse");
  expect(scholarshipProgramInfo("example-conf-2027")).toBeNull();
  expect(scholarshipProgramInfo("example-conf-2027")).toBeNull();
  expect(parse).toHaveBeenCalledTimes(1); expect(log.error).toHaveBeenCalledTimes(1);
  vi.stubEnv("SCHOLARSHIP_PROGRAMS_JSON", JSON.stringify(programExample));
  vi.stubEnv("NODE_ENV", "production");
  expect(scholarshipProgramInfo("example-conf-2027")).toEqual(programExample["example-conf-2027"]);
  scholarshipProgramInfo("example-conf-2027");
  expect(parse).toHaveBeenCalledTimes(2); expect(log.error).toHaveBeenCalledTimes(1);
});
