'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Announcements,
} from '@dnd-kit/core';
import type { Room } from '@prisma/client';
import { useState } from 'react';
import {
  SCHEDULE_SLOT_MINUTES,
  durationForTalkFormat,
  evaluateSchedulePlacement,
  moveEndTime,
  scheduleDateKey,
  sessionTypeForTalkFormat,
  zonedScheduleTime,
  type ScheduleGuardResult,
  type ScheduledRoomPlacement,
} from '@/lib/schedule-editor';
import type { AcceptedTalk, ScheduleSession } from '../schedule-types';
import {
  ROOM_WIDTH,
  SLOT_HEIGHT,
  formatScheduleTime,
  gridKeyboardCoordinates,
  type ScheduleDragData,
  type ScheduleSlotData,
} from './schedule-board-dnd';
import { ScheduleCard } from './schedule-card';
import { ScheduleSlot } from './schedule-slot';
import { ScheduleTrayItem } from './schedule-tray-item';

interface ScheduleBoardProps {
  sessions: ScheduleSession[];
  rooms: Room[];
  acceptedTalks: AcceptedTalk[];
  eventStart: string;
  eventEnd: string;
  timeZone: string;
  busy: boolean;
  onMoveSession: (
    session: ScheduleSession,
    placement: ScheduledRoomPlacement
  ) => Promise<void>;
  onScheduleAcceptedTalk: (
    talk: AcceptedTalk,
    placement: Pick<ScheduledRoomPlacement, 'roomId' | 'startTime'>
  ) => Promise<void>;
  onResizeSession: (session: ScheduleSession, deltaMinutes: number) => Promise<void>;
  onUnassignSession: (session: ScheduleSession) => Promise<void>;
}

function eventDateKeys(
  start: string,
  end: string,
  timeZone: string,
  sessions: readonly ScheduleSession[]
): string[] {
  const startKey = scheduleDateKey(start, timeZone);
  const endKey = scheduleDateKey(end, timeZone);
  const keys: string[] = [];
  let cursor = new Date(`${startKey}T12:00:00.000Z`);
  const final = new Date(`${endKey}T12:00:00.000Z`);
  while (cursor <= final && keys.length < 31) {
    keys.push(cursor.toISOString().slice(0, 10));
    cursor = new Date(cursor.getTime() + 86_400_000);
  }
  sessions.forEach((session) => keys.push(scheduleDateKey(session.startTime, timeZone)));
  return [...new Set(keys)].sort().slice(0, 31);
}

function localMinutes(value: string | Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(value));
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === 'minute')?.value ?? 0);
  return hour * 60 + minute;
}

function dayWindow(
  sessions: readonly ScheduleSession[],
  dayKey: string,
  timeZone: string
) {
  const onDay = sessions.filter(
    (session) => scheduleDateKey(session.startTime, timeZone) === dayKey
  );
  const earliest = onDay.length
    ? Math.min(...onDay.map((session) => localMinutes(session.startTime, timeZone)))
    : 9 * 60;
  const latest = onDay.length
    ? Math.max(...onDay.map((session) => localMinutes(session.endTime, timeZone)))
    : 17 * 60;
  return {
    startMinute: Math.max(
      0,
      Math.floor((Math.min(8 * 60, earliest - 60)) / SCHEDULE_SLOT_MINUTES) *
        SCHEDULE_SLOT_MINUTES
    ),
    endMinute: Math.min(
      24 * 60,
      Math.ceil((Math.max(18 * 60, latest + 60)) / SCHEDULE_SLOT_MINUTES) *
        SCHEDULE_SLOT_MINUTES
    ),
  };
}

function dayLabel(dayKey: string, timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(zonedScheduleTime(dayKey, 12, 0, timeZone));
}

