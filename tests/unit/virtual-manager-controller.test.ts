// @vitest-environment jsdom
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VirtualManagerEvent } from '../../src/app/(admin)/organizer/events/[slug]/virtual/virtual-manager-types';

const mocks = vi.hoisted(() => ({
  captureClientError: vi.fn(),
  createBeehiivWebinarForSession: vi.fn(),
  createVirtualSession: vi.fn(),
  deleteVirtualSession: vi.fn(),
  getVirtualRegistrations: vi.fn(),
  linkBeehiivWebinarToSession: vi.fn(),
  setVirtualLinkOnlyMode: vi.fn(),
  updateVirtualSession: vi.fn(),
  updateVirtualSessionStatus: vi.fn(),
}));

vi.mock('@/lib/client-errors', () => ({
  captureClientError: mocks.captureClientError,
}));

vi.mock(
  '../../src/app/(admin)/organizer/events/[slug]/virtual/actions',
  () => ({
    createBeehiivWebinarForSession: mocks.createBeehiivWebinarForSession,
    createVirtualSession: mocks.createVirtualSession,
    deleteVirtualSession: mocks.deleteVirtualSession,
    getVirtualRegistrations: mocks.getVirtualRegistrations,
    linkBeehiivWebinarToSession: mocks.linkBeehiivWebinarToSession,
    setVirtualLinkOnlyMode: mocks.setVirtualLinkOnlyMode,
    updateVirtualSession: mocks.updateVirtualSession,
    updateVirtualSessionStatus: mocks.updateVirtualSessionStatus,
  })
);

import {
  emptyVirtualSessionForm,
  useVirtualManagerController,
  virtualSessionStatusColor,
  webinarProviderColor,
} from '../../src/app/(admin)/organizer/events/[slug]/virtual/use-virtual-manager-controller';
import VirtualManager from '../../src/app/(admin)/organizer/events/[slug]/virtual/virtual-manager';

const event: VirtualManagerEvent = {
  id: 'event-1',
  slug: 'virtual-summit',
  sessions: [
    {
      id: 'session-1',
      title: 'Opening session',
      speakerName: 'Ada Example',
      startTime: '2026-09-15T13:00:00.000Z',
      endTime: '2026-09-15T14:00:00.000Z',
      isPublished: true,
      virtualSession: {
        id: 'virtual-1',
        provider: 'BEEHIIV',
        externalId: 'webinar-1',
        joinUrl: 'https://join.example.test/room',
        hostUrl: 'https://host.example.test/room',
        registrationUrl: 'https://register.example.test/room',
        streamKey: 'editable-stream-key-test-value',
        streamUrl: 'rtmp://stream.example.test/live',
        youtubeVideoId: 'video-1',
        youtubeStreamKey: 'editable-youtube-key-test-value',
        recordingUrl: 'https://recording.example.test/room',
        status: 'SCHEDULED',
        attendeeCount: 12,
        peakConcurrent: 9,
        avgWatchTime: 1800,
        updatedAt: '2026-09-01T12:00:00.000Z',
      },
    },
    {
      id: 'session-2',
      title: 'Closing session',
      speakerName: null,
      startTime: '2026-09-15T20:00:00.000Z',
      endTime: '2026-09-15T21:00:00.000Z',
      isPublished: false,
      virtualSession: null,
    },
  ],
};

function renderController() {
  return renderHook(() =>
    useVirtualManagerController({ event, initialLinkOnly: true })
  );
}

