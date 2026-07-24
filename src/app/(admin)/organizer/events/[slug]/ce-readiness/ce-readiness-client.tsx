'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  CheckCircle2,
  GraduationCap,
  Plus,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  CE_PROGRAM_ROLE_KINDS,
  CE_PROGRAM_ROLE_LABELS,
  CE_PROGRAM_STATUSES,
  CREDIT_BODY_KINDS,
  CREDIT_BODY_META,
  PROVIDER_APPROVAL_STATUSES,
  bodyDisplayName,
  canMarketAsApprovedCredit,
  type CreditBodyKindValue,
  type PreflightCheck,
  type RunbookSection,
} from '@/lib/ce-readiness';
import {
  createCeProgramAction,
  deleteCeProgramAction,
  deleteCeProgramRoleAction,
  deleteCeProviderApprovalAction,
  generateAttendeeCopyAction,
  runCePreflightAction,
  updateCeProgramAction,
  upsertCeProgramRoleAction,
  upsertCeProviderApprovalAction,
} from './actions';

type ApprovalRow = {
  id: string;
  body: string;
  bodyName: string | null;
  providerLegalName: string;
  providerExternalId: string | null;
  activityExternalId: string | null;
  status: string;
  approvedAt: string | null;
  expiresAt: string | null;
  applicationDeadline: string | null;
  reportingDeadline: string | null;
  evidenceUrl: string | null;
  notes: string | null;
};

type RoleRow = {
  id: string;
  role: string;
  email: string;
  name: string | null;
  clerkUserId: string | null;
};

type ProgramRow = {
  id: string;
  name: string;
  description: string | null;
  status: string;
  attendeeCopy: string | null;
  createdAt: string;
  updatedAt: string;
  approvals: ApprovalRow[];
  roles: RoleRow[];
  liveChecks: PreflightCheck[];
  storedChecks: PreflightCheck[] | null;
  licenseBodies: CreditBodyKindValue[];
};

type WizardStep =
  | 'program'
  | 'bodies'
  | 'roles'
  | 'preflight'
  | 'copy'
  | 'runbook'
  | 'privacy';

const STEPS: { id: WizardStep; label: string }[] = [
  { id: 'program', label: '1. Program' },
  { id: 'bodies', label: '2. Bodies & approvals' },
  { id: 'roles', label: '3. Roles' },
  { id: 'preflight', label: '4. Preflight' },
  { id: 'copy', label: '5. Attendee copy' },
  { id: 'runbook', label: '6. Runbook' },
  { id: 'privacy', label: '7. Data minimization' },
];

const fieldClass =
  'mt-1 w-full rounded-md border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-sm text-slate-900 dark:text-white';

const labelClass = 'block text-sm font-medium text-slate-700 dark:text-slate-200';

function toDateInput(iso: string | null): string {
  if (!iso) return '';
  return iso.slice(0, 10);
}

function emptyApprovalForm(): {
  body: string;
  bodyName: string;
  providerLegalName: string;
  providerExternalId: string;
  activityExternalId: string;
  status: string;
  approvedAt: string;
  expiresAt: string;
  applicationDeadline: string;
  reportingDeadline: string;
  evidenceUrl: string;
  notes: string;
} {
  return {
    body: 'SHRM',
    bodyName: '',
    providerLegalName: '',
    providerExternalId: '',
    activityExternalId: '',
    status: 'PLANNED',
    approvedAt: '',
    expiresAt: '',
    applicationDeadline: '',
    reportingDeadline: '',
    evidenceUrl: '',
    notes: '',
  };
}

