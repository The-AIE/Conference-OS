/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { nanoid } from 'nanoid';
import { Prisma } from '@prisma/client';
import { createPrismaClient } from '@/lib/prisma-factory';
import { buildRecordingPhotoReleaseText } from '@/lib/recording-release-consent';
import { parseVolunteerProgramConfig } from '@/lib/volunteer-program-core';
import { isLocalDatabaseUrl } from './helpers/authz-fixtures';
import { enforceAuthzClerkOrSkip } from './helpers/authz-session';
import {
  expectColorContrastClean,
  scanScopedColorContrast,
  withDocumentDark,
} from './helpers/volunteer-contrast';
import {
  runAnonymousVolunteerOrganizerDenial,
  runOwnerVolunteerInterestJourney,
  runReviewerVolunteerOrganizerDenial,
} from './helpers/volunteer-journey';

const prisma = createPrismaClient();
const AXE_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/axe-core/4.10.2/axe.min.js';

test.afterAll(async () => {
  await prisma.$disconnect();
});

function assertLocalDatabase(): void {
  if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
    throw new Error('Refusing volunteer e2e writes outside localhost');
  }
}

function skipUnlessLocalDesktop(testInfo: TestInfo): void {
  test.skip(testInfo.project.name !== 'desktop-chrome', 'desktop-chrome only');
  test.skip(
    !isLocalDatabaseUrl(process.env.DATABASE_URL),
    'Volunteer program e2e mutates only a localhost database',
  );
}

async function removeEvent(eventId: string): Promise<void> {
  assertLocalDatabase();
  const profiles = await prisma.volunteerProfile.findMany({
    where: { eventId },
    select: { id: true },
  });
  const profileIds = profiles.map((profile) => profile.id);
  if (profileIds.length > 0) {
    await prisma.volunteerBenefitGrant.deleteMany({
      where: { profileId: { in: profileIds } },
    });
  }
  await prisma.volunteerWaiverAcceptance.deleteMany({ where: { eventId } });
  await prisma.volunteerProfile.deleteMany({ where: { eventId } });
  await prisma.volunteerProgram.deleteMany({ where: { eventId } });
  await prisma.volunteerWaiverVersion.deleteMany({ where: { eventId } });
  await prisma.volunteerSignup.deleteMany({ where: { eventId } });
  await prisma.volunteerNeed.deleteMany({ where: { eventId } });
  await prisma.registration.deleteMany({ where: { eventId } });
  await prisma.event.delete({ where: { id: eventId } });
}

async function createEvent(label: string) {
  assertLocalDatabase();
  const unique = nanoid(10);
  return prisma.event.create({
    data: {
      name: `Volunteer interest ${label} ${unique}`,
      slug: `vol-interest-${label}-${unique}`.slice(0, 80),
      startDate: new Date('2027-06-01T14:00:00.000Z'),
      endDate: new Date('2027-06-03T22:00:00.000Z'),
      timezone: 'America/New_York',
      visibility: 'PUBLIC',
      status: 'PUBLISHED',
      demoMode: false,
    },
    select: { id: true, slug: true, name: true },
  });
}

/**
 * Playwright resolves `server-only` to the throwing entry, so this spec
 * cannot import the program service. The fixture writes the same columns
 * `saveVolunteerProgram` writes after the same client-safe parser.
 */
async function seedVolunteerProgram(eventId: string, input: unknown): Promise<void> {
  const parsed = parseVolunteerProgramConfig(input);
  if (!parsed.ok) {
    throw new Error(parsed.message);
  }
  await prisma.volunteerProgram.create({
    data: {
      eventId,
      enabled: parsed.value.enabled,
      signupOpen: parsed.value.signupOpen,
      deadline: parsed.value.deadline,
      intro: parsed.value.intro,
      eligibility: parsed.value.eligibility,
      interests: parsed.value.interests as unknown as Prisma.InputJsonValue,
      benefits: parsed.value.benefits as unknown as Prisma.InputJsonValue,
      waiverRequired: parsed.value.waiverRequired,
    },
  });
}

