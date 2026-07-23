'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useCallback, useState } from 'react';
import { Check, Copy, Link2, Share2 } from 'lucide-react';
import { SocialIcon } from '@/components/social-icon';
import { shareEventIntent } from '@/app/(public)/events/[eventSlug]/share-actions';

type ShareChannel = 'linkedin' | 'x' | 'facebook' | 'link';

export type ShareButtonsProps = {
  eventId: string;
  eventSlug: string;
  title: string;
  /** Path to share (default: /events/{slug}). */
  path?: string;
  /** Visual density / surface. */
  variant?: 'hero' | 'card';
  className?: string;
};

const CHANNELS: Array<{
  id: ShareChannel;
  label: string;
  platform?: 'linkedin' | 'x' | 'facebook';
}> = [
  { id: 'linkedin', label: 'LinkedIn', platform: 'linkedin' },
  { id: 'x', label: 'X', platform: 'x' },
  { id: 'facebook', label: 'Facebook', platform: 'facebook' },
  { id: 'link', label: 'Copy link' },
];

/**
 * Share intents (#247) + personal referral copy (#246).
 * Signed-in users get ?ref=CODE on the shared URL and may earn share_content karma.
 * Anonymous users still share (no ref, no karma).
 */
export function ShareButtons({
  eventId,
  eventSlug,
  title,
  path,
  variant = 'hero',
  className = '',
}: ShareButtonsProps) {
  const [busy, setBusy] = useState<ShareChannel | null>(null);
  const [copied, setCopied] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [personalUrl, setPersonalUrl] = useState<string | null>(null);

  const isHero = variant === 'hero';

  const runShare = useCallback(
    async (channel: ShareChannel) => {
      setBusy(channel);
      setStatus(null);
      try {
        // Copy-link prefers the event register path so inbound landings convert.
        const sharePath =
          channel === 'link'
            ? path ?? `/events/${eventSlug}/register`
            : path ?? `/events/${eventSlug}`;

        const result = await shareEventIntent({
          eventId,
          eventSlug,
          channel,
          path: sharePath,
          title,
        });

        if (!result.ok) {
          setStatus(result.error);
          return;
        }

        if (channel === 'link') {
          await navigator.clipboard.writeText(result.trackedUrl);
          setPersonalUrl(result.trackedUrl);
          setCopied(true);
          setStatus(
            result.signedIn
              ? result.karmaAwarded
                ? 'Referral link copied — karma earned'
                : 'Referral link copied'
              : 'Link copied'
          );
          setTimeout(() => setCopied(false), 2000);
          return;
        }

        if (result.platformUrl) {
          window.open(
            result.platformUrl,
            '_blank',
            'noopener,noreferrer,width=640,height=640'
          );
          if (result.karmaAwarded) {
            setStatus('Thanks for sharing — karma earned');
          } else if (result.signedIn) {
            setStatus('Share opened');
          }
        }
      } catch {
        setStatus('Something went wrong — try again');
      } finally {
        setBusy(null);
      }
    },
    [eventId, eventSlug, path, title]
  );

  const buttonBase = isHero
    ? 'inline-flex min-h-11 items-center gap-2 rounded-full border border-white/25 bg-white/5 px-3.5 py-2 text-sm font-medium text-white transition-colors hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-60'
    : 'inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-200 bg-white px-3.5 py-2 text-sm font-medium text-gray-800 shadow-sm transition-colors hover:bg-gray-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nebula-600 disabled:opacity-60';

  return (
    <div className={className}>
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide ${
            isHero ? 'text-gray-300' : 'text-gray-500'
          }`}
        >
          <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
          Share
        </span>
        {CHANNELS.map((ch) => (
          <button
            key={ch.id}
            type="button"
            className={buttonBase}
            disabled={busy !== null}
            onClick={() => void runShare(ch.id)}
            aria-label={
              ch.id === 'link'
                ? 'Copy personal referral link'
                : `Share on ${ch.label}`
            }
          >
            {ch.platform ? (
              <SocialIcon platform={ch.platform} className="h-4 w-4" />
            ) : copied ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4" aria-hidden="true" />
            )}
            <span>
              {busy === ch.id
                ? '…'
                : ch.id === 'link' && copied
                  ? 'Copied'
                  : ch.label}
            </span>
          </button>
        ))}
      </div>
      {status ? (
        <p
          className={`mt-2 text-xs ${isHero ? 'text-nebula-200' : 'text-gray-600'}`}
          role="status"
          aria-live="polite"
        >
          {status}
        </p>
      ) : null}
      {personalUrl && !isHero ? (
        <p className="mt-2 flex items-start gap-1.5 break-all text-xs text-gray-500">
          <Link2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {personalUrl}
        </p>
      ) : null}
    </div>
  );
}
