/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FIELD_HELP,
  FIELD_HELP_HINT_MAX_LENGTH,
  fieldHelpDescribedById,
  getFieldHelp,
  getFieldHelpLearnMoreHref,
  isFieldHelpKey,
  listFieldHelpEntries,
} from '../../src/lib/field-help';
import {
  getContextualHelpByFeature,
  getManualHrefForFeature,
} from '../../src/lib/contextual-help';

const repoRoot = join(__dirname, '../..');

function sourceOf(...segments: string[]): string {
  return readFileSync(join(repoRoot, ...segments), 'utf8');
}

describe('field help registry', () => {
  it('exposes well-formed entries for every registered key', () => {
    const entries = listFieldHelpEntries();
    expect(entries.length).toBeGreaterThanOrEqual(20);

    for (const { key, entry } of entries) {
      expect(key).toMatch(/^[a-z0-9]+(?:[.-][a-zA-Z0-9]+)+$/);
      expect(typeof entry.hint).toBe('string');
      expect(entry.hint.trim().length).toBeGreaterThan(0);
      expect(entry.hint.length).toBeLessThanOrEqual(FIELD_HELP_HINT_MAX_LENGTH);
      if (entry.learnMoreKey !== undefined) {
        expect(entry.learnMoreKey.length).toBeGreaterThan(0);
        expect(getContextualHelpByFeature(entry.learnMoreKey)).not.toBeNull();
        const manualHref = getManualHrefForFeature(entry.learnMoreKey);
        expect(manualHref).toMatch(/^\/help\/[a-z0-9-]+#[a-z0-9-]+$/);
        expect(getFieldHelpLearnMoreHref(key)).toBe(manualHref);
      }
    }
  });

  it('resolves known learnMore keys to manual deep-links', () => {
    expect(getFieldHelpLearnMoreHref('event-settings.name')).toBe(
      '/help/event-setup#configure-event-details-and-visibility'
    );
    expect(getFieldHelpLearnMoreHref('event-settings.cfpOpen')).toBe(
      '/help/program-operations#understand-how-the-program-workflow-works'
    );
    expect(getFieldHelpLearnMoreHref('register.email')).toBe(
      '/help/attendee#register'
    );
    expect(getFieldHelpLearnMoreHref('event-settings.unknown-field')).toBeNull();
  });

  it('looks up known keys and rejects unknown ones', () => {
    expect(isFieldHelpKey('event-settings.name')).toBe(true);
    expect(getFieldHelp('event-settings.name')?.hint).toContain('Public name');
    expect(isFieldHelpKey('tickets.name')).toBe(true);
    expect(getFieldHelp('register.email')?.learnMoreKey).toBe('public-registration');
    expect(isFieldHelpKey('event-settings.not-a-field')).toBe(false);
    expect(getFieldHelp('event-settings.not-a-field')).toBeNull();
    expect(getFieldHelp('../../secret')).toBeNull();
  });

  it('builds stable, CSS-safe describedby ids', () => {
    expect(fieldHelpDescribedById('event-settings.name')).toBe(
      'field-help-event-settings-name'
    );
    expect(fieldHelpDescribedById('event-settings.totalCapacity')).toBe(
      'field-help-event-settings-totalCapacity'
    );
    expect(fieldHelpDescribedById('cfp-config.trackName')).toBe(
      'field-help-cfp-config-trackName'
    );
  });

  it('covers the phase-1 event settings proof fields', () => {
    const required = [
      'event-settings.name',
      'event-settings.slug',
      'event-settings.status',
      'event-settings.totalCapacity',
      'event-settings.ticketSaleOpen',
      'event-settings.externalTicketUrl',
      'event-settings.cfpOpen',
      'event-settings.cfpCloseDate',
      'event-settings.supportEmail',
    ] as const;

    for (const key of required) {
      expect(FIELD_HELP[key]).toBeDefined();
      expect(FIELD_HELP[key].hint.length).toBeLessThanOrEqual(FIELD_HELP_HINT_MAX_LENGTH);
    }
  });

  it('covers phase-2 high-traffic form fields', () => {
    const required = [
      // Tickets create + transfer config
      'tickets.name',
      'tickets.price',
      'tickets.description',
      'tickets.quantity',
      'tickets.isScholarship',
      'tickets.isComped',
      'tickets.isVirtual',
      'tickets.saleStartsAt',
      'tickets.saleEndsAt',
      'tickets.transfersEnabled',
      'tickets.transferCutoff',
      // CFP config
      'event-settings.scholarshipOpen',
      'cfp-config.trackName',
      'cfp-config.trackDescription',
      'cfp-config.trackColor',
      // Scholarships
      'scholarships.orgName',
      'scholarships.orgQuota',
      'scholarships.orgContactEmail',
      'scholarships.denialDiscountPercent',
      'scholarships.filterStatus',
      'scholarships.filterCategory',
      'scholarships.bulkTicketType',
      // Public register
      'register.firstName',
      'register.lastName',
      'register.email',
      'register.phone',
      'register.smsConsent',
      'register.ticketType',
      'register.discountCode',
      'register.paymentMethod',
    ] as const;

    for (const key of required) {
      expect(FIELD_HELP[key]).toBeDefined();
      expect(FIELD_HELP[key].hint.length).toBeLessThanOrEqual(FIELD_HELP_HINT_MAX_LENGTH);
    }
  });

  it('covers phase-3 always-on sweep fields (#723)', () => {
    const required = [
      'event-settings.description',
      'event-settings.eventFormat',
      'event-settings.eventType',
      'event-settings.timezone',
      'event-settings.visibility',
      'event-settings.access-password',
      'tickets.roleKind',
      'ai-agent.name',
      'ai-agent.greeting',
      'ai-agent.avatarUrl',
      'ai-agent.context',
      'tracking.gaMeasurementId',
      'tracking.metaPixelId',
      'tracking.linkedinPartnerId',
      'tracking.customHeadScripts',
      'profile.avatarUrl',
    ] as const;

    for (const key of required) {
      expect(FIELD_HELP[key]).toBeDefined();
      expect(FIELD_HELP[key].hint.length).toBeLessThanOrEqual(FIELD_HELP_HINT_MAX_LENGTH);
    }
  });

  it('writes sampled hints for end users, not developers', () => {
    const samples = [
      FIELD_HELP['event-settings.timezone'].hint,
      FIELD_HELP['tickets.price'].hint,
      FIELD_HELP['tickets.roleKind'].hint,
      FIELD_HELP['tracking.customHeadScripts'].hint,
      FIELD_HELP['event-settings.access-password'].hint,
    ];
    for (const hint of samples) {
      expect(hint).not.toMatch(/\bIANA\b/);
      expect(hint).not.toMatch(/\bcents\b/i);
      expect(hint).not.toMatch(/\bnoindex\b/i);
      expect(hint).not.toMatch(/\breply-to routing\b/i);
      expect(hint).not.toMatch(/\bone-way hash\b/i);
    }
    expect(FIELD_HELP['event-settings.timezone'].hint).toMatch(/timezone|city zone/i);
    expect(FIELD_HELP['tickets.price'].hint).toMatch(/dollars|price/i);
  });

  it('wires FieldHelp into phase-2 form sources', () => {
    const tickets = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/settings/sections/tickets.tsx'
    );
    const cfp = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/settings/sections/cfp-config.tsx'
    );
    const scholarships = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/scholarships/scholarships-client.tsx'
    );
    const register = sourceOf(
      'src/app/(public)/events/[eventSlug]/register/register-client.tsx'
    );

    expect(tickets).toContain('fieldKey="tickets.name"');
    expect(tickets).toContain('fieldHelpDescribedById(\'tickets.price\')');
    expect(tickets).toContain('fieldKey="tickets.transfersEnabled"');

    expect(cfp).toContain('fieldKey="event-settings.scholarshipOpen"');
    expect(cfp).toContain('fieldKey="cfp-config.trackName"');
    expect(cfp).toContain('fieldHelpDescribedById(\'cfp-config.trackColor\')');

    expect(scholarships).toContain('fieldKey="scholarships.orgName"');
    expect(scholarships).toContain(
      'fieldHelpDescribedById(\'scholarships.denialDiscountPercent\')'
    );
    expect(scholarships).toContain('fieldKey="scholarships.bulkTicketType"');

    expect(register).toContain('fieldKey="register.email"');
    expect(register).toContain('fieldHelpDescribedById(\'register.discountCode\')');
    expect(register).toContain('fieldKey="register.paymentMethod"');
  });

  it('wires FieldHelp into phase-3 form sources and drops always-on help blocks', () => {
    const details = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/settings/sections/event-details.tsx'
    );
    const tickets = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/settings/sections/tickets.tsx'
    );
    const tracking = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/settings/sections/tracking.tsx'
    );
    const ai = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/settings/sections/ai-agent.tsx'
    );
    const visibility = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/settings/sections/visibility.tsx'
    );
    const profile = sourceOf('src/app/(public)/profile/profile-form.tsx');
    const newEvent = sourceOf('src/app/(admin)/organizer/events/new/page.tsx');
    const ticketManager = sourceOf(
      'src/app/(admin)/organizer/events/[slug]/tickets/ticket-types-manager.tsx'
    );

    expect(details).toContain('fieldKey="event-settings.eventType"');
    expect(details).toContain('fieldKey="event-settings.timezone"');
    expect(details).not.toContain('getEventTypeHelpText');
    expect(details).not.toContain('Used in URLs');
    expect(details).not.toContain('IANA timezone');

    expect(tickets).toContain('fieldKey="tickets.roleKind"');
    expect(tickets).not.toContain('new-ticket-sale-window-help');
    expect(tickets).not.toContain('Controls reply-to routing');

    expect(ticketManager).toContain('fieldKey="tickets.tierGroup"');
    expect(ticketManager).not.toContain('ticket-sale-window-help');
    expect(ticketManager).not.toContain('reply-to routing');

    expect(tracking).toContain('fieldKey="tracking.gaMeasurementId"');
    expect(tracking).not.toMatch(/<p className="mt-1 text-xs text-gray-500">\{help\}<\/p>/);

    expect(ai).toContain('fieldKey="ai-agent.name"');
    expect(ai).toContain('fieldKey="ai-agent.context"');
    expect(ai).not.toContain('The name of your AI assistant');

    expect(visibility).toContain('fieldKey="event-settings.visibility"');
    expect(visibility).toContain('fieldKey="event-settings.access-password"');
    expect(visibility).not.toContain('one-way hash');
    expect(visibility).not.toContain('noindex');

    expect(profile).toContain('fieldKey="profile.avatarUrl"');
    expect(profile).not.toContain('avatarUrl-hint');

    expect(newEvent).toContain('fieldKey="event-settings.slug"');
    expect(newEvent).not.toContain('Used in URLs');
  });
});
