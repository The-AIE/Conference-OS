'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { format } from 'date-fns';
import {
  ChevronDown,
  Edit2,
  Eye,
  Plus,
  Trash2,
  Upload,
  Users,
  Zap,
} from 'lucide-react';
import { getWebinarProviderLabel } from '@/lib/webinar-providers';
import type { VirtualManagerEvent } from '../virtual-manager-types';
import type { VirtualManagerController } from '../use-virtual-manager-controller';

export function VirtualSessionsSection({
  controller,
  event,
}: {
  controller: VirtualManagerController;
  event: VirtualManagerEvent;
}) {
  const {
    expandedSessionId,
    getProviderColor,
    getStatusColor,
    handleCreateVirtualSession,
    handleDeleteVirtualSession,
    handleEditVirtualSession,
    handleOpenCsvImport,
    handleUpdateStatus,
    handleViewRegistrations,
    isLoading,
    nonVirtualSessions,
    setExpandedSessionId,
    virtualSessions,
  } = controller;

  return (
    <>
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
    </>
  );
}
