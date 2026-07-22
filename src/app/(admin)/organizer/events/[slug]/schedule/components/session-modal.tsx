'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useEffect } from 'react';
import { Session, Track, Room, SessionType } from '@prisma/client';
import { X } from 'lucide-react';
import SessionImagePicker from './session-image-picker';
import WorkshopMaterialsEditor from './workshop-materials-editor';
import type { ScheduleSession, WorkshopMaterialSummary } from '../schedule-types';

// Matches schedule-builder.tsx: initial sessions come from page.tsx with
// ISO string dates, sessions created/updated via server actions come back
// with native Date fields, so this accepts either.
type SessionWithRelations = ScheduleSession;

interface SessionModalProps {
  open: boolean;
  mode: 'create' | 'edit';
  session?: SessionWithRelations;
  eventId: string;
  tracks: Track[];
  rooms: Room[];
  onClose: () => void;
  onCreate: (data: Omit<Session, 'id' | 'eventId' | 'createdAt'>) => Promise<void>;
  onUpdate: (sessionId: string, data: Partial<Omit<Session, 'id' | 'eventId' | 'createdAt'>>) => Promise<void>;
  onWorkshopMaterialsChange?: (
    sessionId: string,
    materials: WorkshopMaterialSummary[]
  ) => void;
}

const SESSION_TYPES: SessionType[] = [
  'TALK',
  'KEYNOTE',
  'WORKSHOP',
  'PANEL',
  'BREAK',
  'LUNCH',
  'NETWORKING',
  'LIGHTNING',
];

