/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Real volunteer interest journey shared by the authz matrix spec and the
 * standalone volunteer spec. This file does not call `test()`, so Playwright
 * collects the journey only where a spec registers it.
 *
 * The owner path signs in as an EventMember OWNER whose global Clerk role is
 * attendee, configures the program through the organizer page, then an
 * anonymous session submits interest. Denial helpers cover anonymous
 * fail-closed and an EventMember REVIEWER redirect.
 */

import { readFile } from 'node:fs/promises';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { nanoid } from 'nanoid';
import { createPrismaClient } from '@/lib/prisma-factory';
import { isLocalDatabaseUrl } from './authz-fixtures';
import {
  classifyRouteOutcome,
  clearBrowserSession,
  createClerkPersonaUser,
  deleteClerkUser,
  setupAuthzClerkTestingToken,
  signInWithClerkUser,
} from './authz-session';
import {
  expectColorContrastClean,
  scanScopedColorContrast,
  volunteerWorkspaceRoot,
  type ContrastTarget,
} from './volunteer-contrast';

type JourneyPrisma = ReturnType<typeof createPrismaClient>;

function assertLocalDatabase(): void {
  if (!isLocalDatabaseUrl(process.env.DATABASE_URL)) {
    throw new Error('Refusing volunteer journey writes outside localhost');
  }
}

