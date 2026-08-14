'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import Link from 'next/link';
import { format } from 'date-fns';
import {
  Plus,
  Edit2,
  Trash2,
  Eye,
  Users,
  Zap,
  ChevronDown,
  Save,
  X,
  Link2,
  CloudUpload,
  AlertCircle,
  Upload,
} from 'lucide-react';
import {
  createVirtualSession,
  updateVirtualSession,
  updateVirtualSessionStatus,
  deleteVirtualSession,
  getVirtualRegistrations,
  createBeehiivWebinarForSession,
  linkBeehiivWebinarToSession,
  setVirtualLinkOnlyMode,
  type BeehiivWebinarUiStatus,
} from './actions';
import WebinarCsvImportPanel from './webinar-csv-import-panel';
import type { WebinarProvider, VirtualSessionStatus } from '@prisma/client';
import { getWebinarProviderLabel } from '@/lib/webinar-providers';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';

type VirtualRegistrationRow = Awaited<
  ReturnType<typeof getVirtualRegistrations>
>['registrations'][number];

interface VirtualManager {
  event: {
    id: string;
    name: string;
    slug: string;
    eventFormat: string;
    webinarProvider?: WebinarProvider | null;
    webinarAccountId?: string | null;
    webinarApiKey?: string | null;
    sessions: Array<{
      id: string;
      title: string;
      speakerName?: string | null;
      startTime: string;
      endTime: string;
      description?: string | null;
      isPublished?: boolean;
      room?: { name: string } | null;
      track?: { name: string; color?: string | null } | null;
      virtualSession?: {
        id: string;
        sessionId: string;
        provider: string;
        externalId?: string | null;
        joinUrl?: string | null;
        hostUrl?: string | null;
        registrationUrl?: string | null;
        streamKey?: string | null;
        streamUrl?: string | null;
        youtubeVideoId?: string | null;
        youtubeStreamKey?: string | null;
        recordingUrl?: string | null;
        status: string;
        attendeeCount?: number | null;
        peakConcurrent?: number | null;
        avgWatchTime?: number | null;
        createdAt: string;
        updatedAt: string;
      } | null;
    }>;
  };
  beehiivStatus: BeehiivWebinarUiStatus;
  /** #786: event-level link-only (default on). */
  linkOnly: boolean;
}

