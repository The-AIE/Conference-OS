'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import type { WebinarProvider } from '@prisma/client';
import { AlertCircle, CloudUpload, Link2, Save, X } from 'lucide-react';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import type {
  BeehiivWebinarUiStatus,
  VirtualManagerController,
} from '../use-virtual-manager-controller';

export function VirtualSessionModal({
  beehiivStatus,
  controller,
}: {
  beehiivStatus: BeehiivWebinarUiStatus;
  controller: VirtualManagerController;
}) {
  const {
    activeSessionId,
    beehiivBusy,
    beehiivMessage,
    editingVirtualId,
    formData,
    handleCloseModal,
    handleCreateOnBeehiiv,
    handleLinkBeehiiv,
    handleSaveVirtualSession,
    isLoading,
    linkOnly,
    linkWebinarId,
    setFormData,
    setLinkWebinarId,
    showCreateModal,
  } = controller;

  return (
    <>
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
    </>
  );
}