async function expectNoCriticalA11yViolations(page: Page) {
  await page.addScriptTag({ url: AXE_CDN });
  const results = await page.evaluate(async () => {
    // @ts-expect-error axe injected at runtime
    return await axe.run(document, { resultTypes: ['violations'] });
  });
  const critical = results.violations.filter(
    (violation: { impact: string }) =>
      violation.impact === 'critical' || violation.impact === 'serious',
  );
  expect(critical, JSON.stringify(critical, null, 2)).toEqual([]);
}

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(name);
  const body = await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { body, contentType: 'image/png' });
}

async function viewportShot(page: Page, testInfo: TestInfo, name: string) {
  const path = testInfo.outputPath(name);
  const body = await page.screenshot({ path, fullPage: false });
  await testInfo.attach(name, { body, contentType: 'image/png' });
}

/** Focus target must be the committed result, and that result must be on screen. */
async function expectFeedbackFocusedInViewport(page: Page, feedback: Locator) {
  await expect(feedback).toBeVisible();
  const metrics = await feedback.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const active = document.activeElement;
    return {
      focused: active === node,
      activeTag: active?.tagName ?? null,
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
      scrollY: window.scrollY,
      innerHeight: window.innerHeight,
    };
  });
  expect(metrics.focused, JSON.stringify(metrics)).toBe(true);
  expect(metrics.top, JSON.stringify(metrics)).toBeGreaterThanOrEqual(0);
  expect(metrics.bottom, JSON.stringify(metrics)).toBeLessThanOrEqual(metrics.innerHeight + 1);
  expect(metrics.height, JSON.stringify(metrics)).toBeGreaterThan(0);
  expect(metrics.activeTag, JSON.stringify(metrics)).not.toBe('BODY');
}