export default function VirtualManagerComponent({
  event,
  beehiivStatus,
  linkOnly: initialLinkOnly,
}: VirtualManager) {
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(null);
  const [editingVirtualId, setEditingVirtualId] = useState<string | null>(null);
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedSessionForCreate, setSelectedSessionForCreate] = useState<string | null>(null);
  const [showRegistrationsModal, setShowRegistrationsModal] = useState(false);
  const [selectedVirtualSessionId, setSelectedVirtualSessionId] = useState<string | null>(null);
  const [registrations, setRegistrations] = useState<VirtualRegistrationRow[]>([]);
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

  // Form states for create/edit
  const [formData, setFormData] = useState<{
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
  }>({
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
  });

  const virtualSessions = event.sessions.filter((s) => s.virtualSession);
  const nonVirtualSessions = event.sessions.filter((s) => !s.virtualSession);

  const emptyForm = (): typeof formData => ({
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
  });

  /** Conference session id for the open modal (create or edit). */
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
        code: "ERR_CLI_002",
        message: 'Error updating link-only mode:',
        source: "virtual-manager",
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
    setFormData(emptyForm());
    setBeehiivMessage(null);
    setLinkWebinarId('');
    setShowCreateModal(true);
  };

  const handleEditVirtualSession = (virtualSessionId: string) => {
    const session = virtualSessions.find(
      (s) => s.virtualSession?.id === virtualSessionId
    );
    const vs = session?.virtualSession;
    if (!vs || !session) return;

    setEditingVirtualId(virtualSessionId);
    setEditingSessionId(session.id);
    setSelectedSessionForCreate(null);
    setBeehiivMessage(null);
    setLinkWebinarId(vs.externalId || '');
    setFormData({
      provider: (vs.provider as WebinarProvider) || 'ZOOM',
      externalId: vs.externalId || '',
      joinUrl: vs.joinUrl || '',
      hostUrl: vs.hostUrl || '',
      registrationUrl: vs.registrationUrl || '',
      streamKey: vs.streamKey || '',
      streamUrl: vs.streamUrl || '',
      youtubeVideoId: vs.youtubeVideoId || '',
      youtubeStreamKey: vs.youtubeStreamKey || '',
      recordingUrl: vs.recordingUrl || '',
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
    setFormData(emptyForm());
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
      // Refresh page to show new data
      window.location.reload();
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Error saving virtual session:',
        source: "virtual-manager",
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
    setFormData((prev) => ({
      ...prev,
      provider: 'BEEHIIV',
      externalId: fields.externalId?.trim() || prev.externalId,
      registrationUrl:
        fields.registrationUrl?.trim() || prev.registrationUrl,
      joinUrl: fields.joinUrl?.trim() || prev.joinUrl,
      hostUrl: fields.hostUrl?.trim() || prev.hostUrl,
      recordingUrl: fields.recordingUrl?.trim() || prev.recordingUrl,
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
        // Action already upserts VirtualSession — refresh so list reflects it.
        window.location.reload();
        return;
      }
      setBeehiivMessage(result.error);
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Create on Beehiiv failed:',
        source: "virtual-manager",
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
        code: "ERR_CLI_002",
        message: 'Link Beehiiv webinar failed:',
        source: "virtual-manager",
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

  const handleUpdateStatus = async (virtualSessionId: string, newStatus: string) => {
    setIsLoading(true);
    try {
      await updateVirtualSessionStatus(virtualSessionId, newStatus as VirtualSessionStatus);
      window.location.reload();
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Error updating status:',
        source: "virtual-manager",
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
        code: "ERR_CLI_002",
        message: 'Error fetching registrations:',
        source: "virtual-manager",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      alert('Failed to load registrations');
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenCsvImport = (virtualSessionId: string, sessionTitle: string) => {
    setCsvImportVirtualSessionId(virtualSessionId);
    setCsvImportSessionTitle(sessionTitle);
    setShowCsvImport(true);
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
        code: "ERR_CLI_002",
        message: 'Error deleting virtual session:',
        source: "virtual-manager",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      alert('Failed to delete virtual session');
    } finally {
      setIsLoading(false);
    }
  };

  const getStatusColor = (status: string) => {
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
  };

  const getProviderColor = (provider: string) => {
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
  };

  return (
    <div className="space-y-8">
      {/* #786: Link-only mode (event default, product default ON) */}
      <div
        className={`rounded-lg border p-6 ${
          linkOnly
            ? 'border-teal-700/60 bg-teal-950/30'
            : 'border-amber-700/50 bg-amber-950/20'
        }`}
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Link2 className="h-5 w-5 text-teal-400" />
              <h2 className="text-lg font-bold text-white">
                {linkOnly ? 'Link-only mode (recommended)' : 'In-app virtual surface'}
              </h2>
            </div>
            <p className="text-sm text-gray-300 max-w-2xl">
              {linkOnly ? (
                <>
                  Public session pages show <strong className="text-white">one Register / Join button</strong> to
                  your webinar provider. No embedded player, no in-app registration form, no
                  attendance widgets. Create the webinar on WebinarJam / Beehiiv / Zoom, then paste
                  the registration and join URLs below. After the session ends, the CTA becomes the
                  recording link when set.
                </>
              ) : (
                <>
                  Legacy in-app registration is enabled. Attendees can register on ConferenceOS for
                  some providers. Prefer link-only for 1.0 webinars — a link plus an import, not an
                  in-app experience.
                </>
              )}
            </p>
            {linkOnly && (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-400">
                <li>
                  <span className="text-teal-300">Required:</span> Registration URL and/or Join URL
                </li>
                <li>
                  <span className="text-teal-300">After the session:</span> Recording URL (swaps the
                  public CTA)
                </li>
                <li>
                  <span className="text-gray-500">Optional / advanced:</span> Host URL, stream keys,
                  YouTube IDs — not shown on the public link-only page
                </li>
              </ul>
            )}
          </div>
          <div className="flex shrink-0 flex-col gap-2 rounded-lg border border-gray-600 bg-gray-900/50 px-4 py-3">
            <label className="flex cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-gray-500 bg-gray-800 text-teal-500 focus:ring-teal-500"
                checked={linkOnly}
                disabled={linkOnlyBusy}
                onChange={(e) => handleToggleLinkOnly(e.target.checked)}
                aria-describedby={fieldHelpDescribedById('virtual.linkOnly')}
              />
              <span className="text-sm font-medium text-white">
                {linkOnlyBusy ? 'Saving…' : 'Link-only mode'}
              </span>
            </label>
            <FieldHelp fieldKey="virtual.linkOnly" label="Link-only mode" />
          </div>
        </div>
      </div>

      {/* Virtual Sessions List */}
      <div className="rounded-lg border border-gray-700 bg-gray-800 p-6">
        <h2 className="text-xl font-bold text-white mb-6">Virtual Sessions</h2>

        {virtualSessions.length === 0 ? (
          <div className="text-center py-8">
            <p className="text-gray-400 mb-4">No virtual sessions configured yet</p>
            {nonVirtualSessions[0]?.id ? (
              <button
                onClick={() => handleCreateVirtualSession(nonVirtualSessions[0].id)}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 transition-colors"
              >
                <Plus className="h-4 w-4" />
                Create Virtual Session
              </button>
            ) : (
              <p className="text-sm text-gray-500">
                Add a session to this event first, then configure it as virtual here.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {virtualSessions.map((session) => (
              <div
                key={session.id}
                className="rounded-lg border border-gray-700 bg-gray-700/50 p-6"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-2 flex-wrap">
                      <h3 className="text-lg font-semibold text-white">{session.title}</h3>
                      <span
                        className={`inline-block px-2 py-1 rounded text-xs font-semibold ${getProviderColor(
                          session.virtualSession!.provider
                        )} text-white`}
                      >
                        {getWebinarProviderLabel(session.virtualSession!.provider)}
                      </span>
                      <span
                        className={`inline-block px-2 py-1 rounded text-xs font-semibold ${getStatusColor(
                          session.virtualSession!.status
                        )}`}
                      >
                        {session.virtualSession!.status}
                      </span>
                      {session.isPublished === false && (
                        <span className="inline-block px-2 py-1 rounded text-xs font-semibold bg-gray-600 text-gray-200">
                          Draft
                        </span>
                      )}
                    </div>
                    {session.speakerName && (
                      <p className="text-sm text-gray-300">Speaker: {session.speakerName}</p>
                    )}
                    <p className="text-sm text-gray-400">
                      {format(new Date(session.startTime), 'MMM d, yyyy h:mm a')} -{' '}
                      {format(new Date(session.endTime), 'h:mm a')}
                    </p>

                    {/* Session Details - Expandable */}
                    <button
                      onClick={() =>
                        setExpandedSessionId(
                          expandedSessionId === session.id ? null : session.id
                        )
                      }
                      className="mt-3 flex items-center gap-2 text-sm text-blue-400 hover:text-blue-300"
                    >
                      <ChevronDown
                        className={`h-4 w-4 transition-transform ${
                          expandedSessionId === session.id ? 'rotate-180' : ''
                        }`}
                      />
                      {expandedSessionId === session.id ? 'Hide Details' : 'Show Details'}
                    </button>

                    {expandedSessionId === session.id && (
                      <div className="mt-4 pt-4 border-t border-gray-600 space-y-3 text-sm">
                        {session.virtualSession!.externalId && (
                          <div>
                            <p className="text-gray-400 mb-1">External id:</p>
                            <p className="font-mono text-gray-200 break-all">
                              {session.virtualSession!.externalId}
                            </p>
                          </div>
                        )}
                        {session.virtualSession!.registrationUrl && (
                          <div>
                            <p className="text-gray-400 mb-1">Registration URL:</p>
                            <a
                              href={session.virtualSession!.registrationUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-400 hover:text-blue-300 break-all"
                            >
                              {session.virtualSession!.registrationUrl}
                            </a>
                          </div>
                        )}
                        {session.virtualSession!.joinUrl && (
                          <div>
                            <p className="text-gray-400 mb-1">Join URL:</p>
                            <a
                              href={session.virtualSession!.joinUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-400 hover:text-blue-300 break-all"
                            >
                              {session.virtualSession!.joinUrl}
                            </a>
                          </div>
                        )}
                        {session.virtualSession!.hostUrl && (
                          <div>
                            <p className="text-gray-400 mb-1">Host URL:</p>
                            <a
                              href={session.virtualSession!.hostUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-400 hover:text-blue-300 break-all"
                            >
                              {session.virtualSession!.hostUrl}
                            </a>
                          </div>
                        )}
                        {session.virtualSession!.recordingUrl && (
                          <div>
                            <p className="text-gray-400 mb-1">Recording:</p>
                            <a
                              href={session.virtualSession!.recordingUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-blue-400 hover:text-blue-300 break-all"
                            >
                              {session.virtualSession!.recordingUrl}
                            </a>
                          </div>
                        )}

                        {/* Metrics strip — counts + last sync (updatedAt; attendance job touches the row) */}
                        {(session.virtualSession!.attendeeCount != null ||
                          session.virtualSession!.peakConcurrent != null ||
                          session.virtualSession!.avgWatchTime != null ||
                          session.virtualSession!.provider === 'BEEHIIV') && (
                          <div className="pt-3 border-t border-gray-600 mt-3">
                            <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                              <p className="text-gray-400 font-semibold">Statistics</p>
                              {session.virtualSession!.provider === 'BEEHIIV' && (
                                <p className="text-gray-500 text-xs">
                                  Last sync:{' '}
                                  <time
                                    dateTime={session.virtualSession!.updatedAt}
                                    title="VirtualSession.updatedAt (bumped when attendance metrics write)"
                                  >
                                    {format(
                                      new Date(session.virtualSession!.updatedAt),
                                      'MMM d, yyyy h:mm a'
                                    )}
                                  </time>
                                  {!session.virtualSession!.externalId && (
                                    <span className="ml-2 text-amber-500/90">
                                      · link a Beehiiv webinar (externalId) to pull attendance
                                    </span>
                                  )}
                                </p>
                              )}
                            </div>
                            <div className="grid grid-cols-3 gap-4">
                              <div>
                                <p className="text-gray-500 text-xs">Total Attendees</p>
                                <p className="text-white font-semibold">
                                  {session.virtualSession!.attendeeCount != null
                                    ? session.virtualSession!.attendeeCount
                                    : '—'}
                                </p>
                              </div>
                              <div>
                                <p className="text-gray-500 text-xs">Peak Concurrent</p>
                                <p className="text-white font-semibold">
                                  {session.virtualSession!.peakConcurrent != null
                                    ? session.virtualSession!.peakConcurrent
                                    : '—'}
                                </p>
                              </div>
                              <div>
                                <p className="text-gray-500 text-xs">Avg Watch Time</p>
                                <p className="text-white font-semibold">
                                  {session.virtualSession!.avgWatchTime != null
                                    ? `${Math.round(session.virtualSession!.avgWatchTime / 60)}m`
                                    : '—'}
                                </p>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-col gap-2">
                    <button
                      onClick={() => handleViewRegistrations(session.virtualSession!.id)}
                      className="flex items-center gap-2 rounded-lg bg-purple-600 px-3 py-2 text-sm font-medium text-white hover:bg-purple-700 transition-colors"
                      title="View registrations and attendees"
                    >
                      <Users className="h-4 w-4" />
                      <span className="hidden sm:inline">Attendees</span>
                    </button>

                    <button
                      onClick={() =>
                        handleOpenCsvImport(
                          session.virtualSession!.id,
                          session.title
                        )
                      }
                      className="flex items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 transition-colors"
                      title="Import WebinarJam registrant CSV"
                    >
                      <Upload className="h-4 w-4" />
                      <span className="hidden sm:inline">Import CSV</span>
                    </button>

                    <div className="relative group">
                      <button className="flex items-center gap-2 rounded-lg bg-green-600 px-3 py-2 text-sm font-medium text-white hover:bg-green-700 transition-colors">
                        <Zap className="h-4 w-4" />
                        <span className="hidden sm:inline">Status</span>
                      </button>
                      <div className="absolute right-0 top-full mt-2 hidden group-hover:block bg-gray-900 border border-gray-700 rounded-lg shadow-lg z-10 whitespace-nowrap">
                        {['SCHEDULED', 'LIVE', 'ENDED', 'CANCELLED'].map((status) => (
                          <button
                            key={status}
                            onClick={() => handleUpdateStatus(session.virtualSession!.id, status)}
                            disabled={status === session.virtualSession!.status}
                            className="block w-full text-left px-4 py-2 text-sm text-white hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"
                          >
                            {status}
                          </button>
                        ))}
                      </div>
                    </div>

                    <button
                      onClick={() =>
                        handleEditVirtualSession(session.virtualSession!.id)
                      }
                      className="flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors"
                      title="Edit virtual session"
                    >
                      <Edit2 className="h-4 w-4" />
                      <span className="hidden sm:inline">Edit</span>
                    </button>

                    <a
                      href={`/events/${event.slug}/virtual/${session.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 rounded-lg bg-gray-600 px-3 py-2 text-sm font-medium text-white hover:bg-gray-500 transition-colors"
                      title="Open public virtual session page"
                    >
                      <Eye className="h-4 w-4" />
                      <span className="hidden sm:inline">Public</span>
                    </a>

                    <button
                      onClick={() =>
                        handleDeleteVirtualSession(
                          session.virtualSession!.id,
                          session.title
                        )
                      }
                      disabled={isLoading}
                      className="flex items-center gap-2 rounded-lg bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-600 transition-colors disabled:opacity-50"
                      title="Delete virtual session config"
                    >
                      <Trash2 className="h-4 w-4" />
                      <span className="hidden sm:inline">Delete</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add Virtual Session to Existing Sessions */}
      {nonVirtualSessions.length > 0 && (
        <div className="rounded-lg border border-gray-700 bg-gray-800 p-6">
          <h2 className="text-xl font-bold text-white mb-6">Add Virtual Session</h2>
          <div className="space-y-3">
            {nonVirtualSessions.map((session) => (
              <div
                key={session.id}
                className="flex items-center justify-between rounded-lg bg-gray-700/50 p-4 border border-gray-600"
              >
                <div>
                  <p className="font-semibold text-white">{session.title}</p>
                  <p className="text-sm text-gray-400">
                    {format(new Date(session.startTime), 'MMM d, yyyy h:mm a')}
                  </p>
                </div>
                <button
                  onClick={() => handleCreateVirtualSession(session.id)}
                  className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-white hover:bg-blue-700 transition-colors"
                >
                  <Plus className="h-4 w-4" />
                  Add Virtual
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Create/Edit Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="relative w-full max-w-2xl rounded-lg bg-gray-800 p-8 max-h-[90vh] overflow-y-auto">
            <button
              onClick={handleCloseModal}
              className="absolute right-4 top-4 rounded-lg p-2 text-gray-400 hover:bg-gray-700"
            >
              <X className="h-6 w-6" />
            </button>

            <h2 className="text-2xl font-bold text-white mb-6">
              {editingVirtualId ? 'Edit Virtual Session' : 'Create Virtual Session'}
            </h2>

            {linkOnly && (
              <div className="mb-6 rounded-lg border border-teal-700/50 bg-teal-950/40 px-4 py-3 text-sm text-gray-200">
                <p className="font-medium text-teal-200">Link-only fields that matter</p>
                <p className="mt-1 text-gray-400">
                  Paste the provider <strong className="text-gray-200">registration URL</strong> (attendee
                  CTA) and optional <strong className="text-gray-200">join URL</strong>. Add a{' '}
                  <strong className="text-gray-200">recording URL</strong> after the webinar so the public
                  page swaps to “Watch recording.” Host/stream keys are optional and never shown
                  publicly in this mode.
                </p>
              </div>
            )}

            <div className="space-y-6">
              {/* Provider Selection */}
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Webinar Provider
                </label>
                <select
                  value={formData.provider}
                  onChange={(e) =>
                    setFormData({ ...formData, provider: e.target.value as WebinarProvider })
                  }
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                >
                  <option value="ZOOM">Zoom</option>
                  <option value="LIVESTORM">Livestorm</option>
                  <option value="YOUTUBE_LIVE">YouTube Live</option>
                  <option value="STREAMYARD">StreamYard</option>
                  <option value="CUSTOM_RTMP">Custom Stream</option>
                  <option value="WEBINARJAM">WebinarJam</option>
                  <option value="BEEHIIV">Beehiiv Webinars</option>
                </select>
              </div>

              {/* Beehiiv: create/link + manual URL overrides (#468) */}
              {formData.provider === 'BEEHIIV' && (
                <>
                  <div
                    className={`rounded-lg border p-4 ${
                      beehiivStatus.configured
                        ? 'border-teal-700/60 bg-teal-950/40'
                        : 'border-amber-700/50 bg-amber-950/30'
                    }`}
                  >
                    <div className="flex items-start gap-2">
                      <AlertCircle
                        className={`mt-0.5 h-4 w-4 shrink-0 ${
                          beehiivStatus.configured
                            ? 'text-teal-400'
                            : 'text-amber-400'
                        }`}
                      />
                      <div className="space-y-1 text-sm">
                        <p className="font-medium text-white">
                          {beehiivStatus.configured
                            ? 'Beehiiv is configured for this deployment'
                            : 'Beehiiv is not configured'}
                        </p>
                        <p className="text-gray-400">
                          {beehiivStatus.configured
                            ? beehiivStatus.operations.create ||
                              beehiivStatus.operations.get
                              ? 'Create a webinar on Beehiiv or link an existing id. URLs auto-fill when the API returns them; you can always override below.'
                              : "Beehiiv credentials are set, but the public Webinars API does not expose create/link yet. Paste the webinar id and registration/join URLs manually — automation will light up when Beehiiv ships those endpoints."
                            : 'Set BEEHIIV_API_KEY and BEEHIIV_PUBLICATION_ID in the deployment environment, or paste webinar URLs manually. Connection status lives under Integrations.'}
                        </p>
                        {!beehiivStatus.configured && (
                          <Link
                            href={beehiivStatus.integrationsPathHint}
                            className="inline-flex text-sm font-medium text-teal-400 hover:text-teal-300"
                          >
                            Open Integrations →
                          </Link>
                        )}
                      </div>
                    </div>
                  </div>

                  {activeSessionId && (
                    <div className="space-y-3 rounded-lg border border-gray-600 bg-gray-700/40 p-4">
                      <p className="text-sm font-medium text-gray-200">
                        Map to Beehiiv webinar
                      </p>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <button
                          type="button"
                          onClick={handleCreateOnBeehiiv}
                          disabled={beehiivBusy || isLoading}
                          className="inline-flex items-center justify-center gap-2 rounded-lg bg-teal-600 px-4 py-2 text-sm font-medium text-white hover:bg-teal-500 disabled:opacity-50"
                        >
                          <CloudUpload className="h-4 w-4" />
                          {beehiivBusy ? 'Working…' : 'Create on Beehiiv'}
                        </button>
                      </div>
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
                        <div className="flex-1">
                          <label className="mb-1 block text-xs font-medium text-gray-400">
                            Existing webinar id
                          </label>
                          <input
                            type="text"
                            value={linkWebinarId}
                            onChange={(e) => setLinkWebinarId(e.target.value)}
                            className="w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white"
                            placeholder="webinar_…"
                            autoComplete="off"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleLinkBeehiiv}
                          disabled={beehiivBusy || isLoading}
                          className="inline-flex items-center justify-center gap-2 rounded-lg bg-gray-600 px-4 py-2 text-sm font-medium text-white hover:bg-gray-500 disabled:opacity-50"
                        >
                          <Link2 className="h-4 w-4" />
                          Link existing
                        </button>
                      </div>
                      {beehiivMessage && (
                        <p
                          className="text-xs text-gray-300"
                          role="status"
                          aria-live="polite"
                        >
                          {beehiivMessage}
                        </p>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="mb-2 block text-sm font-medium text-gray-300">
                      Beehiiv webinar id (externalId)
                    </label>
                    <input
                      type="text"
                      value={formData.externalId}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          externalId: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white"
                      placeholder="Filled by Create / Link, or paste manually"
                      autoComplete="off"
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-gray-300">
                      Registration / webinar page URL
                    </label>
                    <input
                      type="url"
                      value={formData.registrationUrl}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          registrationUrl: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white"
                      placeholder="https://..."
                    />
                    <p className="mt-1 text-xs text-gray-400">
                      Public page attendees use to register. Editable override
                      when the API is unavailable.
                    </p>
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-gray-300">
                      Join URL (optional)
                    </label>
                    <input
                      type="url"
                      value={formData.joinUrl}
                      onChange={(e) =>
                        setFormData({ ...formData, joinUrl: e.target.value })
                      }
                      className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white"
                      placeholder="https://... (live room if distinct)"
                    />
                  </div>

                  <div>
                    <label className="mb-2 block text-sm font-medium text-gray-300">
                      Host URL (optional)
                    </label>
                    <input
                      type="url"
                      value={formData.hostUrl}
                      onChange={(e) =>
                        setFormData({ ...formData, hostUrl: e.target.value })
                      }
                      className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white"
                      placeholder="https://..."
                    />
                  </div>
                </>
              )}

              {formData.provider === 'WEBINARJAM' && (
                <>
                  <div className={linkOnly ? 'rounded-lg border border-teal-700/40 bg-teal-950/20 p-4' : ''}>
                    <label className="block text-sm font-medium text-gray-300 mb-2">
                      Registration URL{linkOnly ? ' (primary public CTA)' : ''}
                    </label>
                    <input
                      type="url"
                      value={formData.registrationUrl}
                      onChange={(e) =>
                        setFormData({ ...formData, registrationUrl: e.target.value })
                      }
                      className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                      placeholder="https://event.webinarjam.com/..."
                    />
                    {linkOnly && (
                      <p className="mt-1 text-xs text-teal-300/90">
                        Attendees leave ConferenceOS for this link.
                      </p>
                    )}
                  </div>
                  <div className={linkOnly ? 'rounded-lg border border-teal-700/40 bg-teal-950/20 p-4' : ''}>
                    <label className="block text-sm font-medium text-gray-300 mb-2">
                      Live Room / Join URL{linkOnly ? ' (used when live)' : ''}
                    </label>
                    <input
                      type="url"
                      value={formData.joinUrl}
                      onChange={(e) => setFormData({ ...formData, joinUrl: e.target.value })}
                      className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                      placeholder="https://event.webinarjam.com/..."
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-300 mb-2">
                      Host URL (Optional{linkOnly ? ' — not public' : ''})
                    </label>
                    <input
                      type="url"
                      value={formData.hostUrl}
                      onChange={(e) => setFormData({ ...formData, hostUrl: e.target.value })}
                      className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                      placeholder="https://..."
                    />
                  </div>
                </>
              )}

              {(
                ['ZOOM', 'LIVESTORM', 'STREAMYARD'] as const
              ).includes(
                formData.provider as 'ZOOM' | 'LIVESTORM' | 'STREAMYARD'
              ) && (
                <>
                  {linkOnly && (
                    <div className="rounded-lg border border-teal-700/40 bg-teal-950/20 p-4">
                      <label className="mb-2 block text-sm font-medium text-gray-300">
                        Registration URL (preferred public CTA)
                      </label>
                      <input
                        type="url"
                        value={formData.registrationUrl}
                        onChange={(e) =>
                          setFormData({ ...formData, registrationUrl: e.target.value })
                        }
                        className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white"
                        placeholder="https://..."
                      />
                      <p className="mt-1 text-xs text-teal-300/90">
                        Attendees leave ConferenceOS for this link when set.
                      </p>
                    </div>
                  )}
                  <div className={linkOnly ? 'rounded-lg border border-teal-700/40 bg-teal-950/20 p-4' : ''}>
                    <label className="mb-2 block text-sm font-medium text-gray-300">
                      Join URL{linkOnly ? ' (fallback / live room)' : ''}
                    </label>
                    <input
                      type="url"
                      value={formData.joinUrl}
                      onChange={(e) => setFormData({ ...formData, joinUrl: e.target.value })}
                      className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white"
                      placeholder="https://..."
                    />
                  </div>
                  <div>
                    <label className="mb-2 block text-sm font-medium text-gray-300">
                      Host URL{linkOnly ? ' (optional — not public)' : ''}
                    </label>
                    <input
                      type="url"
                      value={formData.hostUrl}
                      onChange={(e) => setFormData({ ...formData, hostUrl: e.target.value })}
                      className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white"
                      placeholder="https://..."
                    />
                  </div>
                  {!linkOnly && (
                    <div>
                      <label className="mb-2 block text-sm font-medium text-gray-300">
                        Registration URL (Optional)
                      </label>
                      <input
                        type="url"
                        value={formData.registrationUrl}
                        onChange={(e) =>
                          setFormData({ ...formData, registrationUrl: e.target.value })
                        }
                        className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white"
                        placeholder="https://..."
                      />
                    </div>
                  )}
                </>
              )}

              {formData.provider === 'YOUTUBE_LIVE' && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-gray-300 mb-2">
                      YouTube Video ID
                    </label>
                    <input
                      type="text"
                      value={formData.youtubeVideoId}
                      onChange={(e) =>
                        setFormData({ ...formData, youtubeVideoId: e.target.value })
                      }
                      className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                      placeholder="dQw4w9WgXcQ"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-300 mb-2">
                      YouTube Stream Key
                    </label>
                    <input
                      type="password"
                      value={formData.youtubeStreamKey}
                      onChange={(e) =>
                        setFormData({ ...formData, youtubeStreamKey: e.target.value })
                      }
                      className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                      placeholder="rtmp key"
                    />
                  </div>
                </>
              )}

              {formData.provider === 'CUSTOM_RTMP' && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-gray-300 mb-2">
                      Stream URL
                    </label>
                    <input
                      type="url"
                      value={formData.streamUrl}
                      onChange={(e) => setFormData({ ...formData, streamUrl: e.target.value })}
                      className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                      placeholder="rtmp://..."
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-300 mb-2">
                      Stream Key
                    </label>
                    <input
                      type="password"
                      value={formData.streamKey}
                      onChange={(e) => setFormData({ ...formData, streamKey: e.target.value })}
                      className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                      placeholder="stream key"
                    />
                  </div>
                </>
              )}

              {/* Recording URL - Available for all providers */}
              <div
                className={
                  linkOnly
                    ? 'rounded-lg border border-teal-700/40 bg-teal-950/20 p-4'
                    : ''
                }
              >
                <div className="mb-2 flex items-center gap-2">
                  <label className="block text-sm font-medium text-gray-300">
                    Recording URL
                    {linkOnly ? ' (public CTA after session ends)' : ' (Optional)'}
                  </label>
                  <FieldHelp fieldKey="virtual.recordingUrl" label="Recording URL" />
                </div>
                <input
                  type="url"
                  value={formData.recordingUrl}
                  onChange={(e) => setFormData({ ...formData, recordingUrl: e.target.value })}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 text-white px-4 py-2"
                  placeholder="https://..."
                  aria-describedby={fieldHelpDescribedById('virtual.recordingUrl')}
                />
                {linkOnly && (
                  <p className="mt-1 text-xs text-teal-300/90">
                    When the session or event is over, the public page swaps the register/join
                    button for this recording link.
                  </p>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex gap-3 pt-6">
                <button
                  onClick={handleSaveVirtualSession}
                  disabled={isLoading}
                  className="flex-1 flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-6 py-3 font-semibold text-white hover:bg-blue-700 transition-colors disabled:opacity-50"
                >
                  <Save className="h-4 w-4" />
                  {isLoading
                    ? 'Saving...'
                    : editingVirtualId
                      ? 'Save Changes'
                      : 'Create Virtual Session'}
                </button>
                <button
                  onClick={handleCloseModal}
                  className="flex-1 rounded-lg border border-gray-600 px-6 py-3 font-semibold text-gray-300 hover:bg-gray-700 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Registrations Modal */}
      {showRegistrationsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="relative w-full max-w-4xl rounded-lg bg-gray-800 p-8 max-h-[90vh] overflow-y-auto">
            <button
              onClick={() => setShowRegistrationsModal(false)}
              className="absolute right-4 top-4 rounded-lg p-2 text-gray-400 hover:bg-gray-700"
            >
              <X className="h-6 w-6" />
            </button>

            <div className="mb-6 flex flex-wrap items-center justify-between gap-3 pr-10">
              <h2 className="text-2xl font-bold text-white">Virtual Session Attendees</h2>
              {selectedVirtualSessionId && (
                <button
                  type="button"
                  onClick={() => {
                    const session = virtualSessions.find(
                      (s) => s.virtualSession?.id === selectedVirtualSessionId
                    );
                    handleOpenCsvImport(
                      selectedVirtualSessionId,
                      session?.title ?? 'Virtual session'
                    );
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                >
                  <Upload className="h-4 w-4" aria-hidden={true} />
                  Import WebinarJam CSV
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-gray-300">
                <thead className="border-b border-gray-700">
                  <tr>
                    <th className="px-4 py-3 text-left font-semibold text-white">Name</th>
                    <th className="px-4 py-3 text-left font-semibold text-white">Email</th>
                    <th className="px-4 py-3 text-left font-semibold text-white">Organization</th>
                    <th className="px-4 py-3 text-left font-semibold text-white">Watch Time</th>
                    <th className="px-4 py-3 text-left font-semibold text-white">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-700">
                  {registrations.map((reg) => (
                    <tr key={reg.id} className="hover:bg-gray-700/50">
                      <td className="px-4 py-3">
                        {reg.firstName} {reg.lastName}
                      </td>
                      <td className="px-4 py-3">{reg.email}</td>
                      <td className="px-4 py-3">{reg.organization || '-'}</td>
                      <td className="px-4 py-3">
                        {reg.watchTimeSeconds
                          ? `${Math.round(reg.watchTimeSeconds / 60)}m`
                          : '-'}
                      </td>
                      <td className="px-4 py-3">
                        {reg.joinedAt ? (
                          <span className="text-green-400">Attended</span>
                        ) : (
                          <span className="text-yellow-400">Registered</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {registrations.length === 0 && (
                <div className="text-center py-8 text-gray-400">
                  No registrations yet
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end">
              <button
                onClick={() => setShowRegistrationsModal(false)}
                className="rounded-lg border border-gray-600 px-6 py-2 font-semibold text-gray-300 hover:bg-gray-700 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {csvImportVirtualSessionId && (
        <WebinarCsvImportPanel
          slug={event.slug}
          virtualSessionId={csvImportVirtualSessionId}
          sessionTitle={csvImportSessionTitle}
          open={showCsvImport}
          onClose={() => {
            setShowCsvImport(false);
            setCsvImportVirtualSessionId(null);
          }}
          onImported={() => {
            if (
              showRegistrationsModal &&
              selectedVirtualSessionId === csvImportVirtualSessionId
            ) {
              void handleViewRegistrations(csvImportVirtualSessionId);
            }
          }}
        />
      )}
    </div>
  );
}
