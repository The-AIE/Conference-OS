'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Sponsor-style controls for one community partner: community code,
 * staff passes, portal invite, and the public partner page. Passes and the
 * invite reuse the exact Sponsorship → Sponsors server actions.
 */

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  DEFAULT_PARTNER_DISCOUNT_PERCENT,
  suggestPartnerDiscountCode,
  type PartnerDiscountCodeView,
} from '@/lib/partner-discount-code';
import { setCompAllotmentOverrideAction } from '../sponsorship/actions';
import { invitePartnerToOnboardingAction } from '../sponsorship/invite-actions';
import { createPartnerCodeAction, setPartnerCodePublishedAction } from './actions';

export type PartnerPassesView = {
  allotment: number;
  claimed: number;
  used: number;
  remaining: number;
  tierTicketsIncluded: number;
  overrideAllotment: number | null;
};

/** Staff-pass override from the input: blank means the level default. */
export function parseStaffPassInput(
  text: string
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, value: null };
  const value = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(value)) {
    return { ok: false, error: 'Staff passes must be a whole number, 0 or more.' };
  }
  return { ok: true, value };
}

const inputClass =
  'w-40 rounded-md border border-gray-600 bg-gray-900 px-2 py-1 text-sm text-gray-100 focus:border-blue-500 focus:outline-none';
const buttonClass =
  'rounded-md border border-gray-600 px-3 py-1 text-sm text-gray-200 hover:bg-gray-800 disabled:opacity-50';

