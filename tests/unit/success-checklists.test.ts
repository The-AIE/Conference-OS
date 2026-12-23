/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { describe, expect, it } from 'vitest';
import {
  buildAttendeeSuccessChecklist,
  buildSpeakerSuccessChecklist,
  buildSponsorSuccessChecklist,
  buildOrganizerSuccessChecklist,
  buildSuccessChecklistForRole,
  computeChecklistProgress,
  morningBriefRoleToSuccessRole,
  type AttendeeSuccessInput,
  type SpeakerSuccessInput,
  type SponsorSuccessInput,
  type OrganizerSuccessInput,
  type SuccessChecklistItem,
} from '../../src/lib/success-checklists';

const completeProfile = {
  bio: 'I build conference tooling for organizers and speakers.',
  workplace: 'Acme',
  jobTitle: 'Engineer',
  city: 'Example City',
  state: 'NC',
};

const incompleteProfile = {
  bio: '',
  workplace: '',
  jobTitle: '',
  city: '',
  state: '',
};

function byId(items: SuccessChecklistItem[]) {
  return Object.fromEntries(items.map((i) => [i.id, i]));
}

function attendeeBase(
  overrides: Partial<AttendeeSuccessInput> = {}
): AttendeeSuccessInput {
  return {
    eventSlug: 'example-conf-2026',
    registrationId: 'reg_1',
    profile: incompleteProfile,
    registration: {
      status: 'CONFIRMED',
      emailVerifiedAt: null,
      phoneVerifiedAt: null,
      phone: null,
      smsConsent: false,
      checkInAt: null,
    },
    activeSessionSignupCount: 0,
    hasCapacityLimitedSessions: true,
    directoryEnabled: true,
    directoryVisible: false,
    hasEventUpdatesEmailOptIn: false,
    hasEventReview: false,
    ...overrides,
  };
}

function speakerBase(
  overrides: Partial<SpeakerSuccessInput> = {}
): SpeakerSuccessInput {
  return {
    eventSlug: 'example-conf-2026',
    cfp: {
      status: 'ACCEPTED',
      bio: null,
      photoUrl: null,
      slidesUrl: null,
      avNeeds: null,
      sessionId: null,
    },
    session: null,
    ...overrides,
  };
}

function sponsorBase(
  overrides: Partial<SponsorSuccessInput> = {}
): SponsorSuccessInput {
  return {
    eventSponsorId: 'es_1',
    eventSlug: 'example-conf-2026',
    sponsor: { companyName: 'Acme Corp', logoUrl: null },
    eventSponsorLogoUrl: null,
    booths: [],
    virtualBooth: null,
    benefitCount: 3,
    benefitsCompletedCount: 0,
    ...overrides,
  };
}

const cleanRequiredLegalDocuments = [
  { docType: 'TERMS' as const, isPublished: true, body: 'Example Conf Terms of Service.' },
  { docType: 'PRIVACY' as const, isPublished: true, body: 'Example Conf Privacy Policy.' },
  {
    docType: 'REFUNDS' as const,
    isPublished: true,
    body: 'Full refunds until 30 days before the event.',
  },
];

function organizerBase(
  overrides: Partial<OrganizerSuccessInput> = {}
): OrganizerSuccessInput {
  return {
    eventSlug: 'example-conf-2026',
    event: {
      status: 'DRAFT',
      scheduleStatus: 'DRAFT',
      cfpOpen: false,
      cfpCloseDate: null,
    },
    ticketTypeCount: 0,
    cfpReviewerCount: 0,
    cfpSubmissionCount: 0,
    broadcastCount: 0,
    checkInCount: 0,
    eventReviewCount: 0,
    ...overrides,
  };
}

