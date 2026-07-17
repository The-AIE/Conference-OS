'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { updateScholarshipStatus, bulkUpdateStatus } from '@/app/(public)/events/[eventSlug]/scholarships/actions';

interface ScholarshipApplication {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  organization: string | null;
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
  eventId: string;
  updatedAt: Date;
}

interface Stats {
  pending: number;
  approved: number;
  denied: number;
  total: number;
}

interface ScholarshipManagementClientProps {
  eventId: string;
  eventName: string;
  applications: ScholarshipApplication[];
  totalCount: number;
  pageSize: number;
  currentPage: number;
  stats: Stats;
  currentFilters: {
    status: string;
    category: string;
    sort: string;
  };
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

export default function ScholarshipManagementClient({
  eventId,
  eventName,
  applications,
  totalCount,
  pageSize,
  currentPage,
  stats,
  currentFilters,
}: ScholarshipManagementClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const totalPages = Math.ceil(totalCount / pageSize);

  const handleFilterChange = (key: string, value: string) => {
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

  const handleStatusUpdate = async (id: string, status: 'APPROVED' | 'DENIED') => {
    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const result = await updateScholarshipStatus(id, status);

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

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    const result = await bulkUpdateStatus(Array.from(selectedIds), 'APPROVED');

    if (result.success) {
      setSuccess(`${result.updatedCount} applications approved`);
      router.refresh();
      setSelectedIds(new Set());
    } else {
      setError(result.error || 'Failed to approve applications');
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
      setSuccess(`${result.updatedCount} applications denied`);
      router.refresh();
      setSelectedIds(new Set());
    } else {
      setError(result.error || 'Failed to deny applications');
    }

    setIsLoading(false);
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-white dark:from-slate-950 dark:to-slate-900 py-12 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="mb-8">
          <h1 className="text-3xl font-bold text-slate-900 dark:text-white mb-2">
            Scholarship Management
          </h1>
          <p className="text-slate-600 dark:text-slate-400">
            Manage scholarship applications for {eventName}
          </p>
        </div>

        {/* Stats */}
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

        {/* Alerts */}
        {error && (
          <div className="mb-6 p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-900 rounded-lg">
            <p className="text-red-700 dark:text-red-200 text-sm font-medium">{error}</p>
          </div>
        )}

        {success && (
          <div className="mb-6 p-4 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-900 rounded-lg">
            <p className="text-green-700 dark:text-green-200 text-sm font-medium">{success}</p>
          </div>
        )}

        {/* Filters and Actions */}
        <div className="bg-white dark:bg-slate-800 rounded-lg shadow-md p-6 mb-6 border border-slate-200 dark:border-slate-700">
          <div className="grid md:grid-cols-3 gap-4 mb-4">
            <div>
              <label className="block text-sm font-medium text-slate-900 dark:text-white mb-2">
                Status
              </label>
              <select
                value={currentFilters.status}
                onChange={(e) => handleFilterChange('status', e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-slate-900 dark:text-white"
              >
                <option value="ALL">All Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="APPROVED">Approved</option>
                <option value="DENIED">Denied</option>
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-900 dark:text-white mb-2">
                Category
              </label>
              <select
                value={currentFilters.category}
                onChange={(e) => handleFilterChange('category', e.target.value)}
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
              <label className="block text-sm font-medium text-slate-900 dark:text-white mb-2">
                Sort By
              </label>
              <select
                value={currentFilters.sort}
                onChange={(e) => {
                  const [field, dir] = e.target.value.split('_');
                  handleSort(field);
                }}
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
            <div className="flex items-center gap-4 pt-4 border-t border-slate-200 dark:border-slate-700">
              <p className="text-sm text-slate-600 dark:text-slate-400">
                {selectedIds.size} selected
              </p>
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
                    <td colSpan={7} className="px-6 py-8 text-center text-slate-600 dark:text-slate-400">
                      No applications found
                    </td>
                  </tr>
                ) : (
                  applications.map((app) => (
                    <tr key={app.id} className="hover:bg-slate-50 dark:hover:bg-slate-700/50">
                      <td className="px-6 py-4">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(app.id)}
                          onChange={() => handleSelectOne(app.id)}
                          className="rounded"
                        />
                      </td>
                      <td className="px-6 py-4 text-sm font-medium text-slate-900 dark:text-white">
                        {app.firstName} {app.lastName}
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
                      <td className="px-6 py-4 text-sm">
                        <span
                          className={`px-3 py-1 rounded-full text-xs font-medium ${
                            STATUS_COLORS[app.status as keyof typeof STATUS_COLORS] ||
                            'bg-slate-100 dark:bg-slate-700 text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {app.status}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-sm space-x-2">
                        {app.status === 'PENDING' && (
                          <>
                            <button
                              onClick={() => handleStatusUpdate(app.id, 'APPROVED')}
                              disabled={isLoading}
                              className="px-3 py-1 bg-green-600 hover:bg-green-700 disabled:bg-slate-400 text-white text-xs font-medium rounded transition-colors"
                            >
                              Approve
                            </button>
                            <button
                              onClick={() => handleStatusUpdate(app.id, 'DENIED')}
                              disabled={isLoading}
                              className="px-3 py-1 bg-red-600 hover:bg-red-700 disabled:bg-slate-400 text-white text-xs font-medium rounded transition-colors"
                            >
                              Deny
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))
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
