'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { captureClientError } from "@/lib/client-errors";
import { cfpCloseDateInputValue, cfpCloseInstantFromInput } from '@/lib/cfp-close-date';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Event, Track, Room } from '@prisma/client';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import {
  updateCfpConfig,
  createTrack,
  deleteTrack,
} from '../actions';
import { toast } from 'sonner';
import { Trash2, Plus } from 'lucide-react';

interface CfpConfigSectionProps {
  event: Event & {
    tracks: (Track & { room: Room | null })[];
  };
}

export default function CfpConfigSection({ event }: CfpConfigSectionProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [cfpOpen, setCfpOpen] = useState(event.cfpOpen);
  const [scholarshipOpen, setScholarshipOpen] = useState(event.scholarshipOpen);
  const [cfpCloseDate, setCfpCloseDate] = useState(
    cfpCloseDateInputValue(event.cfpCloseDate, event.timezone)
  );

  const [showCreateTrack, setShowCreateTrack] = useState(false);
  const [trackForm, setTrackForm] = useState({
    name: '',
    description: '',
    color: '#3b82f6',
  });

  const handleSaveConfig = async () => {
    setIsLoading(true);
    try {
      await updateCfpConfig(event.id, {
        cfpOpen,
        cfpCloseDate: cfpCloseDate ? cfpCloseInstantFromInput(cfpCloseDate, event.timezone) : null,
        scholarshipOpen,
      });
      toast.success('CFP configuration updated');
    } catch (error) {
      toast.error('Failed to update CFP configuration');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "cfp-config",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateTrack = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      await createTrack(event.id, {
        name: trackForm.name,
        description: trackForm.description || null,
        color: trackForm.color,
        roomId: null,
      });
      toast.success('Track created');
      setTrackForm({
        name: '',
        description: '',
        color: '#3b82f6',
      });
      setShowCreateTrack(false);
      router.refresh();
    } catch (error) {
      toast.error('Failed to create track');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "cfp-config",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteTrack = async (id: string) => {
    if (!confirm('Are you sure you want to delete this track?')) return;

    setIsLoading(true);
    try {
      await deleteTrack(id);
      toast.success('Track deleted');
      router.refresh();
    } catch (error) {
      toast.error('Failed to delete track');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "cfp-config",
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl font-bold text-white mb-6">CFP Configuration</h2>

      <div className="space-y-6">
        {/* CFP Settings */}
        <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
          <h3 className="text-lg font-semibold text-white mb-4">Settings</h3>

          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="cfpOpen"
                checked={cfpOpen}
                onChange={(e) => setCfpOpen(e.target.checked)}
                aria-describedby={fieldHelpDescribedById('event-settings.cfpOpen')}
                className="rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <label
                htmlFor="cfpOpen"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-300"
              >
                Call for Papers Open
                <FieldHelp
                  fieldKey="event-settings.cfpOpen"
                  label="Call for Papers Open"
                />
              </label>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="scholarshipOpen"
                checked={scholarshipOpen}
                onChange={(e) => setScholarshipOpen(e.target.checked)}
                aria-describedby={fieldHelpDescribedById('event-settings.scholarshipOpen')}
                className="rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <label
                htmlFor="scholarshipOpen"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-300"
              >
                Scholarship Applications Open
                <FieldHelp
                  fieldKey="event-settings.scholarshipOpen"
                  label="Scholarship Applications Open"
                />
              </label>
            </div>

            <div>
              <label
                htmlFor="event-settings-cfp-close-date"
                className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
              >
                CFP Close Date
                <FieldHelp
                  fieldKey="event-settings.cfpCloseDate"
                  label="CFP Close Date"
                />
              </label>
              <input
                id="event-settings-cfp-close-date"
                type="date"
                value={cfpCloseDate}
                onChange={(e) => setCfpCloseDate(e.target.value)}
                aria-describedby={fieldHelpDescribedById('event-settings.cfpCloseDate')}
                className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <button
              onClick={handleSaveConfig}
              disabled={isLoading}
              className="rounded-lg bg-blue-600 px-6 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {isLoading ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        </div>

        {/* Tracks */}
        <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-semibold text-white">
              Tracks ({event.tracks.length})
            </h3>
            {!showCreateTrack && (
              <button
                onClick={() => setShowCreateTrack(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 transition-colors"
              >
                <Plus className="h-4 w-4" />
                Add Track
              </button>
            )}
          </div>

          {showCreateTrack && (
            <form
              onSubmit={handleCreateTrack}
              className="mb-6 rounded-lg bg-gray-700 p-4 space-y-4"
            >
              <div>
                <label
                  htmlFor="cfp-track-name"
                  className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                >
                  Track Name
                  <FieldHelp fieldKey="cfp-config.trackName" label="Track Name" />
                </label>
                <input
                  id="cfp-track-name"
                  type="text"
                  required
                  value={trackForm.name}
                  onChange={(e) =>
                    setTrackForm({ ...trackForm, name: e.target.value })
                  }
                  placeholder="e.g., Backend, Frontend"
                  aria-describedby={fieldHelpDescribedById('cfp-config.trackName')}
                  className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="cfp-track-description"
                  className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                >
                  Description
                  <FieldHelp
                    fieldKey="cfp-config.trackDescription"
                    label="Description"
                  />
                </label>
                <input
                  id="cfp-track-description"
                  type="text"
                  value={trackForm.description}
                  onChange={(e) =>
                    setTrackForm({
                      ...trackForm,
                      description: e.target.value,
                    })
                  }
                  placeholder="Optional description"
                  aria-describedby={fieldHelpDescribedById('cfp-config.trackDescription')}
                  className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="cfp-track-color"
                  className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                >
                  Color
                  <FieldHelp fieldKey="cfp-config.trackColor" label="Color" />
                </label>
                <input
                  id="cfp-track-color"
                  type="color"
                  value={trackForm.color}
                  onChange={(e) =>
                    setTrackForm({ ...trackForm, color: e.target.value })
                  }
                  aria-describedby={fieldHelpDescribedById('cfp-config.trackColor')}
                  className="w-full rounded bg-gray-600 border border-gray-500 h-10 cursor-pointer"
                />
              </div>

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={isLoading}
                  className="flex-1 rounded bg-green-600 px-3 py-1 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50 transition-colors"
                >
                  {isLoading ? 'Creating...' : 'Create'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateTrack(false)}
                  className="rounded bg-gray-600 px-3 py-1 text-sm font-medium text-white hover:bg-gray-500 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {event.tracks.length === 0 ? (
            <div
              role="status"
              className="rounded-xl border border-dashed border-gray-600 bg-gray-900/40 px-4 py-6 text-center"
            >
              <p className="text-sm font-medium text-white">No tracks yet</p>
              <p className="mt-1 text-xs text-gray-400">
                Create a track so speakers can pick a topic preference.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {event.tracks.map((track) => (
                <div
                  key={track.id}
                  className="rounded bg-gray-700 p-4 flex items-center justify-between"
                >
                  <div className="flex items-center gap-3 flex-1">
                    <div
                      className="h-4 w-4 rounded-full border border-gray-600"
                      style={{ backgroundColor: track.color || '#3b82f6' }}
                    />
                    <div>
                      <h4 className="font-medium text-white">{track.name}</h4>
                      {track.description && (
                        <p className="text-xs text-gray-400">
                          {track.description}
                        </p>
                      )}
                      {track.room && (
                        <p className="text-xs text-gray-400">
                          Room: {track.room.name}
                        </p>
                      )}
                    </div>
                  </div>
                  <button
                    onClick={() => handleDeleteTrack(track.id)}
                    disabled={isLoading}
                    className="rounded p-2 text-red-400 hover:bg-red-900/20 disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
