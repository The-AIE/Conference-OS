'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useMemo, useState } from 'react';
import type { Session, Track, Room, SessionType } from '@prisma/client';
import { toast } from 'sonner';
import {
  createSession,
  updateSession,
  deleteSession,
  createTrack,
  updateTrack,
  deleteTrack,
  togglePublishSession,
  toggleFeaturedSession,
  moveFeaturedSession,
  bulkPublishSessions,
  moveSessionOnSchedule,
  scheduleAcceptedTalkOnSchedule,
} from './actions';
import SessionModal from './components/session-modal';
import { modalSpeakerAccountId, withSpeakerAccountLink } from './speaker-link-state';
import TrackModal from './components/track-modal';
import ConfirmDialog from './components/confirm-dialog';
import { ScheduleBoard } from './components/schedule-board';
import { TracksManager } from './components/tracks-manager';
import { SchedulePublishControl } from './components/schedule-publish-control';
import { ScheduleLintPanel } from './components/schedule-lint-panel';
import {
  SessionSignupsPanel,
  type OrganizerSessionSignupSummary,
} from './components/session-signups-panel';
import type { AcceptedTalk, ScheduleSession } from './schedule-types';
import { modalWorkshopMaterials } from './workshop-materials-state';
import {
  resizeEndTime,
  type SchedulePlacement,
  type ScheduledRoomPlacement,
} from '@/lib/schedule-editor';
import {
  lintSchedule,
  scheduleLintRevision,
  type ScheduleTrackPopularity,
} from '@/lib/schedule-lint';
import {
  formatSignupSummary,
  resolveSignupCapacity,
  sessionHasCapacity,
} from '@/lib/session-signups';
import { EmptyState } from '@/components/organizer';
import { ChevronDown, ChevronUp, Star } from 'lucide-react';
import { seededBadgeLabel } from '@/lib/seed-provenance';

// page.tsx serializes Date fields to ISO strings before passing initial
// props across the client boundary, but sessions/tracks created or updated
// here come back from server actions (actions.ts) with native Date fields
// revived by Next's RSC boundary. Both shapes flow into this same state,
// so the date fields accept either.
type SessionWithRelations = ScheduleSession;

interface ScheduleBuilderProps {
  event: {
    id: string;
    slug: string;
    name: string;
    startDate: string;
    endDate: string;
    timezone: string;
    scheduleStatus: 'DRAFT' | 'PUBLISHED' | null;
    schedulePublishedAt: string | null;
    // page.tsx only serializes each track's nested sessions, not the
    // track's own createdAt, so Track keeps its native Date field here.
    tracks: (Track & {
      room: Room | null;
      sessions: SessionWithRelations[];
    })[];
    sessions: SessionWithRelations[];
    venue: { rooms: Room[] } | null;
  };
  trackPopularity: ScheduleTrackPopularity;
  allSessions: SessionWithRelations[];
  acceptedTalks: AcceptedTalk[];
  /** #138 session sign-up rosters (loaded server-side). */
  signupSummaries?: OrganizerSessionSignupSummary[];
}

type ModalMode = 'create' | 'edit';

