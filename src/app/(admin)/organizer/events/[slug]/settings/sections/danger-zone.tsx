'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import type { Event } from '@prisma/client';
import { deleteEvent } from '../actions';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';
import { AlertTriangle } from 'lucide-react';

interface DangerZoneSectionProps {
  event: Event;
}

export default function DangerZoneSection({ event }: DangerZoneSectionProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [confirmationInput, setConfirmationInput] = useState('');

  const handleDeleteEvent = async () => {
    setIsLoading(true);
    try {
      await deleteEvent(event.id);
      toast.success('Event deleted successfully');
      router.push('/organizer/events');
    } catch (error) {
      toast.error('Failed to delete event');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "danger-zone",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const isConfirmationValid = confirmationInput === event.name;

  return (
    <div className="max-w-2xl">
      <div className="flex items-center gap-2 mb-6">
        <AlertTriangle className="h-5 w-5 text-red-500" />
        <h2 className="text-xl font-bold text-white">Danger Zone</h2>
      </div>

      <div className="rounded-lg bg-red-950/20 border border-red-900/50 p-6">
        <p className="text-sm text-red-200 mb-6">
          Deleting an event is a permanent action. All associated data including talks, attendees, and configurations will be deleted.
        </p>

        {!showDeleteConfirm ? (
          <button
            onClick={() => setShowDeleteConfirm(true)}
            className="rounded-lg bg-red-600 px-6 py-2 font-medium text-white hover:bg-red-700 transition-colors"
          >
            Delete Event
          </button>
        ) : (
          <div className="space-y-4 rounded-lg bg-red-900/30 p-4 border border-red-900/50">
            <p className="text-sm text-red-200">
              This action cannot be undone. Type the event name{' '}
              <span
                className="select-none font-bold"
                onCopy={(e) => e.preventDefault()}
                onCut={(e) => e.preventDefault()}
                onContextMenu={(e) => e.preventDefault()}
                onDragStart={(e) => e.preventDefault()}
                title="Read it and type it — this can't be copied."
              >
                {event.name}
              </span>{' '}
              to confirm deletion. It can&apos;t be copied — type it out.
            </p>

            <input
              type="text"
              value={confirmationInput}
              onChange={(e) => setConfirmationInput(e.target.value)}
              onPaste={(e) => e.preventDefault()}
              placeholder="Type the event name — pasting is disabled"
              className="w-full rounded-lg bg-red-900/50 border border-red-900/70 px-4 py-2 text-white placeholder-red-300/50 focus:border-red-700 focus:outline-none"
            />

            <div className="flex gap-2">
              <button
                onClick={handleDeleteEvent}
                disabled={!isConfirmationValid || isLoading}
                className="flex-1 rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {isLoading ? 'Deleting...' : 'Permanently Delete Event'}
              </button>
              <button
                onClick={() => {
                  setShowDeleteConfirm(false);
                  setConfirmationInput('');
                }}
                disabled={isLoading}
                className="rounded-lg bg-gray-700 px-4 py-2 font-medium text-gray-300 hover:bg-gray-600 disabled:opacity-50 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
