/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  assertEligibleMediaTicketType,
  mediaRegistrationDecisionSchema,
  mediaRegistrationFormSchema,
} from '@/lib/media-registration';

const validForm = {
  firstName: ' Jordan ',
  lastName: ' Lee ',
  email: ' jordan@outlet.example ',
  outlet: ' Tech Daily ',
  roleTitle: ' Staff writer ',
  portfolioUrl: ' https://outlet.example/staff/jordan ',
  coverageIntent: 'Cover keynotes and product announcements on the expo floor.',
  datesAttending: ' Day 1–2 ',
};

describe('mediaRegistrationFormSchema (#791)', () => {
  it('trims fields and accepts a valid application', () => {
    const parsed = mediaRegistrationFormSchema.parse(validForm);
    expect(parsed.firstName).toBe('Jordan');
    expect(parsed.lastName).toBe('Lee');
    expect(parsed.email).toBe('jordan@outlet.example');
    expect(parsed.outlet).toBe('Tech Daily');
    expect(parsed.roleTitle).toBe('Staff writer');
    expect(parsed.portfolioUrl).toBe('https://outlet.example/staff/jordan');
    expect(parsed.datesAttending).toBe('Day 1–2');
  });

  it('allows empty portfolio URL', () => {
    const parsed = mediaRegistrationFormSchema.parse({
      ...validForm,
      portfolioUrl: '',
    });
    expect(parsed.portfolioUrl === '' || parsed.portfolioUrl === undefined).toBe(
      true
    );
  });

  it('rejects invalid email', () => {
    const result = mediaRegistrationFormSchema.safeParse({
      ...validForm,
      email: 'not-an-email',
    });
    expect(result.success).toBe(false);
  });

  it('rejects short coverage intent', () => {
    const result = mediaRegistrationFormSchema.safeParse({
      ...validForm,
      coverageIntent: 'too short',
    });
    expect(result.success).toBe(false);
  });

  it('rejects missing required outlet', () => {
    const result = mediaRegistrationFormSchema.safeParse({
      ...validForm,
      outlet: 'x',
    });
    expect(result.success).toBe(false);
  });

  it('rejects unsafe portfolio URL schemes', () => {
    const result = mediaRegistrationFormSchema.safeParse({
      ...validForm,
      portfolioUrl: 'javascript:alert(1)',
    });
    expect(result.success).toBe(false);
  });
});

describe('mediaRegistrationDecisionSchema (#791)', () => {
  it('accepts APPROVED and DENIED with optional notes', () => {
    expect(
      mediaRegistrationDecisionSchema.parse({ status: 'APPROVED' }).status
    ).toBe('APPROVED');
    expect(
      mediaRegistrationDecisionSchema.parse({
        status: 'DENIED',
        reviewNotes: '  incomplete credentials  ',
      }).reviewNotes
    ).toBe('incomplete credentials');
  });

  it('rejects SUBMITTED as a decision target', () => {
    const result = mediaRegistrationDecisionSchema.safeParse({
      status: 'SUBMITTED',
    });
    expect(result.success).toBe(false);
  });
});

describe('assertEligibleMediaTicketType (#792)', () => {
  const eventId = 'event_1';

  it('accepts a $0, isComped ticket type on the same event', () => {
    expect(
      assertEligibleMediaTicketType(
        { eventId, isComped: true, price: 0 },
        eventId
      )
    ).toEqual({ ok: true });
  });

  it('rejects a ticket type from another event', () => {
    const result = assertEligibleMediaTicketType(
      { eventId: 'other', isComped: true, price: 0 },
      eventId
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/invalid for this event/i);
    }
  });

  it('rejects a paid or non-comped ticket type', () => {
    const paid = assertEligibleMediaTicketType(
      { eventId, isComped: false, price: 15000 },
      eventId
    );
    expect(paid.ok).toBe(false);
    if (!paid.ok) {
      expect(paid.error).toMatch(/comped/i);
    }

    const notCompedFree = assertEligibleMediaTicketType(
      { eventId, isComped: false, price: 0 },
      eventId
    );
    expect(notCompedFree.ok).toBe(false);

    const compedButPriced = assertEligibleMediaTicketType(
      { eventId, isComped: true, price: 1 },
      eventId
    );
    expect(compedButPriced.ok).toBe(false);

    expect(assertEligibleMediaTicketType(null, eventId).ok).toBe(false);
  });
});
