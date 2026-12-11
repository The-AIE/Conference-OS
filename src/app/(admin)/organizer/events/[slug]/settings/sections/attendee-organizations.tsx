'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from 'react';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { urlFieldError } from '@/lib/url-field-guard';
import { isAttendeeOrgLogoPath } from '@/lib/attendee-org-logo-path';
import { ErrorBanner } from '@/components/ui/error-banner';
import { HostedImageField } from '@/components/hosted-image-field';
import {
  createAttendeeOrganization,
  deleteAttendeeOrganization,
  reorderAttendeeOrganizations,
  updateAttendeeOrganization,
  type AttendeeOrganizationDto,
} from '../actions';
// Reuse ConfirmDialog before permanently removing an attendee organization because the delete has
// no undo.
import ConfirmDialog from '../../schedule/components/confirm-dialog';

interface AttendeeOrganizationsSectionProps {
  eventId: string;
  initialOrgs: AttendeeOrganizationDto[];
}

const LOGO_HINT = 'Upload a PNG, JPG, or WebP (max 4MB), paste an allowed HTTPS image URL, or use an existing site path starting with one / (including /org-marks/<filename>.svg). SVG uploads are not accepted.';

/**
 * Manage public hero logos through the shared hosted-image upload or HTTPS URL field, validating
 * before the server action and storing either result in logoUrl. Omit the marquee when the list is
 * empty.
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
  const [newLogoError, setNewLogoError] = useState<string | null>(null);
  const [newNameError, setNewNameError] = useState<string | null>(null);
  const [newStatus, setNewStatus] = useState<string | null>(null);
  const [nameErrors, setNameErrors] = useState<Record<string, string | null>>({});
  const [statuses, setStatuses] = useState<Record<string, string | null>>({});
  const [logoErrors, setLogoErrors] = useState<Record<string, string | null>>({});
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
    setNewNameError(null);
    setNewStatus(null);
    const name = newName.trim();
    if (!name) {
      setNewNameError('Organization name is required.');
      toast.error('Organization name is required.');
      return;
    }
    // Validate the organization logo URL before invoking the server action.
    const logoError = urlFieldError(newLogoUrl, {
      label: 'Organization logo URL',
      allowSiteRelativePath: isAttendeeOrgLogoPath(newLogoUrl.trim()),
    });
    if (logoError) {
      setNewLogoError(logoError);
      toast.error(logoError);
      return;
    }
    setIsBusy(true);
    try {
      const result = await createAttendeeOrganization(eventId, {
        name,
        logoUrl: newLogoUrl,
      });
      if (!result.success) {
        if (result.field === 'logo') setNewLogoError(result.error);
        else setNewNameError(result.error);
        toast.error(result.error);
        return;
      }
      setOrgs((prev) => [...prev, result.organization]);
      setNewLogoError(null);
      setNewName('');
      setNewLogoUrl('');
      toast.success('Organization added');
    } catch {
      const message = 'Failed to add organization. Please try again.';
      setNewStatus(message);
      toast.error(message);
    } finally {
      setIsBusy(false);
    }
  };

  const handleUpdate = async (
    org: AttendeeOrganizationDto,
    patch: { name: string; logoUrl: string }
  ) => {
    setNameErrors((prev) => ({ ...prev, [org.id]: null }));
    setStatuses((prev) => ({ ...prev, [org.id]: null }));
    const logoError = patch.logoUrl.trim() === org.logoUrl ? undefined : urlFieldError(patch.logoUrl, {
      label: 'Organization logo URL',
      allowSiteRelativePath: isAttendeeOrgLogoPath(patch.logoUrl.trim()),
    });
    if (logoError) {
      setLogoErrors((prev) => ({ ...prev, [org.id]: logoError }));
      toast.error(logoError);
      return;
    }
    setIsBusy(true);
    try {
      const result = await updateAttendeeOrganization(eventId, org.id, {
        name: patch.name,
        logoUrl: patch.logoUrl,
      });
      if (!result.success) {
        if (result.field === 'logo') setLogoErrors((prev) => ({ ...prev, [org.id]: result.error }));
        else setNameErrors((prev) => ({ ...prev, [org.id]: result.error }));
        toast.error(result.error);
        return;
      }
      setLogoErrors((prev) => ({ ...prev, [org.id]: null }));
      const row = result.organization;
      setOrgs((prev) => prev.map((o) => (o.id === row.id ? row : o)));
      toast.success('Organization updated');
      return row;
    } catch {
      const message = 'Failed to update organization. Please try again.';
      setStatuses((prev) => ({ ...prev, [org.id]: message }));
      toast.error(message);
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
              eventId={eventId}
              index={index}
              total={orgs.length}
              disabled={isBusy}
              onMove={move}
              onSave={handleUpdate}
              nameError={nameErrors[org.id]}
              status={statuses[org.id]}
              onNameChange={() => setNameErrors((prev) => ({ ...prev, [org.id]: null }))}
              logoError={logoErrors[org.id]}
              onLogoChange={() => setLogoErrors((prev) => ({ ...prev, [org.id]: null }))}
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
              onChange={(e) => { setNewName(e.target.value); setNewNameError(null); }}
              aria-invalid={newNameError ? true : undefined}
              aria-describedby={newNameError ? 'attendee-org-new-name-error' : undefined}
              placeholder="Acme Corp"
              className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
              disabled={isBusy}
            />
            {newNameError && <p id="attendee-org-new-name-error" role="alert" className="text-xs text-red-300">{newNameError}</p>}
          </div>
          <div>
            <HostedImageField
              eventId={eventId}
              kind="logo"
              id="attendee-org-new-logo"
              label="Logo (optional) — upload or paste a URL"
              hint={LOGO_HINT}
              value={newLogoUrl}
              error={newLogoError}
              onChange={(value) => {
                if (value.trim() !== newLogoUrl.trim()) setNewLogoError(null);
                setNewLogoUrl(value);
              }}
              placeholder="https://example.com/logo.png"
              disabled={isBusy}
            />
          </div>
        </div>
        <ErrorBanner error={newStatus} />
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
  eventId,
  index,
  total,
  disabled,
  onMove,
  onSave,
  onDelete,
  logoError,
  onLogoChange,
  nameError,
  status,
  onNameChange,
}: {
  org: AttendeeOrganizationDto;
  eventId: string;
  index: number;
  total: number;
  disabled: boolean;
  onMove: (index: number, direction: -1 | 1) => void;
  onSave: (
    org: AttendeeOrganizationDto,
    patch: { name: string; logoUrl: string }
  ) => Promise<AttendeeOrganizationDto | undefined>;
  onDelete: (org: AttendeeOrganizationDto) => void;
  nameError?: string | null;
  status?: string | null;
  onNameChange: () => void;
  logoError?: string | null;
  onLogoChange: () => void;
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
          onChange={(e) => { setName(e.target.value); onNameChange(); }}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? `attendee-org-name-${org.id}-error` : undefined}
          aria-label={`Name for ${org.name}`}
          className="w-full rounded-md border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white"
          disabled={disabled}
        />
        {nameError && <p id={`attendee-org-name-${org.id}-error`} role="alert" className="text-xs text-red-300">{nameError}</p>}
        <ErrorBanner error={status} />
        <HostedImageField
          eventId={eventId}
          kind="logo"
          id={`attendee-org-logo-${org.id}`}
          label={`Logo for ${org.name}`}
          hint={LOGO_HINT}
          value={logoUrl}
          error={logoError}
          onChange={(value) => {
            if (value.trim() !== logoUrl.trim()) onLogoChange();
            setLogoUrl(value);
          }}
          placeholder="https://example.com/logo.png"
          disabled={disabled}
        />
      </div>
      <div className="flex shrink-0 flex-row gap-2 sm:flex-col">
        <button
          type="button"
          onClick={async () => {
            const saved = await onSave(org, { name, logoUrl });
            if (saved) {
              setName(saved.name);
              setLogoUrl(saved.logoUrl ?? '');
            }
          }}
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
