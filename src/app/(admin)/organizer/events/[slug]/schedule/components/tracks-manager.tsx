'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { Room, Track } from '@prisma/client';
import { Pencil, Plus, Trash2, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { trackDeletionBlocker } from '@/lib/track-management';

type ManagedTrack = Track & { room: Room | null };

interface TracksManagerProps {
  open: boolean;
  tracks: ManagedTrack[];
  sessionCountByTrack: Record<string, number>;
  onClose: () => void;
  onAddTrack: () => void;
  onEditTrack: (track: ManagedTrack) => void;
  onDeleteTrack: (track: ManagedTrack) => void;
}

export function TracksManager({
  open,
  tracks,
  sessionCountByTrack,
  onClose,
  onAddTrack,
  onEditTrack,
  onDeleteTrack,
}: TracksManagerProps) {
  return (
    <Dialog.Root open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90vh] w-[calc(100%-2rem)] max-w-2xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-gray-700 bg-gray-800 shadow-2xl focus:outline-none">
          <header className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-gray-700 bg-gray-800 p-6">
            <div>
              <Dialog.Title className="text-2xl font-bold text-white">
                Manage tracks
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm text-gray-400">
                Add tracks and maintain their color, room, and sessions.
              </Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close track manager"
                className="rounded-md p-1 text-gray-400 transition hover:bg-gray-700 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                <X aria-hidden="true" size={24} />
              </button>
            </Dialog.Close>
          </header>

          <div className="space-y-4 p-6">
            {tracks.length === 0 ? (
              <div
                role="status"
                className="rounded-xl border border-dashed border-gray-600 bg-gray-900/40 px-6 py-8 text-center"
              >
                <p className="font-medium text-white">No tracks yet</p>
                <p className="mx-auto mt-1 max-w-md text-sm text-gray-400">
                  Create a track to group sessions by topic or room.
                </p>
              </div>
            ) : (
              <ul className="space-y-3">
                {tracks.map((track) => {
                  const sessionCount = sessionCountByTrack[track.id] ?? 0;
                  const deletionBlocker = trackDeletionBlocker(sessionCount);

                  return (
                    <li
                      key={track.id}
                      className="rounded-lg border border-gray-700 bg-gray-900/40 p-4"
                    >
                      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-3">
                            <span
                              aria-hidden="true"
                              className="size-4 shrink-0 rounded-full border border-white/30"
                              style={{ backgroundColor: track.color || '#6B7280' }}
                            />
                            <h3 className="truncate font-semibold text-white">{track.name}</h3>
                          </div>
                          {track.description && (
                            <p className="mt-2 text-sm text-gray-400">{track.description}</p>
                          )}
                          <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
                            <div className="flex gap-1">
                              <dt className="text-gray-500">Room:</dt>
                              <dd className="text-gray-300">
                                {track.room?.name || 'No default room'}
                              </dd>
                            </div>
                            <div className="flex gap-1">
                              <dt className="text-gray-500">Sessions:</dt>
                              <dd className="text-gray-300">{sessionCount}</dd>
                            </div>
                          </dl>
                          {deletionBlocker && (
                            <p className="mt-2 text-xs text-amber-300">{deletionBlocker}</p>
                          )}
                        </div>

                        <div className="flex shrink-0 gap-2">
                          <button
                            type="button"
                            onClick={() => onEditTrack(track)}
                            className="inline-flex items-center gap-1.5 rounded-md bg-gray-700 px-3 py-2 text-sm font-medium text-gray-200 transition hover:bg-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                          >
                            <Pencil aria-hidden="true" size={15} />
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={Boolean(deletionBlocker)}
                            onClick={() => onDeleteTrack(track)}
                            title={deletionBlocker || `Delete ${track.name}`}
                            className="inline-flex items-center gap-1.5 rounded-md bg-red-950 px-3 py-2 text-sm font-medium text-red-300 transition hover:bg-red-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 disabled:cursor-not-allowed disabled:opacity-45"
                          >
                            <Trash2 aria-hidden="true" size={15} />
                            Delete
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          <footer className="sticky bottom-0 flex justify-end gap-3 border-t border-gray-700 bg-gray-800 p-6">
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-lg bg-gray-700 px-4 py-2 font-medium text-white transition hover:bg-gray-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                Close
              </button>
            </Dialog.Close>
            <button
              type="button"
              onClick={onAddTrack}
              className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2 font-medium text-white transition hover:bg-purple-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-300"
            >
              <Plus aria-hidden="true" size={18} />
              Add track
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
