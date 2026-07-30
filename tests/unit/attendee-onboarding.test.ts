/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildOnboardingChecklist,
  buildOnboardingPassSummary,
  resolveConfirmationHref,
  withRegistrationHrefs,
  type OnboardingStateInput,
} from '../../src/lib/attendee-onboarding';
import {
  CONFIRMATION_TOKEN_TTL_MS,
  verifyConfirmationToken,
} from '../../src/lib/confirmation-token';

const completeProfile = {
  bio: 'I build conference tooling for organizers and speakers.',
  workplace: 'Acme',
  jobTitle: 'Engineer',
  city: 'Durham',
  state: 'NC',
};

const incompleteProfile = {
  bio: '',
  workplace: '',
  jobTitle: '',
  city: '',
  state: '',
};

function baseInput(
  overrides: Partial<OnboardingStateInput> = {}
): OnboardingStateInput {
  return {
    eventSlug: 'all-things-ai-2026',
    profile: incompleteProfile,
    registration: {
      emailVerifiedAt: null,
      phoneVerifiedAt: null,
      phone: null,
      smsConsent: false,
    },
    activeSessionSignupCount: 0,
    hasCapacityLimitedSessions: true,
    speakerCount: 3,
    sponsorCount: 2,
    communityUrl: 'https://www.meetup.com/all-things-ai-live/',
    ...overrides,
  };
}

describe('buildOnboardingChecklist', () => {
  it('marks profile, verification, and agenda pending for an incomplete attendee', () => {
    const checklist = buildOnboardingChecklist(baseInput());

    const byId = Object.fromEntries(
      checklist.items.map((i) => [i.id, i])
    );

    expect(byId.complete_profile?.done).toBe(false);
    expect(byId.verify_email?.done).toBe(false);
    expect(byId.verify_phone).toBeUndefined(); // no phone + consent
    expect(byId.build_agenda?.done).toBe(false);
    expect(byId.build_agenda?.optional).toBe(false);
    expect(byId.explore_speakers?.optional).toBe(true);
    expect(byId.explore_sponsors?.optional).toBe(true);
    expect(byId.join_community?.href).toContain('meetup.com');

    expect(checklist.requiredDone).toBe(0);
    expect(checklist.requiredTotal).toBe(3); // profile, email, agenda
    expect(checklist.progressPercent).toBe(0);
    expect(checklist.allRequiredDone).toBe(false);
  });

  it('marks profile complete, email verified, and agenda done for a finished attendee', () => {
    const checklist = buildOnboardingChecklist(
      baseInput({
        profile: completeProfile,
        registration: {
          emailVerifiedAt: new Date('2026-07-01T12:00:00Z'),
          phoneVerifiedAt: new Date('2026-07-01T12:05:00Z'),
          phone: '+15551234567',
          smsConsent: true,
        },
        activeSessionSignupCount: 2,
      })
    );

    const byId = Object.fromEntries(
      checklist.items.map((i) => [i.id, i])
    );

    expect(byId.complete_profile?.done).toBe(true);
    expect(byId.verify_email?.done).toBe(true);
    expect(byId.verify_phone?.done).toBe(true);
    expect(byId.build_agenda?.done).toBe(true);
    // #421: done agenda deep-links to My Agenda, not the full schedule.
    expect(byId.build_agenda?.href).toBe(
      '/events/all-things-ai-2026/me/agenda'
    );

    expect(checklist.requiredDone).toBe(checklist.requiredTotal);
    expect(checklist.progressPercent).toBe(100);
    expect(checklist.allRequiredDone).toBe(true);
  });

  it('includes phone verification only when phone + smsConsent are set', () => {
    const withPhoneNoConsent = buildOnboardingChecklist(
      baseInput({
        registration: {
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
          phone: '+15551234567',
          smsConsent: false,
        },
      })
    );
    expect(
      withPhoneNoConsent.items.find((i) => i.id === 'verify_phone')
    ).toBeUndefined();

    const withPhoneAndConsent = buildOnboardingChecklist(
      baseInput({
        registration: {
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
          phone: '+15551234567',
          smsConsent: true,
        },
      })
    );
    const phoneItem = withPhoneAndConsent.items.find(
      (i) => i.id === 'verify_phone'
    );
    expect(phoneItem).toBeDefined();
    expect(phoneItem?.done).toBe(false);
    expect(phoneItem?.optional).toBe(false);
    expect(withPhoneAndConsent.requiredTotal).toBe(4);
  });

  it('treats browse-schedule as optional when no capacity-limited sessions exist', () => {
    const checklist = buildOnboardingChecklist(
      baseInput({
        hasCapacityLimitedSessions: false,
        profile: completeProfile,
        registration: {
          emailVerifiedAt: new Date(),
          phoneVerifiedAt: null,
          phone: null,
          smsConsent: false,
        },
      })
    );
    const agenda = checklist.items.find((i) => i.id === 'build_agenda');
    expect(agenda?.optional).toBe(true);
    expect(agenda?.title).toMatch(/browse/i);
    // Required: profile + email only
    expect(checklist.requiredTotal).toBe(2);
    expect(checklist.allRequiredDone).toBe(true);
  });

  it('omits explore/community items when catalog is empty', () => {
    const checklist = buildOnboardingChecklist(
      baseInput({
        speakerCount: 0,
        sponsorCount: 0,
        communityUrl: null,
      })
    );
    const ids = checklist.items.map((i) => i.id);
    expect(ids).not.toContain('explore_speakers');
    expect(ids).not.toContain('explore_sponsors');
    expect(ids).not.toContain('join_community');
  });

  it('links checklist actions to the right event paths', () => {
    const checklist = buildOnboardingChecklist(baseInput());
    const byId = Object.fromEntries(
      checklist.items.map((i) => [i.id, i])
    );
    expect(byId.complete_profile?.href).toBe('/profile');
    expect(byId.build_agenda?.href).toBe(
      '/events/all-things-ai-2026/schedule'
    );
    expect(byId.explore_speakers?.href).toBe(
      '/events/all-things-ai-2026/speakers'
    );
    expect(byId.explore_sponsors?.href).toBe(
      '/events/all-things-ai-2026/sponsors'
    );
  });
});

