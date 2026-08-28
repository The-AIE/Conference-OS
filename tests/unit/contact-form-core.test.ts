/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import {
  buildContactEmailBodies,
  buildContactOrganizerNotification,
  CONTACT_CATEGORIES,
  contactQueueSlug,
  contactSubject,
  isContactCategory,
} from '@/lib/contact-form-core';

describe('contact-form-core (#1123)', () => {
  it('exports the five issue categories in order', () => {
    expect([...CONTACT_CATEGORIES]).toEqual([
      'General',
      'Sponsor',
      'Speak',
      'Volunteer',
      'Partner',
    ]);
  });

  it('accepts only allowlisted categories', () => {
    expect(isContactCategory('Sponsor')).toBe(true);
    expect(isContactCategory('sponsor')).toBe(false);
    expect(isContactCategory('Sales')).toBe(false);
    expect(isContactCategory(null)).toBe(false);
  });

  it('maps categories to the fixed support queue slugs', () => {
    expect(
      CONTACT_CATEGORIES.map((category) => contactQueueSlug(category)),
    ).toEqual(['general', 'sponsors', 'speakers', 'general', 'partners']);
  });

  it('builds a triage-friendly subject line', () => {
    expect(contactSubject({ category: 'Speak', orgName: 'All Things AI' })).toBe(
      '[Contact · Speak] All Things AI',
    );
    expect(contactSubject({ category: 'General' })).toBe(
      '[Contact · General] Website',
    );
  });

  it('escapes visitor-controlled HTML in the body', () => {
    const { html, text, subject } = buildContactEmailBodies({
      category: 'Partner',
      visitorEmail: 'a@example.com',
      visitorName: '<script>x</script>',
      message: 'Hello <b>there</b>',
      orgName: 'Test Org',
    });
    expect(subject).toBe('[Contact · Partner] Test Org');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).toContain('Hello &lt;b&gt;there&lt;/b&gt;');
    expect(html).not.toContain('<script>');
    expect(text).toContain('Category: Partner');
    expect(text).toContain('a@example.com');
    expect(text).toContain('Hello <b>there</b>');
  });

  it('builds a case-token notification that directs replies to the support UI', () => {
    const result = buildContactOrganizerNotification({
      category: 'Sponsor',
      visitorEmail: 'ada@example.com',
      visitorName: 'Ada',
      message: 'Sponsorship question',
      orgName: 'All Things AI',
      caseNumber: 42,
      caseUrl:
        'https://events.example/organizer/events/ata/support/cases/case-42?x=<unsafe>',
    });

    expect(result.subject).toBe('[CASE-42] [Contact · Sponsor] All Things AI');
    expect(result.text).toContain(
      'Open [CASE-42] in the support desk to reply',
    );
    expect(result.html).toContain(
      'Open [CASE-42] in the support desk to reply',
    );
    expect(result.html).toContain('?x=&lt;unsafe&gt;');
    expect(result.text).not.toContain('Reply directly');
    expect(result.html).not.toContain('Reply directly');
  });
});
