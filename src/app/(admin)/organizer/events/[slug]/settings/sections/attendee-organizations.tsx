'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { urlFieldError } from '@/lib/url-field-guard';
import {
  createAttendeeOrganization,
  deleteAttendeeOrganization,
  reorderAttendeeOrganizations,
  updateAttendeeOrganization,
  type AttendeeOrganizationDto,
} from '../actions';
// Reused destructive-action confirmation pattern (#322 round-1 fix, Codex
// MEDIUM): Remove was a one-click hard delete with no confirmation or undo.
// ConfirmDialog is the only existing structured confirm dialog component in
// this codebase (schedule-builder.tsx and the Production Hub's
// task-collab-panel.tsx, see #972, both already reuse it for attachment/
// task deletion) — importing it here across the settings/schedule feature
// boundary is reuse, not inventing a new pattern.
import ConfirmDialog from '../../schedule/components/confirm-dialog';

interface AttendeeOrganizationsSectionProps {
  eventId: string;
  initialOrgs: AttendeeOrganizationDto[];
}

/**
 * #322: organizer CRUD for the public event hero logo marquee.
 * Empty list → marquee omitted on the public page (no placeholders).
 *
 * Logo field is a plain HTTPS URL (same pattern as branding/logo fields),
 * NOT a file upload — a deliberate, documented judgment call from the round-1
 * Codex review, still open for the next round:
 *
 * Issue #322's acceptance criteria literally said "name + logo upload," and
 * this codebase now has a working UploadThing pipeline (#972 Production Hub
 * attachments) with exactly the exact-MIME-allowlist pattern (no SVG) this
 * field would want. Wiring it here would still be schema-free — an upload
 * flow can populate this same `logoUrl String?` field — but the router
 * lives in `src/app/api/uploadthing/core.ts`, which is a #972 Production Hub
 * file this round is explicitly scoped to leave untouched. Bolting on a
 * second FileRouter (new auth check, new MIME allowlist, new client upload
 * button) to reuse the *pattern* without touching that file is a real option,
 * but it is new Tier-C-adjacent surface area (auth + upload + persistence)
 * on top of the four HIGH + five MEDIUM fixes already landing in this round,
 * and it deserves its own focused review rather than being squeezed in here.
 * Kept URL-only for round 1; the next review round should decide whether to
 * spend that upload-wiring effort now.
 */
export default function AttendeeOrganizationsSection({
  eventId,
  initialOrgs,
}: AttendeeOrganizationsSectionProps) {
  const [orgs, setOrgs] = useState<AttendeeOrganizationDto[]>(() =>
    [...initialOrgs].sort((a, b) => a.displayOrder - b.displayOrder)
  );
  const [isBusy, setIsBusy] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLogoUrl, setNewLogoUrl] = useState('');
  const [pendingDelete, setPendingDelete] =
    useState<AttendeeOrganizationDto | null>(null);

  const move = async (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= orgs.length) return;
    const next = [...orgs];
    const tmp = next[index];
    next[index] = next[target];
    next[target] = tmp;
    const reordered = next.map((o, i) => ({ ...o, displayOrder: i }));
    setOrgs(reordered);
    setIsBusy(true);
    try {
      await reorderAttendeeOrganizations(
        eventId,
        reordered.map((o) => o.id)
      );
      toast.success('Order updated');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Failed to reorder'
      );
      setOrgs(orgs);
    } finally {
      setIsBusy(false);
    }
  };

  const handleAdd = async () => {
    const name = newName.trim();
    if (!name) {
      toast.error('Organization name is required');
      return;
    }
    // #1209: shared client-safe URL guard before the server action.
    const logoError = urlFieldError(newLogoUrl, {
      label: 'Organization logo URL',
      allowSiteRelativePath: false,
    });
    if (logoError) {
      toast.error(logoError);
      return;
    }
    setIsBusy(true);
    try {
      const row = await createAttendeeOrganization(eventId, {
        name,
        logoUrl: newLogoUrl.trim() || null,
      });
      setOrgs((prev) => [...prev, row]);
      setNewName('');
      setNewLogoUrl('');
      toast.success('Organization added');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Failed to add organization'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleUpdate = async (
    org: AttendeeOrganizationDto,
    patch: { name: string; logoUrl: string }
  ) => {
    const logoError = urlFieldError(patch.logoUrl, {
      label: 'Organization logo URL',
      allowSiteRelativePath: false,
    });
    if (logoError) {
      toast.error(logoError);
      return;
    }
    setIsBusy(true);
    try {
      const row = await updateAttendeeOrganization(eventId, org.id, {
        name: patch.name,
        logoUrl: patch.logoUrl.trim() || null,
      });
      setOrgs((prev) => prev.map((o) => (o.id === row.id ? row : o)));
      toast.success('Organization updated');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Failed to update organization'
      );
    } finally {
      setIsBusy(false);
    }
  };

  const handleDelete = async (orgId: string) => {
    setIsBusy(true);
    try {
      await deleteAttendeeOrganization(eventId, orgId);
      setOrgs((prev) => prev.filter((o) => o.id !== orgId));
      toast.success('Organization removed');
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : 'Failed to remove organization'
      );
    } finally {
      setIsBusy(false);
    }
  };

  // Remove is a permanent hard delete (name, logo, and position all gone —
  // no undo), so route every row's Remove click through a confirmation
  // dialog instead of deleting on the first click.
  const requestDelete = (org: AttendeeOrganizationDto) => setPendingDelete(org);

  const confirmDelete = async () => {
    const org = pendingDelete;
    setPendingDelete(null);
    if (!org) return;
    await handleDelete(org.id);
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-400">
          Attendee organizations
        </h3>
        <p className="mt-1 text-sm text-gray-500">
          Logos scroll under the public event hero. Leave empty to hide the
          section entirely — no placeholder content is shown.
        </p>
      </div>

      {orgs.length === 0 ? (
        <p className="rounded-lg border border-dashed border-gray-700 px-4 py-6 text-center text-sm text-gray-500">
          No organizations yet. Add companies represented at this event.
        </p>
      ) : (
        <ul className="divide-y divide-gray-700 rounded-lg border border-gray-700 bg-gray-900/50">
          {orgs.map((org, index) => (
            <AttendeeOrgRow
              key={org.id}
              org={org}
              index={index}
              total={orgs.length}
              disabled={isBusy}
              onMove={move}
              onSave={handleUpdate}
              onDelete={requestDelete}
            />
          ))}
        </ul>
      )}

      <div className="rounded-lg border border-gray-700 bg-gray-900/40 p-4">
        <p className="mb-3 text-sm font-medium text-gray-300">Add organization</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="attendee-org-new-name"
              className="mb-1 block text-xs font-medium text-gray-400"
            >
              Name
            </label>
            <input
              id="attendee-org-new-name"
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Acme Corp"
              className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
              disabled={isBusy}
            />
          </div>
          <div>
            <label
              htmlFor="attendee-org-new-logo"
              className="mb-1 block text-xs font-medium text-gray-400"
            >
              Logo URL (optional)
            </label>
            <input
              id="attendee-org-new-logo"
              type="url"
              value={newLogoUrl}
              onChange={(e) => setNewLogoUrl(e.target.value)}
              placeholder="https://example.com/logo.svg"
              className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
              disabled={isBusy}
            />
          </div>
        </div>
        <button
          type="button"
          onClick={handleAdd}
          disabled={isBusy || !newName.trim()}
          className="mt-3 inline-flex min-h-10 items-center gap-2 rounded-md bg-blue-600 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-400"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add
        </button>
      </div>

      <ConfirmDialog
        open={pendingDelete !== null}
        title={`Remove ${pendingDelete?.name ?? 'this organization'}?`}
        description="This permanently deletes the organization's name, logo, and position in the marquee. This cannot be undone."
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
        isDangerous
      />
    </div>
  );
}