describe('computeChecklistProgress', () => {
  it('returns 50 when 2 of 4 required items are done', () => {
    const items: SuccessChecklistItem[] = [
      {
        id: 'a',
        title: 'A',
        description: '',
        href: '/',
        phase: 'before',
        done: true,
        optional: false,
      },
      {
        id: 'b',
        title: 'B',
        description: '',
        href: '/',
        phase: 'before',
        done: true,
        optional: false,
      },
      {
        id: 'c',
        title: 'C',
        description: '',
        href: '/',
        phase: 'during',
        done: false,
        optional: false,
      },
      {
        id: 'd',
        title: 'D',
        description: '',
        href: '/',
        phase: 'after',
        done: false,
        optional: false,
      },
      {
        id: 'opt',
        title: 'Opt',
        description: '',
        href: '/',
        phase: 'before',
        done: true,
        optional: true,
      },
    ];
    const progress = computeChecklistProgress(items);
    expect(progress.requiredTotal).toBe(4);
    expect(progress.requiredDone).toBe(2);
    expect(progress.progressPercent).toBe(50);
    expect(progress.allRequiredDone).toBe(false);
  });

  it('returns 100 when there are no required items', () => {
    const items: SuccessChecklistItem[] = [
      {
        id: 'opt',
        title: 'Opt',
        description: '',
        href: '/',
        phase: 'before',
        done: false,
        optional: true,
      },
    ];
    expect(computeChecklistProgress(items).progressPercent).toBe(100);
  });
});

describe('morningBriefRoleToSuccessRole', () => {
  it('maps organizer/speaker/sponsor/attendee and skips other roles', () => {
    expect(morningBriefRoleToSuccessRole('organizer')).toBe('organizer');
    expect(morningBriefRoleToSuccessRole('speaker')).toBe('speaker');
    expect(morningBriefRoleToSuccessRole('sponsor')).toBe('sponsor');
    expect(morningBriefRoleToSuccessRole('attendee')).toBe('attendee');
    expect(morningBriefRoleToSuccessRole('reviewer')).toBeNull();
    expect(morningBriefRoleToSuccessRole('volunteer')).toBeNull();
    expect(morningBriefRoleToSuccessRole('vendor')).toBeNull();
  });
});

