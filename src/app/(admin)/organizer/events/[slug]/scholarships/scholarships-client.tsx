'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { Fragment, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ChevronDown, ChevronRight } from 'lucide-react';
import {
  updateScholarshipStatus,
  bulkUpdateStatus,
  setScholarshipAffiliateOrganization,
  createAffiliateOrganization,
  updateScholarshipDenialDiscountPercent,
} from '@/app/(public)/events/[eventSlug]/scholarships/actions';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import {
  OUTSIDE_US,
  SCHOLARSHIP_LOCATION_OPTIONS,
  scholarshipLocationLabel,
} from '@/lib/scholarship-location';
import { EmptyState, ErrorBanner, StatusBanner } from '@/components/organizer';
import {
  labelForSelfIdValue,
  type SelfIdAggregateBucket,
} from '@/lib/scholarship-self-id';

interface ScholarshipApplication {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  organization: string | null;
  /** USPS state code or OUTSIDE_US; null on applications from before the field existed. */
  homeState: string | null;
  category: string;
  categoryDetail: string | null;
  status: 'PENDING' | 'APPROVED' | 'DENIED' | 'CODE_SENT' | 'REGISTERED';
  createdAt: Date;
  careerSituation: string;
  whyAttending: string;
  linkedinUrl: string | null;
  xHandle: string | null;
  referredBy: string | null;
  reviewedBy: string | null;
  reviewNotes: string | null;
  discountCodeId: string | null;
  affiliateOrganizationId: string | null;
  approvedTicketTypeId: string | null;
  registrationId: string | null;
  eventId: string;
  updatedAt: Date;
  /** Keep optional self-ID fields restricted to reviewers and out of public listings. */
  selfIdGender: string | null;
  selfIdRaceEthnicity: string | null;
  selfIdDisability: string | null;
  employmentStatus: string | null;
}

interface Stats {
  pending: number;
  approved: number;
  denied: number;
  total: number;
}

export interface SelfIdReporting {
  gender: SelfIdAggregateBucket[];
  raceEthnicity: SelfIdAggregateBucket[];
  disability: SelfIdAggregateBucket[];
  employment: SelfIdAggregateBucket[];
}

interface TicketTypeOption {
  id: string;
  name: string;
  quantity: number;
  available: number;
}

interface AffiliateOrganizationOption {
  id: string;
  name: string;
  quota: number;
  approvedCount: number;
}

/** Shared empty selection for views other than the one a selection was made in. */
const NO_SELECTION: ReadonlySet<string> = new Set();

interface ScholarshipManagementClientProps {
  eventId: string;
  eventName: string;
  applications: ScholarshipApplication[];
  totalCount: number;
  pageSize: number;
  currentPage: number;
  stats: Stats;
  selfIdReporting: SelfIdReporting;
  currentFilters: {
    status: string;
    category: string;
    location: string;
    sort: string;
  };
  ticketTypes: TicketTypeOption[];
  affiliateOrganizations: AffiliateOrganizationOption[];
  scholarshipDenialDiscountPercent: number | null;
}

const CATEGORIES = {
  UNDERREPRESENTED_IN_TECH: 'Underrepresented in Tech',
  VETERAN: 'Veteran',
  MILITARY_FAMILY: 'Military Family',
  STUDENT: 'Student',
  CAREER_TRANSITION: 'Career Transition',
  NONPROFIT_PARTNER: 'Nonprofit Partner',
};

const STATUS_COLORS = {
  PENDING: 'bg-yellow-100 dark:bg-yellow-900/20 text-yellow-800 dark:text-yellow-200',
  APPROVED: 'bg-green-100 dark:bg-green-900/20 text-green-800 dark:text-green-200',
  DENIED: 'bg-red-100 dark:bg-red-900/20 text-red-800 dark:text-red-200',
  CODE_SENT: 'bg-blue-100 dark:bg-blue-900/20 text-blue-800 dark:text-blue-200',
  REGISTERED: 'bg-purple-100 dark:bg-purple-900/20 text-purple-800 dark:text-purple-200',
};

