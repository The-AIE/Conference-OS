'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useEffect, useState } from 'react';
import { getVirtualSessionJoinUrl } from './join-actions';
import { format } from 'date-fns';
import { AlertCircle, ExternalLink, PlayCircle, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  getWebinarProviderLabel,
} from '@/lib/webinar-providers';
import {
  resolveVirtualLinkOnlyCta,
  type VirtualLinkOnlyCta,
} from '@/lib/virtual-link-only';

type LinkOnlySession = {
  provider: string;
  status: string;
  recordingUrl?: string | null;
  startTime: string;
  endTime: string;
  title: string;
  eventName: string;
};

interface VirtualLinkOnlyClientProps {
  session: LinkOnlySession;
  eventSlug: string;
  sessionId: string;
  event: {
    endDate: string;
    status: string;
  };
  /** Precomputed on the server so the first paint matches SSR. */
  initialCta?: VirtualLinkOnlyCta;
}

export default function VirtualLinkOnlyClient({
  session,
  event,
  initialCta,
  eventSlug,
  sessionId,
}: VirtualLinkOnlyClientProps) {
  const [joinUrl, setJoinUrl] = useState<string | null>(null);
  const [hasAccess, setHasAccess] = useState(false);
  useEffect(() => {
    void getVirtualSessionJoinUrl(eventSlug, sessionId).then(result => {
      if (result.success) {
        setHasAccess(true);
        setJoinUrl(result.joinUrl);
      }
    }).catch(() => { /* Fail closed; the registration prompt remains visible. */ });
  }, [eventSlug, sessionId]);
  const cta =
    (!hasAccess ? initialCta : undefined) ??
    resolveVirtualLinkOnlyCta({
      session: {
        ...session,
        joinUrl,
        startTime: session.startTime,
        endTime: session.endTime,
      },
      event: {
        endDate: event.endDate,
        status: event.status,
      },
    });

  const providerLabel = getWebinarProviderLabel(session.provider);
  const sessionStart = new Date(session.startTime);

  return (
    <div className="bg-white rounded-lg shadow-sm p-8">
      <div className="mb-6 rounded-lg border border-nebula-200 bg-nebula-50 px-4 py-3 text-sm text-nebula-900">
        <p className="font-medium">Hosted on {providerLabel}</p>
        <p className="mt-1 text-nebula-800/90">
          Live access requires a confirmed event registration or staff access.
        </p>
      </div>

      {!hasAccess && cta.kind === 'unavailable' && (
        <p className="mb-6 text-sm text-gray-700">
          <a href={`/events/${eventSlug}/register`} className="underline">Register for this event</a>
          {' and sign in with your registered account to join live sessions.'}
        </p>
      )}
      {cta.kind === 'cancelled' && (
        <div className="mb-6 flex gap-3 rounded-lg border border-red-200 bg-red-50 p-4">
          <AlertCircle className="h-5 w-5 flex-shrink-0 text-red-600" />
          <p className="text-red-800">This session has been cancelled.</p>
        </div>
      )}

      {(cta.kind === 'ended' || cta.kind === 'event_closed') && (
        <div className="mb-6 rounded-lg border border-gray-200 bg-gray-50 p-4">
          <p className="font-medium text-gray-800">
            {cta.kind === 'event_closed' ? 'This event has ended' : 'Session has ended'}
          </p>
          <p className="mt-1 text-sm text-gray-600">
            No recording link has been published yet. Check back later or visit
            the event recap if available.
          </p>
        </div>
      )}

      {cta.kind === 'unavailable' && hasAccess && (
        <div className="mb-6 rounded-lg border border-gray-200 bg-gray-50 p-4">
          <p className="text-sm text-gray-700">
            The registration or join link for {providerLabel} has not been set
            yet. Check back closer to the session time.
          </p>
        </div>
      )}

      {cta.href && cta.external && (
        <div className="space-y-4">
          {cta.kind === 'recording' && (
            <p className="text-sm text-gray-700">
              This session has ended. Watch the recording on the provider.
            </p>
          )}
          {(cta.kind === 'register' || cta.kind === 'join') && (
            <p className="text-sm text-gray-700">
              {cta.kind === 'register'
                ? `Register and join on ${providerLabel}. You will leave ConferenceOS for the provider site.`
                : `Join the live session on ${providerLabel}.`}
            </p>
          )}
          <a
            href={cta.href}
            target="_blank"
            rel="noopener noreferrer"
            className={`inline-flex w-full items-center justify-center gap-2 rounded-lg px-6 py-3 font-semibold transition-colors ${
              cta.kind === 'join'
                ? 'bg-rocket-500 text-white hover:bg-rocket-600'
                : cta.kind === 'recording'
                  ? 'bg-nebula-600 text-white hover:bg-nebula-700'
                  : 'bg-nebula-500 text-white hover:bg-nebula-600'
            }`}
          >
            {cta.kind === 'recording' ? (
              <PlayCircle className="h-5 w-5" />
            ) : (
              <ExternalLink className="h-5 w-5" />
            )}
            {cta.label}
          </a>
          {(cta.kind === 'register' || cta.kind === 'join') && (
            <p className="text-center text-sm text-gray-600">
              Starts {format(sessionStart, 'MMMM d')} at{' '}
              {format(sessionStart, 'h:mm a')}
            </p>
          )}
        </div>
      )}

      <div className="mt-8 border-t border-gray-200 pt-8">
        <button
          type="button"
          onClick={async () => {
            const url = window.location.href;
            const shareData = {
              title: session.title,
              text: `Join me for ${session.title} at ${session.eventName}`,
              url,
            };
            try {
              if (typeof navigator.share === 'function') {
                await navigator.share(shareData);
                return;
              }
            } catch (err) {
              if (err instanceof DOMException && err.name === 'AbortError') return;
            }
            try {
              await navigator.clipboard.writeText(url);
              toast.success('Link copied to clipboard');
            } catch {
              toast.error('Could not copy link — copy the URL from the address bar');
            }
          }}
          className="inline-flex items-center gap-2 font-medium text-nebula-600 hover:text-nebula-700"
        >
          <Share2 className="h-5 w-5" />
          Share session
        </button>
      </div>
    </div>
  );
}