describe('buildAttendeeSuccessChecklist', () => {
  it('flips has_ticket when status is CONFIRMED or CHECKED_IN', () => {
    const pending = buildAttendeeSuccessChecklist(
      attendeeBase({
        registration: {
          status: 'PENDING',
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
          phone: null,
          smsConsent: false,
          checkInAt: null,
        },
      })
    );
    expect(byId(pending.items).has_ticket?.done).toBe(false);

    const confirmed = buildAttendeeSuccessChecklist(attendeeBase());
    expect(byId(confirmed.items).has_ticket?.done).toBe(true);
    expect(byId(confirmed.items).has_ticket?.phase).toBe('before');

    const checkedIn = buildAttendeeSuccessChecklist(
      attendeeBase({
        registration: {
          status: 'CHECKED_IN',
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
          phone: null,
          smsConsent: false,
          checkInAt: new Date(),
        },
      })
    );
    expect(byId(checkedIn.items).has_ticket?.done).toBe(true);
  });

  it('flips complete_profile, verify_email, and check_in from input state', () => {
    const incomplete = buildAttendeeSuccessChecklist(attendeeBase());
    const map = byId(incomplete.items);
    expect(map.complete_profile?.done).toBe(false);
    expect(map.verify_email?.done).toBe(false);
    expect(map.check_in?.done).toBe(false);
    expect(map.check_in?.phase).toBe('during');
    expect(map.submit_event_review?.phase).toBe('after');
    expect(map.submit_event_review?.done).toBe(false);

    const complete = buildAttendeeSuccessChecklist(
      attendeeBase({
        profile: completeProfile,
        registration: {
          status: 'CONFIRMED',
          emailVerifiedAt: new Date('2026-07-01'),
          phoneVerifiedAt: null,
          phone: null,
          smsConsent: false,
          checkInAt: new Date('2026-10-01'),
        },
        hasEventReview: true,
      })
    );
    const done = byId(complete.items);
    expect(done.complete_profile?.done).toBe(true);
    expect(done.verify_email?.done).toBe(true);
    expect(done.check_in?.done).toBe(true);
    expect(done.submit_event_review?.done).toBe(true);
  });

  it('omits verify_phone without phone+smsConsent and includes when both set', () => {
    const noPhone = buildAttendeeSuccessChecklist(attendeeBase());
    expect(byId(noPhone.items).verify_phone).toBeUndefined();

    const phoneNoConsent = buildAttendeeSuccessChecklist(
      attendeeBase({
        registration: {
          status: 'CONFIRMED',
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
          phone: '+15551234567',
          smsConsent: false,
          checkInAt: null,
        },
      })
    );
    expect(byId(phoneNoConsent.items).verify_phone).toBeUndefined();

    const phoneAndConsent = buildAttendeeSuccessChecklist(
      attendeeBase({
        registration: {
          status: 'CONFIRMED',
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
          phone: '+15551234567',
          smsConsent: true,
          checkInAt: null,
        },
      })
    );
    expect(byId(phoneAndConsent.items).verify_phone?.done).toBe(false);

    const verified = buildAttendeeSuccessChecklist(
      attendeeBase({
        registration: {
          status: 'CONFIRMED',
          emailVerifiedAt: null,
          phoneVerifiedAt: new Date(),
          phone: '+15551234567',
          smsConsent: true,
          checkInAt: null,
        },
      })
    );
    expect(byId(verified.items).verify_phone?.done).toBe(true);
  });

  it('treats build_agenda as required when capacity sessions exist', () => {
    const empty = buildAttendeeSuccessChecklist(attendeeBase());
    expect(byId(empty.items).build_agenda?.done).toBe(false);
    expect(byId(empty.items).build_agenda?.optional).toBe(false);
    expect(byId(empty.items).build_agenda?.href).toContain('/schedule');

    const reserved = buildAttendeeSuccessChecklist(
      attendeeBase({ activeSessionSignupCount: 2 })
    );
    expect(byId(reserved.items).build_agenda?.done).toBe(true);
    expect(byId(reserved.items).build_agenda?.href).toContain('/me/agenda');
  });

  it('makes browse-schedule optional when no capacity-limited sessions', () => {
    const checklist = buildAttendeeSuccessChecklist(
      attendeeBase({ hasCapacityLimitedSessions: false })
    );
    expect(byId(checklist.items).build_agenda?.optional).toBe(true);
    expect(byId(checklist.items).build_agenda?.title).toMatch(/browse/i);
  });

  it('omits join_directory when directory feature is off', () => {
    const off = buildAttendeeSuccessChecklist(
      attendeeBase({ directoryEnabled: false })
    );
    expect(byId(off.items).join_directory).toBeUndefined();

    const onHidden = buildAttendeeSuccessChecklist(
      attendeeBase({ directoryEnabled: true, directoryVisible: false })
    );
    expect(byId(onHidden.items).join_directory?.done).toBe(false);

    const onVisible = buildAttendeeSuccessChecklist(
      attendeeBase({ directoryEnabled: true, directoryVisible: true })
    );
    expect(byId(onVisible.items).join_directory?.done).toBe(true);
  });

  it('marks alert_prefs done via email opt-in OR smsConsent', () => {
    const neither = buildAttendeeSuccessChecklist(attendeeBase());
    expect(byId(neither.items).alert_prefs?.done).toBe(false);

    const email = buildAttendeeSuccessChecklist(
      attendeeBase({ hasEventUpdatesEmailOptIn: true })
    );
    expect(byId(email.items).alert_prefs?.done).toBe(true);

    const sms = buildAttendeeSuccessChecklist(
      attendeeBase({
        registration: {
          status: 'CONFIRMED',
          emailVerifiedAt: null,
          phoneVerifiedAt: null,
          phone: null,
          smsConsent: true,
          checkInAt: null,
        },
      })
    );
    expect(byId(sms.items).alert_prefs?.done).toBe(true);
  });

  it('uses real registration confirmation hrefs when registrationId is set', () => {
    const checklist = buildAttendeeSuccessChecklist(attendeeBase());
    expect(byId(checklist.items).verify_email?.href).toContain(
      'registrationId=reg_1'
    );
  });
});

