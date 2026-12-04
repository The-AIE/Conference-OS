'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { captureClientError } from "@/lib/client-errors";
import { useState, useEffect } from 'react';
import { format, isBefore, isAfter } from 'date-fns';
import {
  type WebinarProvider,
  VirtualSessionStatus,
} from '@prisma/client';
import { PlayCircle, Share2, Check, AlertCircle, ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { getVirtualSessionStatus } from './actions';
import {
  getWebinarProviderLabel,
} from '@/lib/webinar-providers';
import { getVirtualSessionJoinUrl } from './join-actions';
import { SessionRecordingEmbed } from '@/components/session-recording-embed';

interface SessionWithVirtual {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  recordingUrl: string | null;
  event: { name: string };
  virtualSession: {
    id: string;
    provider: WebinarProvider;
    status: VirtualSessionStatus;
    recordingUrl: string | null;
    attendeeCount: number | null;
    peakConcurrent: number | null;
    avgWatchTime: number | null;
  };
}

interface VirtualSessionClientProps {
  session: SessionWithVirtual;
  eventSlug: string;
}

export default function VirtualSessionClient({
  session,
  eventSlug,
}: VirtualSessionClientProps) {
  const [hasAccess, setHasAccess] = useState(false);
  const [joinLink, setJoinLink] = useState<string | null>(null);
  const [sessionStatus, setSessionStatus] = useState<VirtualSessionStatus | null>(null);

  const virtualSession = session.virtualSession;
  const sessionStart = new Date(session.startTime);
  const sessionEnd = new Date(session.endTime);
  const now = new Date();

  const isSessionLive = isAfter(now, sessionStart) && isBefore(now, sessionEnd);
  const isSessionUpcoming = isBefore(now, sessionStart);
  const isSessionEnded = isAfter(now, sessionEnd);

  useEffect(() => {
    void getVirtualSessionJoinUrl(eventSlug, session.id).then((result) => {
      if (result.success) {
        setHasAccess(true);
        setJoinLink(result.joinUrl);
      }
    }).catch(() => { /* Fail closed; the registration prompt remains visible. */ });
    // Fetch session status
    const fetchStatus = async () => {
      try {
        const result = await getVirtualSessionStatus(virtualSession.id);
        if (result.success && 'status' in result) {
          setSessionStatus(result.status ?? null);
        }
      } catch (err) {
        captureClientError({
          code: "ERR_CLI_002",
          message: 'Error fetching session status:',
          source: "virtual-session-client",
          context: {
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
    };

    void fetchStatus();
  }, [virtualSession.id, eventSlug, session.id]);

  const statusColor = {
    [VirtualSessionStatus.SCHEDULED]: 'bg-nebula-100 text-nebula-800',
    [VirtualSessionStatus.LIVE]: 'bg-green-100 text-green-800',
    [VirtualSessionStatus.ENDED]: 'bg-gray-100 text-gray-800',
    [VirtualSessionStatus.CANCELLED]: 'bg-red-100 text-red-800',
  };

  return (
    <div className="bg-white rounded-lg shadow-sm p-8">
      {/* Status Badge */}
      <div className="mb-8">
        <span
          className={`inline-block px-3 py-1 rounded-full text-sm font-semibold ${
            statusColor[sessionStatus || VirtualSessionStatus.SCHEDULED]
          }`}
        >
          {sessionStatus === VirtualSessionStatus.LIVE && 'Live Now'}
          {sessionStatus === VirtualSessionStatus.SCHEDULED && 'Coming Up'}
          {sessionStatus === VirtualSessionStatus.ENDED && 'Session Ended'}
          {sessionStatus === VirtualSessionStatus.CANCELLED && 'Cancelled'}
        </span>
      </div>

      {/* Session Status Messages */}
      {sessionStatus === VirtualSessionStatus.CANCELLED && (
        <div className="mb-8 p-4 bg-red-50 border border-red-200 rounded-lg flex gap-3">
          <AlertCircle className="h-5 w-5 text-red-600 flex-shrink-0" />
          <p className="text-red-800">This session has been cancelled.</p>
        </div>
      )}

      {isSessionEnded && sessionStatus !== VirtualSessionStatus.CANCELLED && (
        <div className="mb-8 p-4 bg-gray-50 border border-gray-200 rounded-lg">
          <p className="text-gray-800 font-medium mb-4">Session has ended</p>
          {(virtualSession.recordingUrl || session.recordingUrl) && (
            <SessionRecordingEmbed
              url={(virtualSession.recordingUrl || session.recordingUrl)!}
              title={`${session.title} recording`}
              compact
            />
          )}
        </div>
      )}

      {/* Provider Info */}
      <div className="mb-8 p-4 bg-nebula-50 border border-nebula-200 rounded-lg">
        <p className="text-sm font-medium text-gray-600">Hosted on</p>
        <p className="text-lg font-semibold text-gray-900">
          {getWebinarProviderLabel(virtualSession.provider)}
        </p>
      </div>

      {/* Registration or Join Section */}
      {sessionStatus !== VirtualSessionStatus.CANCELLED ? (
        <>
          {!hasAccess && !isSessionEnded ? (
            <p className="text-sm text-gray-700">
              <a href={`/events/${eventSlug}/register`} className="underline">Register for this event</a>
              {' and sign in with your registered account to join live sessions.'}
            </p>
          ) : (
            <div className="space-y-4">
              <div className="p-4 bg-green-50 border border-green-200 rounded-lg flex gap-3">
                <Check className="h-5 w-5 text-green-600 flex-shrink-0" />
                <div>
                  <p className="text-green-800 font-medium">{hasAccess ? "Live session access" : 'Session ended'}</p>
                  <p className="text-sm text-green-700">
                    {isSessionEnded
                      ? 'This session has ended.'
                      : joinLink
                        ? 'Your join link is available below.'
                        : 'Join details are not available yet.'}
                  </p>
                </div>
              </div>

              {!isSessionEnded && joinLink && (
                <a
                  href={joinLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`w-full inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg font-semibold transition-colors ${
                    isSessionLive
                      ? 'bg-rocket-500 text-white hover:bg-rocket-600'
                      : 'border border-nebula-300 text-nebula-700 hover:bg-nebula-50'
                  }`}
                >
                  {isSessionLive ? (
                    <PlayCircle className="h-5 w-5" />
                  ) : (
                    <ExternalLink className="h-5 w-5" />
                  )}
                  {isSessionLive
                    ? 'Join Session Now'
                    : 'Your join link'}
                </a>
              )}

              {isSessionLive && !joinLink && (
                <p className="text-sm text-gray-600">
                  Join details are not available yet. Check back on this page shortly.
                </p>
              )}

              {isSessionUpcoming && (
                <p className="text-sm text-gray-600">
                  This session starts on {format(sessionStart, 'MMMM d')} at{' '}
                  {format(sessionStart, 'h:mm a')}
                </p>
              )}
            </div>
          )}

        </>
      ) : null}

      {/* Statistics */}
      {(virtualSession.attendeeCount ||
        virtualSession.peakConcurrent ||
        virtualSession.avgWatchTime) && (
        <div className="mt-8 pt-8 border-t border-gray-200">
          <h3 className="text-lg font-semibold text-gray-900 mb-4">Session Statistics</h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {virtualSession.attendeeCount !== null && (
              <div className="bg-gray-50 p-4 rounded-lg">
                <p className="text-sm font-medium text-gray-600">Total Attendees</p>
                <p className="text-2xl font-bold text-gray-900">
                  {virtualSession.attendeeCount}
                </p>
              </div>
            )}
            {virtualSession.peakConcurrent !== null && (
              <div className="bg-gray-50 p-4 rounded-lg">
                <p className="text-sm font-medium text-gray-600">Peak Concurrent</p>
                <p className="text-2xl font-bold text-gray-900">
                  {virtualSession.peakConcurrent}
                </p>
              </div>
            )}
            {virtualSession.avgWatchTime !== null && (
              <div className="bg-gray-50 p-4 rounded-lg">
                <p className="text-sm font-medium text-gray-600">Avg Watch Time</p>
                <p className="text-2xl font-bold text-gray-900">
                  {Math.round(virtualSession.avgWatchTime / 60)}m
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Share */}
      <div className="mt-8 pt-8 border-t border-gray-200">
        <button
          type="button"
          onClick={async () => {
            const url = window.location.href;
            const shareData = {
              title: session.title,
              text: `Join me for ${session.title} at ${session.event.name}`,
              url,
            };
            try {
              if (typeof navigator.share === 'function') {
                await navigator.share(shareData);
                return;
              }
            } catch (err) {
              // User cancelled native share — don't fall through to clipboard noise.
              if (err instanceof DOMException && err.name === 'AbortError') return;
            }
            try {
              await navigator.clipboard.writeText(url);
              toast.success('Link copied to clipboard');
            } catch {
              toast.error('Could not copy link — copy the URL from the address bar');
            }
          }}
          className="inline-flex items-center gap-2 text-nebula-600 hover:text-nebula-700 font-medium"
        >
          <Share2 className="h-5 w-5" />
          Share Session
        </button>
      </div>
    </div>
  );
}
