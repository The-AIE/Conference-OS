'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState } from 'react';
import { ChevronDown, Filter, Download, Mail } from 'lucide-react';
import { updateCfpSubmissionStatus } from '@/app/(public)/events/[eventSlug]/cfp/actions';
import Link from 'next/link';

interface CfpSubmissionWithScores {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  talkTitle: string;
  talkFormat: string;
  talkLevel: string;
  status: string;
  createdAt: Date;
  scores: {
    id: string;
    relevance: number;
    clarity: number;
    speakerCred: number;
    overall: number;
  }[];
}

interface CfpManagementClientProps {
  slug: string;
  submissions: CfpSubmissionWithScores[];
}

export default function CfpManagementClient({
  slug,
  submissions,
}: CfpManagementClientProps) {
  // Optimistic status updates keyed by submission id — merged into the
  // server-provided `submissions` prop rather than forked into separate
  // state, so filtering/sorting always derives from one source.
  const [statusOverrides, setStatusOverrides] = useState<Record<string, string>>({});
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<string>('date');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedSubmissions, setSelectedSubmissions] = useState<Set<string>>(
    new Set()
  );

  const statusOptions = [
    'ALL',
    'SUBMITTED',
    'UNDER_REVIEW',
    'ACCEPTED',
    'DECLINED',
    'WAITLISTED',
    'WITHDRAWN',
    'CONFIRMED',
    'NO_SHOW',
  ];

  const effectiveSubmissions = useMemo(
    () =>
      submissions.map((sub) =>
        statusOverrides[sub.id] ? { ...sub, status: statusOverrides[sub.id] } : sub
      ),
    [submissions, statusOverrides]
  );

  const filteredSubmissions = useMemo(() => {
    let filtered = [...effectiveSubmissions];

    if (statusFilter !== 'ALL') {
      filtered = filtered.filter((sub) => sub.status === statusFilter);
    }

    filtered.sort((a, b) => {
      if (sortBy === 'date') {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      } else if (sortBy === 'score') {
        const scoreA =
          a.scores.length > 0
            ? a.scores.reduce((sum, s) => sum + s.overall, 0) / a.scores.length
            : 0;
        const scoreB =
          b.scores.length > 0
            ? b.scores.reduce((sum, s) => sum + s.overall, 0) / b.scores.length
            : 0;
        return scoreB - scoreA;
      } else if (sortBy === 'name') {
        return `${a.firstName} ${a.lastName}`.localeCompare(
          `${b.firstName} ${b.lastName}`
        );
      }
      return 0;
    });

    return filtered;
  }, [effectiveSubmissions, statusFilter, sortBy]);

  const getAverageScore = (scores: CfpSubmissionWithScores['scores']) => {
    if (scores.length === 0) return null;
    const average =
      scores.reduce((sum, s) => sum + s.overall, 0) / scores.length;
    return average.toFixed(1);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'ACCEPTED':
        return 'bg-green-100 text-green-800';
      case 'DECLINED':
        return 'bg-red-100 text-red-800';
      case 'WAITLISTED':
        return 'bg-yellow-100 text-yellow-800';
      case 'WITHDRAWN':
        return 'bg-gray-100 text-gray-800';
      case 'CONFIRMED':
        return 'bg-blue-100 text-blue-800';
      case 'NO_SHOW':
        return 'bg-orange-100 text-orange-800';
      case 'UNDER_REVIEW':
        return 'bg-purple-100 text-purple-800';
      default:
        return 'bg-gray-100 text-gray-800';
    }
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedSubmissions(new Set(filteredSubmissions.map((s) => s.id)));
    } else {
      setSelectedSubmissions(new Set());
    }
  };

  const handleSelectSubmission = (id: string) => {
    const newSelected = new Set(selectedSubmissions);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedSubmissions(newSelected);
  };

  const handleStatusChange = async (submissionId: string, newStatus: string) => {
    try {
      const result = await updateCfpSubmissionStatus(submissionId, newStatus);
      if (result.success) {
        // Update local state
        setStatusOverrides((prev) => ({ ...prev, [submissionId]: newStatus }));
      }
    } catch (error) {
      console.error('Error updating status:', error);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-white">CFP Submissions</h1>
          <p className="text-gray-400 mt-2">
            {filteredSubmissions.length} submission
            {filteredSubmissions.length !== 1 ? 's' : ''}
          </p>
        </div>
        <div className="flex gap-2">
          <button className="inline-flex items-center gap-2 px-4 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg transition-colors">
            <Download className="h-4 w-4" />
            Export
          </button>
          <Link
            href={`/organizer/events/${slug}/cfp/review`}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg transition-colors"
          >
            Review Queue
          </Link>
        </div>
      </div>

      {/* Filters */}
      <div className="flex gap-4 flex-wrap bg-gray-800 p-4 rounded-lg">
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-gray-400" />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 hover:border-gray-500"
          >
            {statusOptions.map((status) => (
              <option key={status} value={status}>
                {status === 'ALL' ? 'All Statuses' : status.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
        </div>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          className="bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 hover:border-gray-500"
        >
          <option value="date">Sort by Date</option>
          <option value="score">Sort by Score</option>
          <option value="name">Sort by Name</option>
        </select>
      </div>

      {/* Table */}
      <div className="overflow-x-auto bg-gray-800 rounded-lg border border-gray-700">
        <table className="w-full">
          <thead className="border-b border-gray-700 bg-gray-900">
            <tr>
              <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">
                <input
                  type="checkbox"
                  checked={selectedSubmissions.size === filteredSubmissions.length}
                  onChange={(e) => handleSelectAll(e.target.checked)}
                  className="rounded"
                />
              </th>
              <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">
                Speaker
              </th>
              <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">
                Talk Title
              </th>
              <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">
                Format
              </th>
              <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">
                Status
              </th>
              <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">
                Score
              </th>
              <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-700">
            {filteredSubmissions.map((submission) => (
              <tr
                key={submission.id}
                className="hover:bg-gray-700 transition-colors"
              >
                <td className="px-6 py-4">
                  <input
                    type="checkbox"
                    checked={selectedSubmissions.has(submission.id)}
                    onChange={() => handleSelectSubmission(submission.id)}
                    className="rounded"
                  />
                </td>
                <td className="px-6 py-4">
                  <div className="text-sm">
                    <p className="font-medium text-white">
                      {submission.firstName} {submission.lastName}
                    </p>
                    <p className="text-gray-400">{submission.email}</p>
                  </div>
                </td>
                <td className="px-6 py-4">
                  <p className="text-sm text-white max-w-xs truncate">
                    {submission.talkTitle}
                  </p>
                </td>
                <td className="px-6 py-4">
                  <span className="inline-block px-2 py-1 text-xs font-medium bg-gray-700 text-gray-300 rounded">
                    {submission.talkFormat}
                  </span>
                </td>
                <td className="px-6 py-4">
                  <div className="relative group">
                    <button
                      className={`px-3 py-1 text-xs font-medium rounded transition-colors ${getStatusColor(
                        submission.status
                      )}`}
                    >
                      {submission.status.replace(/_/g, ' ')}
                      <ChevronDown className="inline h-3 w-3 ml-1" />
                    </button>
                    <div className="hidden group-hover:block absolute top-full left-0 mt-1 bg-gray-700 border border-gray-600 rounded-lg shadow-lg z-10 min-w-40">
                      {statusOptions
                        .filter((s) => s !== 'ALL')
                        .map((status) => (
                          <button
                            key={status}
                            onClick={() =>
                              handleStatusChange(submission.id, status)
                            }
                            className="block w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-gray-600 first:rounded-t-lg last:rounded-b-lg transition-colors"
                          >
                            {status.replace(/_/g, ' ')}
                          </button>
                        ))}
                    </div>
                  </div>
                </td>
                <td className="px-6 py-4">
                  {submission.scores.length > 0 ? (
                    <div className="text-sm">
                      <p className="font-medium text-white">
                        {getAverageScore(submission.scores)}
                      </p>
                      <p className="text-gray-400 text-xs">
                        {submission.scores.length} reviewer
                        {submission.scores.length !== 1 ? 's' : ''}
                      </p>
                    </div>
                  ) : (
                    <p className="text-sm text-gray-400">No scores yet</p>
                  )}
                </td>
                <td className="px-6 py-4">
                  <div className="flex gap-2">
                    <button
                      onClick={() =>
                        setExpandedId(
                          expandedId === submission.id ? null : submission.id
                        )
                      }
                      className="px-2 py-1 text-xs font-medium bg-gray-700 hover:bg-gray-600 text-gray-300 rounded transition-colors"
                    >
                      Details
                    </button>
                    <a
                      href={`mailto:${submission.email}`}
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium bg-gray-700 hover:bg-gray-600 text-gray-300 rounded transition-colors"
                    >
                      <Mail className="h-3 w-3" />
                      Email
                    </a>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {filteredSubmissions.length === 0 && (
        <div className="text-center py-12">
          <p className="text-gray-400">No submissions found</p>
        </div>
      )}
    </div>
  );
}