export default function SessionModal({
  open,
  mode,
  session,
  eventId,
  tracks,
  rooms,
  onClose,
  onCreate,
  onUpdate,
  onWorkshopMaterialsChange,
}: SessionModalProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    speakerName: '',
    speakerTitle: '',
    speakerCompany: '',
    speakerBio: '',
    speakerPhoto: '',
    speakerXHandle: '',
    speakerLinkedin: '',
    startTime: '',
    endTime: '',
    sessionType: 'TALK' as SessionType,
    trackId: '',
    roomId: '',
    slidesUrl: '',
    recordingUrl: '',
    // Feature image is stored in slidesBaseUrl until a dedicated field lands
    featureImageUrl: '',
    isPublished: false,
    capacityOverride: '',
  });

  // Initialize form data when session changes
  useEffect(() => {
    if (session && mode === 'edit') {
      setFormData({
        title: session.title,
        description: session.description || '',
        speakerName: session.speakerName || '',
        speakerTitle: session.speakerTitle || '',
        speakerCompany: session.speakerCompany || '',
        speakerBio: session.speakerBio || '',
        speakerPhoto: session.speakerPhoto || '',
        speakerXHandle: session.speakerXHandle || '',
        speakerLinkedin: session.speakerLinkedin || '',
        startTime: new Date(session.startTime).toISOString().slice(0, 16),
        endTime: new Date(session.endTime).toISOString().slice(0, 16),
        sessionType: session.sessionType,
        trackId: session.trackId || '',
        roomId: session.roomId || '',
        slidesUrl: session.slidesUrl || '',
        recordingUrl: session.recordingUrl || '',
        featureImageUrl: session.slidesBaseUrl || '',
        isPublished: session.isPublished,
        capacityOverride: session.capacityOverride?.toString() || '',
      });
    } else {
      setFormData({
        title: '',
        description: '',
        speakerName: '',
        speakerTitle: '',
        speakerCompany: '',
        speakerBio: '',
        speakerPhoto: '',
        speakerXHandle: '',
        speakerLinkedin: '',
        startTime: '',
        endTime: '',
        sessionType: 'TALK',
        trackId: '',
        roomId: '',
        slidesUrl: '',
        recordingUrl: '',
        featureImageUrl: '',
        isPublished: false,
        capacityOverride: '',
      });
    }
  }, [session, mode, open]);

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const { name, value, type } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]:
        type === 'checkbox' ? (e.target as HTMLInputElement).checked : value,
    }));
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      const data = {
        title: formData.title,
        description: formData.description || null,
        speakerName: formData.speakerName || null,
        speakerTitle: formData.speakerTitle || null,
        speakerCompany: formData.speakerCompany || null,
        speakerBio: formData.speakerBio || null,
        speakerPhoto: formData.speakerPhoto || null,
        speakerXHandle: formData.speakerXHandle || null,
        speakerLinkedin: formData.speakerLinkedin || null,
        startTime: new Date(formData.startTime),
        endTime: new Date(formData.endTime),
        sessionType: formData.sessionType,
        trackId: formData.trackId || null,
        roomId: formData.roomId || null,
        slidesUrl: formData.slidesUrl || null,
        recordingUrl: formData.recordingUrl || null,
        // Store feature image in slidesBaseUrl until schema gets a dedicated field
        slidesBaseUrl: formData.featureImageUrl || null,
        isPublished: formData.isPublished,
        capacityOverride: formData.capacityOverride ? parseInt(formData.capacityOverride) : null,
      };

      if (mode === 'create') {
        await onCreate({ ...data, slug: null, tags: [], slideCount: 0 });
      } else if (session) {
        await onUpdate(session.id, data);
      }
    } finally {
      setIsLoading(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-gray-800 rounded-lg w-full max-w-2xl max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-gray-800 border-b border-gray-700 p-6 flex justify-between items-center">
          <h2 className="text-2xl font-bold text-white">
            {mode === 'create' ? 'Create Session' : 'Edit Session'}
          </h2>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-white"
          >
            <X size={24} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-6">
          {/* Basic Info */}
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">
              Title *
            </label>
            <input
              type="text"
              name="title"
              value={formData.title}
              onChange={handleChange}
              required
              className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              placeholder="Session title"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">
              Description
            </label>
            <textarea
              name="description"
              value={formData.description}
              onChange={handleChange}
              rows={4}
              className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              placeholder="Session description"
            />
          </div>

          {/* Feature Image — AI gallery picker */}
          <div className="border-t border-gray-700 pt-6">
            <h3 className="text-lg font-semibold text-white mb-1">Feature Image</h3>
            <p className="text-xs text-gray-400 mb-3">
              Used as the session card cover on the public schedule and track pages.
              {mode === 'create' && (
                <span className="text-purple-400"> Save the session first to unlock AI suggestions.</span>
              )}
            </p>
            <SessionImagePicker
              sessionId={mode === 'edit' ? session?.id : undefined}
              value={formData.featureImageUrl}
              onChange={(url) => setFormData((prev) => ({ ...prev, featureImageUrl: url }))}
            />
          </div>

          {/* Speaker Info */}
          <div className="border-t border-gray-700 pt-6">
            <h3 className="text-lg font-semibold text-white mb-4">Speaker Information</h3>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Speaker Name
                </label>
                <input
                  type="text"
                  name="speakerName"
                  value={formData.speakerName}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="Speaker name"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Speaker Photo URL
                </label>
                <input
                  type="url"
                  name="speakerPhoto"
                  value={formData.speakerPhoto}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="https://example.com/photo.jpg"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Speaker Title
                </label>
                <input
                  type="text"
                  name="speakerTitle"
                  value={formData.speakerTitle}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="e.g. VP of Engineering"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Speaker Company
                </label>
                <input
                  type="text"
                  name="speakerCompany"
                  value={formData.speakerCompany}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="e.g. Anthropic"
                />
              </div>
            </div>

            <div className="mt-4">
              <label className="block text-sm font-medium text-gray-300 mb-2">
                Speaker Bio
              </label>
              <textarea
                name="speakerBio"
                value={formData.speakerBio}
                onChange={handleChange}
                rows={3}
                className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                placeholder="Speaker biography"
              />
            </div>

            <div className="grid grid-cols-2 gap-4 mt-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  X Handle
                </label>
                <input
                  type="text"
                  name="speakerXHandle"
                  value={formData.speakerXHandle}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="@handle"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  LinkedIn URL
                </label>
                <input
                  type="url"
                  name="speakerLinkedin"
                  value={formData.speakerLinkedin}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="LinkedIn URL"
                />
              </div>
            </div>
          </div>

          {/* Time & Location */}
          <div className="border-t border-gray-700 pt-6">
            <h3 className="text-lg font-semibold text-white mb-4">Date & Time</h3>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Start Time *
                </label>
                <input
                  type="datetime-local"
                  name="startTime"
                  value={formData.startTime}
                  onChange={handleChange}
                  required
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  End Time *
                </label>
                <input
                  type="datetime-local"
                  name="endTime"
                  value={formData.endTime}
                  onChange={handleChange}
                  required
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Session Details */}
          <div className="border-t border-gray-700 pt-6">
            <h3 className="text-lg font-semibold text-white mb-4">Session Details</h3>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Session Type *
                </label>
                <select
                  name="sessionType"
                  value={formData.sessionType}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
                >
                  {SESSION_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {type}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Track
                </label>
                <select
                  name="trackId"
                  value={formData.trackId}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
                >
                  <option value="">No Track</option>
                  {tracks.map((track) => (
                    <option key={track.id} value={track.id}>
                      {track.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Room
                </label>
                <select
                  name="roomId"
                  value={formData.roomId}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
                >
                  <option value="">No Room</option>
                  {rooms.map((room) => (
                    <option key={room.id} value={room.id}>
                      {room.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Capacity Override
                </label>
                <input
                  type="number"
                  name="capacityOverride"
                  value={formData.capacityOverride}
                  onChange={handleChange}
                  min="0"
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="Leave empty to use room capacity"
                />
              </div>
            </div>
          </div>

          {/* Resources */}
          <div className="border-t border-gray-700 pt-6">
            <h3 className="text-lg font-semibold text-white mb-4">Resources</h3>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Slides URL
                </label>
                <input
                  type="url"
                  name="slidesUrl"
                  value={formData.slidesUrl}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="https://example.com/slides"
                />
              </div>

              <div>
                <label
                  htmlFor="recordingUrl"
                  className="block text-sm font-medium text-gray-300 mb-2"
                >
                  Recording URL
                </label>
                <input
                  id="recordingUrl"
                  type="url"
                  name="recordingUrl"
                  value={formData.recordingUrl}
                  onChange={handleChange}
                  maxLength={2048}
                  aria-describedby="recording-url-help"
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  placeholder="https://example.com/recording"
                />
                <p id="recording-url-help" className="mt-2 text-sm text-gray-400">
                  Use an HTTP(S) link up to 2,048 characters. Leave blank to remove it.
                </p>
              </div>
            </div>
          </div>

          {/* Workshop materials — edit mode only (session must exist) */}
          {formData.sessionType === 'WORKSHOP' && mode === 'edit' && session && (
            <WorkshopMaterialsEditor
              eventId={eventId}
              sessionId={session.id}
              materials={session.workshopMaterials ?? []}
              onChange={(materials) =>
                onWorkshopMaterialsChange?.(session.id, materials)
              }
            />
          )}
          {formData.sessionType === 'WORKSHOP' && mode === 'create' && (
            <div className="border-t border-gray-700 pt-6">
              <h3 className="mb-1 text-lg font-semibold text-white">
                Workshop materials
              </h3>
              <p className="text-xs text-purple-300">
                Save the workshop session first, then reopen edit to attach
                materials.
              </p>
            </div>
          )}

          {/* Publish Status */}
          <div className="border-t border-gray-700 pt-6">
            <label className="flex items-center gap-3">
              <input
                type="checkbox"
                name="isPublished"
                checked={formData.isPublished}
                onChange={handleChange}
                className="w-4 h-4 rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-sm font-medium text-gray-300">
                Publish this session
              </span>
            </label>
          </div>

          {/* Form Actions */}
          <div className="border-t border-gray-700 pt-6 flex gap-3 justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg font-medium transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isLoading}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? 'Saving...' : mode === 'create' ? 'Create' : 'Update'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
