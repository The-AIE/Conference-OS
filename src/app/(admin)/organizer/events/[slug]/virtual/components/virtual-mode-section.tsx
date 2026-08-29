'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Link2 } from 'lucide-react';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import type { VirtualManagerController } from '../use-virtual-manager-controller';

export function VirtualModeSection({
  controller,
}: {
  controller: VirtualManagerController;
}) {
  const { linkOnly, linkOnlyBusy, handleToggleLinkOnly } = controller;

  return (
    <>
      {/* #786: Link-only mode (event default, product default ON) */}
      <div
        className={`rounded-lg border p-6 ${
          linkOnly
            ? 'border-teal-700/60 bg-teal-950/30'
            : 'border-amber-700/50 bg-amber-950/20'
        }`}
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Link2 className="h-5 w-5 text-teal-400" />
              <h2 className="text-lg font-bold text-white">
                {linkOnly ? 'Link-only mode (recommended)' : 'In-app virtual surface'}
              </h2>
            </div>
            <p className="text-sm text-gray-300 max-w-2xl">
              {linkOnly ? (
                <>
                  Public session pages show <strong className="text-white">one Register / Join button</strong> to
                  your webinar provider. No embedded player, no in-app registration form, no
                  attendance widgets. Create the webinar on WebinarJam / Beehiiv / Zoom, then paste
                  the registration and join URLs below. After the session ends, the CTA becomes the
                  recording link when set.
                </>
              ) : (
                <>
                  Legacy in-app registration is enabled. Attendees can register on ConferenceOS for
                  some providers. Prefer link-only for 1.0 webinars — a link plus an import, not an
                  in-app experience.
                </>
              )}
            </p>
            {linkOnly && (
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-400">
                <li>
                  <span className="text-teal-300">Required:</span> Registration URL and/or Join URL
                </li>
                <li>
                  <span className="text-teal-300">After the session:</span> Recording URL (swaps the
                  public CTA)
                </li>
                <li>
                  <span className="text-gray-500">Optional / advanced:</span> Host URL, stream keys,
                  YouTube IDs — not shown on the public link-only page
                </li>
              </ul>
            )}
          </div>
          <div className="flex shrink-0 flex-col gap-2 rounded-lg border border-gray-600 bg-gray-900/50 px-4 py-3">
            <label className="flex cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="h-4 w-4 rounded border-gray-500 bg-gray-800 text-teal-500 focus:ring-teal-500"
                checked={linkOnly}
                disabled={linkOnlyBusy}
                onChange={(e) => handleToggleLinkOnly(e.target.checked)}
                aria-describedby={fieldHelpDescribedById('virtual.linkOnly')}
              />
              <span className="text-sm font-medium text-white">
                {linkOnlyBusy ? 'Saving…' : 'Link-only mode'}
              </span>
            </label>
            <FieldHelp fieldKey="virtual.linkOnly" label="Link-only mode" />
          </div>
        </div>
      </div>
    </>
  );
}