describe('buildSpeakerSuccessChecklist', () => {
  it('flips confirm_participation only when status is CONFIRMED', () => {
    const accepted = buildSpeakerSuccessChecklist(speakerBase());
    expect(byId(accepted.items).confirm_participation?.done).toBe(false);
    expect(byId(accepted.items).confirm_participation?.phase).toBe('before');

    const confirmed = buildSpeakerSuccessChecklist(
      speakerBase({
        cfp: {
          status: 'CONFIRMED',
          bio: null,
          photoUrl: null,
          slidesUrl: null,
          avNeeds: null,
          sessionId: null,
        },
      })
    );
    expect(byId(confirmed.items).confirm_participation?.done).toBe(true);
  });

  it('flips bio, photo, slides, av from cfp and session fields', () => {
    const empty = buildSpeakerSuccessChecklist(speakerBase());
    const m = byId(empty.items);
    expect(m.submit_bio?.done).toBe(false);
    expect(m.submit_photo?.done).toBe(false);
    expect(m.upload_slides?.done).toBe(false);
    expect(m.av_needs?.done).toBe(false);
    expect(m.session_scheduled?.done).toBe(false);
    expect(m.session_scheduled?.phase).toBe('during');

    // Slides may come from session when CFP lacks them.
    const slidesFromSession = buildSpeakerSuccessChecklist(
      speakerBase({
        cfp: {
          status: 'CONFIRMED',
          bio: 'Speaker bio text',
          photoUrl: 'https://cdn.example/photo.jpg',
          slidesUrl: null,
          avNeeds: 'HDMI laptop',
          sessionId: 'sess_1',
        },
        session: {
          startTime: new Date('2026-10-01T15:00:00Z'),
          slidesUrl: 'https://cdn.example/deck.pdf',
        },
      })
    );
    const d = byId(slidesFromSession.items);
    expect(d.submit_bio?.done).toBe(true);
    expect(d.submit_photo?.done).toBe(true);
    expect(d.upload_slides?.done).toBe(true);
    expect(d.av_needs?.done).toBe(true);
    expect(d.session_scheduled?.done).toBe(true);
  });

  it('does not include after-phase items (no reliable post-talk signal)', () => {
    const checklist = buildSpeakerSuccessChecklist(speakerBase());
    expect(checklist.items.every((i) => i.phase !== 'after')).toBe(true);
  });

  it('adds an optional public share kit without changing required progress', () => {
    const hidden = buildSpeakerSuccessChecklist(speakerBase());
    const shown = buildSpeakerSuccessChecklist(
      speakerBase({
        publicShareKitHref: '/events/example-conf-2026/speakers/sess_1/share',
      })
    );
    expect(byId(hidden.items).share_kit).toBeUndefined();
    expect(byId(shown.items).share_kit).toMatchObject({
      href: '/events/example-conf-2026/speakers/sess_1/share',
      optional: true,
      done: false,
    });
    expect(shown.requiredTotal).toBe(hidden.requiredTotal);
    expect(shown.requiredDone).toBe(hidden.requiredDone);
    expect(shown.progressPercent).toBe(hidden.progressPercent);
  });
});

describe('buildSponsorSuccessChecklist', () => {
  it('flips company_profile when name and logo are present', () => {
    const noLogo = buildSponsorSuccessChecklist(sponsorBase());
    expect(byId(noLogo.items).company_profile?.done).toBe(false);

    const withSponsorLogo = buildSponsorSuccessChecklist(
      sponsorBase({
        sponsor: { companyName: 'Acme Corp', logoUrl: 'https://cdn/logo.png' },
      })
    );
    expect(byId(withSponsorLogo.items).company_profile?.done).toBe(true);

    const withEsLogo = buildSponsorSuccessChecklist(
      sponsorBase({
        eventSponsorLogoUrl: 'https://cdn/es-logo.png',
      })
    );
    expect(byId(withEsLogo.items).company_profile?.done).toBe(true);
  });

  it('flips booth_assigned only for ASSIGNED booth status', () => {
    const held = buildSponsorSuccessChecklist(
      sponsorBase({ booths: [{ status: 'HELD' }] })
    );
    expect(byId(held.items).booth_assigned?.done).toBe(false);

    const assigned = buildSponsorSuccessChecklist(
      sponsorBase({ booths: [{ status: 'ASSIGNED' }] })
    );
    expect(byId(assigned.items).booth_assigned?.done).toBe(true);
  });

  it('flips virtual_booth from headline, body, or assets', () => {
    const empty = buildSponsorSuccessChecklist(sponsorBase());
    expect(byId(empty.items).virtual_booth?.done).toBe(false);

    const headline = buildSponsorSuccessChecklist(
      sponsorBase({
        virtualBooth: { headline: 'Visit us', body: null, assetCount: 0 },
      })
    );
    expect(byId(headline.items).virtual_booth?.done).toBe(true);

    const assets = buildSponsorSuccessChecklist(
      sponsorBase({
        virtualBooth: { headline: null, body: null, assetCount: 2 },
      })
    );
    expect(byId(assets.items).virtual_booth?.done).toBe(true);
  });

  it('omits benefits items when benefitCount is zero', () => {
    const none = buildSponsorSuccessChecklist(
      sponsorBase({ benefitCount: 0, benefitsCompletedCount: 0 })
    );
    expect(byId(none.items).benefits_started).toBeUndefined();
    expect(byId(none.items).benefits_fulfilled).toBeUndefined();

    const partial = buildSponsorSuccessChecklist(
      sponsorBase({ benefitCount: 4, benefitsCompletedCount: 1 })
    );
    expect(byId(partial.items).benefits_started?.done).toBe(true);
    expect(byId(partial.items).benefits_started?.phase).toBe('before');
    expect(byId(partial.items).benefits_fulfilled?.done).toBe(false);
    expect(byId(partial.items).benefits_fulfilled?.phase).toBe('during');

    const all = buildSponsorSuccessChecklist(
      sponsorBase({ benefitCount: 4, benefitsCompletedCount: 4 })
    );
    expect(byId(all.items).benefits_fulfilled?.done).toBe(true);
  });

  it('does not invent after-phase ROI items', () => {
    const checklist = buildSponsorSuccessChecklist(sponsorBase());
    expect(checklist.items.every((i) => i.phase !== 'after')).toBe(true);
  });
});