function AttendeeOrgRow({
  org,
  index,
  total,
  disabled,
  onMove,
  onSave,
  onDelete,
}: {
  org: AttendeeOrganizationDto;
  index: number;
  total: number;
  disabled: boolean;
  onMove: (index: number, direction: -1 | 1) => void;
  onSave: (
    org: AttendeeOrganizationDto,
    patch: { name: string; logoUrl: string }
  ) => void;
  onDelete: (org: AttendeeOrganizationDto) => void;
}) {
  const [name, setName] = useState(org.name);
  const [logoUrl, setLogoUrl] = useState(org.logoUrl ?? '');
  const dirty =
    name.trim() !== org.name || (logoUrl.trim() || '') !== (org.logoUrl ?? '');

  return (
    <li className="flex flex-col gap-3 px-3 py-3 sm:flex-row sm:items-start">
      <div className="flex flex-col">
        <button
          type="button"
          onClick={() => onMove(index, -1)}
          disabled={disabled || index === 0}
          className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-30"
          aria-label={`Move ${org.name} up`}
        >
          <ChevronUp className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => onMove(index, 1)}
          disabled={disabled || index === total - 1}
          className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-30"
          aria-label={`Move ${org.name} down`}
        >
          <ChevronDown className="h-4 w-4" />
        </button>
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label={`Name for ${org.name}`}
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          disabled={disabled}
        />
        <input
          type="url"
          value={logoUrl}
          onChange={(e) => setLogoUrl(e.target.value)}
          aria-label={`Logo URL for ${org.name}`}
          placeholder="https://example.com/logo.svg"
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          disabled={disabled}
        />
        {logoUrl.trim() ? (
          <div
            className="inline-block rounded-md p-2"
            style={{ background: '#0b1426' }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={logoUrl.trim()}
              alt=""
              className="h-6 w-auto max-w-[120px] object-contain"
            />
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-row gap-2 sm:flex-col">
        <button
          type="button"
          onClick={() => onSave(org, { name, logoUrl })}
          disabled={disabled || !dirty || !name.trim()}
          className="rounded-md bg-blue-600/20 px-3 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-600/30 disabled:opacity-40"
        >
          Save
        </button>
        <button
          type="button"
          onClick={() => onDelete(org)}
          disabled={disabled}
          className="inline-flex items-center justify-center gap-1 rounded-md bg-red-900/30 px-3 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-900/50 disabled:opacity-40"
          aria-label={`Remove ${org.name}`}
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          Remove
        </button>
      </div>
    </li>
  );
}
