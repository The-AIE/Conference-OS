'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { boothStatusLabel } from '@/lib/booth-display-labels';
import { Store, Clock } from 'lucide-react';
import { holdBoothAction, confirmBoothAction, releaseMyBoothAction } from './actions';
import type { DashboardBooth, PickableBooth, RunPortalAction } from './sponsor-dashboard-types';

export const dollars = (cents: number) =>
  (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });

interface Props {
  eventSponsorId: string;
  boothIncluded: boolean;
  boothSizeOptions: string[];
  myBooth: DashboardBooth | null;
  pickableBooths: PickableBooth[];
  /** Shared with the whole dashboard so every portal action disables together. */
  isPending: boolean;
  run: RunPortalAction;
}

/** Physical booth hold, confirm, and release section of the sponsor dashboard. */
export default function SponsorBoothPanel({
  eventSponsorId,
  boothIncluded,
  boothSizeOptions,
  myBooth,
  pickableBooths,
  isPending,
  run,
}: Props) {
  if (!myBooth && !boothIncluded && !pickableBooths.length) return null;
  const canConfirm = pickableBooths.some(booth => booth.id === myBooth?.id);
  return (
    <section className="mt-10">
      <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-900">
        <Store className="h-5 w-5 text-[#0055FF]" /> Physical booth
      </h2>
      {!myBooth && boothSizeOptions.length > 0 && (
        <p className="mt-1 text-sm text-gray-600">
          Eligible booth sizes include {boothSizeOptions.join(' or ')}. Pick from what&apos;s available —
          a booth is held for 30 minutes while you confirm.
        </p>
      )}

      {myBooth ? (
        <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-4">
          {myBooth.status === 'ASSIGNED' ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-medium text-gray-900">
                Booth {myBooth.boothNumber} ({myBooth.sizeLabel}) is yours.
              </p>
              <button
                disabled={isPending}
                onClick={() => run(() => releaseMyBoothAction(eventSponsorId, myBooth.id))}
                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Release booth
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="flex items-center gap-2 font-medium text-gray-900">
                <Clock className="h-4 w-4 text-yellow-600" />
                Booth {myBooth.boothNumber} ({myBooth.sizeLabel}) held until{' '}
                {myBooth.heldUntil ? new Date(myBooth.heldUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}
              </p>
              {!canConfirm && <p className="text-sm text-gray-700">This booth is no longer eligible. Release the hold or contact the organizer.</p>}
              <div className="flex flex-wrap gap-2">
                {canConfirm && <button
                  disabled={isPending}
                  onClick={() => run(() => confirmBoothAction(eventSponsorId, myBooth.id))}
                  className="rounded-md bg-[#0055FF] px-4 py-1.5 text-sm font-semibold text-white hover:bg-[#0044CC] disabled:opacity-50"
                >
                  Confirm booth
                </button>}
                <button
                  disabled={isPending}
                  onClick={() => run(() => releaseMyBoothAction(eventSponsorId, myBooth.id))}
                  className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                >
                  Let it go
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <BoothPicker booths={pickableBooths} onPick={(id) => run(() => holdBoothAction(eventSponsorId, id))} isPending={isPending} />
      )}
    </section>
  );
}

function BoothStatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    AVAILABLE: 'bg-emerald-100 text-emerald-800',
    HELD: 'bg-amber-100 text-amber-800',
    ASSIGNED: 'bg-amber-100 text-amber-800',
    BLOCKED: 'bg-gray-200 text-gray-600',
  };
  return (
    <span
      className={`mt-1 block rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-tight ${
        styles[status] ?? 'bg-gray-100 text-gray-700'
      }`}
    >
      {boothStatusLabel(status)}
    </span>
  );
}

// ─── Booth picker grid ─────────────────────────────────────

function BoothPicker({
  booths,
  onPick,
  isPending,
}: {
  booths: PickableBooth[];
  onPick: (boothId: string) => void;
  isPending: boolean;
}) {
  const sizes = [...new Set(booths.map((b) => b.sizeLabel))];

  if (booths.length === 0) {
    return <p className="mt-4 text-sm text-gray-500">Booth inventory hasn&apos;t been published yet — check back soon.</p>;
  }

  return (
    <div className="mt-4 space-y-4">
      {sizes.map((size) => {
        const group = booths.filter((b) => b.sizeLabel === size);
        const freeCount = group.filter((b) => b.isFree).length;
        return (
          <div key={size} className="rounded-lg border border-gray-200 p-4">
            <h3 className="font-medium text-gray-900">
              {size} <span className="text-sm font-normal text-gray-500">— {freeCount} of {group.length} available</span>
            </h3>
            <div className="mt-3 grid grid-cols-5 gap-2 sm:grid-cols-8 md:grid-cols-10">
              {group.map((b) => {
                const free = b.isFree;
                return (
                  <button
                    key={b.id}
                    disabled={!free || isPending}
                    onClick={() => onPick(b.id)}
                    title={free ? `Hold booth ${b.boothNumber} (${boothStatusLabel(b.status)})` : `Booth ${b.boothNumber} (${boothStatusLabel(b.status)})`}
                    className={`rounded-md border px-1 py-2 text-center text-xs font-medium transition-colors ${
                      free
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:border-[#0055FF] hover:bg-blue-50'
                        : 'cursor-not-allowed border-gray-200 bg-gray-100 text-gray-400'
                    }`}
                  >
                    {b.boothNumber}
                    <BoothStatusBadge status={b.status} />
                    {b.price ? <span className="block text-[10px]">+{dollars(b.price)}</span> : null}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}
