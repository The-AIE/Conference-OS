'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useRef, useState, type TransitionStartFunction } from 'react';
import { useRouter } from 'next/navigation';
import { CheckSquare, Ticket, ShieldCheck } from 'lucide-react';
import type { ClaimedBenefitsPanel, CompPassPartnerStatus } from '@/lib/sponsor-comp-passes';
import PassControls, { type PassChange } from './pass-controls';
import { changeSponsorPassAction } from './pass-actions';
import { allocateCompTicketsAction } from './actions';
import type {
  CompUsageView,
  DashboardPassesPanel,
  TicketTypeOption,
} from './sponsor-dashboard-types';

interface Props {
  eventSponsorId: string;
  tierName: string;
  /**
   * Private passes inventory — loaded server-side for the owning sponsor only.
   * Never render this on the public booth page.
   */
  passesPanel: DashboardPassesPanel;
  /** Track the comp allotment alongside claimed and remaining counts. */
  compUsage: CompUsageView;
  ticketTypes: TicketTypeOption[];
  benefitsPanel: ClaimedBenefitsPanel;
  /** Shared with the whole dashboard so every portal action disables together. */
  isPending: boolean;
  startTransition: TransitionStartFunction;
  setError: (error: string | null) => void;
}

/** Owner-only passes and claimed-benefits section of the sponsor dashboard. */
export default function SponsorPassesPanel({
  eventSponsorId,
  tierName,
  passesPanel,
  compUsage,
  ticketTypes,
  benefitsPanel,
  isPending,
  startTransition,
  setError,
}: Props) {
  const router = useRouter();
  const [freshLinks, setFreshLinks] = useState<
    Array<{ id: string; claimUrl: string; source: DashboardPassesPanel }>
  >([]);
  // Allow immediate copying before the first refresh. Once refreshed, show
  // only links still belonging to unclaimed, unassigned seats in this panel.
  const visibleLinks = freshLinks.filter(link => {
    const seat = passesPanel.rows.find(row => row.id === link.id);
    if (!seat) return link.source === passesPanel;
    return seat.partnerStatus === 'unclaimed' && seat.assignment?.delivery === 'open' && !seat.assignment.expired;
  });
  const [allocateCount, setAllocateCount] = useState('1');
  const [allocateTicketTypeId, setAllocateTicketTypeId] = useState(
    () => ticketTypes.find((t) => t.isComped)?.id || ticketTypes[0]?.id || ''
  );
  const [allocateExpiryDays, setAllocateExpiryDays] = useState('30');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const inFlight = useRef(false);
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState<string | null>(null);

  function updateSeat(id: string, expectedVersion: number, change: PassChange) {
    if (isPending || inFlight.current) return;
    inFlight.current = true;
    setWorking(id);
    setError(null);
    setNotice('');
    setFreshLinks(links => links.filter(link => link.id !== id));
    startTransition(async () => {
      try {
        const result = await changeSponsorPassAction(eventSponsorId, { id, expectedVersion, ...change });
        if (result.success) {
          setNotice(result.status === 'revoked' ? 'Pass revoked.' : 'Pass email sent.');
        } else {
          setError(result.error);
          if (result.status === 'limited') return;
        }
        router.refresh();
      } catch {
        setError('Could not confirm this change. Check the pass before trying again.');
        router.refresh();
      } finally {
        setWorking(null);
        inFlight.current = false;
      }
    });
  }

  const selected = ticketTypes.find(t => t.id === allocateTicketTypeId)
    ?? ticketTypes.find(t => t.isComped) ?? ticketTypes[0];
  const maxLinks = Math.min(compUsage.remaining, selected?.remaining ?? compUsage.remaining, 100);

  const generateLinks = () => {
    setError(null);
    const count = Number(allocateCount);
    if (!selected) {
      setError('Choose a ticket type for the complimentary passes.');
      return;
    }
    if (!Number.isInteger(count) || count < 1) {
      setError('Enter how many claim links to generate (at least 1).');
      return;
    }
    if (count > maxLinks) {
      setError(`You can generate up to ${maxLinks} links for this type at a time.`);
      return;
    }
    const expiryDays = allocateExpiryDays.trim()
      ? parseInt(allocateExpiryDays, 10)
      : null;
    startTransition(async () => {
      const result = await allocateCompTicketsAction(eventSponsorId, {
        ticketTypeId: selected.id,
        count,
        expiryDays:
          expiryDays != null && Number.isFinite(expiryDays) && expiryDays > 0
            ? expiryDays
            : null,
      });
      if (!result.success) {
        setError(result.error || 'Could not generate claim links');
        router.refresh();
        return;
      }
      setFreshLinks(
        (result.seats || []).map((s) => ({ id: s.id, claimUrl: s.claimUrl, source: passesPanel }))
      );
      router.refresh();
    });
  };

  return (
    <section className="mt-12 border-t border-gray-200 pt-10" aria-labelledby="passes-benefits-heading">
      <h2 id="passes-benefits-heading" className="flex items-center gap-2 text-lg font-semibold text-gray-900">
        <ShieldCheck className="h-5 w-5 text-[#0055FF]" /> Your passes &amp; benefits
      </h2>
      <p className="mt-1 text-sm text-gray-600">
        Private to you and the organizing team — claimed complimentary passes, venue check-in status, and which
        sponsorship benefits you&apos;ve marked as used. This never appears on your public booth page.
      </p>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Registered passes */}
        <div className="rounded-lg border border-gray-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-medium text-gray-900">
              <Ticket className="h-4 w-4 text-[#0055FF]" /> Registered passes
            </h3>
            <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-800">
              {compUsage.summaryLabel}
            </span>
          </div>
          <p className="mt-2 text-xs text-gray-500">
            Allotment {compUsage.allotment}
            {compUsage.overrideAllotment != null
              ? ` (organizer override; tier default ${compUsage.tierTicketsIncluded})`
              : ` from ${tierName} tier`}
            {' · '}
            {compUsage.claimed} claimed · {compUsage.open} open links · {compUsage.remaining} remaining
          </p>

          {/* Generate claim links */}
          {compUsage.remaining > 0 && ticketTypes.length > 0 && (
            <div className="mt-4 space-y-2 rounded-md border border-blue-100 bg-blue-50/60 p-3">
              <p className="text-xs font-medium text-gray-800">Generate claim links</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <select
                  value={selected?.id ?? ''}
                  onChange={(e) => setAllocateTicketTypeId(e.target.value)}
                  className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                  aria-label="Ticket type for complimentary passes"
                >
                  {ticketTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.isComped ? ' (comp)' : ''}
                      {t.remaining != null ? ` · ${t.remaining} remaining` : ''}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  max={maxLinks}
                  value={allocateCount}
                  onChange={(e) => setAllocateCount(e.target.value)}
                  className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                  aria-label="Number of claim links"
                  placeholder="Count"
                />
                <input
                  type="number"
                  min={0}
                  value={allocateExpiryDays}
                  onChange={(e) => setAllocateExpiryDays(e.target.value)}
                  className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-900"
                  aria-label="Link expiry in days (optional)"
                  placeholder="Expiry days"
                />
              </div>
              <button
                type="button"
                disabled={isPending}
                onClick={generateLinks}
                className="rounded-md bg-[#0055FF] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#0044CC] disabled:opacity-50"
              >
                Generate {allocateCount || '1'} link
                {parseInt(allocateCount || '1', 10) === 1 ? '' : 's'}
              </button>
              <p className="text-[11px] text-gray-500">
                Each link can be claimed once. Share privately with booth staff or guests. Leave expiry empty
                for no expiry, or set days from now (default 30).
              </p>
            </div>
          )}

          {visibleLinks.length > 0 && (
            <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-3">
              <p className="text-xs font-medium text-emerald-900">
                New claim links (copy now — shown only once)
              </p>
              <ul className="mt-2 space-y-2">
                {visibleLinks.map((link) => (
                  <li key={link.id} className="flex items-start gap-2">
                    <code className="min-w-0 flex-1 break-all rounded bg-white px-2 py-1 text-[11px] text-gray-800">
                      {link.claimUrl}
                    </code>
                    <button
                      type="button"
                      className="shrink-0 rounded border border-emerald-300 bg-white px-2 py-1 text-xs font-medium text-emerald-800"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(link.claimUrl);
                          setCopiedId(link.id);
                        } catch {
                          setError('Could not copy to clipboard');
                        }
                      }}
                    >
                      {copiedId === link.id ? 'Copied' : 'Copy'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {notice && <p role="status" className="mt-3 text-sm text-emerald-800">{notice}</p>}
          {passesPanel.rows.length === 0 ? (
            <p className="mt-4 text-sm text-gray-500">
              {compUsage.allotment === 0
                ? 'This sponsorship has no complimentary-pass allotment yet. Ask the organizer to set tickets on your tier or override the allotment.'
                : 'No claim links generated yet. Use Generate above to create seats within your allotment.'}
            </p>
          ) : (
            <>
              <p className="mt-4 text-sm font-medium text-gray-900" data-testid="comp-pass-summary">
                {passesPanel.summaryLabel}
              </p>
              <ul className="mt-2 divide-y divide-gray-100">
                {passesPanel.rows.map((pass) => (
                  <li key={pass.id} className="min-w-0 py-3 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900">
                          {pass.attendeeName ?? (pass.partnerStatus === 'unclaimed' ? 'Not yet claimed' : 'Registered attendee')}
                        </p>
                        <p className="text-xs text-gray-600">
                          {pass.ticketTypeName || 'Event pass'}
                          {pass.checkInLabel ? ` · checked in ${pass.checkInLabel}` : ''}
                        </p>
                      </div>
                      <PartnerPassStatusBadge status={pass.partnerStatus} />
                    </div>
                    {pass.partnerStatus === 'unclaimed' && pass.canRevoke && pass.assignment && (
                      <PassControls key={pass.assignment.version} assignment={pass.assignment}
                        busy={isPending || working !== null}
                        change={input => updateSeat(pass.id, pass.assignment!.version, input)} />
                    )}
                    {working === pass.id && <p role="status" className="mt-2 text-xs text-gray-600">Updating pass…</p>}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-gray-500">
                Check-ins at the venue appear here after the page reloads.
              </p>
            </>
          )}
          {passesPanel.revoked > 0 && (
            <p className="mt-3 text-xs text-gray-500">
              {passesPanel.revoked} revoked pass{passesPanel.revoked === 1 ? '' : 'es'} excluded from the claimed count.
            </p>
          )}
        </div>

        {/* Benefits claimed */}
        <div className="rounded-lg border border-gray-200 bg-white p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 font-medium text-gray-900">
              <CheckSquare className="h-4 w-4 text-[#0055FF]" /> Benefits claimed
            </h3>
            <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
              {benefitsPanel.summaryLabel}
            </span>
          </div>
          {benefitsPanel.total === 0 ? (
            <p className="mt-4 text-sm text-gray-500">
              Benefit details are still being finalized for this tier.
            </p>
          ) : benefitsPanel.claimed.length === 0 ? (
            <p className="mt-4 text-sm text-gray-500">
              None claimed yet — use the checklist above to mark benefits as you use them ({benefitsPanel.done}/
              {benefitsPanel.total}).
            </p>
          ) : (
            <ul className="mt-4 space-y-2">
              {benefitsPanel.claimed.map((b) => (
                <li key={b.id} className="flex items-start gap-2 text-sm text-gray-800">
                  <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  <span>
                    {b.name}
                    {b.quantity ? ` × ${b.quantity}` : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {benefitsPanel.remaining.length > 0 && benefitsPanel.claimed.length > 0 && (
            <p className="mt-4 text-xs text-gray-500">
              {benefitsPanel.remaining.length} still open
              {benefitsPanel.remaining.length <= 4
                ? `: ${benefitsPanel.remaining.map((b) => b.name).join(', ')}`
                : ''}
              .
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

function PartnerPassStatusBadge({ status }: { status: CompPassPartnerStatus }) {
  const styles: Record<CompPassPartnerStatus, string> = {
    checked_in: 'bg-emerald-100 text-emerald-800',
    claimed: 'bg-blue-100 text-blue-800',
    unclaimed: 'bg-gray-100 text-gray-700',
    cancelled: 'bg-red-100 text-red-700',
  };
  const label: Record<CompPassPartnerStatus, string> = {
    checked_in: 'Checked in',
    claimed: 'Claimed',
    unclaimed: 'Unclaimed',
    cancelled: 'Cancelled',
  };
  return (
    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${styles[status]}`}>
      {label[status]}
    </span>
  );
}