export default function ScheduleBuilder({
  event,
  trackPopularity,
  allSessions,
  acceptedTalks: initialAcceptedTalks,
  signupSummaries = [],
}: ScheduleBuilderProps) {
  const [sessions, setSessions] = useState<SessionWithRelations[]>(allSessions);
  const [tracks, setTracks] = useState(event.tracks);
  const [rooms] = useState(event.venue?.rooms || []);
  const [acceptedTalks, setAcceptedTalks] = useState(initialAcceptedTalks);
  const [view, setView] = useState<'board' | 'list' | 'signups'>('board');
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [undoMove, setUndoMove] = useState<{
    sessionId: string;
    before: SchedulePlacement;
    after: SchedulePlacement;
  } | null>(null);

  // Session management
  const [sessionModal, setSessionModal] = useState<{
    open: boolean;
    mode: ModalMode;
    session?: SessionWithRelations;
  }>({ open: false, mode: 'create' });

  // Track management
  const [trackModal, setTrackModal] = useState<{
    open: boolean;
    mode: ModalMode;
    track?: Track;
  }>({ open: false, mode: 'create' });
  const [tracksManagerOpen, setTracksManagerOpen] = useState(false);

  // Filters
  const [filterTrackId, setFilterTrackId] = useState<string | 'all'>('all');
  const [filterRoomId, setFilterRoomId] = useState<string | 'all'>('all');
  const [filterSessionType, setFilterSessionType] = useState<SessionType | 'all'>('all');

  // Delete confirmation
  const [deleteConfirm, setDeleteConfirm] = useState<{
    open: boolean;
    type: 'session' | 'track';
    id: string;
    title: string;
  } | null>(null);

  // Filter sessions
  const filteredSessions = sessions.filter((session) => {
    if (filterTrackId !== 'all' && session.trackId !== filterTrackId) return false;
    if (filterRoomId !== 'all' && session.roomId !== filterRoomId) return false;
    if (filterSessionType !== 'all' && session.sessionType !== filterSessionType) return false;
    return true;
  });

  // Sort by start time
  const sortedSessions = [...filteredSessions].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );
  const sessionCountByTrack = sessions.reduce<Record<string, number>>((counts, session) => {
    if (session.trackId) {
      counts[session.trackId] = (counts[session.trackId] ?? 0) + 1;
    }
    return counts;
  }, {});
  const lintFindings = useMemo(
    () =>
      lintSchedule({
        eventId: event.id,
        sessions,
        rooms,
        tracks,
        eventStartDate: event.startDate,
        eventEndDate: event.endDate,
        trackPopularity,
      }),
    [event.endDate, event.id, event.startDate, rooms, sessions, trackPopularity, tracks]
  );
  const lintRevision = useMemo(
    () =>
      scheduleLintRevision({
        eventId: event.id,
        sessions,
        rooms,
        tracks,
        eventStartDate: event.startDate,
        eventEndDate: event.endDate,
        trackPopularity,
      }),
    [event.endDate, event.id, event.startDate, rooms, sessions, trackPopularity, tracks]
  );

  // Handle session operations
  const handleCreateSession = async (data: Omit<Session, 'id' | 'eventId' | 'createdAt' | 'isFeatured' | 'featuredOrder' | 'seedBatch' | 'speakerClerkUserId'>) => {
    try {
      const newSession = await createSession(event.id, data);
      setSessions((current) => [
        ...current,
        {
          ...newSession,
          track: null,
          room: null,
          workshopMaterials: [],
        },
      ]);
      setSessionModal({ open: false, mode: 'create' });
      toast.success('Session created successfully');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'Failed to create session'
      );
    }
  };

  const handleUpdateSession = async (
    sessionId: string,
    data: Partial<Omit<Session, 'id' | 'eventId' | 'createdAt' | 'seedBatch' | 'speakerClerkUserId'>>
  ) => {
    try {
      const updated = await updateSession(event.id, sessionId, data);
      setSessions((current) =>
        current.map((s) => (s.id === sessionId ? { ...s, ...updated } : s))
      );
      setSessionModal({ open: false, mode: 'create' });
      toast.success('Session updated successfully');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : 'Failed to update session'
      );
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    try {
      await deleteSession(sessionId);
      setSessions((current) => current.filter((s) => s.id !== sessionId));
      setDeleteConfirm(null);
      toast.success('Session deleted successfully');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error('Failed to delete session');
    }
  };

  const handleTogglePublish = async (sessionId: string) => {
    try {
      const updated = await togglePublishSession(sessionId);
      setSessions((current) =>
        current.map((s) =>
          s.id === sessionId ? { ...s, isPublished: updated.isPublished } : s
        )
      );
      toast.success(`Session ${updated.isPublished ? 'published' : 'unpublished'}`);
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error('Failed to update publish status');
    }
  };

  const handleToggleFeatured = async (sessionId: string) => {
    try {
      const updated = await toggleFeaturedSession(sessionId);
      setSessions((current) =>
        current.map((session) =>
          session.id === sessionId
            ? {
                ...session,
                isFeatured: updated.isFeatured,
                featuredOrder: updated.featuredOrder,
              }
            : session
        )
      );
      toast.success(updated.isFeatured ? 'Session featured' : 'Session unfeatured');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error('Failed to update featured status');
    }
  };

  const handleMoveFeatured = async (
    sessionId: string,
    direction: 'up' | 'down'
  ) => {
    try {
      const updated = await moveFeaturedSession(sessionId, direction);
      setSessions((current) =>
        current.map((session) =>
          session.id === sessionId
            ? { ...session, featuredOrder: updated.featuredOrder }
            : session
        )
      );
      toast.success('Featured order updated');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error('Failed to reorder featured session');
    }
  };

  const handlePublishMultiple = async () => {
    const selectedIds = sortedSessions
      .filter((s) => !s.isPublished)
      .map((s) => s.id);

    if (selectedIds.length === 0) {
      toast.info('All filtered sessions are already published');
      return;
    }

    try {
      const updated = await bulkPublishSessions(selectedIds);
      setSessions((current) =>
        current.map((s) =>
          updated.some((u) => u.id === s.id)
            ? { ...s, isPublished: true }
            : s
        )
      );
      toast.success(`${selectedIds.length} sessions published`);
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error('Failed to publish sessions');
    }
  };

  // Handle track operations
  const handleCreateTrack = async (data: Omit<Track, 'id' | 'eventId' | 'seedBatch' | 'icon' | 'orderIndex' | 'marketingDescription' | 'listed'>) => {
    try {
      const newTrack = await createTrack(event.id, data);
      setTracks((current) => [...current, newTrack]);
      setTrackModal({ open: false, mode: 'create' });
      setTracksManagerOpen(true);
      toast.success('Track created successfully');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error('Failed to create track');
    }
  };

  const handleUpdateTrack = async (trackId: string, data: Partial<Omit<Track, 'id' | 'eventId' | 'seedBatch' | 'icon' | 'orderIndex' | 'marketingDescription' | 'listed'>>) => {
    try {
      const updated = await updateTrack(event.id, trackId, data);
      setTracks((current) => current.map((track) => (track.id === trackId ? updated : track)));
      setTrackModal({ open: false, mode: 'create' });
      setTracksManagerOpen(true);
      toast.success('Track updated successfully');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      toast.error('Failed to update track');
    }
  };

  const handleDeleteTrack = async (trackId: string) => {
    try {
      await deleteTrack(event.id, trackId);
      setTracks((current) => current.filter((track) => track.id !== trackId));
      setDeleteConfirm(null);
      setTracksManagerOpen(true);
      toast.success('Track deleted successfully');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      setDeleteConfirm(null);
      setTracksManagerOpen(true);
      toast.error(error instanceof Error ? error.message : 'Failed to delete track');
    }
  };

  const closeTrackModal = () => {
    setTrackModal({ open: false, mode: 'create' });
    setTracksManagerOpen(true);
  };

  const requestTrackDeletion = (track: Track) => {
    setTracksManagerOpen(false);
    setDeleteConfirm({
      open: true,
      type: 'track',
      id: track.id,
      title: track.name,
    });
  };

  const requestSessionDeletion = (session: SessionWithRelations) => {
    setSessionModal({ open: false, mode: 'create' });
    setDeleteConfirm({
      open: true,
      type: 'session',
      id: session.id,
      title: session.title,
    });
  };

  const cancelDeletion = () => {
    if (deleteConfirm?.type === 'track') {
      setTracksManagerOpen(true);
    }
    setDeleteConfirm(null);
  };

  const replaceSession = (updated: SessionWithRelations) => {
    setSessions((current) =>
      current.map((session) =>
        session.id === updated.id
          ? {
              ...updated,
              speakers: updated.speakers ?? session.speakers,
              workshopMaterials: session.workshopMaterials ?? updated.workshopMaterials,
            }
          : session
      )
    );
  };

  const runScheduleMove = async (
    session: SessionWithRelations,
    target: SchedulePlacement,
    options: { rememberUndo: boolean; successMessage: string }
  ) => {
    const expected: SchedulePlacement = {
      roomId: session.roomId,
      startTime: session.startTime,
      endTime: session.endTime,
    };
    const room = target.roomId
      ? rooms.find((item) => item.id === target.roomId) ?? null
      : null;
    const optimistic: SessionWithRelations = {
      ...session,
      roomId: target.roomId,
      room,
      startTime: target.startTime,
      endTime: target.endTime,
    };
    replaceSession(optimistic);
    setScheduleBusy(true);

    try {
      const result = await moveSessionOnSchedule({
        eventId: event.id,
        sessionId: session.id,
        expected,
        target,
      });
      if (!result.ok) {
        replaceSession(session);
        toast.error(result.error, {
          description:
            result.code === 'CONFLICT'
              ? 'Your local change was rolled back so you do not overwrite newer work.'
              : undefined,
        });
        return false;
      }

      replaceSession(result.session as SessionWithRelations);
      if (options.rememberUndo && !session.isPublished) {
        setUndoMove({ sessionId: session.id, before: expected, after: target });
      } else if (session.isPublished) {
        setUndoMove(null);
      }
      toast.success(options.successMessage);
      result.warnings.forEach((warning) => toast.warning(warning));
      if (result.propagationEvents.length > 0) {
        toast.info('Published schedule change queued for attendee propagation.');
      }
      return true;
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      replaceSession(session);
      toast.error('The schedule could not be updated. Your local change was rolled back.');
      return false;
    } finally {
      setScheduleBusy(false);
    }
  };

  const handleMoveSessionOnBoard = async (
    session: SessionWithRelations,
    placement: ScheduledRoomPlacement
  ) => {
    await runScheduleMove(session, placement, {
      rememberUndo: true,
      successMessage: 'Session moved',
    });
  };

  const handleResizeSessionOnBoard = async (
    session: SessionWithRelations,
    deltaMinutes: number
  ) => {
    if (!session.roomId) return;
    await runScheduleMove(
      session,
      {
        roomId: session.roomId,
        startTime: session.startTime,
        endTime: resizeEndTime(session.startTime, session.endTime, deltaMinutes),
      },
      { rememberUndo: true, successMessage: 'Session duration updated' }
    );
  };

  const handleUnassignSessionOnBoard = async (session: SessionWithRelations) => {
    if (!session.roomId) return;
    await runScheduleMove(
      session,
      {
        roomId: null,
        startTime: session.startTime,
        endTime: session.endTime,
      },
      { rememberUndo: true, successMessage: 'Session returned to the unassigned pool' }
    );
  };

  const handleScheduleAcceptedTalk = async (
    talk: AcceptedTalk,
    placement: Pick<ScheduledRoomPlacement, 'roomId' | 'startTime'>
  ) => {
    setAcceptedTalks((current) => current.filter((item) => item.id !== talk.id));
    setScheduleBusy(true);
    try {
      const result = await scheduleAcceptedTalkOnSchedule({
        eventId: event.id,
        submissionId: talk.id,
        roomId: placement.roomId,
        startTime: placement.startTime,
      });
      if (!result.ok) {
        setAcceptedTalks((current) => [...current, talk]);
        toast.error(result.error);
        return;
      }
      setSessions((current) => [
        ...current,
        result.session as SessionWithRelations,
      ]);
      setUndoMove(null);
      toast.success('Accepted talk added to the draft schedule');
      result.warnings.forEach((warning) => toast.warning(warning));
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "schedule-builder",
      });
      setAcceptedTalks((current) =>
        current.some((item) => item.id === talk.id) ? current : [...current, talk]
      );
      toast.error('The accepted talk could not be scheduled.');
    } finally {
      setScheduleBusy(false);
    }
  };

  const handleUndoMove = async () => {
    if (!undoMove) return;
    const current = sessions.find((session) => session.id === undoMove.sessionId);
    if (!current || current.isPublished) {
      setUndoMove(null);
      toast.error('Only the latest unpublished schedule change can be undone.');
      return;
    }
    const succeeded = await runScheduleMove(current, undoMove.before, {
      rememberUndo: false,
      successMessage: 'Schedule change undone',
    });
    if (succeeded) setUndoMove(null);
  };

  return (
    <div className="space-y-8">
      <SchedulePublishControl
        eventId={event.id}
        initialStatus={event.scheduleStatus}
        initialPublishedAt={event.schedulePublishedAt}
        publishedSessionCount={sessions.filter((session) => session.isPublished).length}
      />
      <ScheduleLintPanel
        key={lintRevision}
        findings={lintFindings}
        trackPopularity={trackPopularity}
      />
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-gray-700">
        <div className="flex gap-6" role="group" aria-label="Schedule editor view">
          {(
            [
              { id: 'board', label: 'Board' },
              { id: 'list', label: 'List' },
              { id: 'signups', label: 'Sign-ups' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={view === item.id}
              onClick={() => setView(item.id)}
              className={`border-b-2 px-2 pb-4 font-medium ${
                view === item.id
                  ? 'border-blue-500 text-white'
                  : 'border-transparent text-gray-400 hover:text-white'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        {undoMove && (
          <button
            type="button"
            disabled={scheduleBusy}
            onClick={handleUndoMove}
            className="mb-2 rounded-lg border border-gray-600 px-3 py-2 text-sm font-medium text-gray-200 hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Undo last draft change
          </button>
        )}
      </div>

      {/* Sessions View */}
      <div className="space-y-6">
        {/* Controls */}
        <div className="flex gap-4 flex-wrap">
          <button
            type="button"
            disabled={scheduleBusy}
            onClick={() => setSessionModal({ open: true, mode: 'create' })}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
          >
            + Add Session
          </button>

          <button
            type="button"
            disabled={scheduleBusy}
            onClick={handlePublishMultiple}
            className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
          >
            Publish All Unpublished
          </button>

          <button
            type="button"
            disabled={scheduleBusy}
            onClick={() => setTracksManagerOpen(true)}
            className="px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-50"
          >
            Manage tracks
          </button>
        </div>

        {view === 'board' && (
          <ScheduleBoard
            sessions={sessions}
            rooms={rooms}
            acceptedTalks={acceptedTalks}
            eventStart={event.startDate}
            eventEnd={event.endDate}
            timeZone={event.timezone}
            busy={scheduleBusy}
            onMoveSession={handleMoveSessionOnBoard}
            onScheduleAcceptedTalk={handleScheduleAcceptedTalk}
            onResizeSession={handleResizeSessionOnBoard}
            onUnassignSession={handleUnassignSessionOnBoard}
          />
        )}

        {view === 'list' && (
          <>
          {/* Filters */}
          <div className="flex gap-4 flex-wrap bg-gray-800 p-4 rounded-lg">
          <div>
            <label className="text-xs text-gray-400 block mb-1">Filter by Track</label>
            <select
              value={filterTrackId}
              onChange={(e) => setFilterTrackId(e.target.value)}
              className="bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white"
            >
              <option value="all">All Tracks</option>
              {tracks.map((track) => (
                <option key={track.id} value={track.id}>
                  {track.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-xs text-gray-400 block mb-1">Filter by Room</label>
            <select
              value={filterRoomId}
              onChange={(e) => setFilterRoomId(e.target.value)}
              className="bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white"
            >
              <option value="all">All Rooms</option>
              {rooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-xs text-gray-400 block mb-1">Filter by Type</label>
            <select
              value={filterSessionType}
              onChange={(e) => setFilterSessionType(e.target.value as SessionType | 'all')}
              className="bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white"
            >
              <option value="all">All Types</option>
              {['TALK', 'KEYNOTE', 'WORKSHOP', 'PANEL', 'BREAK', 'LUNCH', 'NETWORKING', 'LIGHTNING'].map(
                (type) => (
                  <option key={type} value={type}>
                    {type}
                  </option>
                )
              )}
            </select>
          </div>
          </div>

          {/* Sessions List */}
          <div className="space-y-3">
          {sortedSessions.length === 0 ? (
            <EmptyState
              title="No sessions yet"
              description="Create a session or drag an accepted talk onto the board to start building the agenda."
              action={
                <button
                  type="button"
                  onClick={() => setSessionModal({ open: true, mode: 'create' })}
                  className="inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  Create session
                </button>
              }
            />
          ) : (
            sortedSessions.map((session) => (
              <div
                key={session.id}
                className="bg-gray-800 rounded-lg p-4 hover:bg-gray-750 transition"
              >
                <div className="flex justify-between items-start gap-4">
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-2 flex-wrap">
                      <h3 className="text-lg font-semibold text-white">{session.title}</h3>
                      <span className="px-2 py-1 bg-gray-700 text-gray-300 text-xs rounded">
                        {session.sessionType}
                      </span>
                      {session.isPublished && (
                        <span className="px-2 py-1 bg-green-900 text-green-300 text-xs rounded">
                          Published
                        </span>
                      )}
                      {seededBadgeLabel(session.seedBatch) ? (
                        <span className="px-2 py-1 bg-amber-900/60 text-amber-300 text-xs rounded">
                          Seeded
                        </span>
                      ) : null}
                      {(() => {
                        const capacity = resolveSignupCapacity(
                          session.capacityOverride
                        );
                        if (!sessionHasCapacity(capacity)) return null;
                        const summary = signupSummaries.find(
                          (s) => s.sessionId === session.id
                        );
                        const signed = summary?.signedUpCount ?? 0;
                        const waitlisted = summary?.waitlistedCount ?? 0;
                        return (
                          <span className="px-2 py-1 bg-nebula-900/50 text-nebula-200 text-xs rounded">
                            {formatSignupSummary(signed, waitlisted, capacity)}
                          </span>
                        );
                      })()}
                    </div>

                    <div className="text-sm text-gray-400 space-y-1">
                      {session.speakerName && (
                        <p>
                          <span className="text-gray-500">Speaker:</span> {session.speakerName}
                        </p>
                      )}
                      {session.speakers && session.speakers.length > 0 ? (
                        <p>
                          <span className="text-gray-500">Speakers:</span>{' '}
                          {session.speakers.map((speaker, index) => (
                            <span key={speaker.id}>
                              {index > 0 ? ', ' : ''}
                              {speaker.name}
                              {seededBadgeLabel(speaker.seedBatch)
                                ? ' (Seeded)'
                                : ''}
                            </span>
                          ))}
                        </p>
                      ) : null}
                      <p>
                        <span className="text-gray-500">Time:</span>{' '}
                        {new Date(session.startTime).toLocaleString()} -{' '}
                        {new Date(session.endTime).toLocaleTimeString()}
                      </p>
                      {session.track && (
                        <p>
                          <span className="text-gray-500">Track:</span> {session.track.name}
                        </p>
                      )}
                      {session.room && (
                        <p>
                          <span className="text-gray-500">Room:</span> {session.room.name}
                        </p>
                      )}
                      {session.description && (
                        <p className="text-gray-500 mt-2">{session.description}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleToggleFeatured(session.id)}
                      aria-pressed={session.isFeatured}
                      title={session.isFeatured ? 'Remove featured status' : 'Feature this session'}
                      className={`px-3 py-1 rounded text-sm font-medium transition ${
                        session.isFeatured
                          ? 'bg-amber-700 text-white hover:bg-amber-600'
                          : 'bg-gray-700 text-gray-300 hover:bg-gray-600'
                      }`}
                    >
                      <Star className="mr-1 inline size-3.5" aria-hidden="true" />
                      {session.isFeatured ? 'Featured' : 'Feature'}
                    </button>
                    {session.isFeatured && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleMoveFeatured(session.id, 'up')}
                          title="Move featured session up"
                          className="rounded bg-gray-700 px-2 py-1 text-gray-300 hover:bg-gray-600"
                        >
                          <ChevronUp className="size-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMoveFeatured(session.id, 'down')}
                          title="Move featured session down"
                          className="rounded bg-gray-700 px-2 py-1 text-gray-300 hover:bg-gray-600"
                        >
                          <ChevronDown className="size-4" aria-hidden="true" />
                        </button>
                      </>
                    )}
                    <button
                      onClick={() => handleTogglePublish(session.id)}
                      className={`px-3 py-1 rounded text-sm font-medium transition ${
                        session.isPublished
                          ? 'bg-gray-700 text-gray-300 hover:bg-gray-600'
                          : 'bg-blue-600 text-white hover:bg-blue-700'
                      }`}
                    >
                      {session.isPublished ? 'Unpublish' : 'Publish'}
                    </button>

                    <button
                      onClick={() =>
                        setSessionModal({ open: true, mode: 'edit', session })
                      }
                      className="px-3 py-1 bg-gray-700 hover:bg-gray-600 text-gray-300 rounded text-sm font-medium transition"
                    >
                      Edit
                    </button>

                    <button
                      onClick={() =>
                        setDeleteConfirm({
                          open: true,
                          type: 'session',
                          id: session.id,
                          title: session.title,
                        })
                      }
                      className="px-3 py-1 bg-red-900 hover:bg-red-800 text-red-300 rounded text-sm font-medium transition"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
          </div>
          </>
        )}

        {view === 'signups' && (
          <SessionSignupsPanel slug={event.slug} sessions={signupSummaries} />
        )}
      </div>

      {/* Modals */}
      <SessionModal
        open={sessionModal.open}
        mode={sessionModal.mode}
        session={sessionModal.session}
        eventId={event.id}
        tracks={tracks}
        rooms={rooms}
        onClose={() => setSessionModal({ open: false, mode: 'create' })}
        onCreate={handleCreateSession}
        onUpdate={handleUpdateSession}
        onDelete={requestSessionDeletion}
        // #2001 round 3: the link status reads the session list, and a Link or
        // Unlink updates only that list. Replacing `sessionModal.session` here
        // would re-run the modal's init effect and discard unsaved edits.
        speakerClerkUserId={modalSpeakerAccountId(sessions, sessionModal.session)}
        onSpeakerAccountLinkChange={(sessionId, clerkUserId) => {
          setSessions((prev) =>
            prev.map((s) => withSpeakerAccountLink(s, sessionId, clerkUserId))
          );
        }}
        // #2001: the materials editor reads the session list, and adding or
        // removing a material updates only that list, for the same reason.
        workshopMaterials={modalWorkshopMaterials(sessions, sessionModal.session)}
        onWorkshopMaterialsChange={(sessionId, materials) => {
          setSessions((prev) =>
            prev.map((s) =>
              s.id === sessionId ? { ...s, workshopMaterials: materials } : s
            )
          );
        }}
      />

      <TrackModal
        open={trackModal.open}
        mode={trackModal.mode}
        track={trackModal.track}
        rooms={rooms}
        onClose={closeTrackModal}
        onCreate={handleCreateTrack}
        onUpdate={handleUpdateTrack}
      />

      <TracksManager
        open={tracksManagerOpen}
        tracks={tracks}
        sessionCountByTrack={sessionCountByTrack}
        onClose={() => setTracksManagerOpen(false)}
        onAddTrack={() => {
          setTracksManagerOpen(false);
          setTrackModal({ open: true, mode: 'create' });
        }}
        onEditTrack={(track) => {
          setTracksManagerOpen(false);
          setTrackModal({ open: true, mode: 'edit', track });
        }}
        onDeleteTrack={requestTrackDeletion}
      />

      <ConfirmDialog
        open={deleteConfirm?.open || false}
        title={`Delete ${deleteConfirm?.type === 'session' ? 'Session' : 'Track'}`}
        description={`Are you sure you want to delete "${deleteConfirm?.title}"? This action cannot be undone.`}
        onConfirm={() => {
          if (deleteConfirm?.type === 'session') {
            void handleDeleteSession(deleteConfirm!.id);
          } else if (deleteConfirm) {
            void handleDeleteTrack(deleteConfirm.id);
          }
        }}
        onCancel={cancelDeletion}
      />
    </div>
  );
}
