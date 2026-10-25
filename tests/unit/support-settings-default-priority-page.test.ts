/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  requireEvent: vi.fn(),
  eventFindUnique: vi.fn(),
  queueFindMany: vi.fn(),
  ruleFindMany: vi.fn(),
  ensureQueues: vi.fn(),
  loadWorkflow: vi.fn(),
  settingsProps: null as null | { queues: Array<{ defaultPriority: string }> },
}));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('@/lib/auth', () => ({
  requireAdminOrDemoEvent: mocks.requireEvent,
}));
vi.mock('@/lib/db', () => ({
  prisma: {
    event: { findUnique: mocks.eventFindUnique },
    supportQueue: { findMany: mocks.queueFindMany },
    queueRoutingRule: { findMany: mocks.ruleFindMany },
  },
}));
vi.mock('@/lib/support/queues', () => ({
  ensureDefaultSupportQueues: mocks.ensureQueues,
}));
vi.mock('@/lib/support/workflows', () => ({
  loadWorkflowConfig: mocks.loadWorkflow,
}));
vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/support/support-nav',
  () => ({ default: () => null }),
);
vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/support/settings/settings-client',
  () => ({
    default: (props: { queues: Array<{ defaultPriority: string }> }) => {
      mocks.settingsProps = props;
      return null;
    },
  }),
);

import SupportSettingsPage from '../../src/app/(admin)/organizer/events/[slug]/support/settings/page';

describe('support settings default-priority projection (#1602)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settingsProps = null;
    mocks.requireEvent.mockResolvedValue({ demo: false });
    mocks.eventFindUnique.mockResolvedValue({
      id: 'event-1',
      slug: 'example-conf',
      name: 'Example Conf',
    });
    mocks.queueFindMany.mockResolvedValue([
      {
        id: 'queue-legacy',
        name: 'Legacy',
        slug: 'legacy',
        inboundAddress: null,
        slaMinutes: null,
        defaultPriority: null,
        isDefault: false,
        sortOrder: 10,
        _count: { cases: 0 },
      },
      {
        id: 'queue-low',
        name: 'Low',
        slug: 'low',
        inboundAddress: null,
        slaMinutes: null,
        defaultPriority: 'LOW',
        isDefault: false,
        sortOrder: 20,
        _count: { cases: 0 },
      },
    ]);
    mocks.ruleFindMany.mockResolvedValue([]);
    mocks.ensureQueues.mockResolvedValue({ created: 0, queues: [] });
    mocks.loadWorkflow.mockResolvedValue({});
  });

  it('maps legacy null to NORMAL without erasing an explicit organizer value', async () => {
    const page = await SupportSettingsPage({
      params: Promise.resolve({ slug: 'example-conf' }),
    });
    renderToStaticMarkup(page);

    expect(mocks.settingsProps?.queues.map((queue) => queue.defaultPriority)).toEqual([
      'NORMAL',
      'LOW',
    ]);
  });
});
