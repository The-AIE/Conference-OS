/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/components/field-help', () => ({
  FieldHelp: () => null,
  fieldHelpDescribedById: () => undefined,
}));
vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/support/actions',
  () => ({
    addSupportCaseNoteAction: vi.fn(),
    addSupportCaseParticipantAction: vi.fn(),
    createRoutingRuleAction: vi.fn(),
    createSupportQueueAction: vi.fn(),
    deleteRoutingRuleAction: vi.fn(),
    deleteSupportQueueAction: vi.fn(),
    ensureDefaultQueuesAction: vi.fn(),
    heartbeatSupportCasePresenceAction: vi.fn(),
    moveSupportCaseQueueAction: vi.fn(),
    transferSupportCaseEventAction: vi.fn(),
    removeSupportCaseParticipantAction: vi.fn(),
    replyToSupportCaseAction: vi.fn(),
    setQueueAutoAckAction: vi.fn(),
    setQueueCsatEnabledAction: vi.fn(),
    setSupportCaseTagsAction: vi.fn(),
    snoozeSupportCaseAction: vi.fn(),
    updateRoutingRuleAction: vi.fn(),
    updateSupportCaseAssigneeAction: vi.fn(),
    updateSupportCasePriorityAction: vi.fn(),
    updateSupportCaseStatusAction: vi.fn(),
    updateSupportQueueAction: vi.fn(),
  }),
);

import SupportSettingsClient from '../../src/app/(admin)/organizer/events/[slug]/support/settings/settings-client';
import CaseDetailClient from '../../src/app/(admin)/organizer/events/[slug]/support/cases/[caseId]/case-detail-client';

describe('support default and case priority controls (#1602)', () => {
  it('renders editable queue defaults for existing and new queues', () => {
    const html = renderToStaticMarkup(
      createElement(SupportSettingsClient, {
        slug: 'ata',
        queues: [
          {
            id: 'queue-1',
            name: 'General',
            slug: 'general',
            inboundAddress: null,
            slaMinutes: 60,
            defaultPriority: 'NORMAL',
            isDefault: true,
            sortOrder: 10,
            caseCount: 2,
            csatEnabled: false,
            autoAckEnabled: false,
            autoAckTemplate: '',
          },
        ],
        rules: [],
      }),
    );

    expect(html).toContain('aria-label="Default priority for General"');
    expect(html).toContain('aria-label="Default priority for new queue"');
    expect(html).toContain('value="NORMAL" selected=""');
    expect(html).toContain('value="LOW"');
    expect(html).toContain('value="HIGH"');
    expect(html).toContain('value="URGENT"');
    expect(html).toContain('Future cases only; existing priorities stay unchanged.');

    const descriptionIds = Array.from(
      html.matchAll(/aria-describedby="([^"]+)"/g),
      (match) => match[1],
    );
    expect(descriptionIds).toHaveLength(2);
    expect(new Set(descriptionIds).size).toBe(2);
    for (const descriptionId of descriptionIds) {
      expect(html).toContain(`id="${descriptionId}"`);
    }
  });

  it('keeps the case-detail priority control with all canonical values', () => {
    const html = renderToStaticMarkup(
      createElement(CaseDetailClient, {
        slug: 'ata',
        caseId: 'case-1',
        status: 'OPEN',
        priority: 'URGENT',
        assigneeClerkId: null,
        queueId: 'queue-1',
        messages: [],
        notes: [],
        participants: [],
        members: [],
        queues: [{ id: 'queue-1', name: 'General' }],
        currentClerkId: null,
        tags: [],
        snoozedUntil: null,
      }),
    );

    expect(html).toContain('aria-label="Case priority"');
    expect(html).toContain('value="URGENT" selected=""');
    for (const priority of ['LOW', 'NORMAL', 'HIGH', 'URGENT']) {
      expect(html).toContain(`value="${priority}"`);
    }
  });

  it('renders a two-step Move to event selector targeting the destination Sponsors queue', () => {
    const html = renderToStaticMarkup(
      createElement(CaseDetailClient, {
        slug: 'ata-2025',
        caseId: 'case-1',
        status: 'OPEN',
        priority: 'HIGH',
        assigneeClerkId: null,
        queueId: 'queue-1',
        messages: [],
        notes: [],
        participants: [],
        members: [],
        queues: [{ id: 'queue-1', name: 'Sponsors' }],
        transferEvents: [
          {
            id: 'evt-2026',
            slug: 'ata-2026',
            name: 'All Things AI 2026',
            sponsorsQueueName: 'Sponsors',
          },
        ],
        canTransfer: true,
        currentClerkId: null,
        tags: [],
        snoozedUntil: null,
      }),
    );

    expect(html).toContain('Move to event');
    expect(html).toContain('aria-label="Destination event"');
    expect(html).toContain('aria-label="Destination Sponsors queue"');
    expect(html).toContain('All Things AI 2026');
  });
});