test('public interest works with zero needs and keeps need signup separate', async ({
  page,
}, testInfo) => {
  skipUnlessLocalDesktop(testInfo);
  assertLocalDatabase();
  const event = await createEvent('open');
  const email = `casey-${event.slug}@example.com`;
  try {
    await seedVolunteerProgram(event.id, {
      enabled: true,
      signupOpen: true,
      deadline: null,
      intro: 'Tell us how you would like to help at this event.',
      eligibility: 'Organizers review each application.',
      interests: [
        { id: 'check-in', label: 'Check-in and registration', enabled: true },
        { id: 'other', label: 'Other', enabled: true },
      ],
      benefits: [
        {
          id: 'general-conference-pass',
          label: 'Free general conference pass',
          conditions:
            'Approved volunteers who complete their agreed duties. The organizer issues the general conference pass.',
          enabled: true,
        },
      ],
      waiverRequired: false,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/events/${event.slug}/volunteers`);
    const interest = page.getByRole('region', { name: 'Offer general interest' });
    await expect(interest).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Configured offers' })).toBeVisible();
    await expect(page.getByText(/t-shirt|meals during|merchandise|18\+/i)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Sign up for a specific need' })).toHaveCount(0);
    await expectNoCriticalA11yViolations(page);
    await interest.getByLabel('Name').focus();
    await page.keyboard.press('Tab');
    await expect(interest.getByLabel('Email')).toBeFocused();
    const wide = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    );
    expect(wide).toBe(true);
    await shot(page, testInfo, 'public-enabled-zero-needs-1440.png');

    await page.setViewportSize({ width: 390, height: 844 });
    const narrow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    );
    expect(narrow).toBe(true);
    const box = await interest.getByRole('button', { name: 'Submit interest' }).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await shot(page, testInfo, 'public-enabled-zero-needs-390.png');

    await page.setViewportSize({ width: 1440, height: 900 });
    await interest.getByLabel('Name').fill('Casey Interest');
    await interest.getByLabel('Email').fill(email);
    await interest.getByRole('checkbox', { name: 'Check-in and registration' }).check();
    await interest.getByRole('checkbox', { name: 'Other' }).check();
    await interest.getByLabel('How else would you like to help?').fill('Usher the side hall');
    await interest.getByRole('button', { name: 'Submit interest' }).click();
    const success = interest.getByRole('status');
    await expect(success).toHaveText('We received your interest. An organizer will follow up.');
    await expect(success).not.toHaveText(/ticket issued|role assigned|waiver acceptance/i);

    const profile = await prisma.volunteerProfile.findFirst({
      where: { eventId: event.id, emailNormalized: email.toLowerCase() },
    });
    expect(profile?.name).toBe('Casey Interest');
    expect(profile?.interests.slice().sort()).toEqual(['check-in', 'other']);
    expect(profile?.otherHelp).toBe('Usher the side hall');
    expect(await prisma.volunteerNeed.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.volunteerSignup.count({ where: { eventId: event.id } })).toBe(0);
    expect(
      await prisma.registration.count({ where: { eventId: event.id, email } }),
    ).toBe(0);
    if (profile) {
      const grants = await prisma.volunteerBenefitGrant.findMany({
        where: { profileId: profile.id },
      });
      expect(grants.every((grant) => grant.status === 'PENDING')).toBe(true);
    }

    await prisma.volunteerNeed.create({
      data: {
        eventId: event.id,
        title: 'Door greeting',
        slotsNeeded: 4,
        isPublished: true,
      },
    });
    await page.reload();
    await expect(page.locator('select[name="needId"]')).toBeVisible();
    const releaseText = buildRecordingPhotoReleaseText(event.name, 'volunteer_signup');
    await expect(page.getByText(releaseText)).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Offer general interest' }).getByText(/photograph|recording/i),
    ).toHaveCount(0);
    await expect(page.getByText(/hold harmless/i)).toHaveCount(0);
    await page.locator('#volunteer-name').fill('Ned Need');
    await page.locator('#volunteer-email').fill(`ned-${event.slug}@example.com`);
    await page.locator('#volunteer-recording-release').check();
    await page.getByRole('button', { name: 'Sign up to volunteer' }).click();
    await expect(page.getByText(/You're signed up/)).toBeVisible();
    expect(await prisma.volunteerSignup.count({ where: { eventId: event.id } })).toBe(1);
    expect(
      await prisma.volunteerProfile.count({
        where: { eventId: event.id, emailNormalized: email.toLowerCase() },
      }),
    ).toBe(1);
  } finally {
    await removeEvent(event.id);
  }
});

test('public page with an open program and no benefits does not invent offers', async ({
  page,
}, testInfo) => {
  skipUnlessLocalDesktop(testInfo);
  assertLocalDatabase();
  const event = await createEvent('empty-benefits');
  try {
    await seedVolunteerProgram(event.id, {
      enabled: true,
      signupOpen: true,
      deadline: null,
      intro: 'Interest is open. No offers are configured.',
      eligibility: '',
      interests: [{ id: 'check-in', label: 'Check-in and registration', enabled: true }],
      benefits: [],
      waiverRequired: false,
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/events/${event.slug}/volunteers`);
    await expect(page.getByRole('button', { name: 'Submit interest' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Configured offers' })).toHaveCount(0);
    await expect(page.getByText(/t-shirt|meals|merchandise|18\+/i)).toHaveCount(0);
    await expectNoCriticalA11yViolations(page);
    await shot(page, testInfo, 'public-empty-benefits-1440.png');
    await page.setViewportSize({ width: 390, height: 844 });
    const narrow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    );
    expect(narrow).toBe(true);
    await shot(page, testInfo, 'public-empty-benefits-390.png');
  } finally {
    await removeEvent(event.id);
  }
});

test('a disabled program with no needs shows an empty state and no submit control', async ({
  page,
}, testInfo) => {
  skipUnlessLocalDesktop(testInfo);
  assertLocalDatabase();
  const event = await createEvent('disabled');
  try {
    await seedVolunteerProgram(event.id, {
      enabled: false,
      signupOpen: false,
      deadline: null,
      intro: '',
      eligibility: '',
      interests: [],
      benefits: [],
      waiverRequired: false,
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/events/${event.slug}/volunteers`);
    await expect(page.getByText(/no open volunteer opportunities/i)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit interest' })).toHaveCount(0);
    await expect(page.getByText(/t-shirt|meals|merchandise|18\+/i)).toHaveCount(0);
    await shot(page, testInfo, 'public-disabled-1440.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, testInfo, 'public-disabled-390.png');
  } finally {
    await removeEvent(event.id);
  }
});

test('a disabled program with a published need keeps the legacy form and hides saved interest terms', async ({
  page,
}, testInfo) => {
  skipUnlessLocalDesktop(testInfo);
  assertLocalDatabase();
  const event = await createEvent('disabled-needs');
  const intro = 'Saved interest introduction stays hidden while needs are open.';
  const eligibility = 'Saved eligibility stays hidden while needs are open.';
  const offer = 'Saved conference offer stays hidden.';
  const conditions = 'Organizer would confirm this offer only for interest.';
  try {
    await seedVolunteerProgram(event.id, {
      enabled: false,
      signupOpen: false,
      deadline: '2027-05-01T16:00:00.000Z',
      intro,
      eligibility,
      interests: [],
      benefits: [
        {
          id: 'saved-offer',
          label: offer,
          conditions,
          enabled: true,
        },
      ],
      waiverRequired: false,
    });
    await prisma.volunteerNeed.create({
      data: {
        eventId: event.id,
        title: 'Lobby welcome',
        description: 'Greet attendees at the published need.',
        slotsNeeded: 3,
        location: 'Main lobby',
        isPublished: true,
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/events/${event.slug}/volunteers`);
    await expect(page.getByRole('heading', { name: 'Sign up for a specific need' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Lobby welcome' })).toBeVisible();
    await expect(page.getByText('Greet attendees at the published need.')).toBeVisible();
    await expect(page.locator('select[name="needId"]')).toBeVisible();
    await expect(
      page.getByText(buildRecordingPhotoReleaseText(event.name, 'volunteer_signup')),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign up to volunteer' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit interest' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Offer general interest' })).toHaveCount(0);
    await expect(page.getByText(intro)).toHaveCount(0);
    await expect(page.getByText(eligibility)).toHaveCount(0);
    await expect(page.getByText(offer)).toHaveCount(0);
    await expect(page.getByText(conditions)).toHaveCount(0);
    await expect(page.getByText('Interest deadline')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Configured offers' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Eligibility' })).toHaveCount(0);
    await expect(page.getByText(/hold harmless/i)).toHaveCount(0);
    await expectNoCriticalA11yViolations(page);
    await shot(page, testInfo, 'public-disabled-with-needs-1440.png');

    await page.setViewportSize({ width: 390, height: 844 });
    const narrow = await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
    );
    expect(narrow).toBe(true);
    await shot(page, testInfo, 'public-disabled-with-needs-390.png');
  } finally {
    await removeEvent(event.id);
  }
});

test('mobile bottom submit focuses interest feedback inside the viewport', async ({
  page,
}, testInfo) => {
  skipUnlessLocalDesktop(testInfo);
  assertLocalDatabase();
  const event = await createEvent('mobile-feedback');
  const email = `casey-${event.slug}@example.com`;
  try {
    await seedVolunteerProgram(event.id, {
      enabled: true,
      signupOpen: true,
      deadline: null,
      intro: 'Tell us how you would like to help at this event.',
      eligibility: 'Organizers review each application.',
      interests: [
        { id: 'check-in', label: 'Check-in and registration', enabled: true },
        { id: 'other', label: 'Other', enabled: true },
      ],
      benefits: [],
      waiverRequired: false,
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/events/${event.slug}/volunteers`);
    const interest = page.getByRole('region', { name: 'Offer general interest' });
    await expect(interest).toBeVisible();
    await expect(interest.getByText(/recording|photograph/i)).toHaveCount(0);
    await expect(page.locator('#volunteer-recording-release')).toHaveCount(0);

    const availability = 'Weekday mornings and the opening session.\n'.repeat(6);
    await interest.getByLabel('Name').fill('Casey Interest');
    await interest.getByLabel('Email').fill(email);
    await interest.getByLabel('Phone').fill('9195550100');
    await interest.getByLabel('Availability').fill(availability);
    await interest.getByLabel('Skills').fill('Registration desk and wayfinding.');
    const submit = interest.getByRole('button', { name: 'Submit interest' });
    await submit.scrollIntoViewIfNeeded();
    const scrolled = await page.evaluate(() => window.scrollY);
    expect(scrolled).toBeGreaterThan(200);

    await submit.click();
    const alert = interest.getByRole('alert');
    await expect(alert).toContainText('Choose at least one interest.');
    await expectFeedbackFocusedInViewport(
      page,
      interest.locator('div[tabindex="-1"]').filter({ hasText: 'Choose at least one interest.' }),
    );
    await expect(interest.getByLabel('Name')).toHaveValue('Casey Interest');
    await expect(interest.getByLabel('Email')).toHaveValue(email);
    await expect(interest.getByLabel('Phone')).toHaveValue('9195550100');
    await expect(interest.getByLabel('Availability')).toHaveValue(availability);
    await expect(interest.getByLabel('Skills')).toHaveValue('Registration desk and wayfinding.');
    await viewportShot(page, testInfo, 'mobile-error-viewport.png');
    const errorLight = await scanScopedColorContrast({
      page,
      testInfo,
      scope: alert,
      label: 'public-error-light',
      targets: [{ name: 'alert', locator: alert }],
    });
    const errorDark = await withDocumentDark(page, async () => {
      await viewportShot(page, testInfo, 'mobile-error-dark-viewport.png');
      return scanScopedColorContrast({
        page,
        testInfo,
        scope: alert,
        label: 'public-error-dark',
        targets: [{ name: 'alert', locator: alert }],
      });
    });
    expectColorContrastClean(errorLight);
    expectColorContrastClean(errorDark);

    await interest.getByRole('checkbox', { name: 'Check-in and registration' }).check();
    await submit.scrollIntoViewIfNeeded();
    await submit.click();
    const success = interest.getByRole('status');
    await expect(success).toHaveText('We received your interest. An organizer will follow up.');
    await expectFeedbackFocusedInViewport(page, success);
    await expect(interest.getByLabel('Name')).toHaveValue('');
    await expect(interest.getByLabel('Email')).toHaveValue('');
    await expect(interest.getByLabel('Phone')).toHaveValue('');
    await viewportShot(page, testInfo, 'mobile-success-viewport.png');
    const successLight = await scanScopedColorContrast({
      page,
      testInfo,
      scope: success,
      label: 'public-success-light',
      targets: [{ name: 'status', locator: success }],
    });
    const successDark = await withDocumentDark(page, async () => {
      await viewportShot(page, testInfo, 'mobile-success-dark-viewport.png');
      return scanScopedColorContrast({
        page,
        testInfo,
        scope: success,
        label: 'public-success-dark',
        targets: [{ name: 'status', locator: success }],
      });
    });
    expectColorContrastClean(successLight);
    expectColorContrastClean(successDark);

    const profile = await prisma.volunteerProfile.findFirst({
      where: { eventId: event.id, emailNormalized: email.toLowerCase() },
    });
    expect(profile?.name).toBe('Casey Interest');
    expect(profile?.interests).toEqual(['check-in']);
    expect(await prisma.volunteerWaiverAcceptance.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.volunteerNeed.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.volunteerSignup.count({ where: { eventId: event.id } })).toBe(0);
  } finally {
    await removeEvent(event.id);
  }
});

test('owner configures interest through the page and works the same profile', async ({
  page,
}, testInfo) => {
  enforceAuthzClerkOrSkip(test.skip.bind(test));
  skipUnlessLocalDesktop(testInfo);
  test.setTimeout(180_000);
  await runOwnerVolunteerInterestJourney(page, testInfo);
});

test('anonymous visitor cannot open the organizer volunteer page', async ({ page }, testInfo) => {
  skipUnlessLocalDesktop(testInfo);
  test.setTimeout(60_000);
  await runAnonymousVolunteerOrganizerDenial(page);
});

test('an event reviewer cannot open the organizer volunteer page', async ({ page }, testInfo) => {
  enforceAuthzClerkOrSkip(test.skip.bind(test));
  skipUnlessLocalDesktop(testInfo);
  test.setTimeout(180_000);
  await runReviewerVolunteerOrganizerDenial(page);
});
