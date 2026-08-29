'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useId, useState } from 'react';
import { Plus, Edit2, Trash2, X, Map, ChevronDown, ChevronUp, Archive, ArchiveRestore } from 'lucide-react';
import type { VenueBooth, VenueBoothLayout } from '@prisma/client';
import { parseBoothGeometry } from '@/lib/venue-booth-layout';
import {
  createLayoutAction,
  updateLayoutAction,
  deleteLayoutAction,
  createVenueBoothAction,
  updateVenueBoothAction,
  deleteVenueBoothAction,
  setVenueBoothArchivedAction,
  type VenueLayoutWithBooths,
} from './actions';

type LayoutFull = VenueLayoutWithBooths;

interface BoothLayoutSectionProps {
  venueId: string;
  layouts: LayoutFull[];
  onChanged: () => void;
}

const inputClass =
  'w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/40';
const labelClass = 'block text-xs font-medium text-gray-400 mb-1';

function geometryFields(g: ReturnType<typeof parseBoothGeometry>) {
  return {
    geometryX: g ? String(g.x) : '',
    geometryY: g ? String(g.y) : '',
    geometryW: g ? String(g.w) : '',
    geometryH: g ? String(g.h) : '',
  };
}

export function BoothLayoutSection({
  venueId,
  layouts,
  onChanged,
}: BoothLayoutSectionProps) {
  const [expandedLayoutIds, setExpandedLayoutIds] = useState<Set<string>>(
    () => new Set(layouts.map((l) => l.id))
  );
  const [showLayoutForm, setShowLayoutForm] = useState(false);
  const [editingLayout, setEditingLayout] = useState<VenueBoothLayout | null>(null);
  const [editingBooth, setEditingBooth] = useState<{
    layoutId: string;
    booth?: VenueBooth;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  const toggleLayout = (id: string) => {
    setExpandedLayoutIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const run = async (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    setPending(true);
    try {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
        return false;
      }
      onChanged();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
      return false;
    } finally {
      setPending(false);
    }
  };

  const handleDeleteLayout = async (layoutId: string, name: string) => {
    if (
      !window.confirm(
        `Delete layout “${name}” and all of its template booths? Events that already imported these booths keep their BoothSpace rows.`
      )
    ) {
      return;
    }
    await run(() => deleteLayoutAction(layoutId));
  };

  const handleDeleteBooth = async (boothId: string, number: string) => {
    if (!window.confirm(`Delete template booth ${number}?`)) return;
    await run(() => deleteVenueBoothAction(boothId));
  };

  const handleArchiveBooth = async (boothId: string, archived: boolean) => {
    await run(() => setVenueBoothArchivedAction(boothId, archived));
  };

  return (
    <section className="mt-6" aria-labelledby={`booth-layout-heading-${venueId}`}>
      <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h4
            id={`booth-layout-heading-${venueId}`}
            className="flex items-center gap-2 text-sm font-semibold text-white"
          >
            <Map className="h-4 w-4 text-blue-400" aria-hidden />
            Booth Layout
          </h4>
          <p className="mt-1 text-xs text-gray-400 max-w-xl">
            Define expo floor plans and booth positions once at the venue. Events import selected
            booths into sellable inventory without redrawing the grid.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setEditingLayout(null);
            setShowLayoutForm(true);
          }}
          className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors shrink-0 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 focus:ring-offset-gray-900"
        >
          <Plus className="h-4 w-4" aria-hidden />
          Add layout
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200 flex items-start justify-between gap-2"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-red-300 hover:text-red-100 shrink-0"
            aria-label="Dismiss error"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {layouts.length === 0 ? (
        <p className="text-sm text-gray-400 rounded-lg border border-dashed border-gray-700 px-4 py-6 text-center">
          No booth layouts yet. Add a level (e.g. Ballroom Level) and attach its floor-plan image.
        </p>
      ) : (
        <ul className="space-y-3">
          {layouts.map((layout) => {
            const open = expandedLayoutIds.has(layout.id);
            const archivedCount = layout.booths.filter((b) => b.archived).length;
            const visibleBooths = showArchived
              ? layout.booths
              : layout.booths.filter((b) => !b.archived);
            return (
              <li
                key={layout.id}
                className="rounded-lg border border-gray-700 bg-gray-800/80 overflow-hidden"
              >
                <div className="flex items-stretch">
                  <button
                    type="button"
                    onClick={() => toggleLayout(layout.id)}
                    className="flex flex-1 items-center gap-2 p-3 text-left hover:bg-gray-700/60 transition-colors focus:outline-none focus:ring-2 focus:ring-inset focus:ring-blue-500"
                    aria-expanded={open}
                    aria-controls={`layout-panel-${layout.id}`}
                  >
                    {open ? (
                      <ChevronUp className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />
                    ) : (
                      <ChevronDown className="h-4 w-4 text-gray-400 shrink-0" aria-hidden />
                    )}
                    <div className="min-w-0">
                      <p className="font-medium text-white truncate">{layout.name}</p>
                      <p className="text-xs text-gray-400">
                        {layout.booths.length} booth
                        {layout.booths.length === 1 ? '' : 's'}
                        {layout.floorPlanUrl
                          ? ' · floor plan attached'
                          : ' · no floor plan URL'}
                      </p>
                    </div>
                  </button>
                  <div className="flex items-center gap-1 pr-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowLayoutForm(false);
                        setEditingLayout(layout);
                      }}
                      className="rounded-lg p-2 text-gray-400 hover:bg-gray-700 hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
                      aria-label={`Edit layout ${layout.name}`}
                    >
                      <Edit2 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteLayout(layout.id, layout.name)}
                      disabled={pending}
                      className="rounded-lg p-2 text-gray-400 hover:bg-red-900/50 hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-red-500 disabled:opacity-50"
                      aria-label={`Delete layout ${layout.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {open && (
                  <div
                    id={`layout-panel-${layout.id}`}
                    className="border-t border-gray-700 bg-gray-900/80 p-3 sm:p-4 space-y-4"
                  >
                    {layout.floorPlanUrl && (
                      <div className="rounded-lg border border-gray-700 overflow-hidden bg-gray-950">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={layout.floorPlanUrl}
                          alt={`Floor plan for ${layout.name}`}
                          className="w-full max-h-64 object-contain bg-gray-950"
                        />
                        <BoothMapPreview layout={layout} booths={visibleBooths} />
                      </div>
                    )}

                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <h5 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                        Template booths
                        {archivedCount > 0 && !showArchived
                          ? ` · ${archivedCount} archived`
                          : ''}
                      </h5>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowArchived((v) => !v)}
                          aria-pressed={showArchived}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-gray-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          {showArchived ? 'Hide archived' : 'Show archived'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingBooth({ layoutId: layout.id })}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-gray-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-600 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden />
                          Add booth
                        </button>
                      </div>
                    </div>

                    {visibleBooths.length === 0 ? (
                      <p className="text-sm text-gray-500">
                        {layout.booths.length === 0
                          ? 'No booths on this layout yet.'
                          : 'No active booths on this layout. Show archived to view retired templates.'}
                      </p>
                    ) : (
                      <div className="overflow-x-auto -mx-1">
                        <table className="min-w-full text-sm">
                          <caption className="sr-only">
                            Booths on {layout.name}
                          </caption>
                          <thead>
                            <tr className="text-left text-xs text-gray-400 border-b border-gray-700">
                              <th scope="col" className="py-2 pr-3 font-medium">
                                Number
                              </th>
                              <th scope="col" className="py-2 pr-3 font-medium">
                                Size
                              </th>
                              <th scope="col" className="py-2 pr-3 font-medium hidden sm:table-cell">
                                Geometry %
                              </th>
                              <th scope="col" className="py-2 font-medium text-right">
                                <span className="sr-only">Actions</span>
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleBooths.map((b) => {
                              const g = parseBoothGeometry(b.geometry);
                              return (
                                <tr
                                  key={b.id}
                                  className={`border-b border-gray-800 last:border-0${b.archived ? ' opacity-60' : ''}`}
                                >
                                  <td className="py-2 pr-3 font-medium text-white">
                                    {b.boothNumber}
                                    {b.archived && (
                                      <span className="ml-2 text-[10px] uppercase tracking-wide text-gray-500">
                                        Archived
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2 pr-3 text-gray-300">{b.sizeLabel}</td>
                                  <td className="py-2 pr-3 text-gray-400 hidden sm:table-cell font-mono text-xs">
                                    {g
                                      ? `${g.x}, ${g.y}, ${g.w}×${g.h}`
                                      : '—'}
                                  </td>
                                  <td className="py-2 text-right whitespace-nowrap">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleArchiveBooth(b.id, !b.archived)
                                      }
                                      disabled={pending}
                                      className="inline-flex rounded-lg p-1.5 text-gray-400 hover:bg-gray-700 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
                                      aria-label={
                                        b.archived
                                          ? `Unarchive booth ${b.boothNumber}`
                                          : `Archive booth ${b.boothNumber}`
                                      }
                                    >
                                      {b.archived ? (
                                        <ArchiveRestore className="h-3.5 w-3.5" />
                                      ) : (
                                        <Archive className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setEditingBooth({ layoutId: layout.id, booth: b })
                                      }
                                      className="inline-flex rounded-lg p-1.5 text-gray-400 hover:bg-gray-700 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                                      aria-label={`Edit booth ${b.boothNumber}`}
                                    >
                                      <Edit2 className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleDeleteBooth(b.id, b.boothNumber)
                                      }
                                      disabled={pending}
                                      className="inline-flex rounded-lg p-1.5 text-gray-400 hover:bg-red-900/50 hover:text-red-400 focus:outline-none focus:ring-2 focus:ring-red-500 disabled:opacity-50"
                                      aria-label={`Delete booth ${b.boothNumber}`}
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {(showLayoutForm || editingLayout) && (
        <LayoutFormModal
          venueId={venueId}
          layout={editingLayout}
          pending={pending}
          onCancel={() => {
            setShowLayoutForm(false);
            setEditingLayout(null);
          }}
          onSubmit={async (data) => {
            const ok = editingLayout
              ? await run(() =>
                  updateLayoutAction({
                    id: editingLayout.id,
                    name: data.name,
                    floorPlanUrl: data.floorPlanUrl,
                    displayOrder: data.displayOrder,
                  })
                )
              : await run(() =>
                  createLayoutAction({
                    venueId,
                    name: data.name,
                    floorPlanUrl: data.floorPlanUrl,
                    displayOrder: data.displayOrder,
                  })
                );
            if (ok) {
              setShowLayoutForm(false);
              setEditingLayout(null);
            }
          }}
        />
      )}

      {editingBooth && (
        <BoothFormModal
          booth={editingBooth.booth}
          pending={pending}
          onCancel={() => setEditingBooth(null)}
          onSubmit={async (data) => {
            const ok = editingBooth.booth
              ? await run(() =>
                  updateVenueBoothAction({
                    id: editingBooth.booth!.id,
                    ...data,
                  })
                )
              : await run(() =>
                  createVenueBoothAction({
                    layoutId: editingBooth.layoutId,
                    ...data,
                  })
                );
            if (ok) setEditingBooth(null);
          }}
        />
      )}
    </section>
  );
}

function BoothMapPreview({
  layout,
  booths,
}: {
  layout: LayoutFull;
  booths: VenueBooth[];
}) {
  const withGeom = booths
    .map((b) => ({ booth: b, g: parseBoothGeometry(b.geometry) }))
    .filter((x): x is { booth: VenueBooth; g: NonNullable<ReturnType<typeof parseBoothGeometry>> } =>
      x.g !== null
    );

  if (withGeom.length === 0) return null;

  return (
    <div
      className="relative w-full border-t border-gray-800 bg-gray-900"
      style={{ paddingBottom: '40%' }}
      aria-hidden
    >
      <div className="absolute inset-0">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={layout.floorPlanUrl!}
          alt=""
          className="absolute inset-0 h-full w-full object-contain opacity-40"
        />
        {withGeom.map(({ booth, g }) => (
          <div
            key={booth.id}
            title={booth.boothNumber}
            className="absolute border border-blue-400/80 bg-blue-500/30 text-[9px] leading-none text-blue-100 flex items-center justify-center overflow-hidden"
            style={{
              left: `${g.x}%`,
              top: `${g.y}%`,
              width: `${g.w}%`,
              height: `${g.h}%`,
            }}
          >
            {booth.boothNumber}
          </div>
        ))}
      </div>
    </div>
  );
}

function LayoutFormModal({
  venueId,
  layout,
  pending,
  onCancel,
  onSubmit,
}: {
  venueId: string;
  layout: VenueBoothLayout | null;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (data: {
    name: string;
    floorPlanUrl: string;
    displayOrder: number;
  }) => Promise<void>;
}) {
  const titleId = useId();
  const [name, setName] = useState(layout?.name ?? '');
  const [floorPlanUrl, setFloorPlanUrl] = useState(layout?.floorPlanUrl ?? '');
  const [displayOrder, setDisplayOrder] = useState(String(layout?.displayOrder ?? 0));

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4"
      role="presentation"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg rounded-t-xl sm:rounded-xl border border-gray-700 bg-gray-800 shadow-xl max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-700 p-4 sm:p-5">
          <h2 id={titleId} className="text-lg font-semibold text-white">
            {layout ? 'Edit layout' : 'Add layout'}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <form
          className="p-4 sm:p-5 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void onSubmit({
              name,
              floorPlanUrl,
              displayOrder: parseInt(displayOrder, 10) || 0,
            });
          }}
        >
          <input type="hidden" name="venueId" value={venueId} />
          <div>
            <label htmlFor="layout-name" className={labelClass}>
              Name / level
            </label>
            <input
              id="layout-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className={inputClass}
              placeholder="e.g. Ballroom Level"
              autoFocus
            />
          </div>
          <div>
            <label htmlFor="layout-floor" className={labelClass}>
              Floor plan URL
            </label>
            <input
              id="layout-floor"
              value={floorPlanUrl}
              onChange={(e) => setFloorPlanUrl(e.target.value)}
              className={inputClass}
              placeholder="/venues/.../level.webp or https://…"
              inputMode="url"
            />
            <p className="mt-1 text-xs text-gray-500">
              Same-origin paths under <code className="text-gray-400">/venues/</code> or HTTPS
              image URLs.
            </p>
          </div>
          <div>
            <label htmlFor="layout-order" className={labelClass}>
              Display order
            </label>
            <input
              id="layout-order"
              type="number"
              value={displayOrder}
              onChange={(e) => setDisplayOrder(e.target.value)}
              className={inputClass}
            />
          </div>
          <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-200 hover:bg-gray-600"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || !name.trim()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {layout ? 'Save layout' : 'Create layout'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function BoothFormModal({
  booth,
  pending,
  onCancel,
  onSubmit,
}: {
  booth?: VenueBooth;
  pending: boolean;
  onCancel: () => void;
  onSubmit: (data: {
    boothNumber: string;
    sizeLabel: string;
    displayOrder: number;
    geometryX: string;
    geometryY: string;
    geometryW: string;
    geometryH: string;
  }) => Promise<void>;
}) {
  const titleId = useId();
  const g0 = parseBoothGeometry(booth?.geometry);
  const gFields = geometryFields(g0);
  const [boothNumber, setBoothNumber] = useState(booth?.boothNumber ?? '');
  const [sizeLabel, setSizeLabel] = useState(booth?.sizeLabel ?? '10x10');
  const [displayOrder, setDisplayOrder] = useState(String(booth?.displayOrder ?? 0));
  const [geometryX, setGeometryX] = useState(gFields.geometryX);
  const [geometryY, setGeometryY] = useState(gFields.geometryY);
  const [geometryW, setGeometryW] = useState(gFields.geometryW);
  const [geometryH, setGeometryH] = useState(gFields.geometryH);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4"
      role="presentation"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg rounded-t-xl sm:rounded-xl border border-gray-700 bg-gray-800 shadow-xl max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-700 p-4 sm:p-5">
          <h2 id={titleId} className="text-lg font-semibold text-white">
            {booth ? `Edit booth ${booth.boothNumber}` : 'Add booth'}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1 text-gray-400 hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <form
          className="p-4 sm:p-5 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void onSubmit({
              boothNumber,
              sizeLabel,
              displayOrder: parseInt(displayOrder, 10) || 0,
              geometryX,
              geometryY,
              geometryW,
              geometryH,
            });
          }}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="booth-number" className={labelClass}>
                Booth number
              </label>
              <input
                id="booth-number"
                required
                value={boothNumber}
                onChange={(e) => setBoothNumber(e.target.value)}
                className={inputClass}
                placeholder="e.g. A-101"
                autoFocus
              />
            </div>
            <div>
              <label htmlFor="booth-size" className={labelClass}>
                Size
              </label>
              <select
                id="booth-size"
                value={sizeLabel}
                onChange={(e) => setSizeLabel(e.target.value)}
                className={inputClass}
              >
                <option value="10x10">10×10</option>
                <option value="10x12">10×12</option>
                <option value="20x20">20×20</option>
                <option value="island">Island</option>
              </select>
            </div>
          </div>
          <fieldset>
            <legend className={`${labelClass} mb-2`}>
              Geometry (percent of floor plan, optional)
            </legend>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div>
                <label htmlFor="booth-x" className={labelClass}>
                  X %
                </label>
                <input
                  id="booth-x"
                  type="number"
                  step="any"
                  value={geometryX}
                  onChange={(e) => setGeometryX(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="booth-y" className={labelClass}>
                  Y %
                </label>
                <input
                  id="booth-y"
                  type="number"
                  step="any"
                  value={geometryY}
                  onChange={(e) => setGeometryY(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="booth-w" className={labelClass}>
                  W %
                </label>
                <input
                  id="booth-w"
                  type="number"
                  step="any"
                  min="0"
                  value={geometryW}
                  onChange={(e) => setGeometryW(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="booth-h" className={labelClass}>
                  H %
                </label>
                <input
                  id="booth-h"
                  type="number"
                  step="any"
                  min="0"
                  value={geometryH}
                  onChange={(e) => setGeometryH(e.target.value)}
                  className={inputClass}
                />
              </div>
            </div>
          </fieldset>
          <div>
            <label htmlFor="booth-order" className={labelClass}>
              Display order
            </label>
            <input
              id="booth-order"
              type="number"
              value={displayOrder}
              onChange={(e) => setDisplayOrder(e.target.value)}
              className={inputClass}
            />
          </div>
          <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end pt-1">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-lg bg-gray-700 px-4 py-2 text-sm text-gray-200 hover:bg-gray-600"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || !boothNumber.trim()}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {booth ? 'Save booth' : 'Create booth'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
