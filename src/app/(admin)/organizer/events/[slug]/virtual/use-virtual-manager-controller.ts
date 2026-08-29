'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import type { VirtualSessionStatus, WebinarProvider } from '@prisma/client';
import { captureClientError } from '@/lib/client-errors';
import {
  createBeehiivWebinarForSession,
  createVirtualSession,
  deleteVirtualSession,
  getVirtualRegistrations,
  linkBeehiivWebinarToSession,
  setVirtualLinkOnlyMode,
  updateVirtualSession,
  updateVirtualSessionStatus,
  type BeehiivWebinarUiStatus,
} from './actions';
import type { VirtualManagerEvent } from './virtual-manager-types';

export type { BeehiivWebinarUiStatus };

export type VirtualRegistrationRow = Awaited<
  ReturnType<typeof getVirtualRegistrations>
>['registrations'][number];

export type VirtualSessionFormData = {
  provider: WebinarProvider;
  externalId: string;
  joinUrl: string;
  hostUrl: string;
  registrationUrl: string;
  streamKey: string;
  streamUrl: string;
  youtubeVideoId: string;
  youtubeStreamKey: string;
  recordingUrl: string;
};

export function emptyVirtualSessionForm(): VirtualSessionFormData {
  return {
    provider: 'ZOOM',
    externalId: '',
    joinUrl: '',
    hostUrl: '',
    registrationUrl: '',
    streamKey: '',
    streamUrl: '',
    youtubeVideoId: '',
    youtubeStreamKey: '',
    recordingUrl: '',
  };
}

export function virtualSessionStatusColor(status: string): string {
  switch (status) {
    case 'SCHEDULED':
      return 'bg-blue-100 text-blue-800';
    case 'LIVE':
      return 'bg-red-100 text-red-800';
    case 'ENDED':
      return 'bg-gray-100 text-gray-800';
    case 'CANCELLED':
      return 'bg-yellow-100 text-yellow-800';
    default:
      return 'bg-gray-100 text-gray-800';
  }
}

export function webinarProviderColor(provider: string): string {
  switch (provider) {
    case 'ZOOM':
      return 'bg-blue-500';
    case 'LIVESTORM':
      return 'bg-purple-500';
    case 'YOUTUBE_LIVE':
      return 'bg-red-500';
    case 'STREAMYARD':
      return 'bg-orange-500';
    case 'CUSTOM_RTMP':
      return 'bg-green-500';
    case 'WEBINARJAM':
      return 'bg-indigo-500';
    case 'BEEHIIV':
      return 'bg-teal-500';
    default:
      return 'bg-gray-500';
  }
}