describe('withRegistrationHrefs / pass summary', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('rewrites verify links to a signed confirmation capability token', () => {
    // Freeze time so exp-embedded tokens are stable across the assertion window.
    // Never exact-compare a time-embedded signed string against a live second mint.
    const fixedNow = new Date('2026-07-29T12:00:00.000Z');
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const prev = process.env.CONFIRMATION_TOKEN_SECRET;
    process.env.CONFIRMATION_TOKEN_SECRET = 'test-onboarding-confirm-secret';
    try {
      const checklist = buildOnboardingChecklist(baseInput());
      const patched = withRegistrationHrefs(
        checklist,
        'all-things-ai-2026',
        'reg_abc123'
      );
      const email = patched.items.find((i) => i.id === 'verify_email');

      // Token form — bare Registration.id must not unlock attendee PII.
      expect(email?.href).toContain(
        '/events/all-things-ai-2026/confirmation?token='
      );
      expect(email?.href).not.toContain('registrationId=');
      expect(email?.href).not.toContain('reg_abc123');

      const token = new URL(email!.href!, 'http://localhost').searchParams.get(
        'token'
      );
      expect(token).toBeTruthy();

      const nowMs = fixedNow.getTime();
      const payload = verifyConfirmationToken(
        token!,
        'all-things-ai-2026',
        nowMs
      );
      expect(payload).toEqual({
        kind: 'confirm',
        rid: 'reg_abc123',
        es: 'all-things-ai-2026',
        exp: nowMs + CONFIRMATION_TOKEN_TTL_MS,
      });
      expect(payload!.exp).toBeGreaterThan(nowMs);
    } finally {
      if (prev === undefined) delete process.env.CONFIRMATION_TOKEN_SECRET;
      else process.env.CONFIRMATION_TOKEN_SECRET = prev;
      vi.useRealTimers();
    }
  });

  it('confirmation href tokens reject expiry and tamper', () => {
    const prev = process.env.CONFIRMATION_TOKEN_SECRET;
    process.env.CONFIRMATION_TOKEN_SECRET = 'test-onboarding-confirm-secret';
    try {
      const href = resolveConfirmationHref('all-things-ai-2026', 'reg_abc123');
      const token = new URL(href, 'http://localhost').searchParams.get('token');
      expect(token).toBeTruthy();

      const now = Date.now();
      expect(
        verifyConfirmationToken(token!, 'all-things-ai-2026', now)
      ).toMatchObject({ rid: 'reg_abc123', es: 'all-things-ai-2026' });

      // Expired past TTL
      expect(
        verifyConfirmationToken(
          token!,
          'all-things-ai-2026',
          now + CONFIRMATION_TOKEN_TTL_MS + 1
        )
      ).toBeNull();

      // Tampered signature
      const [body] = token!.split('.');
      expect(
        verifyConfirmationToken(
          `${body}.not-a-valid-sig`,
          'all-things-ai-2026',
          now
        )
      ).toBeNull();
    } finally {
      if (prev === undefined) delete process.env.CONFIRMATION_TOKEN_SECRET;
      else process.env.CONFIRMATION_TOKEN_SECRET = prev;
    }
  });

  it('builds an onboarding pass summary from registration + event', () => {
    const pass = buildOnboardingPassSummary({
      event: {
        name: 'All Things AI',
        slug: 'all-things-ai-2026',
        startDate: new Date('2026-10-01T14:00:00Z'),
        endDate: new Date('2026-10-02T22:00:00Z'),
        venue: { name: 'Durham Convention Center', city: 'Durham', state: 'NC' },
      },
      registration: {
        id: 'reg_1',
        firstName: 'Ada',
        lastName: 'Lovelace',
        email: 'ada@example.com',
        status: 'CONFIRMED',
        qrCode: 'qr_xyz',
        emailVerifiedAt: new Date(),
        phoneVerifiedAt: null,
      },
      ticketTypeName: 'General Admission',
    });

    expect(pass.attendeeName).toBe('Ada Lovelace');
    expect(pass.ticketTypeName).toBe('General Admission');
    expect(pass.emailVerified).toBe(true);
    expect(pass.phoneVerified).toBe(false);
    expect(pass.venueCity).toBe('Durham');
    expect(pass.qrCode).toBe('qr_xyz');
  });
});
