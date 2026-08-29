'use client';

/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { useMemo, useState } from "react";
import { Plus, Trash2, X, Ban, Unlock, Map as MapIcon } from "lucide-react";
import { createBoothsAction, deleteBoothAction, releaseBoothAction, blockBoothAction, getVenueLayoutsForEventAction, instantiateVenueBoothsAction } from "../actions";
import { EmptyState } from "@/components/organizer";
import { boothStatusLabel } from "@/lib/booth-display-labels";
import { countAvailableForAssignment, effectiveBoothStatus } from "@/lib/booth-availability";
import { emptyBoothForm, type BoothFull, type RunFn, type VenueLayoutOption } from "./_shared";

export function BoothsTab({
  eventId,
  slug,
  booths,
  run,
  isPending,
}: {
  eventId: string;
  slug: string;
  booths: BoothFull[];
  run: RunFn;
  isPending: boolean;
}) {
  const [form, setForm] = useState(emptyBoothForm);
  const [showForm, setShowForm] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importInfo, setImportInfo] = useState<string | null>(null);
  const [venueName, setVenueName] = useState<string | null>(null);
  const [layouts, setLayouts] = useState<VenueLayoutOption[]>([]);
  const [selectedLayoutId, setSelectedLayoutId] = useState('');
  const [selectedBoothIds, setSelectedBoothIds] = useState<Set<string>>(new Set());

  const inputClass =
    'w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none';

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    run(() =>
      createBoothsAction(slug, eventId, {
        sizeLabel: form.sizeLabel,
        prefix: form.prefix,
        startNumber: parseInt(form.startNumber, 10),
        count: parseInt(form.count, 10),
        price: form.price ? Math.round(parseFloat(form.price) * 100) : null,
      })
    );
    setShowForm(false);
  };

  const openImport = async () => {
    setShowImport(true);
    setImportError(null);
    setImportInfo(null);
    setImportLoading(true);
    try {
      const result = await getVenueLayoutsForEventAction(eventId);
      if (!result.success) {
        setImportError(result.error || 'Failed to load venue layouts');
        setLayouts([]);
        return;
      }
      setVenueName(result.venueName ?? null);
      const next = (result.layouts ?? []).map((l) => ({
        id: l.id,
        name: l.name,
        floorPlanUrl: l.floorPlanUrl,
        booths: l.booths.map((b) => ({
          id: b.id,
          boothNumber: b.boothNumber,
          sizeLabel: b.sizeLabel,
        })),
      }));
      setLayouts(next);
      const first = next[0];
      if (first) {
        setSelectedLayoutId(first.id);
        setSelectedBoothIds(new Set(first.booths.map((b) => b.id)));
      } else {
        setSelectedLayoutId('');
        setSelectedBoothIds(new Set());
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to load venue layouts');
    } finally {
      setImportLoading(false);
    }
  };

  const selectedLayout = layouts.find((l) => l.id === selectedLayoutId) ?? null;
  const existingNumbers = useMemo(
    () => new Set(booths.map((b) => b.boothNumber)),
    [booths]
  );

  const selectLayout = (layoutId: string) => {
    setSelectedLayoutId(layoutId);
    const layout = layouts.find((l) => l.id === layoutId);
    setSelectedBoothIds(new Set(layout?.booths.map((b) => b.id) ?? []));
  };

  const toggleBooth = (id: string) => {
    setSelectedBoothIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submitImport = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLayoutId || selectedBoothIds.size === 0) {
      setImportError('Select a layout and at least one booth.');
      return;
    }
    setImportError(null);
    setImportInfo(null);
    run(async () => {
      const result = await instantiateVenueBoothsAction(
        slug,
        eventId,
        selectedLayoutId,
        [...selectedBoothIds]
      );
      if (result.success) {
        const skipped = result.skippedAlreadyInstantiated?.length ?? 0;
        setImportInfo(
          `Imported ${result.createdCount ?? 0} booth${
            (result.createdCount ?? 0) === 1 ? '' : 's'
          }${skipped ? ` (${skipped} already on this event skipped)` : ''}.`
        );
        if ((result.createdCount ?? 0) > 0) {
          setShowImport(false);
        }
      }
      return result;
    });
  };

  const now = new Date();
  const statusFor = (b: BoothFull) => effectiveBoothStatus(b, now);

  const sizes = [...new Set(booths.map((b) => b.sizeLabel))];

  const statusStyles: Record<string, string> = {
    AVAILABLE: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
    HELD: 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300',
    ASSIGNED: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
    BLOCKED: 'border-gray-600 bg-gray-800 text-gray-500',
    RETIRED: 'border-gray-700 bg-gray-900 text-gray-500',
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-start">
        <p className="text-sm text-gray-400">
          Booth inventory sets the limit on physical booths. Sponsors pick from what&apos;s available in their portal (30-minute hold, then confirm). Import a venue layout to reuse floor-plan geometry without redrawing.
        </p>
        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void openImport()}
            className="flex items-center gap-2 rounded-lg border border-gray-600 bg-gray-800 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <MapIcon className="h-4 w-4" aria-hidden />
            Import from venue
          </button>
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <Plus className="h-4 w-4" /> Add booths
          </button>
        </div>
      </div>

      {importInfo && (
        <div
          role="status"
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200"
        >
          {importInfo}
        </div>
      )}

      {showImport && (
        <form
          onSubmit={submitImport}
          className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-4"
          aria-labelledby="import-venue-layout-heading"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 id="import-venue-layout-heading" className="font-semibold text-white">
                Import from venue layout
              </h3>
              <p className="text-xs text-gray-400 mt-1">
                {venueName
                  ? `Venue: ${venueName}. Select which template booths become sellable on this event.`
                  : 'This event has no venue assigned — assign a venue first, then define booth layouts under Organizer → Venues.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowImport(false)}
              className="rounded p-1 text-gray-400 hover:text-white"
              aria-label="Close import panel"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {importLoading ? (
            <p className="text-sm text-gray-400">Loading layouts…</p>
          ) : layouts.length === 0 ? (
            <p className="text-sm text-gray-400">
              No venue booth layouts found. Create them under{' '}
              <a href="/organizer/venues" className="text-blue-400 hover:underline">
                Venues → Booth Layout
              </a>
              .
            </p>
          ) : (
            <>
              <div>
                <label htmlFor="import-layout" className="block text-xs text-gray-400 mb-1">
                  Layout / level
                </label>
                <select
                  id="import-layout"
                  value={selectedLayoutId}
                  onChange={(e) => selectLayout(e.target.value)}
                  className={inputClass}
                >
                  {layouts.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name} ({l.booths.length} booths)
                    </option>
                  ))}
                </select>
              </div>

              {selectedLayout && (
                <fieldset>
                  <legend className="text-xs text-gray-400 mb-2">
                    Booths to make sellable
                  </legend>
                  <div className="mb-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="text-xs text-blue-400 hover:underline"
                      onClick={() =>
                        setSelectedBoothIds(
                          new Set(selectedLayout.booths.map((b) => b.id))
                        )
                      }
                    >
                      Select all
                    </button>
                    <button
                      type="button"
                      className="text-xs text-blue-400 hover:underline"
                      onClick={() => setSelectedBoothIds(new Set())}
                    >
                      Clear
                    </button>
                    <button
                      type="button"
                      className="text-xs text-blue-400 hover:underline"
                      onClick={() =>
                        setSelectedBoothIds(
                          new Set(
                            selectedLayout.booths
                              .filter((b) => !existingNumbers.has(b.boothNumber))
                              .map((b) => b.id)
                          )
                        )
                      }
                    >
                      Select not yet imported
                    </button>
                  </div>
                  <ul className="max-h-56 overflow-y-auto rounded-lg border border-gray-700 divide-y divide-gray-800">
                    {selectedLayout.booths.map((b) => {
                      const already = existingNumbers.has(b.boothNumber);
                      const checked = selectedBoothIds.has(b.id);
                      return (
                        <li key={b.id}>
                          <label className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-gray-800/80">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBooth(b.id)}
                              className="rounded border-gray-600 bg-gray-900 text-blue-500 focus:ring-blue-500"
                            />
                            <span className="font-medium text-white">{b.boothNumber}</span>
                            <span className="text-gray-400">{b.sizeLabel}</span>
                            {already && (
                              <span className="ml-auto text-[10px] uppercase tracking-wide text-amber-300/90">
                                already on event
                              </span>
                            )}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </fieldset>
              )}

              {importError && (
                <p role="alert" className="text-sm text-red-300">
                  {importError}
                </p>
              )}

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={isPending || selectedBoothIds.size === 0}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  Import selected
                </button>
                <button
                  type="button"
                  onClick={() => setShowImport(false)}
                  className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-300"
                >
                  Cancel
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {showForm && (
        <form onSubmit={submit} className="rounded-xl border border-gray-700 bg-gray-800/60 p-5 space-y-3">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs text-gray-400 mb-1">Size</label>
              <select value={form.sizeLabel} onChange={(e) => setForm({ ...form, sizeLabel: e.target.value })} className={inputClass}>
                <option value="10x10">10×10</option>
                <option value="10x12">10×12</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Number prefix</label>
              <input value={form.prefix} onChange={(e) => setForm({ ...form, prefix: e.target.value })} className={inputClass} placeholder="(optional)" />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Start #</label>
              <input type="number" min="1" required value={form.startNumber} onChange={(e) => setForm({ ...form, startNumber: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">How many</label>
              <input type="number" min="1" required value={form.count} onChange={(e) => setForm({ ...form, count: e.target.value })} className={inputClass} />
            </div>
            <div>
              <label className="block text-xs text-gray-400 mb-1">Upcharge (USD, optional)</label>
              <input type="number" min="0" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} className={inputClass} />
            </div>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={isPending} className="rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-500 disabled:opacity-50">
              Create booths
            </button>
            <button type="button" onClick={() => setShowForm(false)} className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-300">
              Cancel
            </button>
          </div>
        </form>
      )}

      {sizes.map((size) => {
        const group = booths.filter((b) => b.sizeLabel === size);
        const { available, total } = countAvailableForAssignment(group, now);
        return (
          <div key={size} className="rounded-xl border border-gray-700 bg-gray-800/60 p-4">
            <h3 className="font-semibold text-white mb-3">
              {size} booths <span className="text-sm font-normal text-gray-400">— {available} of {total} available</span>
            </h3>
            <div className="grid grid-cols-4 sm:grid-cols-6 md:grid-cols-8 lg:grid-cols-10 gap-2">
              {group.map((b) => {
                const st = statusFor(b);
                return (
                  <div key={b.id} className={`relative rounded-lg border px-2 py-2 text-center text-xs group ${statusStyles[st] ?? statusStyles.BLOCKED}`} title={b.eventSponsor ? `${b.boothNumber}: ${b.eventSponsor.sponsor.companyName} (${boothStatusLabel(st)})` : `${b.boothNumber}: ${boothStatusLabel(st)}`}>
                    <div className="font-semibold">{b.boothNumber}</div>
                    <span
                      className={`mt-0.5 inline-block rounded-full border px-1.5 py-0.5 text-[9px] font-medium uppercase tracking-wide ${statusStyles[st] ?? statusStyles.BLOCKED}`}
                    >
                      {boothStatusLabel(st)}
                    </span>
                    {b.eventSponsor && (
                      <div className="mt-0.5 truncate text-[10px] opacity-80">
                        {b.eventSponsor.sponsor.companyName}
                      </div>
                    )}
                    {st !== 'RETIRED' && (
                    <div className="absolute inset-0 hidden group-hover:flex items-center justify-center gap-1 rounded-lg bg-gray-900/90 group-focus-within:flex">
                      {st === 'ASSIGNED' || st === 'HELD' ? (
                        <button
                          type="button"
                          onClick={() => run(() => releaseBoothAction(slug, b.id))}
                          title="Release"
                          aria-label={`Release booth ${b.boothNumber}`}
                          className="rounded p-1 text-yellow-300 hover:text-yellow-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-yellow-300"
                        >
                          <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => run(() => blockBoothAction(slug, b.id, st !== 'BLOCKED'))}
                            title={st === 'BLOCKED' ? 'Unblock' : 'Block'}
                            aria-label={
                              st === 'BLOCKED'
                                ? `Unblock booth ${b.boothNumber}`
                                : `Block booth ${b.boothNumber}`
                            }
                            className="rounded p-1 text-gray-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                          >
                            <Ban className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => run(() => deleteBoothAction(slug, b.id))}
                            title="Delete"
                            aria-label={`Delete booth ${b.boothNumber}`}
                            className="rounded p-1 text-gray-300 hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}

      {booths.length === 0 && !showForm && (
        <EmptyState
          title="No booth inventory yet"
          description="Add a block of 10×10s and 10×12s to set floor limits."
          action={
            <button
              type="button"
              onClick={() => setShowForm(true)}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> Add booths
            </button>
          }
        />
      )}
    </div>
  );
}

// ─── Sponsors & checklists ─────────────────────────────────
