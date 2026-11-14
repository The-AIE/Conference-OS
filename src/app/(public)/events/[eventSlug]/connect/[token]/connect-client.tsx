'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import Link from 'next/link';
import { useState, useTransition } from 'react';
import { PersonAvatar } from '@/components/person-avatar';
import type { DirectoryPublicCard } from '@/lib/directory-profile';
import { connectViaQrAction } from './actions';

type ViewerState =
  | { kind: 'anonymous'; signInUrl: string }
  | { kind: 'no_registration'; registerUrl: string }
  | {
      kind: 'registered';
      isSelf: boolean;
      alreadyConnected: boolean;
      mutual: boolean;
      contactAllowed: boolean;
      messageUrl: string;
    };

type Props = {
  eventSlug: string;
  eventName: string;
  token: string;
  ownerRegistrationId?: string;
  card?: DirectoryPublicCard | null;
  profileVisible?: boolean;
  viewer: ViewerState;
};

export function ConnectClient({
  eventSlug,
  eventName,
  token,
  ownerRegistrationId,
  card,
  profileVisible,
  viewer,
}: Props) {
  const [connected, setConnected] = useState(
    viewer.kind === 'registered' ? viewer.alreadyConnected : false
  );
  const [mutual, setMutual] = useState(
    viewer.kind === 'registered' ? viewer.mutual : false
  );
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function onConnect() {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await connectViaQrAction({ eventSlug, token });
      if (!result.success) {
        setError(result.error);
        return;
      }
      setConnected(true);
      setMutual(result.mutual);
      setMessage(
        result.mutual
          ? 'You are mutually connected. You can message each other if their contact policy allows.'
          : result.alreadyConnected
            ? 'You already connected with this attendee.'
            : 'Connected. When they connect back, you will be mutual contacts.'
      );
    });
  }

  const displayName = card?.displayName ?? 'Attendee';
  const contactAllowed =
    viewer.kind === 'registered'
      ? viewer.contactAllowed || (mutual && card?.contactAllowed !== false)
      : false;
  const showCard = viewer.kind === 'registered';

  return (
    <div className="space-y-6">
      {showCard && (
        <section className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm sm:p-8">
        {!profileVisible || !card ? (
          <div className="text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-gray-100 text-2xl font-semibold text-gray-500">
              ?
            </div>
            <h2 className="mt-4 text-xl font-semibold text-gray-900">
              Profile not shared
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              This attendee has not opted into the {eventName} directory, or has
              not chosen fields to show. You can still connect so messaging may
              open later if they enable contact.
            </p>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:items-start sm:text-left">
            <PersonAvatar
              name={displayName}
              uploadedAvatarUrl={card.photoUrl}
              className="h-20 w-20 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <h2 className="text-2xl font-bold tracking-tight text-gray-900">
                {displayName}
              </h2>
              {(card.title || card.company) && (
                <p className="mt-1 text-sm text-gray-600">
                  {[card.title, card.company].filter(Boolean).join(' · ')}
                </p>
              )}
              {card.bio && (
                <p className="mt-3 text-sm leading-relaxed text-gray-700">
                  {card.bio}
                </p>
              )}
              {card.interests && card.interests.length > 0 && (
                <ul className="mt-3 flex flex-wrap justify-center gap-2 sm:justify-start">
                  {card.interests.map((tag) => (
                    <li
                      key={tag}
                      className="rounded-full bg-nebula-50 px-2.5 py-0.5 text-xs font-medium text-nebula-800"
                    >
                      {tag}
                    </li>
                  ))}
                </ul>
              )}
              {card.socials && (
                <ul className="mt-3 flex flex-wrap justify-center gap-3 text-sm sm:justify-start">
                  {card.socials.xHandle && (
                    <li>
                      <a
                        href={`https://x.com/${encodeURIComponent(card.socials.xHandle)}`}
                        className="font-medium text-nebula-700 underline-offset-2 hover:underline"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        @{card.socials.xHandle}
                      </a>
                    </li>
                  )}
                  {card.socials.linkedinUrl && (
                    <li>
                      <a
                        href={card.socials.linkedinUrl}
                        className="font-medium text-nebula-700 underline-offset-2 hover:underline"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        LinkedIn
                      </a>
                    </li>
                  )}
                  {card.socials.websiteUrl && (
                    <li>
                      <a
                        href={card.socials.websiteUrl}
                        className="font-medium text-nebula-700 underline-offset-2 hover:underline"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Website
                      </a>
                    </li>
                  )}
                  {card.socials.githubUrl && (
                    <li>
                      <a
                        href={card.socials.githubUrl}
                        className="font-medium text-nebula-700 underline-offset-2 hover:underline"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        GitHub
                      </a>
                    </li>
                  )}
                </ul>
              )}
            </div>
          </div>
        )}
        </section>
      )}

      <section className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
        <h3 className="text-base font-semibold text-gray-900">Connect</h3>
        <p className="mt-1 text-sm text-gray-600">
          Exchange is privacy-first: no email or phone is revealed. Messages use
          platform relay when contact policy allows.
        </p>

        {viewer.kind === 'anonymous' && (
          <div className="mt-4">
            <Link
              href={viewer.signInUrl}
              className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
            >
              Sign in to connect
            </Link>
          </div>
        )}

        {viewer.kind === 'no_registration' && (
          <div className="mt-4">
            <p className="mb-3 text-sm text-gray-600">
              You need a confirmed ticket for this event before connecting.
            </p>
            <Link
              href={viewer.registerUrl}
              className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
            >
              Register for {eventName}
            </Link>
          </div>
        )}

        {viewer.kind === 'registered' && viewer.isSelf && (
          <p className="mt-4 text-sm text-gray-600" role="status">
            This is your connect code. Share it so others can find you.
          </p>
        )}

        {viewer.kind === 'registered' && !viewer.isSelf && (
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <button
              type="button"
              onClick={onConnect}
              disabled={pending || connected}
              className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 disabled:opacity-60"
            >
              {pending
                ? 'Connecting…'
                : connected
                  ? mutual
                    ? 'Mutually connected'
                    : 'Connected'
                  : 'Save connection'}
            </button>
            {(contactAllowed || mutual) && (
              <Link
                href={viewer.messageUrl}
                className="inline-flex items-center justify-center rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-semibold text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500"
              >
                Send message
              </Link>
            )}
            {!contactAllowed && !mutual && (
              <p className="self-center text-xs text-gray-500">
                Messaging opens when their contact policy allows (everyone, or
                mutual connection).
              </p>
            )}
          </div>
        )}

        {message && (
          <p className="mt-3 text-sm font-medium text-green-700" role="status">
            {message}
          </p>
        )}
        {error && (
          <p className="mt-3 text-sm font-medium text-red-700" role="alert">
            {error}
          </p>
        )}
      </section>

      {showCard && ownerRegistrationId ? (
        <p className="text-center text-xs text-gray-500">
          Profile id{' '}
          <span className="font-mono">{ownerRegistrationId.slice(0, 8)}…</span> ·
          event-scoped connect token
        </p>
      ) : null}
    </div>
  );
}
