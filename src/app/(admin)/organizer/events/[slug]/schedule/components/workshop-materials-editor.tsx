'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  createWorkshopMaterial,
  deleteWorkshopMaterial,
  updateWorkshopMaterial,
} from '../actions';
import {
  WORKSHOP_MATERIAL_KINDS,
  workshopMaterialKindLabel,
  type WorkshopMaterialKind,
} from '@/lib/workshop-access';
import type { WorkshopMaterialSummary } from '../schedule-types';

const emptyDraft = {
  title: '',
  description: '',
  url: '',
  kind: 'handout' as WorkshopMaterialKind | '',
  isGated: true,
  displayOrder: 0,
};

interface WorkshopMaterialsEditorProps {
  eventId: string;
  sessionId: string;
  materials: WorkshopMaterialSummary[];
  onChange: (materials: WorkshopMaterialSummary[]) => void;
}

export default function WorkshopMaterialsEditor({
  eventId,
  sessionId,
  materials,
  onChange,
}: WorkshopMaterialsEditorProps) {
  const [items, setItems] = useState(materials);
  const [draft, setDraft] = useState(emptyDraft);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setItems(materials);
  }, [materials, sessionId]);

  const sorted = [...items].sort(
    (a, b) => a.displayOrder - b.displayOrder || a.id.localeCompare(b.id)
  );

  const sync = (next: WorkshopMaterialSummary[]) => {
    setItems(next);
    onChange(next);
  };

  const startEdit = (material: WorkshopMaterialSummary) => {
    setEditingId(material.id);
    setDraft({
      title: material.title,
      description: material.description ?? '',
      url: material.url ?? '',
      kind: (material.kind as WorkshopMaterialKind) || '',
      isGated: material.isGated,
      displayOrder: material.displayOrder,
    });
  };

  const resetDraft = () => {
    setEditingId(null);
    setDraft({
      ...emptyDraft,
      displayOrder: items.length,
    });
  };

  const handleSave = async () => {
    if (!draft.title.trim()) {
      toast.error('Material title is required.');
      return;
    }
    setBusy(true);
    try {
      const payload = {
        title: draft.title.trim(),
        description: draft.description.trim() || null,
        url: draft.url.trim() || null,
        kind: draft.kind || null,
        isGated: draft.isGated,
        displayOrder: Number.isFinite(draft.displayOrder)
          ? draft.displayOrder
          : items.length,
      };

      if (editingId) {
        const result = await updateWorkshopMaterial(
          eventId,
          sessionId,
          editingId,
          payload
        );
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        sync(
          items.map((item) =>
            item.id === editingId ? result.material : item
          )
        );
        toast.success('Material updated');
      } else {
        const result = await createWorkshopMaterial(eventId, sessionId, payload);
        if (!result.ok) {
          toast.error(result.error);
          return;
        }
        sync([...items, result.material]);
        toast.success('Material added');
      }
      resetDraft();
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "workshop-materials-editor",
      });
      toast.error('Could not save material.');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (materialId: string) => {
    if (!window.confirm('Delete this workshop material?')) return;
    setBusy(true);
    try {
      const result = await deleteWorkshopMaterial(eventId, sessionId, materialId);
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      sync(items.filter((item) => item.id !== materialId));
      if (editingId === materialId) resetDraft();
      toast.success('Material deleted');
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "workshop-materials-editor",
      });
      toast.error('Could not delete material.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-t border-gray-700 pt-6" data-testid="workshop-materials-editor">
      <h3 className="mb-1 text-lg font-semibold text-white">Workshop materials</h3>
      <p className="mb-4 text-xs text-gray-400">
        Prerequisites and public links can be ungated. Handouts, slides, and
        datasets default to ticket-holders only.
      </p>

      {sorted.length === 0 ? (
        <p className="mb-4 text-sm text-gray-400">No materials yet.</p>
      ) : (
        <ul className="mb-4 space-y-2">
          {sorted.map((material) => (
            <li
              key={material.id}
              className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-gray-600 bg-gray-900/40 p-3"
            >
              <div className="min-w-0">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <span className="rounded bg-gray-700 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-gray-300">
                    {workshopMaterialKindLabel(material.kind)}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                      material.isGated
                        ? 'bg-amber-900/50 text-amber-200'
                        : 'bg-emerald-900/40 text-emerald-200'
                    }`}
                  >
                    {material.isGated ? 'Gated' : 'Public'}
                  </span>
                  <span className="text-[10px] text-gray-500">
                    order {material.displayOrder}
                  </span>
                </div>
                <p className="font-medium text-white">{material.title}</p>
                {material.description && (
                  <p className="mt-0.5 text-xs text-gray-400 line-clamp-2">
                    {material.description}
                  </p>
                )}
                {material.url && (
                  <p className="mt-0.5 truncate text-xs text-blue-300">
                    {material.url}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => startEdit(material)}
                  className="rounded bg-gray-700 px-2 py-1 text-xs font-medium text-white hover:bg-gray-600 disabled:opacity-50"
                >
                  Edit
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleDelete(material.id)}
                  className="rounded bg-red-900/60 px-2 py-1 text-xs font-medium text-red-200 hover:bg-red-900 disabled:opacity-50"
                >
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div className="space-y-3 rounded-lg border border-gray-600 bg-gray-900/30 p-4">
        <p className="text-sm font-medium text-gray-200">
          {editingId ? 'Edit material' : 'Add material'}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-gray-300">
              Title *
            </label>
            <input
              type="text"
              value={draft.title}
              onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              placeholder="e.g. Workshop slides"
              maxLength={200}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-gray-300">
              Description
            </label>
            <textarea
              value={draft.description}
              onChange={(e) =>
                setDraft((d) => ({ ...d, description: e.target.value }))
              }
              rows={2}
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              placeholder="Optional notes for attendees"
              maxLength={4000}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-gray-300">
              URL
            </label>
            <input
              type="url"
              value={draft.url}
              onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))}
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              placeholder="https://…"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-300">
              Kind
            </label>
            <select
              value={draft.kind}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  kind: e.target.value as WorkshopMaterialKind | '',
                }))
              }
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
            >
              <option value="">Unspecified</option>
              {WORKSHOP_MATERIAL_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {workshopMaterialKindLabel(kind)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-gray-300">
              Display order
            </label>
            <input
              type="number"
              min={0}
              value={draft.displayOrder}
              onChange={(e) =>
                setDraft((d) => ({
                  ...d,
                  displayOrder: parseInt(e.target.value, 10) || 0,
                }))
              }
              className="w-full rounded-lg border border-gray-600 bg-gray-700 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input
                type="checkbox"
                checked={draft.isGated}
                onChange={(e) =>
                  setDraft((d) => ({ ...d, isGated: e.target.checked }))
                }
                className="h-4 w-4 rounded border-gray-600 bg-gray-700 text-blue-600"
              />
              Gate for ticket holders (uncheck for public prerequisites)
            </label>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleSave}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {busy ? 'Saving…' : editingId ? 'Update material' : 'Add material'}
          </button>
          {editingId && (
            <button
              type="button"
              disabled={busy}
              onClick={resetDraft}
              className="rounded-lg bg-gray-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-gray-600 disabled:opacity-50"
            >
              Cancel edit
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