async function removeEvent(prisma: JourneyPrisma, eventId: string): Promise<void> {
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

async function createEvent(prisma: JourneyPrisma, label: string) {
  assertLocalDatabase();
  const unique = nanoid(10);
  return prisma.event.create({
    data: {
      name: `Volunteer journey ${label} ${unique}`,
      slug: `vol-journey-${label}-${unique}`.slice(0, 80),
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

async function attachShot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(name);
  const body = await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { body, contentType: 'image/png' });
}

async function assertWorkspaceContrast(
  page: Page,
  testInfo: TestInfo,
  label: string,
  targets: ContrastTarget[],
): Promise<void> {
  const evidence = await scanScopedColorContrast({
    page,
    testInfo,
    scope: volunteerWorkspaceRoot(page),
    label,
    targets: [
      {
        name: 'heading',
        locator: page.getByRole('heading', { name: 'Volunteers', level: 1 }),
      },
      {
        name: 'helper',
        locator: volunteerWorkspaceRoot(page).getByText(/^Configure general interest and published needs for /),
      },
      {
        name: 'tab-settings',
        locator: page.getByRole('tab', { name: 'Program settings' }),
      },
      {
        name: 'tab-roster',
        locator: page.getByRole('tab', { name: 'Interest roster' }),
      },
      ...targets,
    ],
  });
  expectColorContrastClean(evidence);
}

async function readExport(page: Page): Promise<string> {
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export filtered roster' }).click();
  const download = await downloadPromise;
  const file = await download.path();
  if (!file) throw new Error('Roster export did not write a file');
  return readFile(file, 'utf8');
}

async function enableGeneralPass(page: Page): Promise<void> {
  const passLabel = page.locator('input[id$="-benefit-label-0"]');
  await expect(passLabel).toHaveValue('Free general conference pass');
  const passCard = passLabel.locator('xpath=ancestor::div[contains(@class,"rounded-md")][1]');
  await passCard.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
}

/**
 * Anonymous organizer route fails closed. No Clerk user.
 * A missing slug only hits the demo interstitial's home redirect, which the
 * route classifier does not treat as a denial. A real non-demo event makes
 * that interstitial send the visitor to sign-in.
 */
export async function runAnonymousVolunteerOrganizerDenial(page: Page): Promise<void> {
  assertLocalDatabase();
  const prisma = createPrismaClient();
  let eventId: string | null = null;
  try {
    const event = await createEvent(prisma, 'anon-denial');
    eventId = event.id;
    const outcome = await classifyRouteOutcome(
      page,
      `/organizer/events/${event.slug}/volunteers`,
    );
    expect(outcome).toBe('fail_closed');
    await expect(page.getByRole('heading', { name: 'Offer general interest' })).toHaveCount(0);
  } finally {
    if (eventId) await removeEvent(prisma, eventId);
    await prisma.$disconnect();
  }
}

/** EventMember REVIEWER is sent to the reviewer home, not the volunteer workspace. */
export async function runReviewerVolunteerOrganizerDenial(page: Page): Promise<void> {
  assertLocalDatabase();
  const prisma = createPrismaClient();
  let eventId: string | null = null;
  let clerkUserId: string | null = null;
  try {
    const event = await createEvent(prisma, 'reviewer');
    eventId = event.id;
    const user = await createClerkPersonaUser({
      label: 'volunteer-reviewer',
      globalRole: 'attendee',
    });
    clerkUserId = user.userId;
    expect(user.globalRole).toBe('attendee');
    await prisma.eventMember.upsert({
      where: { eventId_email: { eventId: event.id, email: user.email } },
      create: {
        eventId: event.id,
        email: user.email,
        userId: user.userId,
        role: 'REVIEWER',
        status: 'ACTIVE',
      },
      update: { userId: user.userId, role: 'REVIEWER', status: 'ACTIVE' },
    });
    await setupAuthzClerkTestingToken(page);
    await signInWithClerkUser(page, user, `/organizer/events/${event.slug}/volunteers`);
    const outcome = await classifyRouteOutcome(
      page,
      `/organizer/events/${event.slug}/volunteers`,
    );
    expect(outcome).toBe('redirect_reviewer');
  } finally {
    if (clerkUserId) await deleteClerkUser(clerkUserId);
    if (eventId) await removeEvent(prisma, eventId);
    await prisma.$disconnect();
  }
}

/**
 * Owner configures waiver-off interest with the general pass turned on,
 * an anonymous visitor submits two profiles, and the owner updates the
 * same profile. Screenshots are attached for the protected CI artifact.
 */
export async function runOwnerVolunteerInterestJourney(
  page: Page,
  testInfo: TestInfo,
): Promise<void> {
  assertLocalDatabase();
  const prisma = createPrismaClient();
  let eventId: string | null = null;
  let clerkUserId: string | null = null;
  try {
    const event = await createEvent(prisma, 'owner');
    eventId = event.id;
    const caseyEmail = `casey-${event.slug}@example.com`;
    const formulaEmail = `formula-${event.slug}@example.com`;
    const privateNote = 'Bring a radio';
    const user = await createClerkPersonaUser({
      label: 'volunteer-owner',
      globalRole: 'attendee',
    });
    clerkUserId = user.userId;
    expect(user.globalRole).toBe('attendee');
    await prisma.eventMember.upsert({
      where: { eventId_email: { eventId: event.id, email: user.email } },
      create: {
        eventId: event.id,
        email: user.email,
        userId: user.userId,
        role: 'OWNER',
        status: 'ACTIVE',
      },
      update: { userId: user.userId, role: 'OWNER', status: 'ACTIVE' },
    });
    const member = await prisma.eventMember.findUnique({
      where: { eventId_email: { eventId: event.id, email: user.email } },
    });
    expect(member?.role).toBe('OWNER');

    await setupAuthzClerkTestingToken(page);
    await signInWithClerkUser(page, user, `/organizer/events/${event.slug}/volunteers`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('tab', { name: 'Program settings' }).click();
    await page.getByRole('checkbox', { name: 'Enable volunteer interest' }).check();
    await page.getByRole('checkbox', { name: 'Accept applications' }).check();
    await page.getByRole('button', { name: 'Load suggestions' }).click();
    await enableGeneralPass(page);
    const waiver = page.getByRole('checkbox', {
      name: /Require the current approved waiver/,
    });
    await expect(waiver).toBeDisabled();
    await expect(waiver).not.toBeChecked();
    await page.getByRole('button', { name: 'Save program settings' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Program settings saved.' })).toBeVisible();
    await expect(page.getByLabel('Introduction')).toHaveValue(/Tell us how you would like to help/);
    await attachShot(page, testInfo, 'organizer-settings-1440.png');
    await assertWorkspaceContrast(page, testInfo, 'organizer-settings-1440', [
      {
        name: 'outline-load-suggestions',
        locator: page.getByRole('button', { name: 'Load suggestions' }),
      },
      {
        name: 'disabled-waiver',
        locator: page.getByText('Require the current approved waiver on new applications'),
      },
      {
        name: 'settings-saved',
        locator: page.getByRole('status').filter({ hasText: 'Program settings saved.' }),
      },
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    await attachShot(page, testInfo, 'organizer-settings-390.png');
    await assertWorkspaceContrast(page, testInfo, 'organizer-settings-390', [
      {
        name: 'outline-load-suggestions',
        locator: page.getByRole('button', { name: 'Load suggestions' }),
      },
      {
        name: 'disabled-waiver',
        locator: page.getByText('Require the current approved waiver on new applications'),
      },
      {
        name: 'settings-saved',
        locator: page.getByRole('status').filter({ hasText: 'Program settings saved.' }),
      },
    ]);

    const stored = await prisma.volunteerProgram.findUnique({ where: { eventId: event.id } });
    expect(stored?.enabled).toBe(true);
    expect(stored?.signupOpen).toBe(true);
    expect(stored?.waiverRequired).toBe(false);
    const benefits = stored?.benefits as Array<{ id: string; enabled: boolean }>;
    expect(benefits.find((benefit) => benefit.id === 'general-conference-pass')?.enabled).toBe(true);
    expect(benefits.filter((benefit) => benefit.enabled)).toHaveLength(1);

    await clearBrowserSession(page.context());
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/events/${event.slug}/volunteers`);
    const interest = page.getByRole('region', { name: 'Offer general interest' });
    await expect(interest).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Configured offers' })).toBeVisible();
    await expect(page.getByText('Free general conference pass')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Sign up for a specific need' })).toHaveCount(0);
    await attachShot(page, testInfo, 'public-interest-1440.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await attachShot(page, testInfo, 'public-interest-390.png');
    await page.setViewportSize({ width: 1440, height: 900 });

    await interest.getByLabel('Name').fill('Casey Interest');
    await interest.getByLabel('Email').fill(caseyEmail);
    await interest.getByRole('checkbox', { name: 'Check-in and registration' }).check();
    await interest.getByRole('checkbox', { name: 'Marketing and outreach' }).check();
    await interest.getByRole('checkbox', { name: 'Other', exact: true }).check();
    await interest.getByLabel('How else would you like to help?').fill('Usher the side hall');
    await interest.getByRole('button', { name: 'Submit interest' }).click();
    await expect(interest.getByRole('status')).toHaveText(
      'We received your interest. An organizer will follow up.',
    );

    await interest.getByLabel('Name').fill('=1+1');
    await interest.getByLabel('Email').fill(formulaEmail);
    await interest.getByLabel(/Phone/).fill(' +cmd');
    await interest.getByRole('checkbox', { name: 'Check-in and registration' }).check();
    await interest.getByRole('checkbox', { name: 'Other', exact: true }).check();
    await interest.getByLabel('How else would you like to help?').fill(' @hall');
    await interest.getByRole('button', { name: 'Submit interest' }).click();
    await expect(interest.getByRole('status')).toHaveText(
      'We received your interest. An organizer will follow up.',
    );

    const casey = await prisma.volunteerProfile.findFirst({
      where: { eventId: event.id, emailNormalized: caseyEmail.toLowerCase() },
    });
    const formula = await prisma.volunteerProfile.findFirst({
      where: { eventId: event.id, emailNormalized: formulaEmail.toLowerCase() },
    });
    expect(casey?.name).toBe('Casey Interest');
    expect(casey?.email).toBe(caseyEmail.toLowerCase());
    expect(casey?.interests.slice().sort()).toEqual(['check-in', 'marketing', 'other']);
    expect(casey?.otherHelp).toBe('Usher the side hall');
    expect(formula?.name).toBe('=1+1');
    expect(formula?.email).toBe(formulaEmail.toLowerCase());
    expect(formula?.phone).toBe('+cmd');
    expect(formula?.otherHelp).toBe('@hall');
    expect(await prisma.volunteerNeed.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.volunteerSignup.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.registration.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.volunteerWaiverAcceptance.count({ where: { eventId: event.id } })).toBe(0);
    if (casey) {
      const grants = await prisma.volunteerBenefitGrant.findMany({ where: { profileId: casey.id } });
      expect(grants).toHaveLength(1);
      expect(grants[0]?.status).toBe('PENDING');
      expect(grants[0]?.benefitKey).toBe('general-conference-pass');
    }

    await setupAuthzClerkTestingToken(page);
    await signInWithClerkUser(page, user, `/organizer/events/${event.slug}/volunteers`);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('tab', { name: 'Interest roster' }).click();
    await page.getByLabel('Search name or email').fill(caseyEmail);
    await page.getByRole('button', { name: 'Search roster' }).click();
    await page.getByRole('button', { name: 'Open profile for Casey Interest' }).click();
    await expect(page.getByRole('heading', { name: 'Volunteer profile' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Free general conference pass' })).toBeVisible();
    await page.getByLabel('Name', { exact: true }).fill('Casey Organizer');
    await page.getByLabel('Internal notes').fill(privateNote);
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect(page.getByText('Profile saved.')).toBeVisible();
    await page.getByLabel('Profile status').selectOption('CONTACTED');
    await page.getByRole('button', { name: 'Update status' }).click();
    await expect(page.getByText('Status updated.')).toBeVisible();
    await page.getByLabel('Grant a configured benefit').selectOption('general-conference-pass');
    await page.getByRole('button', { name: 'Grant benefit' }).click();
    await expect(page.getByText(/Benefit recorded as pending/)).toBeVisible();
    await page.getByRole('button', { name: 'Mark fulfilled' }).click();
    await expect(page.getByText(/Benefit marked fulfilled/)).toBeVisible();
    await expect(page.getByText(/ticket issued/i)).toHaveCount(0);
    await attachShot(page, testInfo, 'organizer-profile-1440.png');
    await assertWorkspaceContrast(page, testInfo, 'organizer-profile-1440', [
      {
        name: 'profile-heading',
        locator: page.getByRole('heading', { name: 'Volunteer profile' }),
      },
      {
        name: 'outline-close-profile',
        locator: page.getByRole('button', { name: 'Close profile' }),
      },
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    await attachShot(page, testInfo, 'organizer-profile-390.png');
    await assertWorkspaceContrast(page, testInfo, 'organizer-profile-390', [
      {
        name: 'profile-heading',
        locator: page.getByRole('heading', { name: 'Volunteer profile' }),
      },
      {
        name: 'outline-close-profile',
        locator: page.getByRole('button', { name: 'Close profile' }),
      },
    ]);
    await page.setViewportSize({ width: 1440, height: 900 });

    await expect(page.getByRole('heading', { name: 'Casey Interest', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close profile' }).click();
    await expect(page.getByRole('heading', { name: 'Casey Organizer', exact: true })).toBeVisible();
    await expect(page.getByText(/Contacted\. Interests:/)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Casey Interest', exact: true })).toHaveCount(0);
    await attachShot(page, testInfo, 'organizer-roster-1440.png');
    await assertWorkspaceContrast(page, testInfo, 'organizer-roster-1440', [
      {
        name: 'roster-name',
        locator: page.getByRole('heading', { name: 'Casey Organizer', exact: true }),
      },
      {
        name: 'outline-export',
        locator: page.getByRole('button', { name: 'Export filtered roster' }),
      },
      {
        name: 'roster-status',
        locator: page.getByText(/Contacted\. Interests:/),
      },
    ]);
    await page.setViewportSize({ width: 390, height: 844 });
    await attachShot(page, testInfo, 'organizer-roster-390.png');
    await assertWorkspaceContrast(page, testInfo, 'organizer-roster-390', [
      {
        name: 'roster-name',
        locator: page.getByRole('heading', { name: 'Casey Organizer', exact: true }),
      },
      {
        name: 'outline-export',
        locator: page.getByRole('button', { name: 'Export filtered roster' }),
      },
      {
        name: 'roster-status',
        locator: page.getByText(/Contacted\. Interests:/),
      },
    ]);
    await page.setViewportSize({ width: 1440, height: 900 });

    const caseyCsv = await readExport(page);
    expect(caseyCsv).toContain(caseyEmail.toLowerCase());
    expect(caseyCsv).not.toContain(privateNote);
    expect(caseyCsv).not.toContain('Waiver');
    expect(caseyCsv).not.toContain(formulaEmail.toLowerCase());

    await page.getByLabel('Roster status').selectOption('INTERESTED');
    await expect(page.getByText('No volunteer interest profiles match these filters.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Casey Organizer', exact: true })).toHaveCount(0);
    await page.getByLabel('Search name or email').fill('=1+1');
    await page.getByRole('button', { name: 'Search roster' }).click();
    await expect(page.getByRole('button', { name: 'Open profile for =1+1' })).toBeVisible();
    const formulaCsv = await readExport(page);
    expect(formulaCsv).toContain("'=1+1");
    expect(formulaCsv).toContain("'+cmd");
    expect(formulaCsv).toContain("'@hall");
    expect(formulaCsv).not.toContain(privateNote);
    expect(formulaCsv).not.toContain('Waiver');

    const updated = await prisma.volunteerProfile.findFirst({
      where: { eventId: event.id, emailNormalized: caseyEmail.toLowerCase() },
    });
    expect(updated?.name).toBe('Casey Organizer');
    expect(updated?.status).toBe('CONTACTED');
    expect(updated?.internalNotes).toBe(privateNote);
    const fulfilled = await prisma.volunteerBenefitGrant.findFirst({
      where: { profileId: updated?.id ?? '', benefitKey: 'general-conference-pass' },
    });
    expect(fulfilled?.status).toBe('FULFILLED');
    expect(await prisma.volunteerNeed.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.volunteerSignup.count({ where: { eventId: event.id } })).toBe(0);
    expect(await prisma.registration.count({ where: { eventId: event.id } })).toBe(0);
  } finally {
    if (clerkUserId) await deleteClerkUser(clerkUserId);
    if (eventId) await removeEvent(prisma, eventId);
    await prisma.$disconnect();
  }
}