export function ScheduleBoard({
  sessions,
  rooms,
  acceptedTalks,
  eventStart,
  eventEnd,
  timeZone,
  busy,
  onMoveSession,
  onScheduleAcceptedTalk,
  onResizeSession,
  onUnassignSession,
}: ScheduleBoardProps) {
  const days = eventDateKeys(eventStart, eventEnd, timeZone, sessions);
  const [selectedDay, setSelectedDay] = useState(days[0]);
  const [activeData, setActiveData] = useState<ScheduleDragData | null>(null);
  const [hoverGuard, setHoverGuard] = useState<ScheduleGuardResult | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: gridKeyboardCoordinates })
  );
  const { startMinute, endMinute } = dayWindow(sessions, selectedDay, timeZone);
  const slotMinutes = Array.from(
    { length: Math.max(1, (endMinute - startMinute) / SCHEDULE_SLOT_MINUTES) },
    (_, index) => startMinute + index * SCHEDULE_SLOT_MINUTES
  );
  const daySessions = sessions.filter(
    (session) => scheduleDateKey(session.startTime, timeZone) === selectedDay
  );
  const unassignedSessions = sessions.filter((session) => !session.roomId);

  const dragCandidate = (data: ScheduleDragData, slot: ScheduleSlotData) => {
    const startTime = new Date(slot.startTime);
    if (data.kind === 'session') {
      const session = sessions.find((item) => item.id === data.sessionId);
      if (!session) return null;
      const placement = {
        roomId: slot.roomId,
        startTime,
        endTime: moveEndTime(startTime, session.startTime, session.endTime),
      };
      return {
        placement,
        guard: evaluateSchedulePlacement(session, placement, sessions, rooms),
        session,
      };
    }
    if (data.kind === 'accepted') {
      const talk = acceptedTalks.find((item) => item.id === data.submissionId);
      if (!talk) return null;
      const duration = durationForTalkFormat(talk.talkFormat);
      const placement = {
        roomId: slot.roomId,
        startTime,
        endTime: new Date(startTime.getTime() + duration * 60_000),
      };
      const candidate = {
        id: `cfp:${talk.id}`,
        roomId: null,
        startTime,
        endTime: placement.endTime,
        speakerName: `${talk.firstName} ${talk.lastName}`.trim(),
        sessionType: sessionTypeForTalkFormat(talk.talkFormat),
        capacityOverride: null,
      };
      return {
        placement,
        guard: evaluateSchedulePlacement(candidate, placement, sessions, rooms),
        talk,
      };
    }
    return null;
  };

  const handleDragStart = ({ active }: DragStartEvent) => {
    setActiveData(active.data.current as ScheduleDragData);
  };
  const handleDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || active.data.current?.kind === 'resize') {
      setHoverGuard(null);
      return;
    }
    const candidate = dragCandidate(
      active.data.current as ScheduleDragData,
      over.data.current as ScheduleSlotData
    );
    setHoverGuard(candidate?.guard ?? null);
  };
  const handleDragEnd = async ({ active, over, delta }: DragEndEvent) => {
    const data = active.data.current as ScheduleDragData;
    setActiveData(null);
    setHoverGuard(null);
    if (data.kind === 'resize') {
      const session = sessions.find((item) => item.id === data.sessionId);
      const slots = Math.round(delta.y / SLOT_HEIGHT);
      if (session && slots !== 0) {
        await onResizeSession(session, slots * SCHEDULE_SLOT_MINUTES);
      }
      return;
    }
    if (!over) return;
    const candidate = dragCandidate(data, over.data.current as ScheduleSlotData);
    if (!candidate || candidate.guard.blocked) return;
    if ('session' in candidate && candidate.session) {
      await onMoveSession(candidate.session, candidate.placement);
    } else if ('talk' in candidate && candidate.talk) {
      await onScheduleAcceptedTalk(candidate.talk, candidate.placement);
    }
  };

  const announcements = {
    onDragStart({ active }) {
      const data = active.data.current as ScheduleDragData;
      return data.kind === 'resize'
        ? `Picked up the end time for ${data.title}. Use up and down arrows to change duration, then press Enter.`
        : `Picked up ${data.title}. Use arrow keys to choose a room and time, then press Enter.`;
    },
    onDragOver({ active, over }) {
      if (!over) return `${String(active.id)} is not over a schedule slot.`;
      const slot = over.data.current as ScheduleSlotData;
      const room = rooms.find((item) => item.id === slot.roomId);
      const guard = dragCandidate(active.data.current as ScheduleDragData, slot)?.guard;
      return `${room?.name ?? 'Room'}, ${formatScheduleTime(slot.startTime, timeZone)}. ${
        guard?.blocked
          ? guard.errors.join(' ')
          : guard?.warnings.join(' ') || 'Available.'
      }`;
    },
    onDragEnd({ active, over }) {
      return over
        ? `${String(active.id)} dropped on the schedule.`
        : `${String(active.id)} was not moved.`;
    },
    onDragCancel({ active }) {
      return `Moving ${String(active.id)} was cancelled.`;
    },
  } satisfies Announcements;

  if (rooms.length === 0) {
    return (
      <div className="rounded-lg border border-amber-800 bg-amber-950/30 p-6 text-amber-200">
        Add an active room to the event venue before using the schedule board.
      </div>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            'Press Space or Enter to pick up. Use arrow keys to choose a room and 15 minute time slot. Press Space or Enter to drop, or Escape to cancel.',
        },
      }}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        setActiveData(null);
        setHoverGuard(null);
      }}
    >
      <div className="space-y-4" aria-busy={busy}>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Schedule day">
          {days.map((day) => (
            <button
              key={day}
              type="button"
              aria-pressed={selectedDay === day}
              onClick={() => setSelectedDay(day)}
              className={`rounded-full px-4 py-2 text-sm font-medium ${
                selectedDay === day
                  ? 'bg-blue-600 text-white'
                  : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
              }`}
            >
              {dayLabel(day, timeZone)}
            </button>
          ))}
        </div>

        <div className="grid gap-4 xl:grid-cols-[240px_minmax(0,1fr)]">
          <aside className="space-y-5 rounded-lg border border-gray-700 bg-gray-900/60 p-3">
            <section>
              <h3 className="text-sm font-semibold text-white">Accepted talks</h3>
              <p className="mt-1 text-xs text-gray-400">
                Drag an accepted CFP talk into a room. It remains draft until published.
              </p>
              <div className="mt-3 space-y-2">
                {acceptedTalks.length === 0 ? (
                  <p className="rounded bg-gray-800 p-3 text-xs text-gray-400">
                    No accepted talks are waiting to be scheduled.
                  </p>
                ) : (
                  acceptedTalks.map((talk) => (
                    <ScheduleTrayItem
                      key={talk.id}
                      id={`accepted:${talk.id}`}
                      data={{
                        kind: 'accepted',
                        submissionId: talk.id,
                        title: talk.talkTitle,
                      }}
                      title={talk.talkTitle}
                      subtitle={`${talk.firstName} ${talk.lastName} · ${durationForTalkFormat(talk.talkFormat)} min`}
                      disabled={busy}
                    />
                  ))
                )}
              </div>
            </section>

            {unassignedSessions.length > 0 && (
              <section>
                <h3 className="text-sm font-semibold text-white">Unassigned sessions</h3>
                <div className="mt-3 space-y-2">
                  {unassignedSessions.map((session) => (
                    <ScheduleTrayItem
                      key={session.id}
                      id={`session:${session.id}`}
                      data={{ kind: 'session', sessionId: session.id, title: session.title }}
                      title={session.title}
                      subtitle={`${session.speakerName || session.sessionType} · ${Math.round((new Date(session.endTime).getTime() - new Date(session.startTime).getTime()) / 60_000)} min`}
                      disabled={busy}
                    />
                  ))}
                </div>
              </section>
            )}
          </aside>

          <div className="overflow-x-auto rounded-lg border border-gray-700 bg-gray-900">
            <div
              className="grid min-w-max"
              style={{
                gridTemplateColumns: `84px repeat(${rooms.length}, ${ROOM_WIDTH}px)`,
              }}
            >
              <div className="sticky left-0 z-30 border-b border-r border-gray-700 bg-gray-900 p-3 text-xs font-semibold text-gray-400">
                Time
              </div>
              {rooms.map((room) => (
                <div
                  key={room.id}
                  className="border-b border-r border-gray-700 bg-gray-900 p-3"
                >
                  <p className="truncate text-sm font-semibold text-white">{room.name}</p>
                  <p className="text-xs text-gray-400">
                    {room.capacity} seats · {room.roomType.replaceAll('_', ' ')}
                  </p>
                </div>
              ))}

              <div className="sticky left-0 z-20 bg-gray-900">
                {slotMinutes.map((minute) => {
                  const time = zonedScheduleTime(
                    selectedDay,
                    Math.floor(minute / 60),
                    minute % 60,
                    timeZone
                  );
                  return (
                    <div
                      key={minute}
                      className="border-b border-r border-gray-700 px-2 pt-1 text-right text-[10px] text-gray-500"
                      style={{ height: SLOT_HEIGHT }}
                    >
                      {minute % 30 === 0 ? formatScheduleTime(time, timeZone) : ''}
                    </div>
                  );
                })}
              </div>

              {rooms.map((room) => (
                <div key={room.id} className="relative">
                  {slotMinutes.map((minute) => {
                    const time = zonedScheduleTime(
                      selectedDay,
                      Math.floor(minute / 60),
                      minute % 60,
                      timeZone
                    );
                    return (
                      <ScheduleSlot
                        key={minute}
                        roomId={room.id}
                        startTime={time}
                        label={`${room.name}, ${formatScheduleTime(time, timeZone)}`}
                        guard={hoverGuard}
                      />
                    );
                  })}
                  {daySessions
                    .filter((session) => session.roomId === room.id)
                    .map((session) => {
                      const start = localMinutes(session.startTime, timeZone);
                      const end = localMinutes(session.endTime, timeZone);
                      const top = ((start - startMinute) / SCHEDULE_SLOT_MINUTES) * SLOT_HEIGHT;
                      const height = Math.max(
                        SLOT_HEIGHT,
                        ((end - start) / SCHEDULE_SLOT_MINUTES) * SLOT_HEIGHT
                      );
                      return (
                        <ScheduleCard
                          key={session.id}
                          session={session}
                          top={top}
                          height={height}
                          timeZone={timeZone}
                          disabled={busy}
                          onUnassign={onUnassignSession}
                        />
                      );
                    })}
                </div>
              ))}
            </div>
          </div>
        </div>

        {hoverGuard && (hoverGuard.errors.length > 0 || hoverGuard.warnings.length > 0) && (
          <div
            role="status"
            className={`rounded-lg border p-3 text-sm ${
              hoverGuard.blocked
                ? 'border-red-700 bg-red-950/40 text-red-200'
                : 'border-amber-700 bg-amber-950/40 text-amber-200'
            }`}
          >
            {[...hoverGuard.errors, ...hoverGuard.warnings].join(' ')}
          </div>
        )}
      </div>
      <DragOverlay>
        {activeData ? (
          <div className="max-w-64 rounded-lg border border-blue-400 bg-gray-800 px-3 py-2 text-sm font-semibold text-white shadow-xl">
            {activeData.title}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