export default function CeReadinessClient({
  eventId,
  slug,
  eventName,
  programs,
  runbook,
}: {
  eventId: string;
  slug: string;
  eventName: string;
  programs: ProgramRow[];
  runbook: RunbookSection[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [selectedId, setSelectedId] = useState<string | null>(
    programs[0]?.id ?? null
  );
  const [step, setStep] = useState<WizardStep>('program');
  const [policiesAcknowledged, setPoliciesAcknowledged] = useState(false);

  const [newProgramName, setNewProgramName] = useState('');
  const [programForm, setProgramForm] = useState({
    name: programs[0]?.name ?? '',
    description: programs[0]?.description ?? '',
    status: programs[0]?.status ?? 'DRAFT',
    attendeeCopy: programs[0]?.attendeeCopy ?? '',
  });

  const [approvalForm, setApprovalForm] = useState(emptyApprovalForm());
  const [editingApprovalId, setEditingApprovalId] = useState<string | null>(
    null
  );
  const [roleForm, setRoleForm] = useState({
    role: 'PROGRAM_ADMIN',
    email: '',
    name: '',
  });
  const [generatedCopy, setGeneratedCopy] = useState<string | null>(null);

  const selected = useMemo(
    () => programs.find((p) => p.id === selectedId) ?? null,
    [programs, selectedId]
  );

  const selectProgram = (program: ProgramRow) => {
    setSelectedId(program.id);
    setProgramForm({
      name: program.name,
      description: program.description ?? '',
      status: program.status,
      attendeeCopy: program.attendeeCopy ?? '',
    });
    setEditingApprovalId(null);
    setApprovalForm(emptyApprovalForm());
    setGeneratedCopy(null);
    setError(null);
  };

  const run = (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await fn();
      if (!result.success) {
        setError(result.error || 'Something went wrong');
      } else {
        router.refresh();
      }
    });
  };

  const marketingNotes = useMemo(() => {
    if (!selected) return [];
    return selected.approvals.map((a) => {
      const body = a.body as CreditBodyKindValue;
      const gate = canMarketAsApprovedCredit(
        body,
        selected.approvals.map((x) => ({
          body: x.body as CreditBodyKindValue,
          status: x.status,
          expiresAt: x.expiresAt,
        }))
      );
      return {
        id: a.id,
        label: bodyDisplayName(body, a.bodyName),
        ...gate,
      };
    });
  }, [selected]);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
      <header className="space-y-2">
        <div className="flex items-center gap-2 text-blue-400">
          <GraduationCap className="h-5 w-5" aria-hidden />
          <span className="text-xs font-semibold uppercase tracking-wide">
            CE Operations
          </span>
        </div>
        <h1 className="text-2xl font-semibold text-slate-900 dark:text-white">
          CE readiness — {eventName}
        </h1>
        <p className="max-w-3xl text-sm text-slate-600 dark:text-slate-300">
          Configure credit-bearing programs, provider approvals, required staff
          roles, and honest attendee copy. Selecting a credential body never
          implies approval. ConferenceOS does not accredit providers; approved
          credit requires current provider/program evidence on file.
        </p>
      </header>

      {error && (
        <div
          role="alert"
          className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200"
        >
          {error}
        </div>
      )}

      <section className="rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
          Programs
        </h2>
        <div className="mt-3 flex flex-wrap gap-2">
          {programs.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => selectProgram(p)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                selectedId === p.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-100'
              }`}
            >
              {p.name}{' '}
              <span className="opacity-70">({p.status.toLowerCase()})</span>
            </button>
          ))}
        </div>
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className={labelClass} htmlFor="new-program-name">
              New program name
            </label>
            <input
              id="new-program-name"
              className={fieldClass}
              value={newProgramName}
              onChange={(e) => setNewProgramName(e.target.value)}
              placeholder="e.g. Leadership track CE"
            />
          </div>
          <button
            type="button"
            disabled={isPending || !newProgramName.trim()}
            onClick={() =>
              run(async () => {
                const result = await createCeProgramAction(slug, eventId, {
                  name: newProgramName,
                  status: 'DRAFT',
                });
                if (result.success && result.id) {
                  setSelectedId(result.id);
                  setNewProgramName('');
                  setStep('program');
                }
                return result;
              })
            }
            className="inline-flex items-center justify-center gap-1 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden />
            Create program
          </button>
        </div>
      </section>

      {!selected ? (
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Create a program to open the readiness wizard.
        </p>
      ) : (
        <>
          <nav
            aria-label="Readiness wizard steps"
            className="flex flex-wrap gap-2"
          >
            {STEPS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStep(s.id)}
                className={`rounded-full px-3 py-1 text-xs font-medium ${
                  step === s.id
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-100'
                }`}
              >
                {s.label}
              </button>
            ))}
          </nav>

          {step === 'program' && (
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Program basics
              </h2>
              <div>
                <label className={labelClass} htmlFor="program-name">
                  Name
                </label>
                <input
                  id="program-name"
                  className={fieldClass}
                  value={programForm.name}
                  onChange={(e) =>
                    setProgramForm((f) => ({ ...f, name: e.target.value }))
                  }
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="program-description">
                  Description / interim learning-design notes
                </label>
                <textarea
                  id="program-description"
                  rows={4}
                  className={fieldClass}
                  value={programForm.description}
                  onChange={(e) =>
                    setProgramForm((f) => ({
                      ...f,
                      description: e.target.value,
                    }))
                  }
                  placeholder="Objectives, instructional level, prerequisites, timed agenda notes (full learning meta lands with #521)."
                />
              </div>
              <div>
                <label className={labelClass} htmlFor="program-status">
                  Status
                </label>
                <select
                  id="program-status"
                  className={fieldClass}
                  value={programForm.status}
                  onChange={(e) =>
                    setProgramForm((f) => ({ ...f, status: e.target.value }))
                  }
                >
                  {CE_PROGRAM_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-slate-500">
                  Use READY only after preflight is green. PUBLISHED means
                  advertised to attendees — never with expired approval evidence
                  for approved-credit claims.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    run(() =>
                      updateCeProgramAction(slug, selected.id, {
                        ...programForm,
                        policiesAcknowledged,
                      })
                    )
                  }
                  className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  Save program
                </button>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    run(async () => {
                      const result = await deleteCeProgramAction(
                        slug,
                        selected.id
                      );
                      if (result.success) {
                        setSelectedId(null);
                      }
                      return result;
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-red-300 px-3 py-2 text-sm font-medium text-red-700 dark:border-red-800 dark:text-red-300"
                >
                  <Trash2 className="h-4 w-4" aria-hidden />
                  Delete
                </button>
              </div>
            </section>
          )}

          {step === 'bodies' && (
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Credential bodies & provider approvals
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Record intended bodies without implying approval. Approval
                status, evidence URL, and deadlines live on each row. Marketing
                of approved credit is gated in app code.
              </p>

              {marketingNotes.length > 0 && (
                <ul className="space-y-2">
                  {marketingNotes.map((n) => (
                    <li
                      key={n.id}
                      className={`flex gap-2 rounded-md px-3 py-2 text-sm ${
                        n.allowed
                          ? 'bg-emerald-50 text-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-100'
                          : 'bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-100'
                      }`}
                    >
                      {n.allowed ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                      ) : (
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                      )}
                      <span>
                        <strong>{n.label}:</strong> {n.reason}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-sm">
                  <thead className="text-xs uppercase text-slate-500">
                    <tr>
                      <th className="py-2 pr-3">Body</th>
                      <th className="py-2 pr-3">Provider</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Deadlines</th>
                      <th className="py-2">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.approvals.map((a) => (
                      <tr
                        key={a.id}
                        className="border-t border-slate-100 dark:border-slate-800"
                      >
                        <td className="py-2 pr-3">
                          {bodyDisplayName(
                            a.body as CreditBodyKindValue,
                            a.bodyName
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          {a.providerLegalName}
                          {a.providerExternalId ? (
                            <span className="block text-xs text-slate-500">
                              id: {a.providerExternalId}
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2 pr-3">{a.status}</td>
                        <td className="py-2 pr-3 text-xs text-slate-500">
                          {a.applicationDeadline
                            ? `App ${toDateInput(a.applicationDeadline)}`
                            : '—'}
                          <br />
                          {a.reportingDeadline
                            ? `Report ${toDateInput(a.reportingDeadline)}`
                            : '—'}
                        </td>
                        <td className="py-2">
                          <div className="flex gap-2">
                            <button
                              type="button"
                              className="text-blue-600 dark:text-blue-400"
                              onClick={() => {
                                setEditingApprovalId(a.id);
                                setApprovalForm({
                                  body: a.body,
                                  bodyName: a.bodyName ?? '',
                                  providerLegalName: a.providerLegalName,
                                  providerExternalId: a.providerExternalId ?? '',
                                  activityExternalId: a.activityExternalId ?? '',
                                  status: a.status,
                                  approvedAt: toDateInput(a.approvedAt),
                                  expiresAt: toDateInput(a.expiresAt),
                                  applicationDeadline: toDateInput(
                                    a.applicationDeadline
                                  ),
                                  reportingDeadline: toDateInput(
                                    a.reportingDeadline
                                  ),
                                  evidenceUrl: a.evidenceUrl ?? '',
                                  notes: a.notes ?? '',
                                });
                              }}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="text-red-600 dark:text-red-400"
                              disabled={isPending}
                              onClick={() =>
                                run(() =>
                                  deleteCeProviderApprovalAction(slug, a.id)
                                )
                              }
                            >
                              Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {selected.approvals.length === 0 && (
                      <tr>
                        <td
                          colSpan={5}
                          className="py-3 text-slate-500 dark:text-slate-400"
                        >
                          No bodies yet — add an intended body below.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className={labelClass} htmlFor="approval-body">
                    Credential body
                  </label>
                  <select
                    id="approval-body"
                    className={fieldClass}
                    value={approvalForm.body}
                    onChange={(e) =>
                      setApprovalForm((f) => ({ ...f, body: e.target.value }))
                    }
                  >
                    {CREDIT_BODY_KINDS.map((b) => (
                      <option key={b} value={b}>
                        {CREDIT_BODY_META[b].label}
                      </option>
                    ))}
                  </select>
                </div>
                {approvalForm.body === 'OTHER' && (
                  <div>
                    <label className={labelClass} htmlFor="approval-body-name">
                      Body name
                    </label>
                    <input
                      id="approval-body-name"
                      className={fieldClass}
                      value={approvalForm.bodyName}
                      onChange={(e) =>
                        setApprovalForm((f) => ({
                          ...f,
                          bodyName: e.target.value,
                        }))
                      }
                    />
                  </div>
                )}
                <div>
                  <label className={labelClass} htmlFor="approval-provider">
                    Provider legal name
                  </label>
                  <input
                    id="approval-provider"
                    className={fieldClass}
                    value={approvalForm.providerLegalName}
                    onChange={(e) =>
                      setApprovalForm((f) => ({
                        ...f,
                        providerLegalName: e.target.value,
                      }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-status">
                    Status
                  </label>
                  <select
                    id="approval-status"
                    className={fieldClass}
                    value={approvalForm.status}
                    onChange={(e) =>
                      setApprovalForm((f) => ({ ...f, status: e.target.value }))
                    }
                  >
                    {PROVIDER_APPROVAL_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-provider-id">
                    Provider external id
                  </label>
                  <input
                    id="approval-provider-id"
                    className={fieldClass}
                    value={approvalForm.providerExternalId}
                    onChange={(e) =>
                      setApprovalForm((f) => ({
                        ...f,
                        providerExternalId: e.target.value,
                      }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-activity-id">
                    Activity external id
                  </label>
                  <input
                    id="approval-activity-id"
                    className={fieldClass}
                    value={approvalForm.activityExternalId}
                    onChange={(e) =>
                      setApprovalForm((f) => ({
                        ...f,
                        activityExternalId: e.target.value,
                      }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-app-deadline">
                    Application deadline
                  </label>
                  <input
                    id="approval-app-deadline"
                    type="date"
                    className={fieldClass}
                    value={approvalForm.applicationDeadline}
                    onChange={(e) =>
                      setApprovalForm((f) => ({
                        ...f,
                        applicationDeadline: e.target.value,
                      }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-report-deadline">
                    Reporting deadline
                  </label>
                  <input
                    id="approval-report-deadline"
                    type="date"
                    className={fieldClass}
                    value={approvalForm.reportingDeadline}
                    onChange={(e) =>
                      setApprovalForm((f) => ({
                        ...f,
                        reportingDeadline: e.target.value,
                      }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-approved-at">
                    Approved at
                  </label>
                  <input
                    id="approval-approved-at"
                    type="date"
                    className={fieldClass}
                    value={approvalForm.approvedAt}
                    onChange={(e) =>
                      setApprovalForm((f) => ({
                        ...f,
                        approvedAt: e.target.value,
                      }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="approval-expires">
                    Expires at
                  </label>
                  <input
                    id="approval-expires"
                    type="date"
                    className={fieldClass}
                    value={approvalForm.expiresAt}
                    onChange={(e) =>
                      setApprovalForm((f) => ({
                        ...f,
                        expiresAt: e.target.value,
                      }))
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="approval-evidence">
                    Evidence URL
                  </label>
                  <input
                    id="approval-evidence"
                    className={fieldClass}
                    value={approvalForm.evidenceUrl}
                    onChange={(e) =>
                      setApprovalForm((f) => ({
                        ...f,
                        evidenceUrl: e.target.value,
                      }))
                    }
                    placeholder="https://…"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className={labelClass} htmlFor="approval-notes">
                    Notes
                  </label>
                  <textarea
                    id="approval-notes"
                    rows={2}
                    className={fieldClass}
                    value={approvalForm.notes}
                    onChange={(e) =>
                      setApprovalForm((f) => ({ ...f, notes: e.target.value }))
                    }
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    run(async () => {
                      const result = await upsertCeProviderApprovalAction(
                        slug,
                        selected.id,
                        {
                          body: approvalForm.body,
                          bodyName: approvalForm.bodyName || null,
                          providerLegalName: approvalForm.providerLegalName,
                          providerExternalId:
                            approvalForm.providerExternalId || null,
                          activityExternalId:
                            approvalForm.activityExternalId || null,
                          status: approvalForm.status,
                          approvedAt: approvalForm.approvedAt || null,
                          expiresAt: approvalForm.expiresAt || null,
                          applicationDeadline:
                            approvalForm.applicationDeadline || null,
                          reportingDeadline:
                            approvalForm.reportingDeadline || null,
                          evidenceUrl: approvalForm.evidenceUrl || null,
                          notes: approvalForm.notes || null,
                        },
                        editingApprovalId
                      );
                      if (result.success) {
                        setEditingApprovalId(null);
                        setApprovalForm(emptyApprovalForm());
                      }
                      return result;
                    })
                  }
                  className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {editingApprovalId ? 'Update approval' : 'Add body / approval'}
                </button>
                {editingApprovalId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingApprovalId(null);
                      setApprovalForm(emptyApprovalForm());
                    }}
                    className="rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-600"
                  >
                    Cancel edit
                  </button>
                )}
              </div>
            </section>
          )}

          {step === 'roles' && (
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Required human roles
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Email is the assignment key (may predate sign-in). Program
                administrator is the authorized award approver.
              </p>
              <ul className="space-y-2">
                {selected.roles.map((r) => (
                  <li
                    key={r.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-100 px-3 py-2 dark:border-slate-800"
                  >
                    <div>
                      <div className="font-medium text-slate-900 dark:text-white">
                        {CE_PROGRAM_ROLE_LABELS[
                          r.role as keyof typeof CE_PROGRAM_ROLE_LABELS
                        ] ?? r.role}
                      </div>
                      <div className="text-sm text-slate-600 dark:text-slate-300">
                        {r.email}
                        {r.name ? ` · ${r.name}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isPending}
                      className="text-sm text-red-600 dark:text-red-400"
                      onClick={() =>
                        run(() => deleteCeProgramRoleAction(slug, r.id))
                      }
                    >
                      Remove
                    </button>
                  </li>
                ))}
                {selected.roles.length === 0 && (
                  <li className="text-sm text-slate-500">No roles assigned yet.</li>
                )}
              </ul>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className={labelClass} htmlFor="role-kind">
                    Role
                  </label>
                  <select
                    id="role-kind"
                    className={fieldClass}
                    value={roleForm.role}
                    onChange={(e) =>
                      setRoleForm((f) => ({ ...f, role: e.target.value }))
                    }
                  >
                    {CE_PROGRAM_ROLE_KINDS.map((r) => (
                      <option key={r} value={r}>
                        {CE_PROGRAM_ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className={labelClass} htmlFor="role-email">
                    Email
                  </label>
                  <input
                    id="role-email"
                    type="email"
                    className={fieldClass}
                    value={roleForm.email}
                    onChange={(e) =>
                      setRoleForm((f) => ({ ...f, email: e.target.value }))
                    }
                  />
                </div>
                <div>
                  <label className={labelClass} htmlFor="role-name">
                    Name (optional)
                  </label>
                  <input
                    id="role-name"
                    className={fieldClass}
                    value={roleForm.name}
                    onChange={(e) =>
                      setRoleForm((f) => ({ ...f, name: e.target.value }))
                    }
                  />
                </div>
              </div>
              <button
                type="button"
                disabled={isPending}
                onClick={() =>
                  run(async () => {
                    const result = await upsertCeProgramRoleAction(
                      slug,
                      selected.id,
                      {
                        role: roleForm.role,
                        email: roleForm.email,
                        name: roleForm.name || null,
                      }
                    );
                    if (result.success) {
                      setRoleForm({
                        role: 'PROGRAM_ADMIN',
                        email: '',
                        name: '',
                      });
                    }
                    return result;
                  })
                }
                className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                Assign role
              </button>
            </section>
          )}

          {step === 'preflight' && (
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Readiness preflight
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Preflight is recomputed from live data. The stored snapshot is
                for display only — gates always use current approvals, roles,
                and copy.
              </p>
              <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={policiesAcknowledged}
                  onChange={(e) => setPoliciesAcknowledged(e.target.checked)}
                />
                <span>
                  I have reviewed the CE operating runbook (attendance,
                  exceptions, complaints, corrections, revocation, privacy,
                  retention, audits, renewals).
                </span>
              </label>
              <button
                type="button"
                disabled={isPending}
                onClick={() =>
                  run(() =>
                    runCePreflightAction(
                      slug,
                      selected.id,
                      policiesAcknowledged
                    )
                  )
                }
                className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                Run preflight & save snapshot
              </button>
              <ul className="space-y-2">
                {selected.liveChecks.map((c) => (
                  <li
                    key={c.check}
                    className="flex gap-2 rounded-md border border-slate-100 px-3 py-2 text-sm dark:border-slate-800"
                  >
                    {c.pass ? (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500"
                        aria-label="pass"
                      />
                    ) : (
                      <XCircle
                        className="mt-0.5 h-4 w-4 shrink-0 text-amber-500"
                        aria-label="fail"
                      />
                    )}
                    <div>
                      <div className="font-medium text-slate-900 dark:text-white">
                        {c.check.replace(/_/g, ' ')}
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">
                        {c.detail}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
              {!policiesAcknowledged && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  Live checks above treat policies as not acknowledged until you
                  check the box and re-run preflight.
                </p>
              )}
            </section>
          )}

          {step === 'copy' && (
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Attendee-facing completion criteria
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Generated from configured truth. Distinguishes attendance,
                completion, self-report evidence, and approved credit.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    startTransition(async () => {
                      setError(null);
                      const result = await generateAttendeeCopyAction(
                        slug,
                        selected.id,
                        false
                      );
                      if (!result.success) {
                        setError(result.error || 'Generate failed');
                        return;
                      }
                      setGeneratedCopy(result.attendeeCopy ?? null);
                      if (result.attendeeCopy) {
                        setProgramForm((f) => ({
                          ...f,
                          attendeeCopy: result.attendeeCopy ?? '',
                        }));
                      }
                    })
                  }
                  className="rounded-md border border-slate-300 px-3 py-2 text-sm dark:border-slate-600"
                >
                  Generate from configuration
                </button>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    run(async () => {
                      const result = await generateAttendeeCopyAction(
                        slug,
                        selected.id,
                        true
                      );
                      if (result.attendeeCopy) {
                        setProgramForm((f) => ({
                          ...f,
                          attendeeCopy: result.attendeeCopy ?? '',
                        }));
                        setGeneratedCopy(result.attendeeCopy);
                      }
                      return result;
                    })
                  }
                  className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  Generate & save
                </button>
                <button
                  type="button"
                  disabled={isPending}
                  onClick={() =>
                    run(() =>
                      updateCeProgramAction(slug, selected.id, {
                        name: programForm.name || selected.name,
                        description: programForm.description,
                        status: programForm.status,
                        attendeeCopy: programForm.attendeeCopy,
                        policiesAcknowledged,
                      })
                    )
                  }
                  className="rounded-md border border-blue-600 px-3 py-2 text-sm font-medium text-blue-700 dark:text-blue-300"
                >
                  Save edited copy
                </button>
              </div>
              <textarea
                className={fieldClass}
                rows={16}
                value={programForm.attendeeCopy}
                onChange={(e) =>
                  setProgramForm((f) => ({
                    ...f,
                    attendeeCopy: e.target.value,
                  }))
                }
              />
              {generatedCopy && (
                <p className="text-xs text-slate-500">
                  Preview refreshed from current approvals.
                </p>
              )}
            </section>
          )}

          {step === 'runbook' && (
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Operating runbook
              </h2>
              <div className="space-y-4">
                {runbook.map((section) => (
                  <article
                    key={section.id}
                    className="rounded-md border border-slate-100 p-3 dark:border-slate-800"
                  >
                    <h3 className="font-medium text-slate-900 dark:text-white">
                      {section.title}
                    </h3>
                    <pre className="mt-2 whitespace-pre-wrap font-sans text-sm text-slate-600 dark:text-slate-300">
                      {section.body}
                    </pre>
                  </article>
                ))}
              </div>
            </section>
          )}

          {step === 'privacy' && (
            <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-4 dark:border-slate-700 dark:bg-slate-900">
              <h2 className="text-lg font-semibold text-slate-900 dark:text-white">
                Data minimization & participant profile
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Optional registration-time CE discovery is stored on{' '}
                <code className="text-xs">CeParticipantProfile</code> (profession,
                jurisdiction, requested bodies, license ids). License /
                certification numbers are collected only for bodies that require
                roster reporting.
              </p>
              <div className="rounded-md bg-slate-50 p-3 text-sm dark:bg-slate-800/60">
                <div className="font-medium text-slate-900 dark:text-white">
                  Bodies requiring license ids for this program
                </div>
                {selected.licenseBodies.length === 0 ? (
                  <p className="mt-1 text-slate-600 dark:text-slate-300">
                    None of the currently configured bodies require license
                    numbers. Do not collect license/cert ids for this program.
                  </p>
                ) : (
                  <ul className="mt-1 list-disc pl-5 text-slate-600 dark:text-slate-300">
                    {selected.licenseBodies.map((b) => (
                      <li key={b}>{CREDIT_BODY_META[b].label}</li>
                    ))}
                  </ul>
                )}
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Registration UI for profiles will attach when CE is enabled on
                the public register flow. Schema is ready for #524 roster
                exports; field-level encryption of license ids is deferred to
                #95.
              </p>
            </section>
          )}
        </>
      )}
    </div>
  );
}
