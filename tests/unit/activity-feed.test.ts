/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_CATEGORIES,
  activityFilterStorageKey,
  buildActivityHref,
  categoryForEventName,
  mapDomainEventToFeedItem,
  namePrefixesForCategory,
  parseHiddenCategoriesParam,
  serializeHiddenCategories,
  summarizeActivity,
  visibleCategories,
} from '@/lib/activity-feed';

describe('activity feed taxonomy (#790)', () => {
  it('exposes the seven hideable categories (six Mark requested + Projects/#970)', () => {
    expect([...ACTIVITY_CATEGORIES]).toEqual([
      'registration',
      'webinar',
      'media',
      'sponsor',
      'speaker',
      'cfp',
      'project',
    ]);
  });

  it.each([
    ['registration.created', 'registration'],
    ['registration.cancelled', 'registration'],
    ['registration.imported', 'registration'],
    ['checkin.completed', 'registration'],
    ['ticket.refunded', 'registration'],
    ['webinar.registration.imported', 'webinar'],
    ['virtual_registration.created', 'webinar'],
    ['media.application.submitted', 'media'],
    ['media.asset.downloaded', 'media'],
    ['media.access.revoked', 'media'],
    ['announcement.published', 'media'],
    ['sponsor.stage_changed', 'sponsor'],
    ['sponsorship.created', 'sponsor'],
    ['speaker.asset.submitted', 'speaker'],
    ['speaker.slides.uploaded', 'speaker'],
    ['profile.updated', 'speaker'],
    ['cfp.submitted', 'cfp'],
    ['cfp.decided', 'cfp'],
    ['proposal.status_changed', 'cfp'],
    ['project.created', 'project'],
    ['project.task.created', 'project'],
    ['project.task.status_changed', 'project'],
    ['project.task.assigned', 'project'],
  ] as const)('maps %s → %s', (name, category) => {
    expect(categoryForEventName(name)).toBe(category);
  });

  it('ignores non-feed domain events (heartbeat, link checks, schedule logistics)', () => {
    expect(categoryForEventName('app.health.heartbeat')).toBeNull();
    expect(categoryForEventName('link.check.failure')).toBeNull();
    expect(categoryForEventName('session.time_changed')).toBeNull();
    expect(categoryForEventName('session.room_changed')).toBeNull();
    expect(categoryForEventName('')).toBeNull();
  });

  it('prefixes for each category cover the mapped names', () => {
    for (const cat of ACTIVITY_CATEGORIES) {
      const prefixes = namePrefixesForCategory(cat);
      expect(prefixes.length).toBeGreaterThan(0);
      for (const p of prefixes) {
        expect(p.length).toBeGreaterThan(0);
      }
    }
  });

  it('parses and serializes hide query params stably', () => {
    expect(parseHiddenCategoriesParam('registration,webinar,nope')).toEqual([
      'registration',
      'webinar',
    ]);
    expect(parseHiddenCategoriesParam(['cfp', 'media,cfp'])).toEqual([
      'cfp',
      'media',
    ]);
    expect(serializeHiddenCategories(['cfp', 'registration', 'cfp'])).toBe(
      'registration,cfp'
    );
    expect(visibleCategories(['registration', 'media'])).toEqual([
      'webinar',
      'sponsor',
      'speaker',
      'cfp',
      'project',
    ]);
  });

  it('builds per-organizer storage keys without colliding across users', () => {
    expect(activityFilterStorageKey('user_abc')).toBe(
      'cos.activity.hiddenCategories.v1:user_abc'
    );
    expect(activityFilterStorageKey('user_abc')).not.toBe(
      activityFilterStorageKey('user_xyz')
    );
  });

  it('prefers payload.summary and falls back to name + subject fields', () => {
    expect(
      summarizeActivity('registration.created', {
        summary: 'Ada Lovelace registered',
      })
    ).toBe('Ada Lovelace registered');
    expect(
      summarizeActivity('sponsor.stage_changed', {
        companyName: 'Acme AI',
      })
    ).toMatch(/Acme AI/);
    expect(summarizeActivity('cfp.submitted', {})).toMatch(/Cfp/i);
  });

  it('links rows to the underlying organizer section', () => {
    expect(
      buildActivityHref('demo', 'registration', {
        email: 'ada@example.com',
      })
    ).toBe('/organizer/events/demo/registrations?search=ada%40example.com');

    expect(
      buildActivityHref('demo', 'cfp', { submissionId: 'sub_1' })
    ).toBe('/organizer/events/demo/cfp?submissionId=sub_1');

    expect(
      buildActivityHref('demo', 'speaker', { sessionId: 'ses_1' })
    ).toBe('/organizer/events/demo/schedule?sessionId=ses_1');

    expect(
      buildActivityHref('demo', 'webinar', { sessionId: 'vs_1' })
    ).toBe('/organizer/events/demo/virtual#session-vs_1');

    expect(
      buildActivityHref('demo', 'sponsor', {
        href: '/organizer/events/demo/sponsorship?sponsorId=x',
      })
    ).toBe('/organizer/events/demo/sponsorship?sponsorId=x');

    // Reject off-site URLs from payload.href
    expect(
      buildActivityHref('demo', 'media', {
        href: 'https://evil.example/phish',
      })
    ).toBe('/organizer/events/demo/activity');

    expect(buildActivityHref('demo', 'project', {})).toBe(
      '/organizer/events/demo/projects'
    );
    expect(
      buildActivityHref('demo', 'project', { projectId: 'proj_1' })
    ).toBe('/organizer/events/demo/projects/proj_1');
    expect(
      buildActivityHref('demo', 'project', {
        projectId: 'proj_1',
        taskId: 'task_1',
      })
    ).toBe('/organizer/events/demo/projects/proj_1?taskId=task_1');
  });

  it('maps a DomainEvent row into a serializable feed item', () => {
    const item = mapDomainEventToFeedItem({
      id: 'evt_1',
      name: 'registration.created',
      payload: {
        summary: 'Grace Hopper registered',
        email: 'grace@example.com',
      },
      actorType: 'SYSTEM',
      actorId: null,
      createdAt: new Date('2026-07-27T12:00:00.000Z'),
      eventSlug: 'ata-2026',
    });
    expect(item).toMatchObject({
      id: 'evt_1',
      category: 'registration',
      categoryLabel: 'Registration',
      summary: 'Grace Hopper registered',
      actorType: 'SYSTEM',
      createdAt: '2026-07-27T12:00:00.000Z',
    });
    expect(item?.href).toContain('/registrations?search=');
  });

  it('drops uncategorized domain events from the feed map', () => {
    expect(
      mapDomainEventToFeedItem({
        id: 'hb',
        name: 'app.health.heartbeat',
        payload: {},
        actorType: 'SYSTEM',
        actorId: null,
        createdAt: new Date(),
        eventSlug: 'demo',
      })
    ).toBeNull();
  });
});
