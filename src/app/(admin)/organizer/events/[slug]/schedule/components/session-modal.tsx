'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState, useEffect } from 'react';
import type { Session, Track, Room, SessionType } from '@prisma/client';
import { X } from 'lucide-react';
import {
  sessionEnforcesOnePerTimeslot,
  withOnePerTimeslotTag,
} from '@/lib/session-signups';
import SessionImagePicker from './session-image-picker';
import WorkshopMaterialsEditor from './workshop-materials-editor';
import SpeakerAccountLinkField from './speaker-account-link-field';
import CoSpeakersEditor, {
  coSpeakersFromDrafts,
  draftsFromSessionSpeakers,
  primaryIsLineupLabel,
  type CoSpeakerDraft,
} from './co-speakers-editor';
import type {
  CoSpeakersPayload,
  ScheduleSession,
  WorkshopMaterialSummary,
} from '../schedule-types';
import { seededBadgeLabel } from '@/lib/seed-provenance';
import { MAX_SPEAKER_BLURB_LENGTH } from '@/lib/speaker-blurb';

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
  onCreate: (data: Omit<Session, 'id' | 'eventId' | 'createdAt' | 'isFeatured' | 'featuredOrder' | 'seedBatch' | 'speakerClerkUserId'> & CoSpeakersPayload) => Promise<void>;
  onUpdate: (sessionId: string, data: Partial<Omit<Session, 'id' | 'eventId' | 'createdAt' | 'seedBatch' | 'speakerClerkUserId'>> & CoSpeakersPayload) => Promise<void>;
  /** Only offered in edit mode — opens the parent's confirm dialog. */
  onDelete?: (session: SessionWithRelations) => void;
  /**
   * #2001 round 3: the session's current linked account, kept apart from
   * `session`. A Link or Unlink updates this without replacing `session`, whose
   * identity drives the form's initialization effect, so unsaved edits stay.
   * Omitted: `session.speakerClerkUserId`.
   */
  speakerClerkUserId?: string | null;
  /** #2001: a Link or Unlink succeeded; update the parent's session list. */
  onSpeakerAccountLinkChange?: (sessionId: string, clerkUserId: string | null) => void;
  onWorkshopMaterialsChange?: (
    sessionId: string,
    materials: WorkshopMaterialSummary[]
  ) => void;
  /**
   * #2001: the session's current workshop materials, kept apart from
   * `session`. Adding or removing a material updates this without replacing
   * `session`, whose identity drives the form's initialization effect, so
   * unsaved edits stay. Omitted: `session.workshopMaterials`.
   */
  workshopMaterials?: WorkshopMaterialSummary[];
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
  onDelete,
  onWorkshopMaterialsChange,
  workshopMaterials,
  speakerClerkUserId,
  onSpeakerAccountLinkChange,
}: SessionModalProps) {
  const [isLoading, setIsLoading] = useState(false);
  /** Panelists / co-presenters after the primary speaker, in lineup order. */
  const [coSpeakers, setCoSpeakers] = useState<CoSpeakerDraft[]>([]);
  const [formData, setFormData] = useState({
    title: '',
    description: '',
    speakerName: '',
    speakerTitle: '',
    speakerCompany: '',
    speakerBio: '',
    speakerBlurb: '',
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
    /** Capacity-limited sessions require attendee sign-up (#138). */
    requireSignup: false,
    /**
     * #726: product on/off for seat reservations.
     * '' = inherit event default; 'on' / 'off' force.
     */
    signupsEnabledMode: '' as '' | 'on' | 'off',
    /** Optional one-reservation-per-time-slot (Session.tags). */
    onePerTimeslot: false,
  });

  // Initialize form data when session changes
  useEffect(() => {
    if (session && mode === 'edit') {
      const roomCap =
        session.room?.capacity ??
        rooms.find((r) => r.id === session.roomId)?.capacity ??
        null;
      const hasPositiveOverride =
        session.capacityOverride != null && session.capacityOverride > 0;
      // Sign-up UI is capacity-driven (override or room). Checkbox reflects
      // either an explicit override or room-backed capacity in force.
      const requireSignup =
        hasPositiveOverride ||
        (session.capacityOverride == null && !!roomCap && roomCap > 0);

      setFormData({
        title: session.title,
        description: session.description || '',
        speakerName: session.speakerName || '',
        speakerTitle: session.speakerTitle || '',
        speakerCompany: session.speakerCompany || '',
        speakerBio: session.speakerBio || '',
        speakerBlurb: session.speakerBlurb || '',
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
        requireSignup,
        signupsEnabledMode:
          session.signupsEnabled === true
            ? 'on'
            : session.signupsEnabled === false
              ? 'off'
              : '',
        onePerTimeslot: sessionEnforcesOnePerTimeslot(session.tags),
      });
      setCoSpeakers(draftsFromSessionSpeakers(session.speakers, session.speakerName));
    } else {
      setCoSpeakers([]);
      setFormData({
        title: '',
        description: '',
        speakerName: '',
        speakerTitle: '',
        speakerCompany: '',
        speakerBio: '',
        speakerBlurb: '',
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
        requireSignup: false,
        signupsEnabledMode: '',
        onePerTimeslot: false,
      });
    }
  }, [session, mode, open, rooms]);

  const selectedRoomCapacity =
    rooms.find((r) => r.id === formData.roomId)?.capacity ?? null;

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const { name, value, type } = e.target;
    const checked =
      type === 'checkbox' ? (e.target as HTMLInputElement).checked : undefined;

    setFormData((prev) => {
      const next = {
        ...prev,
        [name]: type === 'checkbox' ? checked : value,
      };

      // Require sign-up: default capacity to room when enabling without override.
      if (name === 'requireSignup' && checked === true) {
        if (!prev.capacityOverride) {
          const roomCap =
            rooms.find((r) => r.id === prev.roomId)?.capacity ?? null;
          if (roomCap != null && roomCap > 0) {
            next.capacityOverride = String(roomCap);
          }
        }
      }
      // Disabling clears override so room-only fallback no longer offers sign-up
      // unless a room remains — set override to null and leave room capacity
      // alone; public resolve still falls back to room. To fully disable with
      // a room assigned, set capacity override empty AND we store a 0? Schema
      // treats 0 as unlimited. Clearing override keeps room fallback.
      // When unchecked, set capacityOverride empty; if room exists, sign-ups
      // still appear. Document that organizers should set capacity only when
      // needed. Better: when unchecked, set capacityOverride empty and rely
      // on positive override only for signup in resolve — but schema says or room.
      // Keep prior semantics: uncheck just clears override field.

      if (name === 'requireSignup' && checked === false) {
        next.capacityOverride = '';
      }

      return next;
    });
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      let capacityOverride: number | null = formData.capacityOverride
        ? parseInt(formData.capacityOverride, 10)
        : null;
      if (Number.isNaN(capacityOverride as number)) capacityOverride = null;

      // When require signup is on but override empty, persist room capacity.
      if (formData.requireSignup && (capacityOverride == null || capacityOverride <= 0)) {
        const roomCap = selectedRoomCapacity;
        if (roomCap != null && roomCap > 0) {
          capacityOverride = roomCap;
        }
      }
      // When require signup is off, clear override so only room capacity
      // (if any) remains as the schema fallback.
      if (!formData.requireSignup) {
        capacityOverride = null;
      }

      const baseTags = session?.tags ?? [];
      const tags = withOnePerTimeslotTag(baseTags, formData.onePerTimeslot);

      const signupsEnabled: boolean | null =
        formData.signupsEnabledMode === 'on'
          ? true
          : formData.signupsEnabledMode === 'off'
            ? false
            : null;

      // isFeatured / featuredOrder are intentionally omitted — they are owned
      // by toggleFeaturedSession / moveFeaturedSession. Sending stale client
      // values here undoes a just-made reorder (#1064).
      const data = {
        title: formData.title,
        description: formData.description || null,
        speakerName: formData.speakerName || null,
        speakerTitle: formData.speakerTitle || null,
        speakerCompany: formData.speakerCompany || null,
        speakerBio: formData.speakerBio || null,
        speakerBlurb: formData.speakerBlurb,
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
        highlightVideoUrl: null,
        // Store feature image in slidesBaseUrl until schema gets a dedicated field
        slidesBaseUrl: formData.featureImageUrl || null,
        isPublished: formData.isPublished,
        capacityOverride,
        signupsEnabled,
        tags,
        coSpeakers: coSpeakersFromDrafts(coSpeakers),
      };

      if (mode === 'create') {
        await onCreate({
          ...data,
          slug: null,
          slideCount: 0,
          // #166 recap fields start empty; generation is organizer-gated.
          recapSummary: null,
          newsletterSummary: null,
          recapAiGeneratedAt: null,
          recapPublished: false,
        });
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
            {mode === 'edit' && seededBadgeLabel(session?.seedBatch) ? (
              <span className="ml-3 align-middle rounded bg-amber-900/60 px-2 py-0.5 text-xs font-medium text-amber-300">
                Seeded
              </span>
            ) : null}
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
            <h3 className="text-lg font-semibold text-white mb-1">Speaker Information</h3>
            <p className="text-xs text-gray-400 mb-4">
              {formData.sessionType === 'PANEL'
                ? 'Primary speaker (usually the moderator). Add panelists below.'
                : 'Primary speaker. For a co-presented talk, add co-speakers below.'}
            </p>
            {mode === 'edit' && session ? (
              <SpeakerAccountLinkField
                sessionId={session.id}
                expectedSpeakerName={session.speakerName ?? ''}
                linkedAccountId={
                  speakerClerkUserId === undefined
                    ? (session.speakerClerkUserId ?? null)
                    : speakerClerkUserId
                }
                onLinkedChange={(sessionId, clerkUserId) =>
                  onSpeakerAccountLinkChange?.(sessionId, clerkUserId)
                }
              />
            ) : null}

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
              <label
                htmlFor="speaker-blurb"
                className="block text-sm font-medium text-gray-300 mb-2"
              >
                Speaker one-liner
              </label>
              <input
                id="speaker-blurb"
                type="text"
                name="speakerBlurb"
                value={formData.speakerBlurb}
                onChange={handleChange}
                maxLength={MAX_SPEAKER_BLURB_LENGTH}
                aria-describedby="speaker-blurb-help"
                className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                placeholder="A single verbatim line for the speaker card"
              />
              <p id="speaker-blurb-help" className="mt-1 text-xs text-gray-400">
                Optional, one line, up to {MAX_SPEAKER_BLURB_LENGTH} characters.
                Leave blank to omit it.
              </p>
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

            <CoSpeakersEditor
              value={coSpeakers}
              onChange={setCoSpeakers}
              sessionType={formData.sessionType}
              primaryIsLabel={
                mode === 'edit' &&
                primaryIsLineupLabel(session?.speakers, session?.speakerName)
              }
            />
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
                  Capacity limit (sign-up)
                </label>
                <input
                  type="number"
                  name="capacityOverride"
                  value={formData.capacityOverride}
                  onChange={handleChange}
                  min="1"
                  disabled={!formData.requireSignup}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                  placeholder={
                    selectedRoomCapacity
                      ? `Default: room (${selectedRoomCapacity})`
                      : 'e.g. 30'
                  }
                />
                <p className="mt-1 text-xs text-gray-400">
                  Defaults to room capacity when set; overridable per session.
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-3">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  name="requireSignup"
                  checked={formData.requireSignup}
                  onChange={handleChange}
                  className="mt-1 rounded border-gray-600 bg-gray-700 text-blue-500 focus:ring-blue-500"
                />
                <span>
                  <span className="block text-sm font-medium text-gray-200">
                    Capacity-limited / require attendee sign-up
                  </span>
                  <span className="block text-xs text-gray-400 mt-0.5">
                    Attendees reserve a seat on the public session page. When
                    full, new requests join the waitlist. Also requires the
                    event-level (or forced) session sign-ups product flag.
                  </span>
                </span>
              </label>

              <div>
                <label
                  htmlFor="session-signups-enabled-mode"
                  className="block text-sm font-medium text-gray-200 mb-1"
                >
                  Session sign-ups (product on/off)
                </label>
                <select
                  id="session-signups-enabled-mode"
                  name="signupsEnabledMode"
                  value={formData.signupsEnabledMode}
                  onChange={handleChange}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
                >
                  <option value="">Inherit event default</option>
                  <option value="on">Force on for this session</option>
                  <option value="off">Force off for this session</option>
                </select>
                <p className="mt-1 text-xs text-gray-400">
                  Overrides the event settings default. Capacity limit still
                  required to open the reserve/waitlist form.
                </p>
              </div>

              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  name="onePerTimeslot"
                  checked={formData.onePerTimeslot}
                  onChange={handleChange}
                  className="mt-1 rounded border-gray-600 bg-gray-700 text-blue-500 focus:ring-blue-500"
                />
                <span>
                  <span className="block text-sm font-medium text-gray-200">
                    One reservation per overlapping time slot
                  </span>
                  <span className="block text-xs text-gray-400 mt-0.5">
                    Attendees cannot hold another active reservation that
                    overlaps this session.
                  </span>
                </span>
              </label>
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
              materials={workshopMaterials ?? session.workshopMaterials ?? []}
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
            {mode === 'edit' && session && onDelete && (
              <button
                type="button"
                onClick={() => onDelete(session)}
                className="mr-auto inline-flex items-center gap-1.5 rounded-md bg-red-950 px-3 py-2 text-sm font-medium text-red-300 transition hover:bg-red-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:cursor-not-allowed disabled:opacity-45"
                disabled={isLoading}
              >
                Delete session
              </button>
            )}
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
