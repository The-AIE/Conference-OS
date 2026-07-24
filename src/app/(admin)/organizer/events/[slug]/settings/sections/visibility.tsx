'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import type { EventVisibility } from '@prisma/client';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import { updateEventVisibility } from '../actions';
import { toast } from 'sonner';

export type VisibilitySettingsEvent = {
  id: string;
  slug: string;
  visibility: EventVisibility | null;
  /** Server-only flag — never the password hash itself. */
  hasAccessPassword: boolean;
};

interface VisibilitySectionProps {
  event: VisibilitySettingsEvent;
}

export default function VisibilitySection({ event }: VisibilitySectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [visibility, setVisibility] = useState<EventVisibility>(
    event.visibility === 'PRIVATE' ? 'PRIVATE' : 'PUBLIC'
  );
  const [hasPassword, setHasPassword] = useState(event.hasAccessPassword);
  const [password, setPassword] = useState('');
  const [clearPassword, setClearPassword] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    try {
      const result = await updateEventVisibility(event.id, {
        visibility,
        password: password.trim() ? password : null,
        clearPassword: clearPassword || (visibility === 'PUBLIC' && hasPassword),
      });
      setHasPassword(result.hasAccessPassword);
      setPassword('');
      setClearPassword(false);
      toast.success('Visibility settings updated');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Failed to update visibility'
      );
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="max-w-2xl">
      <h2 className="mb-2 text-xl font-bold text-white">Visibility &amp; access</h2>
      <p className="mb-6 text-sm text-gray-400">
        Control whether this event appears in public listings and whether visitors
        need a shared password to open the event site.
      </p>

      <form onSubmit={handleSubmit} className="space-y-6">
        <fieldset className="space-y-3">
          <legend className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300">
            Visibility
            <FieldHelp fieldKey="event-settings.visibility" label="Visibility" />
          </legend>

          <label className="flex cursor-pointer gap-3 rounded-lg border border-gray-700 bg-gray-800/60 p-4">
            <input
              type="radio"
              name="visibility"
              value="PUBLIC"
              checked={visibility === 'PUBLIC'}
              onChange={() => {
                setVisibility('PUBLIC');
                setClearPassword(false);
              }}
              disabled={isLoading}
              className="mt-1"
            />
            <span>
              <span className="block text-sm font-medium text-white">Public</span>
              <span className="mt-1 block text-xs text-gray-400">
                Listed on the events index and homepage, included in the sitemap,
                and indexable by search engines. Default for new and existing events.
              </span>
            </span>
          </label>

          <label className="flex cursor-pointer gap-3 rounded-lg border border-gray-700 bg-gray-800/60 p-4">
            <input
              type="radio"
              name="visibility"
              value="PRIVATE"
              checked={visibility === 'PRIVATE'}
              onChange={() => setVisibility('PRIVATE')}
              disabled={isLoading}
              className="mt-1"
            />
            <span>
              <span className="block text-sm font-medium text-white">Private</span>
              <span className="mt-1 block text-xs text-gray-400">
                Unlisted: excluded from public listings and the sitemap, and marked
                noindex. Anyone with the direct link can still open the event unless
                you set an access password below.
              </span>
            </span>
          </label>
        </fieldset>

        {visibility === 'PRIVATE' && (
          <div className="space-y-4 rounded-lg border border-gray-700 bg-gray-900/40 p-4">
            <div>
              <label
                htmlFor="event-access-password-set"
                className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
              >
                Access password (optional)
                <FieldHelp
                  fieldKey="event-settings.access-password"
                  label="Access password"
                />
              </label>
              <p
                id={fieldHelpDescribedById('event-settings.access-password')}
                className="mb-2 text-xs text-gray-500"
              >
                Shared secret for invite-only dinners, cohorts, and internal previews.
                Stored as a one-way hash — never shown again after save. Leave blank
                to keep the current password (if any).
              </p>
              <input
                id="event-access-password-set"
                type="password"
                autoComplete="new-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (e.target.value) setClearPassword(false);
                }}
                disabled={isLoading}
                placeholder={
                  hasPassword ? '••••••••  (enter new to replace)' : 'No password set'
                }
                className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-50"
              />
            </div>

            {hasPassword && (
              <label className="flex items-center gap-2 text-sm text-gray-300">
                <input
                  type="checkbox"
                  checked={clearPassword}
                  onChange={(e) => {
                    setClearPassword(e.target.checked);
                    if (e.target.checked) setPassword('');
                  }}
                  disabled={isLoading}
                  className="rounded border-gray-600 bg-gray-700 text-blue-600"
                />
                Clear access password (private but linkable without a prompt)
              </label>
            )}

            <div className="rounded-md border border-amber-600/30 bg-amber-900/20 p-3 text-xs text-amber-100/80">
              {hasPassword && !clearPassword && !password ? (
                <p>
                  An access password is currently set. Visitors without the unlock
                  cookie see a password prompt on all public event pages.
                </p>
              ) : clearPassword || (!hasPassword && !password) ? (
                <p>
                  No password: the event stays unlisted but anyone with the link can
                  view it without a prompt.
                </p>
              ) : (
                <p>
                  Saving will hash the new password and require it for public event
                  pages until visitors unlock access.
                </p>
              )}
            </div>
          </div>
        )}

        {visibility === 'PUBLIC' && hasPassword && (
          <p className="text-xs text-gray-500">
            Switching to Public will clear the stored access password.
          </p>
        )}

        <button
          type="submit"
          disabled={isLoading}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
        >
          {isLoading ? 'Saving…' : 'Save visibility'}
        </button>
      </form>
    </div>
  );
}