/** Read-only full application body — essays, contact, category, notes. */
export function ScholarshipApplicationDetail({
  app,
}: {
  app: ScholarshipApplication;
}) {
  const categoryLabel =
    CATEGORIES[app.category as keyof typeof CATEGORIES] || app.category;
  const submittedAt = (() => {
    try {
      return new Date(app.createdAt).toLocaleString();
    } catch {
      return String(app.createdAt);
    }
  })();

  return (
    <div
      className="space-y-4 text-sm text-slate-700 dark:text-slate-300"
      data-testid={`scholarship-detail-${app.id}`}
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <DetailField label="Phone" value={app.phone} />
        <DetailField
          label="LinkedIn"
          value={
            app.linkedinUrl ? (
              <a
                href={app.linkedinUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 dark:text-blue-400 underline break-all"
              >
                {app.linkedinUrl}
              </a>
            ) : null
          }
        />
        <DetailField
          label="X / Twitter"
          value={app.xHandle ? `@${app.xHandle.replace(/^@/, '')}` : null}
        />
        <DetailField label="Category" value={categoryLabel} />
        <DetailField label="Category detail" value={app.categoryDetail} />
        <DetailField label="Organization" value={app.organization} />
        <DetailField label="Lives in" value={scholarshipLocationLabel(app.homeState)} />
        <DetailField label="Referred by" value={app.referredBy} />
        <DetailField label="Submitted" value={submittedAt} />
        <DetailField label="Reviewed by" value={app.reviewedBy} />
      </div>

      <DetailEssay label="Career situation" value={app.careerSituation} />
      <DetailEssay label="Why attending" value={app.whyAttending} />
      <DetailEssay label="Review notes" value={app.reviewNotes} />

      {/* Show optional self-ID and employment only in reviewer details. */}
      <div
        className="rounded-md border border-amber-200/80 dark:border-amber-900/50 bg-amber-50/60 dark:bg-amber-950/20 p-3"
        data-testid={`scholarship-selfid-${app.id}`}
      >
        <p className="text-xs font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-200 mb-2">
          Optional self-ID &amp; employment (reporting only)
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <DetailField
            label="Gender identity"
            value={labelForSelfIdValue('selfIdGender', app.selfIdGender)}
          />
          <DetailField
            label="Race / ethnicity"
            value={labelForSelfIdValue(
              'selfIdRaceEthnicity',
              app.selfIdRaceEthnicity
            )}
          />
          <DetailField
            label="Disability status"
            value={labelForSelfIdValue('selfIdDisability', app.selfIdDisability)}
          />
          <DetailField
            label="Employment status"
            value={labelForSelfIdValue('employmentStatus', app.employmentStatus)}
          />
        </div>
      </div>
    </div>
  );
}

function DetailField({
  label,
  value,
}: {
  label: string;
  value: ReactNode;
}) {
  const empty =
    value === null ||
    value === undefined ||
    (typeof value === 'string' && value.trim() === '');
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </p>
      <div className="mt-1 text-slate-900 dark:text-white break-words">
        {empty ? (
          <span className="text-slate-400 dark:text-slate-500">—</span>
        ) : (
          value
        )}
      </div>
    </div>
  );
}

function DetailEssay({
  label,
  value,
}: {
  label: string;
  value: string | null;
}) {
  const empty = !value || value.trim() === '';
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
        {label}
      </p>
      <div className="mt-1 whitespace-pre-wrap rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-900/40 px-3 py-2 text-slate-900 dark:text-white">
        {empty ? (
          <span className="text-slate-400 dark:text-slate-500">—</span>
        ) : (
          value
        )}
      </div>
    </div>
  );
}

