/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import programExample from "../../config/examples/scholarship-programs.example.json";
import React from 'react';
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const prisma = vi.hoisted(() => ({
  event: { findUnique: vi.fn() },
  scholarshipApplication: { findFirst: vi.fn() },
}));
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

import ScholarshipPage from '@/app/(public)/events/[eventSlug]/scholarships/page';
import ConfirmationPage from '@/app/(public)/events/[eventSlug]/scholarships/confirm/page';
import {
  DEFAULT_SCHOLARSHIP_DECISION_TIMING,
  scholarshipDecisionTiming,
} from '@/lib/scholarship-program-info';

const CONFIGURED_SLUG = 'example-conf-2027';
const CONFIGURED_TIMING =
  "We'll make the awards in 2027, most likely in early March, and we'll email you with our decision.";
const EARLY_MARCH = 'most likely in early March';

async function renderLanding(slug: string) {
  prisma.event.findUnique.mockResolvedValue({
    id: 'evt_1',
    name: 'Some Event',
    scholarshipOpen: true,
  });
  return renderToStaticMarkup(
    await ScholarshipPage({ params: Promise.resolve({ eventSlug: slug }) }),
  );
}

async function renderConfirm(slug: string) {
  prisma.scholarshipApplication.findFirst.mockResolvedValue({ id: 'app_1' });
  return renderToStaticMarkup(
    await ConfirmationPage({
      params: Promise.resolve({ eventSlug: slug }),
      searchParams: Promise.resolve({ id: 'app_1' }),
    }),
  );
}

beforeEach(() => vi.stubEnv('SCHOLARSHIP_PROGRAMS_JSON', JSON.stringify(programExample)));
afterEach(() => vi.unstubAllEnvs());

describe('scholarship decision timing', () => {
  beforeEach(() => {
    prisma.event.findUnique.mockReset();
    prisma.scholarshipApplication.findFirst.mockReset();
  });

  it('a configured program returns its own sentence', () => {
    expect(scholarshipDecisionTiming(CONFIGURED_SLUG)).toBe(CONFIGURED_TIMING);
  });

  it('an event with no program entry promises no response time', () => {
    expect(scholarshipDecisionTiming('other-conf')).toBe(
      DEFAULT_SCHOLARSHIP_DECISION_TIMING,
    );
    expect(scholarshipDecisionTiming('constructor')).toBe(
      DEFAULT_SCHOLARSHIP_DECISION_TIMING,
    );
    expect(DEFAULT_SCHOLARSHIP_DECISION_TIMING).not.toMatch(/\bdays?\b/);
    expect(DEFAULT_SCHOLARSHIP_DECISION_TIMING).not.toContain(EARLY_MARCH);
  });

  it('public pages read the helper and do not hard-code a response promise', () => {
    const landing = readFileSync(
      'src/app/(public)/events/[eventSlug]/scholarships/page.tsx',
      'utf8',
    );
    const confirm = readFileSync(
      'src/app/(public)/events/[eventSlug]/scholarships/confirm/page.tsx',
      'utf8',
    );
    const actions = readFileSync(
      'src/app/(public)/events/[eventSlug]/scholarships/actions.ts',
      'utf8',
    );
    for (const source of [landing, confirm, actions]) {
      expect(source).toContain('scholarshipDecisionTiming(');
      expect(source).not.toContain('business days');
      expect(source).not.toContain(EARLY_MARCH);
    }
  });

  it('the landing-page FAQ uses the event timing, not a day count', async () => {
    const configured = await renderLanding(CONFIGURED_SLUG);
    expect(configured).toContain(EARLY_MARCH);
    expect(configured).not.toContain('business days');

    const other = await renderLanding('other-conf');
    expect(other).toContain('when we&#x27;ve made a decision');
    expect(other).not.toContain('business days');
    expect(other).not.toContain(EARLY_MARCH);
  });

  it('the confirmation page uses the event timing, not a day count', async () => {
    const configured = await renderConfirm(CONFIGURED_SLUG);
    expect(configured).toContain('Application Submitted!');
    expect(configured).toContain(EARLY_MARCH);
    expect(configured).not.toContain('business days');
    expect(configured).toContain('address you provided');

    const other = await renderConfirm('other-conf');
    expect(other).toContain('when we&#x27;ve made a decision');
    expect(other).not.toContain('business days');
    expect(other).not.toContain(EARLY_MARCH);
  });
});
