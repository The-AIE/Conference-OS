'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useRouter } from 'next/navigation';
import type { FormEvent } from 'react';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { PersonAvatar } from '@/components/person-avatar';
import { SocialIcon } from '@/components/social-icon';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { DirectoryPublicCard } from '@/lib/directory';

type Props = {
  eventSlug: string;
  eventName: string;
  cards: DirectoryPublicCard[];
  /** Count of visible profiles before the current search filter. */
  totalVisible: number;
  initialQuery: string;
  settingsHref: string;
  viewerIsRegistrant: boolean;
};

function cardLabel(card: DirectoryPublicCard): string {
  return card.displayName?.trim() || 'Attendee';
}

export function AttendeeDirectoryClient({
  eventSlug,
  eventName,
  cards,
  totalVisible,
  initialQuery,
  settingsHref,
  viewerIsRegistrant,
}: Props) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [pending, startTransition] = useTransition();

  function onSearch(event: FormEvent) {
    event.preventDefault();
    const q = query.trim();
    const path = q
      ? `/events/${eventSlug}/directory?q=${encodeURIComponent(q)}`
      : `/events/${eventSlug}/directory`;
    startTransition(() => {
      router.push(path);
    });
  }

  function clearSearch() {
    setQuery('');
    startTransition(() => {
      router.push(`/events/${eventSlug}/directory`);
    });
  }

  // Empty directory (no one opted in) — not "no search matches".
  if (totalVisible === 0) {
    return (
      <div
        className="rounded-2xl border border-dashed border-gray-300 bg-white/80 px-6 py-14 text-center shadow-sm"
        role="status"
      >
        <h2 className="text-xl font-semibold text-gray-900">
          No one has joined the directory yet
        </h2>
        <p className="mx-auto mt-3 max-w-md text-sm text-gray-600">
          The attendee directory at {eventName} is opt-in. When people turn on
          their profile and choose which fields to share, they will show up
          here.
        </p>
        <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
          <Button asChild>
            <Link href={settingsHref}>
              {viewerIsRegistrant
                ? 'Set up your directory profile'
                : 'Opt in via directory settings'}
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href={`/events/${eventSlug}/schedule`}>Browse schedule</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <form
        onSubmit={onSearch}
        className="mb-8 flex flex-col gap-3 sm:flex-row sm:items-center"
        role="search"
        aria-label="Search attendee directory"
      >
        <div className="flex-1">
          <label htmlFor="directory-q" className="sr-only">
            Search by name, company, or interests
          </label>
          <Input
            id="directory-q"
            name="q"
            type="search"
            placeholder="Search by name, company, or interests…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full bg-white"
            autoComplete="off"
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={pending}>
            {pending ? 'Searching…' : 'Search'}
          </Button>
          {initialQuery ? (
            <Button
              type="button"
              variant="outline"
              onClick={clearSearch}
              disabled={pending}
            >
              Clear
            </Button>
          ) : null}
        </div>
      </form>

      <p className="mb-6 text-center text-sm text-muted-foreground sm:text-left">
        {cards.length} attendee{cards.length !== 1 ? 's' : ''}
        {initialQuery ? ` matching “${initialQuery}”` : ' listed'}
        {!viewerIsRegistrant && (
          <>
            {' · '}
            <Link
              href={settingsHref}
              className="font-medium text-nebula-700 underline-offset-2 hover:underline"
            >
              Join the directory
            </Link>
          </>
        )}
      </p>

      <div className="space-y-4">
        {cards.map((card) => {
          const name = cardLabel(card);
          const roleLine = [card.title, card.company].filter(Boolean).join(' · ');

          return (
            <article
              key={card.profileId}
              className="flex flex-col gap-4 rounded-xl bg-card p-5 ring-1 ring-foreground/10 sm:flex-row"
              data-profile-id={card.profileId}
            >
              <div className="flex shrink-0 items-start gap-4 sm:w-64">
                {card.photoUrl || card.displayName ? (
                  <PersonAvatar
                    name={name}
                    uploadedAvatarUrl={card.photoUrl}
                    className="h-14 w-14 text-lg ring-1 ring-foreground/10"
                  />
                ) : (
                  <div
                    className="flex h-14 w-14 items-center justify-center rounded-full bg-muted text-sm font-medium text-muted-foreground ring-1 ring-foreground/10"
                    aria-hidden
                  >
                    ?
                  </div>
                )}
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-gray-900">
                    {card.displayName ?? (
                      <span className="italic text-muted-foreground">
                        Name hidden
                      </span>
                    )}
                  </h2>
                  {roleLine ? (
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                      {roleLine}
                    </p>
                  ) : null}
                  {card.socials &&
                    (card.socials.linkedinUrl ||
                      card.socials.xHandle ||
                      card.socials.websiteUrl ||
                      card.socials.githubUrl) && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {card.socials.linkedinUrl && (
                          <a
                            href={card.socials.linkedinUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`${name} on LinkedIn`}
                            className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <SocialIcon
                              platform="linkedin"
                              className="h-4 w-4"
                            />
                          </a>
                        )}
                        {card.socials.xHandle && (
                          <a
                            href={`https://x.com/${card.socials.xHandle.replace(/^@/, '')}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`${name} on X`}
                            className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <SocialIcon platform="x" className="h-4 w-4" />
                          </a>
                        )}
                        {card.socials.githubUrl && (
                          <a
                            href={card.socials.githubUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`${name} on GitHub`}
                            className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <SocialIcon platform="github" className="h-4 w-4" />
                          </a>
                        )}
                        {card.socials.websiteUrl && (
                          <a
                            href={card.socials.websiteUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`${name}'s website`}
                            className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                          >
                            <SocialIcon
                              platform="website"
                              className="h-4 w-4"
                            />
                          </a>
                        )}
                      </div>
                    )}
                </div>
              </div>

              <div className="min-w-0 flex-1 space-y-3">
                {card.bio ? (
                  <p className="text-sm leading-relaxed text-gray-700 line-clamp-4">
                    {card.bio}
                  </p>
                ) : null}
                {card.interests && card.interests.length > 0 ? (
                  <ul className="flex flex-wrap gap-1.5" aria-label="Interests">
                    {card.interests.map((tag) => (
                      <li key={tag}>
                        <Badge variant="secondary" className="text-xs font-normal">
                          {tag}
                        </Badge>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {card.contactAllowed ? (
                  <p className="text-xs text-muted-foreground">
                    Open to messages via the platform relay (email stays private).
                  </p>
                ) : null}
              </div>
            </article>
          );
        })}

        {cards.length === 0 && (
          <div
            className="rounded-xl border border-gray-200 bg-white px-6 py-12 text-center"
            role="status"
          >
            <p className="text-muted-foreground">
              No attendees match “{initialQuery}”. Try another name, company, or
              interest — search only covers fields people chose to show.
            </p>
            <Button
              type="button"
              variant="outline"
              className="mt-4"
              onClick={clearSearch}
            >
              Clear search
            </Button>
          </div>
        )}
      </div>

      {viewerIsRegistrant && (
        <p className="mt-10 text-center text-sm text-gray-600">
          <Link
            href={settingsHref}
            className="font-medium text-nebula-700 underline-offset-2 hover:underline"
          >
            Edit your directory profile
          </Link>
        </p>
      )}
    </div>
  );
}