export default function PartnerManagePanel({
  slug,
  partnerId,
  partnerName,
  eventSponsorId,
  code,
  linked,
  linkedCodeId = null,
  passes,
  pagePath,
  publishCode = false,
  publishWarnings = [],
  primaryContactEmail = null,
}: {
  slug: string;
  partnerId: string;
  partnerName: string;
  eventSponsorId: string;
  code: PartnerDiscountCodeView | null;
  /** A code is linked even when `code` is null (demo viewer, or a stale link). */
  linked: boolean;
  /** Linked DiscountCode id; publishing is pinned to it. */
  linkedCodeId?: string | null;
  passes: PartnerPassesView | null;
  pagePath: string | null;
  /** The code goes in the public partner page's Register link. */
  publishCode?: boolean;
  /** Risks of publishing this code; the first always applies. */
  publishWarnings?: string[];
  /** Primary contact shown in the Community Partners manager. */
  primaryContactEmail?: string | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [codeInput, setCodeInput] = useState(
    () => suggestPartnerDiscountCode(partnerName) ?? ''
  );
  const [allotmentInput, setAllotmentInput] = useState(
    passes?.overrideAllotment != null ? String(passes.overrideAllotment) : ''
  );

  const run = (fn: () => Promise<{ success: boolean; error?: string }>, ok: string) => {
    setMessage(null);
    startTransition(async () => {
      try {
        const result = await fn();
        setMessage(
          result.success
            ? { ok: true, text: ok }
            : { ok: false, text: result.error ?? 'That did not work.' }
        );
        if (result.success) router.refresh();
      } catch {
        // A server action can reject (network, thrown error); say so here.
        setMessage({ ok: false, text: 'That did not work. Refresh and try again.' });
      }
    });
  };

  if (!eventSponsorId) {
    return (
      <p className="text-sm text-amber-300">
        This partner has no listing record, so codes, passes, and the portal are
        unavailable. Edit and save the partner to repair it.
      </p>
    );
  }

  const saveAllotment = () => {
    const parsed = parseStaffPassInput(allotmentInput);
    if (!parsed.ok) {
      setMessage({ ok: false, text: parsed.error });
      return;
    }
    const { value } = parsed;
    run(
      () => setCompAllotmentOverrideAction(slug, eventSponsorId, value),
      value == null ? 'Using the Community Partner level default.' : 'Staff passes saved.'
    );
  };

  const togglePublish = (next: boolean) => {
    // Capped and high-discount codes get an explicit confirmation.
    if (
      next &&
      publishWarnings.length > 1 &&
      !window.confirm(`${publishWarnings.join('\n\n')}\n\nPut the code on the public page anyway?`)
    ) {
      return;
    }
    run(
      () => setPartnerCodePublishedAction(slug, eventSponsorId, next, linkedCodeId),
      next
        ? 'The partner page now applies the code.'
        : 'The partner page no longer shows the code.'
    );
  };

  return (
    <div className="grid gap-5 md:grid-cols-3">
      <section aria-label="Community code" className="space-y-2">
        <h4 className="text-sm font-medium text-gray-300">Community code</h4>
        {code ? (
          <div className="space-y-1 text-sm text-gray-200">
            <div>
              <span className="rounded bg-gray-800 px-2 py-0.5 font-mono">{code.code}</span>{' '}
              <span className="text-gray-400">{code.discountLabel}</span>
            </div>
            <div className="text-xs text-gray-400">
              {code.redemptionLabel}
              {code.isExpired
                ? ' · expired'
                : code.isExhausted
                  ? ' · at its limit'
                  : code.isBeforeSales
                    ? ' · usable when ticket sales open'
                    : ''}
            </div>
          </div>
        ) : linked ? (
          <p className="text-sm text-gray-400">Linked. Change it in the Discount code column.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor={`code-${partnerId}`}>
              Code for {partnerName}
            </label>
            <input
              id={`code-${partnerId}`}
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
              className={inputClass}
              disabled={isPending}
            />
            <button
              type="button"
              className={buttonClass}
              disabled={isPending}
              onClick={() =>
                run(
                  () => createPartnerCodeAction(slug, partnerId, codeInput),
                  `Code created at ${DEFAULT_PARTNER_DISCOUNT_PERCENT}% off.`
                )
              }
            >
              Create code
            </button>
          </div>
        )}
        {code && (
          <div className="space-y-1">
            <label className="flex items-start gap-2 text-sm text-gray-200">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={publishCode}
                disabled={isPending}
                onChange={(e) => togglePublish(e.target.checked)}
              />
              <span>Apply the code from the partner page&apos;s Register button</span>
            </label>
            {publishCode ? (
              <div
                role="alert"
                className="space-y-1 rounded-md border border-amber-700 bg-amber-950/40 px-2 py-1.5 text-xs text-amber-200"
              >
                {publishWarnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </div>
            ) : (
              <div className="space-y-1">
                <p className="text-xs text-gray-500">
                  Off: the page has a plain Register button and the partner shares the code
                  from their portal.
                </p>
                {publishWarnings[0] && (
                  <p className="text-xs text-amber-300/90">{publishWarnings[0]}</p>
                )}
              </div>
            )}
          </div>
        )}
        {pagePath && (
          <Link
            href={pagePath}
            target="_blank"
            className="block text-xs text-blue-400 hover:underline"
          >
            Open partner page
          </Link>
        )}
      </section>

      <section aria-label="Staff passes" className="space-y-2">
        <h4 className="text-sm font-medium text-gray-300">Staff passes</h4>
        <p className="text-sm text-gray-200">
          {passes
            ? `${passes.claimed} claimed · ${passes.remaining} left of ${passes.allotment}`
            : 'No passes yet'}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`passes-${partnerId}`}>
            Staff passes for {partnerName}
          </label>
          <input
            id={`passes-${partnerId}`}
            type="number"
            min={0}
            step={1}
            value={allotmentInput}
            placeholder={`Level default: ${passes?.tierTicketsIncluded ?? 0}`}
            onChange={(e) => setAllotmentInput(e.target.value)}
            className={inputClass}
            disabled={isPending}
          />
          <button type="button" className={buttonClass} disabled={isPending} onClick={saveAllotment}>
            Save
          </button>
        </div>
        <p className="text-xs text-gray-500">Leave blank to use the level default.</p>
      </section>

      <section aria-label="Partner portal" className="space-y-2">
        <h4 className="text-sm font-medium text-gray-300">Partner portal</h4>
        <button
          type="button"
          className={buttonClass}
          disabled={isPending}
          onClick={() =>
            run(
              () =>
                invitePartnerToOnboardingAction(
                  slug,
                  eventSponsorId,
                  primaryContactEmail ?? undefined
                ),
              'Portal invite sent to the primary contact.'
            )
          }
        >
          Invite to portal
        </button>
        <Link
          href={`/organizer/events/${slug}/sponsorship`}
          className="block text-xs text-blue-400 hover:underline"
        >
          Benefit checklist and booth: Sponsorship → Sponsors
        </Link>
      </section>

      {message && (
        <p
          role={message.ok ? 'status' : 'alert'}
          className={`md:col-span-3 text-sm ${message.ok ? 'text-green-300' : 'text-red-300'}`}
        >
          {message.text}
        </p>
      )}
    </div>
  );
}
