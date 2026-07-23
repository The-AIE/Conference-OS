'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { PersonAvatar } from '@/components/person-avatar';
import {
  DIRECTORY_CONTACT_POLICIES,
  DIRECTORY_CONTACT_POLICY_DESCRIPTIONS,
  DIRECTORY_CONTACT_POLICY_LABELS,
  DIRECTORY_FIELD_KEYS,
  DIRECTORY_FIELD_LABELS,
  type DirectoryContactPolicy,
  type DirectoryFieldKey,
  type DirectoryFieldVisibility,
  type DirectoryProfileOwnerView,
} from '@/lib/directory-profile';
import { saveDirectoryProfileAction } from './actions';

type Props = {
  eventSlug: string;
  eventName: string;
  profile: DirectoryProfileOwnerView;
  oauthAvatarUrl: string | null;
};

export function DirectorySettingsClient({
  eventSlug,
  eventName,
  profile,
  oauthAvatarUrl,
}: Props) {
  const [visible, setVisible] = useState(profile.visible);
  const [fieldVisibility, setFieldVisibility] = useState<DirectoryFieldVisibility>(
    () => ({ ...profile.fieldVisibility })
  );
  const [contactPolicy, setContactPolicy] = useState<DirectoryContactPolicy>(
    profile.contactPolicy
  );
  const [bio, setBio] = useState(profile.bio ?? '');
  const [interestsText, setInterestsText] = useState(
    profile.interests.join(', ')
  );
  const [photoUrl, setPhotoUrl] = useState(profile.photoUrl ?? '');
  const [xHandle, setXHandle] = useState(profile.xHandle ?? '');
  const [linkedinUrl, setLinkedinUrl] = useState(profile.linkedinUrl ?? '');
  const [websiteUrl, setWebsiteUrl] = useState(profile.websiteUrl ?? '');
  const [githubUrl, setGithubUrl] = useState(profile.githubUrl ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const previewPhoto = useMemo(
    () => photoUrl.trim() || profile.resolvedPhotoUrl || oauthAvatarUrl,
    [photoUrl, profile.resolvedPhotoUrl, oauthAvatarUrl]
  );

  const displayName = [profile.firstName, profile.lastName]
    .filter(Boolean)
    .join(' ');

  function setField(key: DirectoryFieldKey, on: boolean) {
    setFieldVisibility((prev) => ({ ...prev, [key]: on }));
  }

  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    setError(null);

    const interests = interestsText
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    startTransition(async () => {
      const result = await saveDirectoryProfileAction({
        eventSlug,
        visible,
        fieldVisibility,
        contactPolicy,
        bio: bio.trim() || null,
        interests,
        photoUrl: photoUrl.trim() || null,
        xHandle: xHandle.trim() || null,
        linkedinUrl: linkedinUrl.trim() || null,
        websiteUrl: websiteUrl.trim() || null,
        githubUrl: githubUrl.trim() || null,
      });
      if (result.success) {
        setMessage('Directory settings saved.');
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-8">
      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-4">
            <PersonAvatar
              name={displayName || 'Attendee'}
              uploadedAvatarUrl={previewPhoto}
              oauthAvatarUrl={oauthAvatarUrl}
              className="h-14 w-14 shrink-0"
            />
            <div>
              <h2 className="text-lg font-semibold text-gray-900">
                Directory listing
              </h2>
              <p className="mt-1 text-sm text-gray-600">
                Appear in the {eventName} attendee directory so others can find
                you. Everything is off by default. Your email and phone are never
                shown.
              </p>
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-3 rounded-lg border border-gray-200 bg-gray-50 px-4 py-3">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-gray-300 text-nebula-600 focus:ring-nebula-500"
              checked={visible}
              onChange={(e) => setVisible(e.target.checked)}
            />
            <span className="text-sm font-medium text-gray-900">
              Show me in the directory
            </span>
          </label>
        </div>
      </section>

      <section
        className={`rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6 ${
          !visible ? 'opacity-70' : ''
        }`}
      >
        <h2 className="text-lg font-semibold text-gray-900">
          What others can see
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Each field is hidden until you turn it on. Name, company, and title
          come from your registration; bio, interests, socials, and photo can
          be edited below.
        </p>
        <ul className="mt-4 space-y-3">
          {DIRECTORY_FIELD_KEYS.map((key) => (
            <li key={key}>
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-100 px-3 py-2.5 hover:bg-gray-50">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-nebula-600 focus:ring-nebula-500"
                  checked={fieldVisibility[key]}
                  disabled={!visible}
                  onChange={(e) => setField(key, e.target.checked)}
                />
                <span>
                  <span className="block text-sm font-medium text-gray-900">
                    {DIRECTORY_FIELD_LABELS[key]}
                  </span>
                  {key === 'name' && (
                    <span className="text-xs text-gray-500">{displayName}</span>
                  )}
                  {key === 'company' && profile.organization && (
                    <span className="text-xs text-gray-500">
                      {profile.organization}
                    </span>
                  )}
                  {key === 'title' && profile.jobTitle && (
                    <span className="text-xs text-gray-500">
                      {profile.jobTitle}
                    </span>
                  )}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
        <h2 className="text-lg font-semibold text-gray-900">Profile content</h2>
        <p className="mt-1 text-sm text-gray-600">
          Edit the directory-facing bio, interests, socials, and photo. These
          stay private until you enable the matching visibility toggles above.
        </p>
        <div className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="directory-bio"
              className="block text-sm font-medium text-gray-800"
            >
              Bio
            </label>
            <textarea
              id="directory-bio"
              rows={4}
              maxLength={2000}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
              placeholder="A short intro for other attendees…"
            />
          </div>
          <div>
            <label
              htmlFor="directory-interests"
              className="block text-sm font-medium text-gray-800"
            >
              Interests
            </label>
            <input
              id="directory-interests"
              type="text"
              value={interestsText}
              onChange={(e) => setInterestsText(e.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
              placeholder="AI agents, open source, product (comma-separated)"
            />
          </div>
          <div>
            <label
              htmlFor="directory-photo"
              className="block text-sm font-medium text-gray-800"
            >
              Photo URL
            </label>
            <input
              id="directory-photo"
              type="url"
              value={photoUrl}
              onChange={(e) => setPhotoUrl(e.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
              placeholder="https://… (falls back to registration / Clerk photo)"
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="directory-x"
                className="block text-sm font-medium text-gray-800"
              >
                X / Twitter handle
              </label>
              <input
                id="directory-x"
                type="text"
                value={xHandle}
                onChange={(e) => setXHandle(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
                placeholder="handle (no @)"
              />
            </div>
            <div>
              <label
                htmlFor="directory-linkedin"
                className="block text-sm font-medium text-gray-800"
              >
                LinkedIn URL
              </label>
              <input
                id="directory-linkedin"
                type="url"
                value={linkedinUrl}
                onChange={(e) => setLinkedinUrl(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
                placeholder="https://linkedin.com/in/…"
              />
            </div>
            <div>
              <label
                htmlFor="directory-website"
                className="block text-sm font-medium text-gray-800"
              >
                Website
              </label>
              <input
                id="directory-website"
                type="url"
                value={websiteUrl}
                onChange={(e) => setWebsiteUrl(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
                placeholder="https://…"
              />
            </div>
            <div>
              <label
                htmlFor="directory-github"
                className="block text-sm font-medium text-gray-800"
              >
                GitHub URL
              </label>
              <input
                id="directory-github"
                type="url"
                value={githubUrl}
                onChange={(e) => setGithubUrl(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 shadow-sm focus:border-nebula-500 focus:outline-none focus:ring-2 focus:ring-nebula-500/30"
                placeholder="https://github.com/…"
              />
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm sm:p-6">
        <h2 className="text-lg font-semibold text-gray-900">Who can contact me</h2>
        <p className="mt-1 text-sm text-gray-600">
          Messages relay through the platform — recipients never see your email
          or phone. Default is nobody.
        </p>
        <fieldset className="mt-4 space-y-3">
          <legend className="sr-only">Contact policy</legend>
          {DIRECTORY_CONTACT_POLICIES.map((policy) => (
            <label
              key={policy}
              className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-100 px-3 py-3 hover:bg-gray-50"
            >
              <input
                type="radio"
                name="contactPolicy"
                className="mt-1 h-4 w-4 border-gray-300 text-nebula-600 focus:ring-nebula-500"
                checked={contactPolicy === policy}
                onChange={() => setContactPolicy(policy)}
              />
              <span>
                <span className="block text-sm font-medium text-gray-900">
                  {DIRECTORY_CONTACT_POLICY_LABELS[policy]}
                </span>
                <span className="mt-0.5 block text-xs text-gray-500">
                  {DIRECTORY_CONTACT_POLICY_DESCRIPTIONS[policy]}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
      </section>

      {(message || error) && (
        <div
          role="status"
          className={`rounded-lg px-4 py-3 text-sm ${
            error
              ? 'border border-red-200 bg-red-50 text-red-800'
              : 'border border-emerald-200 bg-emerald-50 text-emerald-900'
          }`}
        >
          {error ?? message}
        </div>
      )}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-gray-500">
          Changes apply immediately. Hidden fields never leave the directory API.
        </p>
        <button
          type="submit"
          disabled={pending}
          className="inline-flex items-center justify-center rounded-lg bg-nebula-500 px-6 py-3 text-sm font-semibold text-white hover:bg-nebula-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-nebula-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? 'Saving…' : 'Save directory settings'}
        </button>
      </div>
    </form>
  );
}