describe('buildOrganizerSuccessChecklist', () => {
  it('flips configure_tickets, publish_event, schedule from counters', () => {
    const empty = buildOrganizerSuccessChecklist(organizerBase());
    const m = byId(empty.items);
    expect(m.configure_tickets?.done).toBe(false);
    expect(m.legal_documents_ready?.done).toBe(false);
    expect(m.publish_event?.done).toBe(false);
    expect(m.schedule_published?.done).toBe(false);
    expect(m.cfp_configured?.done).toBe(false);
    expect(m.has_broadcast?.done).toBe(false);
    expect(m.has_checkins?.done).toBe(false);
    expect(m.has_event_reviews?.done).toBe(false);
    expect(m.has_checkins?.phase).toBe('during');
    expect(m.has_event_reviews?.phase).toBe('after');

    const ready = buildOrganizerSuccessChecklist(
      organizerBase({
        event: {
          status: 'PUBLISHED',
          scheduleStatus: 'PUBLISHED',
          cfpOpen: true,
          cfpCloseDate: null,
        },
        ticketTypeCount: 2,
        cfpReviewerCount: 0,
        broadcastCount: 1,
        checkInCount: 5,
        eventReviewCount: 3,
        legalDocuments: cleanRequiredLegalDocuments,
      })
    );
    const d = byId(ready.items);
    expect(d.configure_tickets?.done).toBe(true);
    expect(d.publish_event?.done).toBe(true);
    expect(d.schedule_published?.done).toBe(true);
    expect(d.cfp_configured?.done).toBe(true);
    expect(d.has_broadcast?.done).toBe(true);
    expect(d.has_checkins?.done).toBe(true);
    expect(d.has_event_reviews?.done).toBe(true);
    expect(d.legal_documents_ready?.done).toBe(true);
  });

  it('treats cfp_configured true when reviewers or submissions exist even if closed', () => {
    const withReviewer = buildOrganizerSuccessChecklist(
      organizerBase({ cfpReviewerCount: 1 })
    );
    expect(byId(withReviewer.items).cfp_configured?.done).toBe(true);

    const withSubmission = buildOrganizerSuccessChecklist(
      organizerBase({ cfpSubmissionCount: 3 })
    );
    expect(byId(withSubmission.items).cfp_configured?.done).toBe(true);

    const withCloseDate = buildOrganizerSuccessChecklist(
      organizerBase({
        event: {
          status: 'DRAFT',
          scheduleStatus: null,
          cfpOpen: false,
          cfpCloseDate: new Date('2026-06-01'),
        },
      })
    );
    expect(byId(withCloseDate.items).cfp_configured?.done).toBe(true);
  });

  it('links to real organizer routes', () => {
    const checklist = buildOrganizerSuccessChecklist(organizerBase());
    const m = byId(checklist.items);
    expect(m.configure_tickets?.href).toBe(
      '/organizer/events/example-conf-2026/tickets'
    );
    expect(m.has_broadcast?.href).toBe(
      '/organizer/events/example-conf-2026/messaging'
    );
    expect(m.has_checkins?.href).toBe(
      '/organizer/events/example-conf-2026/checkin'
    );
    expect(m.legal_documents_ready?.href).toBe('/organizer/legal');
  });

  it('treats legal_documents_ready as incomplete when no legal documents exist', () => {
    const checklist = buildOrganizerSuccessChecklist(organizerBase());
    const item = byId(checklist.items).legal_documents_ready;
    expect(item).toBeDefined();
    expect(item?.done).toBe(false);
    expect(item?.optional).toBe(false);
    expect(item?.description).toMatch(/placeholder legal pages/);
  });

  it('treats legal_documents_ready as incomplete when a required document is unpublished', () => {
    const checklist = buildOrganizerSuccessChecklist(
      organizerBase({
        legalDocuments: [
          { docType: 'TERMS', isPublished: true, body: 'Example Conf terms.' },
          { docType: 'PRIVACY', isPublished: false, body: 'Draft privacy text.' },
          { docType: 'REFUNDS', isPublished: true, body: 'Refunds until 30 days out.' },
        ],
      })
    );
    const item = byId(checklist.items).legal_documents_ready;
    expect(item?.done).toBe(false);
    expect(item?.description).toMatch(/Privacy Policy/);
    expect(item?.description).toMatch(/draft or empty/i);
  });

  it('treats legal_documents_ready as incomplete when a required document is the unmodified fallback template', () => {
    const checklist = buildOrganizerSuccessChecklist(
      organizerBase({
        legalDocuments: [
          {
            docType: 'TERMS',
            isPublished: true,
            body: 'These Terms are a template. Have counsel adapt this document.',
          },
          { docType: 'PRIVACY', isPublished: true, body: 'Example Conf privacy policy.' },
          { docType: 'REFUNDS', isPublished: true, body: 'Refunds until 30 days out.' },
        ],
      })
    );
    const item = byId(checklist.items).legal_documents_ready;
    expect(item?.done).toBe(false);
    expect(item?.description).toMatch(/ConferenceOS template/);
    expect(item?.description).toMatch(/Terms of Service/);
  });

  it('treats legal_documents_ready as incomplete when a required document contains an unreplaced [PLACEHOLDER]', () => {
    const checklist = buildOrganizerSuccessChecklist(
      organizerBase({
        legalDocuments: [
          { docType: 'TERMS', isPublished: true, body: 'Example Conf terms.' },
          {
            docType: 'PRIVACY',
            isPublished: true,
            body: 'This policy applies to [ORGANISATION NAME].',
          },
          { docType: 'REFUNDS', isPublished: true, body: 'Refunds until 30 days out.' },
        ],
      })
    );
    const item = byId(checklist.items).legal_documents_ready;
    expect(item?.done).toBe(false);
    expect(item?.description).toContain('[ORGANISATION NAME]');
    expect(item?.description).toMatch(/Privacy Policy/);
  });

  it('treats legal_documents_ready as complete when required documents are published and clean', () => {
    const checklist = buildOrganizerSuccessChecklist(
      organizerBase({ legalDocuments: cleanRequiredLegalDocuments })
    );
    const item = byId(checklist.items).legal_documents_ready;
    expect(item?.done).toBe(true);
    expect(item?.description).toMatch(/without unreplaced placeholders/);
  });

  it('places legal_documents_ready in the before phase with existing go-live items', () => {
    const checklist = buildOrganizerSuccessChecklist(organizerBase());
    const beforeIds = checklist.items
      .filter((i) => i.phase === 'before')
      .map((i) => i.id);
    expect(beforeIds).toEqual(
      expect.arrayContaining([
        'configure_tickets',
        'legal_documents_ready',
        'publish_event',
        'cfp_configured',
        'schedule_published',
        'has_broadcast',
      ])
    );
    expect(byId(checklist.items).legal_documents_ready?.phase).toBe('before');
  });
});

describe('buildSuccessChecklistForRole dispatcher', () => {
  it('returns the matching role checklist from the input bag', () => {
    const checklist = buildSuccessChecklistForRole('sponsor', {
      attendee: attendeeBase(),
      speaker: speakerBase(),
      sponsor: sponsorBase({
        sponsor: { companyName: 'Acme', logoUrl: 'https://x/logo.png' },
        booths: [{ status: 'ASSIGNED' }],
        benefitCount: 0,
      }),
      organizer: organizerBase(),
    });
    expect(checklist.role).toBe('sponsor');
    expect(byId(checklist.items).booth_assigned?.done).toBe(true);
    expect(byId(checklist.items).company_profile?.done).toBe(true);
  });
});