export function useVirtualManagerController({
  event,
  initialLinkOnly,
}: {
  event: VirtualManagerEvent;
  initialLinkOnly: boolean;
}) {
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [editingVirtualId, setEditingVirtualId] = useState<string | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedSessionForCreate, setSelectedSessionForCreate] = useState<
    string | null
  >(null);
  const [showRegistrationsModal, setShowRegistrationsModal] = useState(false);
  const [selectedVirtualSessionId, setSelectedVirtualSessionId] = useState<
    string | null
  >(null);
  const [registrations, setRegistrations] = useState<VirtualRegistrationRow[]>(
    []
  );
  const [isLoading, setIsLoading] = useState(false);
  const [beehiivBusy, setBeehiivBusy] = useState(false);
  const [beehiivMessage, setBeehiivMessage] = useState<string | null>(null);
  const [linkWebinarId, setLinkWebinarId] = useState('');
  const [linkOnly, setLinkOnly] = useState(initialLinkOnly);
  const [linkOnlyBusy, setLinkOnlyBusy] = useState(false);
  const [showCsvImport, setShowCsvImport] = useState(false);
  const [csvImportVirtualSessionId, setCsvImportVirtualSessionId] = useState<
    string | null
  >(null);
  const [csvImportSessionTitle, setCsvImportSessionTitle] = useState('');
  const [formData, setFormData] = useState<VirtualSessionFormData>(
    emptyVirtualSessionForm
  );

  const virtualSessions = event.sessions.filter((session) => session.virtualSession);
  const nonVirtualSessions = event.sessions.filter(
    (session) => !session.virtualSession
  );
  const activeSessionId = selectedSessionForCreate || editingSessionId;

  const handleToggleLinkOnly = async (enabled: boolean) => {
    setLinkOnlyBusy(true);
    try {
      const result = await setVirtualLinkOnlyMode(event.id, enabled);
      if (result.success) {
        setLinkOnly(result.linkOnly);
      } else {
        alert(result.error || 'Failed to update link-only mode');
      }
    } catch (error) {
      captureClientError({
        code: 'ERR_CLI_002',
        message: 'Error updating link-only mode:',
        source: 'virtual-manager',
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      alert('Failed to update link-only mode');
    } finally {
      setLinkOnlyBusy(false);
    }
  };

  const handleCreateVirtualSession = async (sessionId: string) => {
    setSelectedSessionForCreate(sessionId);
    setEditingVirtualId(null);
    setEditingSessionId(null);
    setFormData(emptyVirtualSessionForm());
    setBeehiivMessage(null);
    setLinkWebinarId('');
    setShowCreateModal(true);
  };

  const handleEditVirtualSession = (virtualSessionId: string) => {
    const session = virtualSessions.find(
      (candidate) => candidate.virtualSession?.id === virtualSessionId
    );
    const virtualSession = session?.virtualSession;
    if (!virtualSession || !session) return;

    setEditingVirtualId(virtualSessionId);
    setEditingSessionId(session.id);
    setSelectedSessionForCreate(null);
    setBeehiivMessage(null);
    setLinkWebinarId(virtualSession.externalId || '');
    setFormData({
      provider: virtualSession.provider || 'ZOOM',
      externalId: virtualSession.externalId || '',
      joinUrl: virtualSession.joinUrl || '',
      hostUrl: virtualSession.hostUrl || '',
      registrationUrl: virtualSession.registrationUrl || '',
      streamKey: virtualSession.streamKey || '',
      streamUrl: virtualSession.streamUrl || '',
      youtubeVideoId: virtualSession.youtubeVideoId || '',
      youtubeStreamKey: virtualSession.youtubeStreamKey || '',
      recordingUrl: virtualSession.recordingUrl || '',
    });
    setShowCreateModal(true);
  };

  const handleCloseModal = () => {
    setShowCreateModal(false);
    setSelectedSessionForCreate(null);
    setEditingVirtualId(null);
    setEditingSessionId(null);
    setBeehiivMessage(null);
    setLinkWebinarId('');
    setFormData(emptyVirtualSessionForm());
  };

  const handleSaveVirtualSession = async () => {
    if (!selectedSessionForCreate && !editingVirtualId) return;

    setIsLoading(true);
    try {
      if (editingVirtualId) {
        await updateVirtualSession(editingVirtualId, {
          provider: formData.provider,
          externalId: formData.externalId || null,
          joinUrl: formData.joinUrl || null,
          hostUrl: formData.hostUrl || null,
          registrationUrl: formData.registrationUrl || null,
          streamKey: formData.streamKey || null,
          streamUrl: formData.streamUrl || null,
          youtubeVideoId: formData.youtubeVideoId || null,
          youtubeStreamKey: formData.youtubeStreamKey || null,
          recordingUrl: formData.recordingUrl || null,
        });
      } else if (selectedSessionForCreate) {
        await createVirtualSession(selectedSessionForCreate, formData);
      }
      handleCloseModal();
      window.location.reload();
    } catch (error) {
      captureClientError({
        code: 'ERR_CLI_002',
        message: 'Error saving virtual session:',
        source: 'virtual-manager',
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      alert(
        editingVirtualId
          ? 'Failed to update virtual session'
          : 'Failed to create virtual session'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const applyBeehiivFieldsToForm = (fields: {
    externalId?: string | null;
    registrationUrl?: string | null;
    joinUrl?: string | null;
    hostUrl?: string | null;
    recordingUrl?: string | null;
  }) => {
    setFormData((previous) => ({
      ...previous,
      provider: 'BEEHIIV',
      externalId: fields.externalId?.trim() || previous.externalId,
      registrationUrl:
        fields.registrationUrl?.trim() || previous.registrationUrl,
      joinUrl: fields.joinUrl?.trim() || previous.joinUrl,
      hostUrl: fields.hostUrl?.trim() || previous.hostUrl,
      recordingUrl: fields.recordingUrl?.trim() || previous.recordingUrl,
    }));
    if (fields.externalId?.trim()) {
      setLinkWebinarId(fields.externalId.trim());
    }
  };

  const handleCreateOnBeehiiv = async () => {
    if (!activeSessionId) return;
    setBeehiivBusy(true);
    setBeehiivMessage(null);
    try {
      const result = await createBeehiivWebinarForSession(activeSessionId);
      if (result.success) {
        applyBeehiivFieldsToForm(result.fields);
        setBeehiivMessage(
          result.message ||
            'Beehiiv webinar created. Review URLs below, then save if needed.'
        );
        window.location.reload();
        return;
      }
      setBeehiivMessage(result.error);
    } catch (error) {
      captureClientError({
        code: 'ERR_CLI_002',
        message: 'Create on Beehiiv failed:',
        source: 'virtual-manager',
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      setBeehiivMessage(
        'Could not create a Beehiiv webinar. Paste URLs manually below.'
      );
    } finally {
      setBeehiivBusy(false);
    }
  };

  const handleLinkBeehiiv = async () => {
    if (!activeSessionId) return;
    const id = linkWebinarId.trim() || formData.externalId.trim();
    if (!id) {
      setBeehiivMessage('Enter a Beehiiv webinar id to link.');
      return;
    }
    setBeehiivBusy(true);
    setBeehiivMessage(null);
    try {
      const result = await linkBeehiivWebinarToSession(activeSessionId, id);
      if (result.success) {
        applyBeehiivFieldsToForm(result.fields);
        setBeehiivMessage(
          result.message ||
            'Beehiiv webinar linked. Review URLs below — they stay editable.'
        );
        window.location.reload();
        return;
      }
      if (result.fields?.externalId) {
        applyBeehiivFieldsToForm(result.fields);
      }
      setBeehiivMessage(result.error);
    } catch (error) {
      captureClientError({
        code: 'ERR_CLI_002',
        message: 'Link Beehiiv webinar failed:',
        source: 'virtual-manager',
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      setBeehiivMessage(
        'Could not link that Beehiiv webinar. Paste URLs manually below.'
      );
    } finally {
      setBeehiivBusy(false);
    }
  };

  const handleUpdateStatus = async (
    virtualSessionId: string,
    newStatus: string
  ) => {
    setIsLoading(true);
    try {
      await updateVirtualSessionStatus(
        virtualSessionId,
        newStatus as VirtualSessionStatus
      );
      window.location.reload();
    } catch (error) {
      captureClientError({
        code: 'ERR_CLI_002',
        message: 'Error updating status:',
        source: 'virtual-manager',
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      alert('Failed to update status');
    } finally {
      setIsLoading(false);
    }
  };

  const handleViewRegistrations = async (virtualSessionId: string) => {
    setIsLoading(true);
    try {
      const data = await getVirtualRegistrations(virtualSessionId);
      setRegistrations(data.registrations);
      setSelectedVirtualSessionId(virtualSessionId);
      setShowRegistrationsModal(true);
    } catch (error) {
      captureClientError({
        code: 'ERR_CLI_002',
        message: 'Error fetching registrations:',
        source: 'virtual-manager',
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      alert('Failed to load registrations');
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenCsvImport = (
    virtualSessionId: string,
    sessionTitle: string
  ) => {
    setCsvImportVirtualSessionId(virtualSessionId);
    setCsvImportSessionTitle(sessionTitle);
    setShowCsvImport(true);
  };

  const handleCloseCsvImport = () => {
    setShowCsvImport(false);
    setCsvImportVirtualSessionId(null);
  };

  const handleCsvImported = () => {
    if (
      csvImportVirtualSessionId &&
      showRegistrationsModal &&
      selectedVirtualSessionId === csvImportVirtualSessionId
    ) {
      void handleViewRegistrations(csvImportVirtualSessionId);
    }
  };

  const handleDeleteVirtualSession = async (
    virtualSessionId: string,
    sessionTitle: string
  ) => {
    const confirmed = window.confirm(
      `Delete virtual config for “${sessionTitle}”? Registrations for this virtual session will also be removed. This cannot be undone.`
    );
    if (!confirmed) return;

    setIsLoading(true);
    try {
      await deleteVirtualSession(virtualSessionId);
      window.location.reload();
    } catch (error) {
      captureClientError({
        code: 'ERR_CLI_002',
        message: 'Error deleting virtual session:',
        source: 'virtual-manager',
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      alert('Failed to delete virtual session');
    } finally {
      setIsLoading(false);
    }
  };

  return {
    activeSessionId,
    beehiivBusy,
    beehiivMessage,
    csvImportSessionTitle,
    csvImportVirtualSessionId,
    editingVirtualId,
    expandedSessionId,
    formData,
    handleCloseModal,
    handleCloseCsvImport,
    handleCreateOnBeehiiv,
    handleCreateVirtualSession,
    handleDeleteVirtualSession,
    handleEditVirtualSession,
    handleCsvImported,
    handleLinkBeehiiv,
    handleOpenCsvImport,
    handleSaveVirtualSession,
    handleToggleLinkOnly,
    handleUpdateStatus,
    handleViewRegistrations,
    isLoading,
    linkOnly,
    linkOnlyBusy,
    linkWebinarId,
    nonVirtualSessions,
    registrations,
    selectedVirtualSessionId,
    setExpandedSessionId,
    setFormData,
    setLinkWebinarId,
    setShowRegistrationsModal,
    showCreateModal,
    showCsvImport,
    showRegistrationsModal,
    virtualSessions,
    getProviderColor: webinarProviderColor,
    getStatusColor: virtualSessionStatusColor,
  };
}

export type VirtualManagerController = ReturnType<
  typeof useVirtualManagerController
>;