describe('virtual manager controller boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('alert', vi.fn());
    vi.stubGlobal('confirm', vi.fn(() => false));
    mocks.setVirtualLinkOnlyMode.mockResolvedValue({
      success: true,
      linkOnly: false,
    });
    mocks.getVirtualRegistrations.mockResolvedValue({
      success: true,
      registrations: [],
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('owns modal state and maps the allowlisted virtual-session DTO into the edit form', () => {
    const { result } = renderController();

    expect(result.current.virtualSessions.map((session) => session.id)).toEqual([
      'session-1',
    ]);
    expect(result.current.nonVirtualSessions.map((session) => session.id)).toEqual([
      'session-2',
    ]);

    act(() => result.current.handleEditVirtualSession('virtual-1'));

    expect(result.current.showCreateModal).toBe(true);
    expect(result.current.editingVirtualId).toBe('virtual-1');
    expect(result.current.activeSessionId).toBe('session-1');
    expect(result.current.linkWebinarId).toBe('webinar-1');
    expect(result.current.formData).toEqual({
      provider: 'BEEHIIV',
      externalId: 'webinar-1',
      joinUrl: 'https://join.example.test/room',
      hostUrl: 'https://host.example.test/room',
      registrationUrl: 'https://register.example.test/room',
      streamKey: 'editable-stream-key-test-value',
      streamUrl: 'rtmp://stream.example.test/live',
      youtubeVideoId: 'video-1',
      youtubeStreamKey: 'editable-youtube-key-test-value',
      recordingUrl: 'https://recording.example.test/room',
    });

    act(result.current.handleCloseModal);
    expect(result.current.showCreateModal).toBe(false);
    expect(result.current.activeSessionId).toBeNull();
    expect(result.current.formData).toEqual(emptyVirtualSessionForm());
  });

  it('preserves exact link-only and registration transport calls', async () => {
    const registration = {
      id: 'registration-1',
      virtualSessionId: 'virtual-1',
      registrationId: null,
      email: 'ada@example.test',
      firstName: 'Ada',
      lastName: 'Example',
      organization: 'AIE',
      registeredAt: new Date('2026-09-01T12:00:00.000Z'),
      joinedAt: null,
      leftAt: null,
      watchTimeSeconds: null,
      engagementScore: null,
      questionsAsked: 0,
      pollsAnswered: 0,
      registration: null,
    };
    mocks.getVirtualRegistrations.mockResolvedValue({
      success: true,
      registrations: [registration],
    });
    const { result } = renderController();

    await act(async () => result.current.handleToggleLinkOnly(false));
    expect(mocks.setVirtualLinkOnlyMode).toHaveBeenCalledWith('event-1', false);
    expect(result.current.linkOnly).toBe(false);
    expect(result.current.linkOnlyBusy).toBe(false);

    await act(async () => result.current.handleViewRegistrations('virtual-1'));
    expect(mocks.getVirtualRegistrations).toHaveBeenCalledWith('virtual-1');
    expect(result.current.registrations).toEqual([registration]);
    expect(result.current.selectedVirtualSessionId).toBe('virtual-1');
    expect(result.current.showRegistrationsModal).toBe(true);
  });

  it('normalizes the exact update payload and preserves the existing failure path', async () => {
    mocks.updateVirtualSession.mockRejectedValue(new Error('transport failed'));
    const { result } = renderController();

    act(() => result.current.handleEditVirtualSession('virtual-1'));
    await act(async () => result.current.handleSaveVirtualSession());

    expect(mocks.updateVirtualSession).toHaveBeenCalledWith('virtual-1', {
      provider: 'BEEHIIV',
      externalId: 'webinar-1',
      joinUrl: 'https://join.example.test/room',
      hostUrl: 'https://host.example.test/room',
      registrationUrl: 'https://register.example.test/room',
      streamKey: 'editable-stream-key-test-value',
      streamUrl: 'rtmp://stream.example.test/live',
      youtubeVideoId: 'video-1',
      youtubeStreamKey: 'editable-youtube-key-test-value',
      recordingUrl: 'https://recording.example.test/room',
    });
    expect(mocks.captureClientError).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'ERR_CLI_002',
        message: 'Error saving virtual session:',
        source: 'virtual-manager',
      })
    );
    expect(alert).toHaveBeenCalledWith('Failed to update virtual session');
    expect(result.current.isLoading).toBe(false);
  });

  it('keeps Beehiiv partial-field fallback behavior without calling a provider implicitly', async () => {
    mocks.linkBeehiivWebinarToSession.mockResolvedValue({
      success: false,
      error: 'Webinar was not found',
      code: 'not_found',
      fields: { externalId: 'manual-webinar' },
    });
    const { result } = renderController();

    act(() => result.current.handleEditVirtualSession('virtual-1'));
    act(() => result.current.setLinkWebinarId('  manual-webinar  '));
    await act(async () => result.current.handleLinkBeehiiv());

    expect(mocks.linkBeehiivWebinarToSession).toHaveBeenCalledWith(
      'session-1',
      'manual-webinar'
    );
    expect(result.current.formData.externalId).toBe('manual-webinar');
    expect(result.current.formData.provider).toBe('BEEHIIV');
    expect(result.current.beehiivMessage).toBe('Webinar was not found');
  });

  it('keeps presentation free of action imports and preserves display mappings', () => {
    const presentation = readFileSync(
      'src/app/(admin)/organizer/events/[slug]/virtual/virtual-manager.tsx',
      'utf8'
    );
    const controller = readFileSync(
      'src/app/(admin)/organizer/events/[slug]/virtual/use-virtual-manager-controller.ts',
      'utf8'
    );

    expect(presentation).toContain('useVirtualManagerController');
    expect(presentation).not.toMatch(/from ['"]\.\/actions['"]/);
    expect(controller).toMatch(/from ['"]\.\/actions['"]/);
    expect(virtualSessionStatusColor('LIVE')).toBe('bg-red-100 text-red-800');
    expect(webinarProviderColor('BEEHIIV')).toBe('bg-teal-500');
  });

  it('composes the unchanged manager DOM without triggering provider actions', () => {
    render(
      createElement(VirtualManager, {
        event,
        linkOnly: true,
        beehiivStatus: {
          connectionStatus: 'not_configured',
          configured: false,
          operations: { create: false, get: false, list: false },
          integrationsPathHint: '/settings/integrations',
        },
      })
    );

    const linkOnlyToggle = screen.getByRole('checkbox');
    expect((linkOnlyToggle as HTMLInputElement).checked).toBe(true);
    expect(linkOnlyToggle.getAttribute('aria-describedby')).toBe(
      'field-help-virtual-linkOnly'
    );
    expect(screen.getByText('Opening session')).toBeTruthy();
    expect(screen.getByText('Closing session')).toBeTruthy();
    expect(screen.getByText('Link-only mode (recommended)')).toBeTruthy();
    expect(mocks.createBeehiivWebinarForSession).not.toHaveBeenCalled();
    expect(mocks.createVirtualSession).not.toHaveBeenCalled();
    expect(mocks.linkBeehiivWebinarToSession).not.toHaveBeenCalled();
  });
});
