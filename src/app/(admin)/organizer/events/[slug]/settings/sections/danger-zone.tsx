'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import type { Event } from '@prisma/client';
import { deleteEvent } from '../actions';
import { toast } from 'sonner';
import { useRouter } from 'next/navigation';
import { AlertTriangle } from 'lucide-react';
// Reused destructive-action confirmation (#1751): ConfirmDialog is the
// existing structured confirm primitive (schedule-builder, settings
// attendee-organizations / event-details, Production Hub). Importing it
// here is reuse so the second delete step gets Radix focus-trap, Escape,
// and labelled title/description without a new dialog.
import ConfirmDialog from '../../schedule/components/confirm-dialog';

interface DangerZoneSectionProps {
  event: Event;
}

export default function DangerZoneSection({ event }: DangerZoneSectionProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [confirmationInput, setConfirmationInput] = useState('');
  const [showFinalConfirm, setShowFinalConfirm] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const isConfirmationValid = confirmationInput === event.name;

  const requestDeleteEvent = () => {
    if (!isConfirmationValid || isLoading) return;
    setShowFinalConfirm(true);
  };

  const handleDeleteEvent = async () => {
    setShowFinalConfirm(false);
    setRefusal(null);
    setIsLoading(true);
    try {
      const result = await deleteEvent(event.id);
      if (result.ok === true) {
        toast.success('Event deleted successfully');
        router.push('/organizer/events');
        return;
      }
      // Keep the retype step in place. A refusal is not a committed delete.
      setRefusal(result.message);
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

  const dismissFinalConfirm = () => {
    // Keep the already-typed event name. Canceling the second step aborts
    // only the commit; it must not re-trigger the retype requirement (#1751).
    setShowFinalConfirm(false);
  };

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
              onChange={(e) => {
                setConfirmationInput(e.target.value);
                setRefusal(null);
              }}
              onPaste={(e) => e.preventDefault()}
              placeholder="Type the event name — pasting is disabled"
              className="w-full rounded-lg bg-red-900/50 border border-red-900/70 px-4 py-2 text-white placeholder-red-300/50 focus:border-red-700 focus:outline-none"
            />

            {refusal && (
              <p role="alert" className="text-sm text-red-100">
                {refusal}
              </p>
            )}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={requestDeleteEvent}
                disabled={!isConfirmationValid || isLoading}
                aria-haspopup="dialog"
                aria-expanded={showFinalConfirm}
                className="flex-1 rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {isLoading ? 'Deleting...' : 'Permanently Delete Event'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDeleteConfirm(false);
                  setShowFinalConfirm(false);
                  setConfirmationInput('');
                  setRefusal(null);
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

      <ConfirmDialog
        open={showFinalConfirm}
        title="Last chance — this delete is irreversible"
        description={`You verified the event name. Confirming now permanently destroys "${event.name}" and every associated record — talks, attendees, registrations, projects, tasks, files, and notes. There is no undo, no trash, and no recovery. If you are not certain, cancel.`}
        confirmLabel="Yes, delete this event forever"
        isDangerous
        onConfirm={() => {
          void handleDeleteEvent();
        }}
        onCancel={dismissFinalConfirm}
      />
    </div>
  );
}