function AggregateColumn({
  title,
  buckets,
}: {
  title: string;
  buckets: SelfIdAggregateBucket[];
}) {
  return (
    <div>
      <h3 className="text-sm font-medium text-slate-900 dark:text-white mb-2">
        {title}
      </h3>
      <ul className="space-y-1 text-sm text-slate-700 dark:text-slate-300">
        {buckets.map((b) => (
          <li
            key={b.value}
            className="flex items-center justify-between gap-2 rounded bg-slate-50 dark:bg-slate-900/40 px-2 py-1"
          >
            <span className="truncate">{b.label}</span>
            <span className="font-semibold tabular-nums text-slate-900 dark:text-white">
              {b.count}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function ScholarshipManagementClient({
  eventId,
  eventName,
  applications,
  totalCount,
  pageSize,
  currentPage,
  stats,
  selfIdReporting,
  currentFilters,
  ticketTypes,
  affiliateOrganizations,
  scholarshipDenialDiscountPercent,
}: ScholarshipManagementClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The bulk selection belongs to one view of the list. Keying it to the URL
  // query means any change of view (filter, sort, page, back/forward) starts
  // with nothing selected, so a bulk approve or deny never reaches rows the
  // organizer can no longer see. Reset during render when the view changes
  // (React's "adjust state when a prop changes" pattern; no effect needed),
  // so returning to an earlier view does not bring an old selection back.
  const viewKey = searchParams.toString();
  const [selection, setSelection] = useState<{ key: string; ids: Set<string> }>(
    () => ({ key: viewKey, ids: new Set() })
  );
  if (selection.key !== viewKey) {
    setSelection({ key: viewKey, ids: new Set() });
  }
  const selectedIds = selection.key === viewKey ? selection.ids : NO_SELECTION;
  const setSelectedIds = (ids: Set<string>) => setSelection({ key: viewKey, ids });
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [bulkTicketTypeId, setBulkTicketTypeId] = useState('');
  const [rowTicketTypeId, setRowTicketTypeId] = useState<Record<string, string>>({});
  const [rowAffiliateId, setRowAffiliateId] = useState<Record<string, string>>({});

  const [orgs, setOrgs] = useState<AffiliateOrganizationOption[]>(affiliateOrganizations);
  const [showNewOrgForm, setShowNewOrgForm] = useState(false);
  const [newOrgName, setNewOrgName] = useState('');
  const [newOrgQuota, setNewOrgQuota] = useState('');
  const [newOrgContactEmail, setNewOrgContactEmail] = useState('');

  const [denialDiscountPercent, setDenialDiscountPercent] = useState(
    scholarshipDenialDiscountPercent != null ? String(scholarshipDenialDiscountPercent) : ''
  );

  const totalPages = Math.ceil(totalCount / pageSize);

  const handleFilterChange = (key: string, value: string) => {
    // A filter change hides rows; drop the selection so a bulk approve or
    // deny never acts on applications the organizer can no longer see.
    setSelectedIds(new Set());
    const params = new URLSearchParams(searchParams.toString());
    if (value === 'ALL') {
      params.delete(key);
    } else {
      params.set(key, value);
    }
    params.set('page', '1');
    router.push(`?${params.toString()}`);
  };

  const handleSort = (field: string) => {
    const params = new URLSearchParams(searchParams.toString());
    const [currentField, currentDir] = (currentFilters.sort || 'createdAt_desc').split('_');
    let newDir = 'asc';

    if (currentField === field && currentDir === 'asc') {
      newDir = 'desc';
    }

    params.set('sort', `${field}_${newDir}`);
    params.set('page', '1');
    router.push(`?${params.toString()}`);
  };

  const handleSelectAll = () => {
    if (selectedIds.size === applications.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(applications.map((app) => app.id)));
    }
  };

  const handleSelectOne = (id: string) => {
    const newSet = new Set(selectedIds);
    if (newSet.has(id)) {
      newSet.delete(id);
    } else {
      newSet.add(id);
    }
    setSelectedIds(newSet);
  };

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleStatusUpdate = async (id: string, status: 'APPROVED' | 'DENIED') => {
    if (status === 'APPROVED' && !rowTicketTypeId[id]) {
      setError('Pick a ticket type/pool before approving this application');
      return;
    }

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const result = await updateScholarshipStatus(
      id,
      status,
      undefined,
      status === 'APPROVED' ? rowTicketTypeId[id] : undefined
    );

    if (result.success) {
      setSuccess(`Application ${status.toLowerCase()}`);
      router.refresh();
      setSelectedIds(new Set());
    } else {
      setError(result.error || 'Failed to update status');
    }

    setIsLoading(false);
  };

  const handleBulkApprove = async () => {
    if (selectedIds.size === 0) return;
    if (!bulkTicketTypeId) {
      setError('Pick a ticket type/pool for the bulk approval first');
      return;
    }

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const result = await bulkUpdateStatus(Array.from(selectedIds), 'APPROVED', bulkTicketTypeId);

    if (result.success) {
      setSuccess(`${result.updatedCount || 0} applications approved`);
      router.refresh();
      setSelectedIds(new Set());
    } else {
      setError(
        result.errors?.length
          ? `${result.updatedCount || 0} approved, ${result.errors.length} failed — ${result.errors[0]}`
          : result.error || 'Failed to approve applications'
      );
    }

    setIsLoading(false);
  };

  const handleBulkDeny = async () => {
    if (selectedIds.size === 0) return;

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const result = await bulkUpdateStatus(Array.from(selectedIds), 'DENIED');

    if (result.success) {
      setSuccess(`${result.updatedCount || 0} applications denied`);
      router.refresh();
      setSelectedIds(new Set());
    } else {
      setError(result.error || 'Failed to deny applications');
    }

    setIsLoading(false);
  };

  const handleAffiliateChange = async (id: string, affiliateOrganizationId: string) => {
    setRowAffiliateId((prev) => ({ ...prev, [id]: affiliateOrganizationId }));
    setError(null);
    setSuccess(null);

    const result = await setScholarshipAffiliateOrganization(eventId, id, affiliateOrganizationId || null);

    if (result.success) {
      router.refresh();
    } else {
      setError(result.error || 'Failed to set affiliated organization');
    }
  };

  const handleCreateOrg = async () => {
    if (!newOrgName.trim()) {
      setError('Organization name is required');
      return;
    }
    const quota = parseInt(newOrgQuota, 10);
    if (!Number.isFinite(quota) || quota < 0) {
      setError('Quota must be a non-negative number');
      return;
    }

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const result = await createAffiliateOrganization(eventId, {
      name: newOrgName.trim(),
      quota,
      contactEmail: newOrgContactEmail.trim() || undefined,
    });

    if (result.success && result.id) {
      setOrgs((prev) => [...prev, { id: result.id!, name: newOrgName.trim(), quota, approvedCount: 0 }]);
      setNewOrgName('');
      setNewOrgQuota('');
      setNewOrgContactEmail('');
      setShowNewOrgForm(false);
      setSuccess('Affiliate organization created');
    } else {
      setError(result.error || 'Failed to create organization');
    }

    setIsLoading(false);
  };

  const handleSaveDenialDiscount = async () => {
    const trimmed = denialDiscountPercent.trim();
    const percent = trimmed === '' ? null : parseInt(trimmed, 10);

    if (percent !== null && (!Number.isFinite(percent) || percent < 0 || percent > 100)) {
      setError('Denial discount percent must be between 0 and 100');
      return;
    }

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const result = await updateScholarshipDenialDiscountPercent(eventId, percent);

    if (result.success) {
      setSuccess(
        percent === null
          ? 'Denial discount code disabled — denied applicants will no longer receive a code'
          : `Denied applicants will now receive a ${percent}% discount code`
      );
    } else {
      setError(result.error || 'Failed to save setting');
    }

    setIsLoading(false);
  };

  const ticketPoolName = (id: string | null) => ticketTypes.find((t) => t.id === id)?.name || '—';
  const orgName = (id: string | null) => orgs.find((o) => o.id === id)?.name || '—';

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <header className="mb-8">
          <p className="text-sm font-medium text-slate-500 dark:text-slate-400">
            {eventName}
          </p>
          <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            Scholarships
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            Review applications, assign affiliate orgs, and issue ticket codes.
          </p>
        </header>

        {/* Stats — status selection counts (ScholarshipStatus enum) */}
        <div className="grid md:grid-cols-4 gap-4 mb-8">
          {[
            { label: 'Total Applications', value: stats.total, color: 'bg-blue-50 dark:bg-blue-900/20' },
            { label: 'Pending', value: stats.pending, color: 'bg-yellow-50 dark:bg-yellow-900/20' },
            { label: 'Approved', value: stats.approved, color: 'bg-green-50 dark:bg-green-900/20' },
            { label: 'Denied', value: stats.denied, color: 'bg-red-50 dark:bg-red-900/20' },
          ].map((stat) => (
            <div
              key={stat.label}
              className={`${stat.color} rounded-lg p-6 border border-slate-200 dark:border-slate-700`}
            >
              <p className="text-sm font-medium text-slate-600 dark:text-slate-400 mb-2">
                {stat.label}
              </p>
              <p className="text-3xl font-bold text-slate-900 dark:text-white">
                {stat.value}
              </p>
            </div>
          ))}
        </div>

        {/* Restrict aggregate self-ID reporting to organizers. */}
        <section
          className="mb-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-6"
          data-testid="scholarship-selfid-reporting"
          aria-labelledby="scholarship-selfid-reporting-heading"
        >
          <h2
            id="scholarship-selfid-reporting-heading"
            className="text-lg font-semibold text-slate-900 dark:text-white"
          >
            Optional self-ID reporting
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 mb-4">
            Aggregate counts only. Individual answers appear in the expanded
            application detail — never on public listings.
          </p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <AggregateColumn title="Gender identity" buckets={selfIdReporting.gender} />
            <AggregateColumn
              title="Race / ethnicity"
              buckets={selfIdReporting.raceEthnicity}
            />
            <AggregateColumn title="Disability" buckets={selfIdReporting.disability} />
            <AggregateColumn title="Employment" buckets={selfIdReporting.employment} />
          </div>
        </section>

        {/* Alerts */}
        {error ? (
          <ErrorBanner
            message={error}
            onDismiss={() => setError(null)}
            className="mb-6 border-red-200 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-900/20 dark:text-red-200"
          />
        ) : null}
        {success ? (
          <StatusBanner
            variant="success"
            message={success}
            onDismiss={() => setSuccess(null)}
            className="mb-6"
          />
        ) : null}

        {/* Program settings: affiliate orgs + denial discount */}
        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-md p-6 mb-6 border border-slate-200 dark:border-slate-700">
          <h2 className="text-lg font-semibold text-slate-900 dark:text-white mb-4">
            Scholarship Program Settings
          </h2>

          <div className="grid md:grid-cols-2 gap-6">
            {/* Affiliate organizations */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-medium text-slate-900 dark:text-white">
                  Affiliate Organizations & Quotas
                </h3>
                <button
                  onClick={() => setShowNewOrgForm((v) => !v)}
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                >
                  {showNewOrgForm ? 'Cancel' : '+ New Organization'}
                </button>
              </div>

              {showNewOrgForm && (
                <div className="mb-3 p-3 bg-slate-50 dark:bg-slate-700/50 rounded-lg space-y-2">
                  <div>
                    <label
                      htmlFor="scholarship-org-name"
                      className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Organization name
                      <FieldHelp
                        fieldKey="scholarships.orgName"
                        label="Organization name"
                      />
                    </label>
                    <input
                      id="scholarship-org-name"
                      type="text"
                      placeholder="Organization name"
                      value={newOrgName}
                      onChange={(e) => setNewOrgName(e.target.value)}
                      aria-describedby={fieldHelpDescribedById('scholarships.orgName')}
                      className="w-full px-3 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                    />
                  </div>
                  <div className="flex gap-2">
                    <div>
                      <label
                        htmlFor="scholarship-org-quota"
                        className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300"
                      >
                        Quota
                        <FieldHelp fieldKey="scholarships.orgQuota" label="Quota" />
                      </label>
                      <input
                        id="scholarship-org-quota"
                        type="number"
                        min={0}
                        placeholder="Quota"
                        value={newOrgQuota}
                        onChange={(e) => setNewOrgQuota(e.target.value)}
                        aria-describedby={fieldHelpDescribedById('scholarships.orgQuota')}
                        className="w-24 px-3 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                      />
                    </div>
                    <div className="flex-1">
                      <label
                        htmlFor="scholarship-org-contact"
                        className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300"
                      >
                        Contact email
                        <FieldHelp
                          fieldKey="scholarships.orgContactEmail"
                          label="Contact email"
                        />
                      </label>
                      <input
                        id="scholarship-org-contact"
                        type="email"
                        placeholder="Contact email (optional)"
                        value={newOrgContactEmail}
                        onChange={(e) => setNewOrgContactEmail(e.target.value)}
                        aria-describedby={fieldHelpDescribedById('scholarships.orgContactEmail')}
                        className="w-full px-3 py-1.5 text-sm border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                  <button
                    onClick={handleCreateOrg}
                    disabled={isLoading}
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-400 text-white text-xs font-medium rounded transition-colors"
                  >
                    Create
                  </button>
                </div>
              )}

              {orgs.length === 0 ? (
                <EmptyState
                  size="sm"
                  className="border-slate-300 bg-slate-50 dark:border-slate-600 dark:bg-slate-900/40"
                  title="No affiliate organizations yet"
                  description="Add partner orgs to track quotas and referrals."
                />
              ) : (
                <ul className="space-y-1.5">
                  {orgs.map((org) => (
                    <li
                      key={org.id}
                      className="flex items-center justify-between text-sm text-slate-700 dark:text-slate-300 px-3 py-1.5 bg-slate-50 dark:bg-slate-700/50 rounded"
                    >
                      <span>{org.name}</span>
                      <span
                        className={
                          org.approvedCount >= org.quota
                            ? 'text-red-600 dark:text-red-400 font-medium'
                            : 'text-slate-500 dark:text-slate-400'
                        }
                      >
                        {org.approvedCount} / {org.quota} used
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Denial discount code */}
            <div>
              <h3 className="mb-2 flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-white">
                Denial Discount Code
                <FieldHelp
                  fieldKey="scholarships.denialDiscountPercent"
                  label="Denial Discount Code"
                />
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-3">
                When set, every applicant who is denied automatically gets a single-use discount
                code for this percent off registration. Leave blank to send plain denials with no
                code.
              </p>
              <div className="flex items-center gap-2">
                <input
                  id="scholarship-denial-discount"
                  type="number"
                  min={0}
                  max={100}
                  placeholder="e.g. 20"
                  value={denialDiscountPercent}
                  onChange={(e) => setDenialDiscountPercent(e.target.value)}
                  aria-describedby={fieldHelpDescribedById('scholarships.denialDiscountPercent')}
                  className="w-28 px-3 py-2 text-sm border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                />
                <span className="text-sm text-slate-600 dark:text-slate-400">% off</span>
                <button
                  onClick={handleSaveDenialDiscount}
                  disabled={isLoading}
                  className="px-3 py-2 bg-slate-800 hover:bg-slate-900 dark:bg-slate-600 dark:hover:bg-slate-500 disabled:bg-slate-400 text-white text-sm font-medium rounded-lg transition-colors"
                >
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Filters and Actions */}
        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-md p-6 mb-6 border border-slate-200 dark:border-slate-700">
          <div className="grid md:grid-cols-4 gap-4 mb-4">
            <div>
              <label
                htmlFor="scholarship-filter-status"
                className="mb-2 flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-white"
              >
                Status
                <FieldHelp fieldKey="scholarships.filterStatus" label="Status" />
              </label>
              <select
                id="scholarship-filter-status"
                value={currentFilters.status}
                onChange={(e) => handleFilterChange('status', e.target.value)}
                aria-describedby={fieldHelpDescribedById('scholarships.filterStatus')}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="APPROVED">Approved</option>
                <option value="DENIED">Denied</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="scholarship-filter-category"
                className="mb-2 flex items-center gap-1.5 text-sm font-medium text-slate-900 dark:text-white"
              >
                Category
                <FieldHelp fieldKey="scholarships.filterCategory" label="Category" />
              </label>
              <select
                id="scholarship-filter-category"
                value={currentFilters.category}
                onChange={(e) => handleFilterChange('category', e.target.value)}
                aria-describedby={fieldHelpDescribedById('scholarships.filterCategory')}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Categories</option>
                {Object.entries(CATEGORIES).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="scholarship-filter-location"
                className="mb-2 block text-sm font-medium text-slate-900 dark:text-white"
              >
                Lives in
              </label>
              <select
                id="scholarship-filter-location"
                value={currentFilters.location}
                onChange={(e) => handleFilterChange('location', e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="ALL">All locations</option>
                {SCHOLARSHIP_LOCATION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-900 dark:text-white mb-2">
                Sort By
              </label>
              <select
                value={currentFilters.sort}
                onChange={(e) => handleFilterChange('sort', e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="createdAt_desc">Newest First</option>
                <option value="createdAt_asc">Oldest First</option>
                <option value="firstName_asc">Name (A-Z)</option>
                <option value="firstName_desc">Name (Z-A)</option>
              </select>
            </div>
          </div>

          {/* Bulk Actions */}
          {selectedIds.size > 0 && (
            <div className="flex flex-wrap items-center gap-4 pt-4 border-t border-slate-200 dark:border-slate-700">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {selectedIds.size} selected
              </p>
              <label
                htmlFor="scholarship-bulk-ticket-type"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-300"
              >
                Ticket pool
                <FieldHelp
                  fieldKey="scholarships.bulkTicketType"
                  label="Ticket pool"
                />
              </label>
              <select
                id="scholarship-bulk-ticket-type"
                value={bulkTicketTypeId}
                onChange={(e) => setBulkTicketTypeId(e.target.value)}
                aria-describedby={fieldHelpDescribedById('scholarships.bulkTicketType')}
                className="px-3 py-2 text-sm border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="">Approve as… (ticket pool)</option>
                {ticketTypes.map((t) => (
                  <option key={t.id} value={t.id} disabled={t.available <= 0}>
                    {t.name} ({t.available} left)
                  </option>
                ))}
              </select>
              <button
                onClick={handleBulkApprove}
                disabled={isLoading}
                className="px-4 py-2 bg-green-600 hover:bg-green-700 disabled:bg-slate-400 text-white text-sm font-medium rounded-lg transition-colors"
              >
                Approve Selected
              </button>
              <button
                onClick={handleBulkDeny}
                disabled={isLoading}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white text-sm font-medium rounded-lg transition-colors"
              >
                Deny Selected
              </button>
            </div>
          )}
        </div>

        {/* Table */}
        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-md overflow-hidden border border-slate-200 dark:border-slate-700">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-100 dark:bg-slate-700 border-b border-slate-200 dark:border-slate-600">
                <tr>
                  <th className="px-6 py-3 text-left">
                    <input
                      type="checkbox"
                      checked={selectedIds.size === applications.length && applications.length > 0}
                      onChange={handleSelectAll}
                      className="rounded"
                    />
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    <button
                      onClick={() => handleSort('firstName')}
                      className="hover:text-slate-900 dark:hover:text-white"
                    >
                      Name
                    </button>
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Email
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Category
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Organization
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Lives in
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Affiliate Org
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Ticket Pool
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-slate-700 dark:text-slate-300 uppercase tracking-wider">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                {applications.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="px-6 py-10">
                      <EmptyState
                        size="sm"
                        className="border-slate-300 bg-transparent dark:border-slate-600"
                        title={
                          stats.total === 0
                            ? 'No scholarship applications yet'
                            : 'No applications match these filters'
                        }
                        description={
                          stats.total === 0
                            ? 'Applications appear here once people apply through the public form.'
                            : 'Try a different status or category filter.'
                        }
                      />
                    </td>
                  </tr>
                ) : (
                  applications.map((app) => {
                    const isExpanded = expandedIds.has(app.id);
                    const detailId = `scholarship-detail-panel-${app.id}`;
                    return (
                      <Fragment key={app.id}>
                        <tr
                          className={`hover:bg-slate-50 dark:hover:bg-slate-700/50 ${
                            isExpanded ? 'bg-slate-50 dark:bg-slate-700/30' : ''
                          }`}
                        >
                          <td className="px-6 py-4">
                            <input
                              type="checkbox"
                              checked={selectedIds.has(app.id)}
                              onChange={() => handleSelectOne(app.id)}
                              className="rounded"
                            />
                          </td>
                          <td className="px-6 py-4 text-sm font-medium text-slate-900 dark:text-white">
                            <button
                              type="button"
                              onClick={() => toggleExpanded(app.id)}
                              aria-expanded={isExpanded}
                              aria-controls={detailId}
                              className="inline-flex items-center gap-1.5 text-left hover:text-blue-600 dark:hover:text-blue-400"
                            >
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 shrink-0" aria-hidden={true} />
                              ) : (
                                <ChevronRight className="h-4 w-4 shrink-0" aria-hidden={true} />
                              )}
                              <span>
                                {app.firstName} {app.lastName}
                              </span>
                            </button>
                          </td>
                          <td className="px-6 py-4 text-sm text-slate-600 dark:text-slate-400">
                            {app.email}
                          </td>
                          <td className="px-6 py-4 text-sm text-slate-600 dark:text-slate-400">
                            {CATEGORIES[app.category as keyof typeof CATEGORIES] || app.category}
                          </td>
                          <td className="px-6 py-4 text-sm text-slate-600 dark:text-slate-400">
                            {app.organization}
                          </td>
                          <td className="px-6 py-4 text-sm text-slate-600 dark:text-slate-400">
                            {app.homeState
                              ? app.homeState === OUTSIDE_US
                                ? 'Outside US'
                                : app.homeState
                              : '—'}
                          </td>
                          <td className="px-6 py-4 text-sm">
                            {app.status === 'PENDING' ? (
                              <select
                                value={rowAffiliateId[app.id] ?? app.affiliateOrganizationId ?? ''}
                                onChange={(e) => handleAffiliateChange(app.id, e.target.value)}
                                className="px-2 py-1 text-xs border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                              >
                                <option value="">None</option>
                                {orgs.map((org) => (
                                  <option key={org.id} value={org.id}>
                                    {org.name}
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-slate-600 dark:text-slate-400">
                                {orgName(app.affiliateOrganizationId)}
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-4 text-sm">
                            {app.status === 'PENDING' ? (
                              <select
                                value={rowTicketTypeId[app.id] ?? ''}
                                onChange={(e) =>
                                  setRowTicketTypeId((prev) => ({
                                    ...prev,
                                    [app.id]: e.target.value,
                                  }))
                                }
                                className="px-2 py-1 text-xs border border-slate-300 dark:border-slate-600 rounded bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
                              >
                                <option value="">Select…</option>
                                {ticketTypes.map((t) => (
                                  <option key={t.id} value={t.id} disabled={t.available <= 0}>
                                    {t.name} ({t.available} left)
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-slate-600 dark:text-slate-400">
                                {ticketPoolName(app.approvedTicketTypeId)}
                              </span>
                            )}
                          </td>
                          <td className="px-6 py-4 text-sm">
                            <span
                              className={`px-3 py-1 rounded-full text-xs font-medium ${
                                STATUS_COLORS[app.status as keyof typeof STATUS_COLORS] ||
                                'bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-slate-200'
                              }`}
                            >
                              {app.status}
                            </span>
                            {app.status === 'DENIED' && app.discountCodeId && (
                              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                                Discount code sent
                              </p>
                            )}
                          </td>
                          <td className="px-6 py-4 text-sm">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => toggleExpanded(app.id)}
                                aria-expanded={isExpanded}
                                aria-controls={detailId}
                                className="px-3 py-1 border border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 text-xs font-medium rounded transition-colors"
                              >
                                {isExpanded ? 'Hide' : 'View'}
                              </button>
                              {app.status === 'PENDING' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleStatusUpdate(app.id, 'APPROVED')}
                                    disabled={isLoading || !rowTicketTypeId[app.id]}
                                    title={
                                      !rowTicketTypeId[app.id]
                                        ? 'Pick a ticket pool first'
                                        : undefined
                                    }
                                    className="px-3 py-1 bg-green-600 hover:bg-green-700 disabled:bg-slate-400 text-white text-xs font-medium rounded transition-colors"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleStatusUpdate(app.id, 'DENIED')}
                                    disabled={isLoading}
                                    className="px-3 py-1 bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white text-xs font-medium rounded transition-colors"
                                  >
                                    Deny
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-slate-50/80 dark:bg-slate-900/40">
                            <td colSpan={10} className="px-6 py-4" id={detailId}>
                              <div className="rounded-lg border border-slate-200 dark:border-slate-600 bg-slate-100/60 dark:bg-slate-800/60 p-4">
                                <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                                  Application details
                                </p>
                                <ScholarshipApplicationDetail app={app} />
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="mt-6 flex items-center justify-center gap-2">
            {currentPage > 1 && (
              <button
                onClick={() => {
                  const params = new URLSearchParams(searchParams.toString());
                  params.set('page', String(currentPage - 1));
                  router.push(`?${params.toString()}`);
                }}
                className="px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                Previous
              </button>
            )}

            <div className="flex items-center gap-1">
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) => (
                <button
                  key={pageNum}
                  onClick={() => {
                    const params = new URLSearchParams(searchParams.toString());
                    params.set('page', String(pageNum));
                    router.push(`?${params.toString()}`);
                  }}
                  className={`px-3 py-2 rounded-lg transition-colors ${
                    pageNum === currentPage
                      ? 'bg-blue-600 text-white'
                      : 'border border-slate-300 dark:border-slate-600 text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-700'
                  }`}
                >
                  {pageNum}
                </button>
              ))}
            </div>

            {currentPage < totalPages && (
              <button
                onClick={() => {
                  const params = new URLSearchParams(searchParams.toString());
                  params.set('page', String(currentPage + 1));
                  router.push(`?${params.toString()}`);
                }}
                className="px-4 py-2 border border-slate-300 dark:border-slate-600 rounded-lg text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
              >
                Next
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
