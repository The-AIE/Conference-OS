'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { captureClientError } from "@/lib/client-errors";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ChevronDown, Filter, Download, Mail } from 'lucide-react';
import { toast } from 'sonner';
import {
  addCfpSubmissionNote,
  bulkUpdateCfpSubmissionStatus,
  clearCfpRecusal,
  updateCfpSubmissionStatus,
} from '@/app/(public)/events/[eventSlug]/cfp/actions';
import { escapeCsvField } from '@/lib/reports/csv';
import type { CfpCommunicationSettingsInput } from '@/lib/cfp-templates';
import Link from 'next/link';
import { EmptyState, StatusBanner } from '@/components/organizer';
import { ReviewersSection, type CfpReviewerRow } from './reviewers-section';
import { CfpCoPresentersDetail, type CfpCoPresenterRow } from './cfp-co-presenters-detail';
import { CfpCommunicationSettings } from './cfp-communication-settings';

export interface CfpScoreAggregate {
  id: string;
  reviewerClerkId?: string;
  relevance: number;
  clarity: number;
  speakerCred: number;
  overall: number;
  notes?: string | null;
  createdAt?: Date | string;
}

/** Active COI recusal visible to organizers (peer-blind reviewers never see this). */
export interface CfpRecusalRow {
  id: string;
  reviewerClerkId: string;
  reason?: string | null;
  recusedAt: string;
}

export interface CfpOrganizerNoteRow {
  id: string;
  authorClerkId: string;
  authorName: string;
  stage: string;
  body: string;
  createdAt: string;
}

export interface CfpSubmissionWithScores {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  bio: string;
  organization: string | null;
  jobTitle: string | null;
  linkedinUrl: string | null;
  xHandle: string | null;
  websiteUrl: string | null;
  talkTitle: string;
  talkAbstract: string;
  talkFormat: string;
  talkLevel: string;
  trackPreference: string | null;
  slidesUrl?: string | null;
  videoUrl?: string | null;
  speakerNotes: string | null;
  /** #723: named by the submitter; absent or empty for a solo proposal. */
  coPresenters?: CfpCoPresenterRow[];
  travelNeeds: boolean;
  travelDetails: string | null;
  avNeeds: string | null;
  shirtSize: string | null;
  status: string;
  createdAt: Date | string;
  /** Scores already filtered to exclude recused reviewers. */
  scores: CfpScoreAggregate[];
  /** Active recusals for organizer visibility (optional reason). */
  recusals?: CfpRecusalRow[];
  /** Append-only, stage-stamped organizer notes. */
  organizerNotes?: CfpOrganizerNoteRow[];
}

interface CfpManagementClientProps {
  slug: string;
  eventId: string;
  submissions: CfpSubmissionWithScores[];
  reviewers: CfpReviewerRow[];
  communicationSettings: CfpCommunicationSettingsInput;
  readOnly?: boolean;
  /** Carry the server's offset page so the client preserves pagination state. */
  page?: number;
  pageSize?: number;
  total?: number;
}

const STATUS_OPTIONS = [
  'ALL',
  'SUBMITTED',
  'UNDER_REVIEW',
  'ACCEPTED',
  'DECLINED',
  'WAITLISTED',
  'WITHDRAWN',
  'CONFIRMED',
  'NO_SHOW',
] as const;

const MUTABLE_STATUSES = STATUS_OPTIONS.filter((s) => s !== 'ALL');

const CSV_COLUMNS: { key: string; label: string; value: (s: CfpSubmissionWithScores) => string }[] = [
  { key: 'firstName', label: 'First Name', value: (s) => s.firstName },
  { key: 'lastName', label: 'Last Name', value: (s) => s.lastName },
  { key: 'email', label: 'Email', value: (s) => s.email },
  { key: 'organization', label: 'Organization', value: (s) => s.organization ?? '' },
  { key: 'jobTitle', label: 'Job Title', value: (s) => s.jobTitle ?? '' },
  { key: 'talkTitle', label: 'Talk Title', value: (s) => s.talkTitle },
  { key: 'talkAbstract', label: 'Abstract', value: (s) => s.talkAbstract },
  { key: 'talkFormat', label: 'Format', value: (s) => s.talkFormat },
  { key: 'talkLevel', label: 'Level', value: (s) => s.talkLevel },
  { key: 'trackPreference', label: 'Track Preference', value: (s) => s.trackPreference ?? '' },
  { key: 'status', label: 'Status', value: (s) => s.status },
  {
    key: 'avgScore',
    label: 'Avg Score',
    value: (s) => {
      const average = averageOverallScore(s.scores);
      return average === null ? '' : average.toFixed(1);
    },
  },
  {
    key: 'reviewerCount',
    label: 'Reviewer Count',
    value: (s) => String(s.scores.length),
  },
  {
    key: 'createdAt',
    label: 'Submitted At',
    value: (s) => {
      try {
        return new Date(s.createdAt).toISOString();
      } catch {
        return String(s.createdAt);
      }
    },
  },
  { key: 'linkedinUrl', label: 'LinkedIn', value: (s) => s.linkedinUrl ?? '' },
  { key: 'xHandle', label: 'X Handle', value: (s) => s.xHandle ?? '' },
  { key: 'websiteUrl', label: 'Website', value: (s) => s.websiteUrl ?? '' },
];

/** Build a CSV string for CFP submissions (RFC-4180-ish via escapeCsvField). */
export function buildCfpSubmissionsCsv(subs: CfpSubmissionWithScores[]): string {
  const header = CSV_COLUMNS.map((c) => escapeCsvField(c.label)).join(',');
  const rows = subs.map((sub) =>
    CSV_COLUMNS.map((c) => escapeCsvField(c.value(sub))).join(',')
  );
  return `\uFEFF${[header, ...rows].join('\r\n')}`;
}

function downloadCfpCsv(subs: CfpSubmissionWithScores[], slug: string, suffix = 'cfp-submissions') {
  const csv = buildCfpSubmissionsCsv(subs);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${slug}-${suffix}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

/** Average overall score across reviewers (null when none). */
export function averageOverallScore(
  scores: CfpScoreAggregate[]
): number | null {
  if (!scores.length) return null;
  const sum = scores.reduce((acc, s) => acc + s.overall, 0);
  return sum / scores.length;
}

export function CfpSubmissionDetail({
  submission,
  readOnly = false,
  onRecusalCleared,
}: {
  submission: CfpSubmissionWithScores;
  readOnly?: boolean;
  onRecusalCleared?: (submissionId: string, recusalId: string) => void;
}) {
  const [clearingId, setClearingId] = useState<string | null>(null);
  const [notes, setNotes] = useState<CfpOrganizerNoteRow[]>(
    submission.organizerNotes ?? []
  );
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const submittedAt = (() => {
    try {
      return new Date(submission.createdAt).toLocaleString();
    } catch {
      return String(submission.createdAt);
    }
  })();

  const avgOverall = averageOverallScore(submission.scores);

  const handleClearRecusal = async (recusal: CfpRecusalRow) => {
    if (readOnly) return;
    setClearingId(recusal.id);
    try {
      const result = await clearCfpRecusal(
        submission.id,
        recusal.reviewerClerkId,
        'Cleared by organizer'
      );
      if (!result.success) {
        toast.error(result.error || 'Failed to clear recusal');
        return;
      }
      toast.success('Recusal cleared — reviewer can score again');
      onRecusalCleared?.(submission.id, recusal.id);
    } catch {
      toast.error('Failed to clear recusal');
    } finally {
      setClearingId(null);
    }
  };

  const handleAddNote = async () => {
    const body = noteDraft.trim();
    if (!body || readOnly || savingNote) return;
    setSavingNote(true);
    try {
      const result = await addCfpSubmissionNote(submission.id, body);
      if (!result.success || !result.data) {
        toast.error(result.error || 'Failed to add organizer note');
        return;
      }
      setNotes((current) => [...current, result.data!]);
      setNoteDraft('');
      toast.success('Organizer note added');
    } catch {
      toast.error('Failed to add organizer note');
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <div
      className="space-y-4 text-sm text-gray-300"
      data-testid={`cfp-detail-${submission.id}`}
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <DetailField label="Speaker" value={`${submission.firstName} ${submission.lastName}`} />
        <DetailField label="Email" value={submission.email} />
        <DetailField label="Organization" value={submission.organization} />
        <DetailField label="Job title" value={submission.jobTitle} />
        <DetailField label="Format" value={submission.talkFormat} />
        <DetailField label="Level" value={submission.talkLevel.replace(/_/g, ' ')} />
        <DetailField label="Track preference" value={submission.trackPreference} />
        <DetailField label="Submitted" value={submittedAt} />
        <DetailField
          label="Travel needs"
          value={
            submission.travelNeeds
              ? submission.travelDetails || 'Yes'
              : 'No'
          }
        />
        <DetailField label="A/V needs" value={submission.avNeeds} />
        <DetailField label="Shirt size" value={submission.shirtSize} />
        <DetailField
          label="LinkedIn"
          value={
            submission.linkedinUrl ? (
              <a
                href={submission.linkedinUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-400 underline break-all"
              >
                {submission.linkedinUrl}
              </a>
            ) : null
          }
        />
        <DetailField
          label="X / Twitter"
          value={
            submission.xHandle
              ? `@${submission.xHandle.replace(/^@/, '')}`
              : null
          }
        />
        <DetailField
          label="Website"
          value={
            submission.websiteUrl ? (
              <a
                href={submission.websiteUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-400 underline break-all"
              >
                {submission.websiteUrl}
              </a>
            ) : null
          }
        />
      </div>

      <DetailEssay label="Talk title" value={submission.talkTitle} />
      <DetailEssay label="Abstract" value={submission.talkAbstract} />
      <DetailEssay label="Bio" value={submission.bio} />
      <DetailEssay label="Speaker notes" value={submission.speakerNotes} />
      <CfpCoPresentersDetail submissionId={submission.id} coPresenters={submission.coPresenters} />

      <section
        className="space-y-3 rounded-md border border-gray-600 bg-gray-900/50 p-4"
        data-testid={`cfp-organizer-notes-${submission.id}`}
      >
        <div>
          <h3 className="text-sm font-semibold text-white">Organizer notes</h3>
          <p className="mt-1 text-xs text-gray-500">
            Each note records its author, time, and the submission stage when it was added.
          </p>
        </div>
        {notes.length ? (
          <ol className="space-y-2">
            {notes.map((note) => (
              <li key={note.id} className="rounded border border-gray-700 bg-gray-800/70 px-3 py-2">
                <div className="flex flex-wrap gap-x-2 text-xs text-gray-400">
                  <span className="font-medium text-gray-200">{note.authorName}</span>
                  <span>
                    {note.stage === 'SUBMITTED'
                      ? 'RECEIVED'
                      : note.stage.replace(/_/g, ' ')}
                  </span>
                  <time dateTime={note.createdAt}>
                    {new Date(note.createdAt).toLocaleString()}
                  </time>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-sm text-gray-200">{note.body}</p>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-gray-500">No organizer notes yet.</p>
        )}
        {!readOnly ? (
          <div className="space-y-2">
            <textarea
              value={noteDraft}
              onChange={(event) => setNoteDraft(event.target.value)}
              maxLength={4000}
              rows={3}
              placeholder="Add a note for the organizing team…"
              className="w-full rounded border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white"
              data-testid={`cfp-note-input-${submission.id}`}
            />
            <button
              type="button"
              onClick={handleAddNote}
              disabled={!noteDraft.trim() || savingNote}
              className="rounded bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {savingNote ? 'Adding…' : 'Add organizer note'}
            </button>
          </div>
        ) : null}
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <DetailField
          label="Past talk recording"
          value={
            submission.videoUrl ? (
              <a
                href={submission.videoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-400 underline break-all"
              >
                {submission.videoUrl}
              </a>
            ) : (
              <span className="text-gray-500">New speaker / not provided</span>
            )
          }
        />
        <DetailField
          label="Past slides"
          value={
            submission.slidesUrl ? (
              <a
                href={submission.slidesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-400 underline break-all"
              >
                {submission.slidesUrl}
              </a>
            ) : null
          }
        />
      </div>

      {/* Organizer-only aggregate: avg overall, count, and individual reviews */}
      <div
        className="rounded-md border border-gray-600 bg-gray-900/50 p-4 space-y-3"
        data-testid={`cfp-score-aggregate-${submission.id}`}
      >
        <div className="flex flex-wrap items-baseline gap-4">
          <h3 className="text-sm font-semibold text-white">Review scores</h3>
          {avgOverall !== null ? (
            <>
              <p className="text-sm text-gray-300">
                Avg overall:{' '}
                <span className="font-semibold text-white">
                  {avgOverall.toFixed(1)}
                </span>
                /5
              </p>
              <p className="text-sm text-gray-400">
                {submission.scores.length} reviewer
                {submission.scores.length === 1 ? '' : 's'}
              </p>
            </>
          ) : (
            <p className="text-sm text-gray-500">No scores yet</p>
          )}
        </div>
        {submission.scores.length > 0 && (
          <ul className="space-y-2">
            {submission.scores.map((sc, idx) => (
              <li
                key={sc.id}
                className="rounded border border-gray-700 bg-gray-800/60 px-3 py-2"
                data-testid={`cfp-score-row-${sc.id}`}
              >
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-300">
                  <span className="font-medium text-gray-200">
                    Reviewer {idx + 1}
                    {sc.reviewerClerkId
                      ? ` · …${sc.reviewerClerkId.slice(-6)}`
                      : ''}
                  </span>
                  <span>Overall {sc.overall}/5</span>
                  <span>Relevance {sc.relevance}</span>
                  <span>Clarity {sc.clarity}</span>
                  <span>Speaker cred {sc.speakerCred}</span>
                </div>
                {sc.notes ? (
                  <p className="mt-1 text-sm text-gray-400 whitespace-pre-wrap">
                    {sc.notes}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-gray-500">No notes</p>
                )}
              </li>
            ))}
          </ul>
        )}

        {(submission.recusals?.length ?? 0) > 0 && (
          <div
            className="mt-2 rounded border border-amber-700/50 bg-amber-950/30 px-3 py-2"
            data-testid={`cfp-recusals-${submission.id}`}
          >
            <p className="text-xs font-semibold uppercase tracking-wide text-amber-200/90">
              COI recusals ({submission.recusals!.length})
            </p>
            <ul className="mt-2 space-y-2">
              {submission.recusals!.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-2 text-xs text-amber-100/90"
                  data-testid={`cfp-recusal-row-${r.id}`}
                >
                  <div>
                    <span className="font-medium">
                      Reviewer …{r.reviewerClerkId.slice(-6)}
                    </span>
                    {r.reason ? (
                      <span className="text-amber-100/70"> — {r.reason}</span>
                    ) : (
                      <span className="text-amber-100/50">
                        {' '}
                        — no reason given
                      </span>
                    )}
                    {r.recusedAt ? (
                      <span className="ml-2 text-amber-100/40">
                        {(() => {
                          try {
                            return new Date(r.recusedAt).toLocaleString();
                          } catch {
                            return r.recusedAt;
                          }
                        })()}
                      </span>
                    ) : null}
                  </div>
                  {!readOnly ? (
                    <button
                      type="button"
                      onClick={() => handleClearRecusal(r)}
                      disabled={clearingId === r.id}
                      className="rounded border border-amber-600/60 px-2 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-900/50 disabled:opacity-50"
                      data-testid={`cfp-clear-recusal-${r.id}`}
                    >
                      {clearingId === r.id ? 'Clearing…' : 'Clear recusal'}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        )}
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
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
        {label}
      </p>
      <div className="mt-1 text-white break-words">
        {empty ? <span className="text-gray-500">—</span> : value}
      </div>
    </div>
  );
}

function DetailEssay({
  label,
  value,
}: {
  label: string;
  value: string | null | undefined;
}) {
  const empty = !value || value.trim() === '';
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-gray-500">
        {label}
      </p>
      <div className="mt-1 whitespace-pre-wrap rounded-md border border-gray-600 bg-gray-900/40 px-3 py-2 text-white">
        {empty ? <span className="text-gray-500">—</span> : value}
      </div>
    </div>
  );
}

export default function CfpManagementClient({
  slug,
  eventId,
  submissions,
  reviewers,
  communicationSettings,
  readOnly = false,
  page = 1,
  pageSize = 100,
  total,
}: CfpManagementClientProps) {
  const submissionTotal = total ?? submissions.length;
  const totalPages = Math.max(1, Math.ceil(submissionTotal / pageSize));
  // Optimistic status updates keyed by submission id — merged into the
  // server-provided `submissions` prop rather than forked into separate
  // state, so filtering/sorting always derives from one source.
  const [statusOverrides, setStatusOverrides] = useState<Record<string, string>>({});
  /** Cleared recusal ids per submission — hide until next server refresh. */
  const [clearedRecusalIds, setClearedRecusalIds] = useState<
    Record<string, Set<string>>
  >({});
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sortBy, setSortBy] = useState<string>('date');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedSubmissions, setSelectedSubmissions] = useState<Set<string>>(
    new Set()
  );
  const [openStatusMenuId, setOpenStatusMenuId] = useState<string | null>(null);
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [bulkStatus, setBulkStatus] = useState<string>('UNDER_REVIEW');
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [banner, setBanner] = useState<{
    type: 'success' | 'error' | 'info';
    message: string;
  } | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const statusMenuRef = useRef<HTMLDivElement | null>(null);

  const handleRecusalCleared = useCallback(
    (submissionId: string, recusalId: string) => {
      setClearedRecusalIds((prev) => {
        const next = new Set(prev[submissionId] ?? []);
        next.add(recusalId);
        return { ...prev, [submissionId]: next };
      });
    },
    []
  );

  const effectiveSubmissions = useMemo(
    () =>
      submissions.map((sub) => {
        const withStatus = statusOverrides[sub.id]
          ? { ...sub, status: statusOverrides[sub.id] }
          : sub;
        const cleared = clearedRecusalIds[sub.id];
        if (!cleared?.size || !withStatus.recusals?.length) return withStatus;
        return {
          ...withStatus,
          recusals: withStatus.recusals.filter((r) => !cleared.has(r.id)),
        };
      }),
    [submissions, statusOverrides, clearedRecusalIds]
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
        const scoreA = averageOverallScore(a.scores) ?? 0;
        const scoreB = averageOverallScore(b.scores) ?? 0;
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

  const closeStatusMenu = useCallback(() => setOpenStatusMenuId(null), []);

  useEffect(() => {
    if (!openStatusMenuId) return;

    const onPointerDown = (event: MouseEvent) => {
      if (
        statusMenuRef.current &&
        !statusMenuRef.current.contains(event.target as Node)
      ) {
        closeStatusMenu();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        closeStatusMenu();
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openStatusMenuId, closeStatusMenu]);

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
    if (readOnly) return;
    setSavingIds((prev) => new Set(prev).add(submissionId));
    setBanner(null);
    closeStatusMenu();

    try {
      const result = await updateCfpSubmissionStatus(submissionId, newStatus);
      if (result.success) {
        setStatusOverrides((prev) => ({ ...prev, [submissionId]: newStatus }));
        const statusMessage = `Status updated to ${newStatus.replace(/_/g, ' ')}`;
        if (result.emailError) {
          const message = `${statusMessage}, but the applicant email was not sent. Retry the same status after email delivery recovers.`;
          setBanner({ type: 'info', message });
          toast.error(message);
        } else {
          toast.success(statusMessage);
        }
      } else {
        const message = result.error || 'Failed to update status';
        setBanner({ type: 'error', message });
        toast.error(message);
      }
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Error updating status:',
        source: "cfp-management-client",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      const message = 'An error occurred while updating status';
      setBanner({ type: 'error', message });
      toast.error(message);
    } finally {
      setSavingIds((prev) => {
        const next = new Set(prev);
        next.delete(submissionId);
        return next;
      });
    }
  };

  const handleBulkStatusChange = async () => {
    if (readOnly || selectedSubmissions.size === 0) return;

    setIsBulkSaving(true);
    setBanner(null);

    try {
      const ids = Array.from(selectedSubmissions);
      const result = await bulkUpdateCfpSubmissionStatus(ids, bulkStatus);

      if (result.success) {
        setStatusOverrides((prev) => {
          const next = { ...prev };
          for (const id of ids) {
            next[id] = bulkStatus;
          }
          return next;
        });
        setSelectedSubmissions(new Set());
        const message = `Updated ${result.updatedCount ?? ids.length} submission${
          (result.updatedCount ?? ids.length) === 1 ? '' : 's'
        } to ${bulkStatus.replace(/_/g, ' ')}`;
        if (result.emailFailedCount) {
          const deliveryMessage = `${message}. ${result.emailFailedCount} applicant email${
            result.emailFailedCount === 1 ? '' : 's'
          } could not be sent; retry the same status after email delivery recovers.`;
          setBanner({ type: 'info', message: deliveryMessage });
          toast.error(deliveryMessage);
        } else {
          setBanner({ type: 'success', message });
          toast.success(message);
        }
      } else {
        const message =
          result.error ||
          (result.errors?.length
            ? `${result.updatedCount || 0} updated, ${result.errors.length} failed — ${result.errors[0]}`
            : 'Failed to update submissions');
        setBanner({ type: 'error', message });
        toast.error(message);
      }
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Error bulk updating status:',
        source: "cfp-management-client",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      const message = 'An error occurred while bulk updating status';
      setBanner({ type: 'error', message });
      toast.error(message);
    } finally {
      setIsBulkSaving(false);
    }
  };

  const handleExport = () => {
    const source =
      selectedSubmissions.size > 0
        ? filteredSubmissions.filter((s) => selectedSubmissions.has(s.id))
        : filteredSubmissions;
    downloadCfpCsv(
      source,
      slug,
      selectedSubmissions.size > 0 ? 'cfp-selected' : 'cfp-submissions'
    );
    toast.success(
      `Exported ${source.length} submission${source.length === 1 ? '' : 's'}`
    );
  };

  const allFilteredSelected =
    filteredSubmissions.length > 0 &&
    filteredSubmissions.every((s) => selectedSubmissions.has(s.id));

  const compareCandidates = useMemo(() => {
    if (selectedSubmissions.size < 2) return [];
    return filteredSubmissions.filter((s) => selectedSubmissions.has(s.id)).slice(0, 3);
  }, [filteredSubmissions, selectedSubmissions]);

  const focusRing =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900';

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight text-white">CFP Submissions</h1>
          <p className="mt-2 text-sm text-gray-400">
            {filteredSubmissions.length} on this page
            {submissionTotal !== filteredSubmissions.length
              ? ` · ${submissionTotal.toLocaleString()} total`
              : ''}
            {totalPages > 1 ? ` · page ${page} of ${totalPages}` : ''}
            {submissions.length !== filteredSubmissions.length
              ? ` (filtered from ${submissions.length} loaded)`
              : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={handleExport}
            className={`inline-flex items-center gap-2 rounded-lg bg-gray-700 px-4 py-2 text-white transition-colors hover:bg-gray-600 ${focusRing}`}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            Export
            {selectedSubmissions.size > 0
              ? ` (${selectedSubmissions.size})`
              : ''}
          </button>
          <Link
            href={`/organizer/events/${slug}/cfp/review`}
            className={`inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-white transition-colors hover:bg-blue-700 ${focusRing}`}
          >
            Review Queue
          </Link>
        </div>
      </header>

      {banner ? (
        <StatusBanner
          variant={banner.type}
          message={banner.message}
          onDismiss={() => setBanner(null)}
          className="mb-0"
        />
      ) : null}

      <ReviewersSection
        slug={slug}
        eventId={eventId}
        reviewers={reviewers}
        readOnly={readOnly}
      />

      <CfpCommunicationSettings
        eventId={eventId}
        initialSettings={communicationSettings}
        readOnly={readOnly}
      />

      {/* Filters */}
      <div className="flex gap-4 flex-wrap bg-gray-800 p-4 rounded-lg">
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-gray-400" />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 hover:border-gray-500"
            aria-label="Filter by status"
          >
            {STATUS_OPTIONS.map((status) => (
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
          aria-label="Sort submissions"
        >
          <option value="date">Sort by Date</option>
          <option value="score">Sort by Score</option>
          <option value="name">Sort by Name</option>
        </select>
      </div>

      {/* Bulk actions */}
      {selectedSubmissions.size > 0 && (
        <div
          className="flex flex-wrap items-center gap-3 bg-gray-800 border border-gray-700 p-4 rounded-lg"
          data-testid="cfp-bulk-actions"
        >
          <span className="text-sm text-gray-300">
            {selectedSubmissions.size} selected
          </span>
          {!readOnly ? (
            <>
              <label className="flex items-center gap-2 text-sm text-gray-400">
                <span>Set status</span>
                <select
                  value={bulkStatus}
                  onChange={(e) => setBulkStatus(e.target.value)}
                  disabled={isBulkSaving}
                  className="bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 disabled:opacity-50"
                  aria-label="Bulk status"
                >
                  {MUTABLE_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {status.replace(/_/g, ' ')}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={handleBulkStatusChange}
                disabled={isBulkSaving}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-900 disabled:cursor-not-allowed text-white rounded-lg text-sm transition-colors"
              >
                {isBulkSaving ? 'Updating…' : 'Apply status'}
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={handleExport}
            disabled={isBulkSaving}
            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 disabled:opacity-50 text-white rounded-lg text-sm transition-colors"
          >
            Export selected
          </button>
          <button
            type="button"
            onClick={() => setSelectedSubmissions(new Set())}
            disabled={isBulkSaving}
            className="px-3 py-2 text-sm text-gray-400 hover:text-white transition-colors"
          >
            Clear selection
          </button>
          <button
            type="button"
            onClick={() => setCompareMode(true)}
            disabled={selectedSubmissions.size < 2}
            title={
              selectedSubmissions.size < 2
                ? 'Select 2–3 submissions to compare'
                : 'Compare selected side-by-side'
            }
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-950 disabled:cursor-not-allowed text-white rounded-lg text-sm transition-colors"
            data-testid="cfp-compare-open"
          >
            Compare
            {selectedSubmissions.size >= 2
              ? ` (${Math.min(selectedSubmissions.size, 3)})`
              : ''}
          </button>
        </div>
      )}

      {compareMode && compareCandidates.length >= 2 && (
        <div
          className="rounded-lg border border-indigo-500/40 bg-gray-900 p-4 space-y-4"
          data-testid="cfp-compare-panel"
          role="region"
          aria-label="Side-by-side submission comparison"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-white">Compare submissions</h2>
              <p className="text-xs text-gray-400">
                Showing up to 3 selected proposals side-by-side. Select fewer rows
                to narrow the set.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setCompareMode(false)}
              className="rounded-lg bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600"
            >
              Close compare
            </button>
          </div>
          <div
            className={`grid gap-4 ${
              compareCandidates.length === 2
                ? 'md:grid-cols-2'
                : 'md:grid-cols-2 xl:grid-cols-3'
            }`}
          >
            {compareCandidates.map((sub) => {
              const avg = averageOverallScore(sub.scores);
              return (
                <article
                  key={sub.id}
                  className="rounded-lg border border-gray-700 bg-gray-800/80 p-4 space-y-3"
                  data-testid={`cfp-compare-card-${sub.id}`}
                >
                  <header>
                    <p className="text-xs uppercase tracking-wide text-gray-500">
                      {sub.talkFormat} · {sub.talkLevel.replace(/_/g, ' ')} ·{' '}
                      {sub.status.replace(/_/g, ' ')}
                    </p>
                    <h3 className="mt-1 font-semibold text-white leading-snug">
                      {sub.talkTitle}
                    </h3>
                    <p className="mt-1 text-sm text-gray-300">
                      {sub.firstName} {sub.lastName}
                      {sub.organization ? ` · ${sub.organization}` : ''}
                    </p>
                  </header>
                  <p className="text-sm text-gray-300 line-clamp-6 whitespace-pre-wrap">
                    {sub.talkAbstract}
                  </p>
                  <dl className="grid grid-cols-2 gap-2 text-xs text-gray-400">
                    <div>
                      <dt className="text-gray-500">Avg score</dt>
                      <dd className="text-white font-medium">
                        {avg !== null ? avg.toFixed(1) : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-gray-500">Reviewers</dt>
                      <dd className="text-white font-medium">{sub.scores.length}</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="text-gray-500">Track</dt>
                      <dd className="text-white">{sub.trackPreference || '—'}</dd>
                    </div>
                  </dl>
                  {(sub.videoUrl || sub.slidesUrl) && (
                    <div className="flex flex-wrap gap-2 text-xs">
                      {sub.videoUrl && (
                        <a
                          href={sub.videoUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-400 underline"
                        >
                          Past recording
                        </a>
                      )}
                      {sub.slidesUrl && (
                        <a
                          href={sub.slidesUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-400 underline"
                        >
                          Past slides
                        </a>
                      )}
                    </div>
                  )}
                  {!sub.videoUrl && !sub.slidesUrl && (
                    <p className="text-xs text-gray-500">No past-talk links provided</p>
                  )}
                  <p className="text-xs text-gray-500 line-clamp-3">
                    Bio: {sub.bio}
                  </p>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto bg-gray-800 rounded-lg border border-gray-700">
        <table className="w-full">
          <thead className="border-b border-gray-700 bg-gray-900">
            <tr>
              <th className="px-6 py-3 text-left text-sm font-semibold text-gray-300">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={(e) => handleSelectAll(e.target.checked)}
                  className="rounded"
                  aria-label="Select all submissions"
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
            {filteredSubmissions.map((submission) => {
              const isExpanded = expandedId === submission.id;
              const isSaving = savingIds.has(submission.id);
              const menuOpen =
                !readOnly && openStatusMenuId === submission.id;

              return (
                <Fragment key={submission.id}>
                  <tr className="hover:bg-gray-700 transition-colors">
                    <td className="px-6 py-4">
                      <input
                        type="checkbox"
                        checked={selectedSubmissions.has(submission.id)}
                        onChange={() => handleSelectSubmission(submission.id)}
                        className="rounded"
                        aria-label={`Select ${submission.firstName} ${submission.lastName}`}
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
                      <div
                        className="relative"
                        ref={menuOpen ? statusMenuRef : undefined}
                      >
                        <button
                          type="button"
                          disabled={readOnly || isSaving || isBulkSaving}
                          aria-haspopup="menu"
                          aria-expanded={menuOpen}
                          aria-controls={
                            menuOpen
                              ? `cfp-status-menu-${submission.id}`
                              : undefined
                          }
                          onClick={() =>
                            setOpenStatusMenuId(menuOpen ? null : submission.id)
                          }
                          className={`px-3 py-1 text-xs font-medium rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${getStatusColor(
                            submission.status
                          )}`}
                        >
                          {isSaving
                            ? 'Saving…'
                            : submission.status.replace(/_/g, ' ')}
                          <ChevronDown className="inline h-3 w-3 ml-1" aria-hidden />
                        </button>
                        {menuOpen && (
                          <div
                            id={`cfp-status-menu-${submission.id}`}
                            role="menu"
                            className="absolute top-full left-0 mt-1 bg-gray-700 border border-gray-600 rounded-lg shadow-lg z-10 min-w-40"
                          >
                            {MUTABLE_STATUSES.map((status) => (
                              <button
                                key={status}
                                type="button"
                                role="menuitem"
                                disabled={isSaving}
                                onClick={() =>
                                  handleStatusChange(submission.id, status)
                                }
                                className="block w-full text-left px-4 py-2 text-sm text-gray-300 hover:bg-gray-600 first:rounded-t-lg last:rounded-b-lg transition-colors disabled:opacity-50"
                              >
                                {status.replace(/_/g, ' ')}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      {submission.scores.length > 0 ? (
                        <div className="text-sm">
                          <p className="font-medium text-white">
                            {averageOverallScore(submission.scores)?.toFixed(1)}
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
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() =>
                            setExpandedId(isExpanded ? null : submission.id)
                          }
                          className="px-2 py-1 text-xs font-medium bg-gray-700 hover:bg-gray-600 text-gray-300 rounded transition-colors"
                        >
                          {isExpanded ? 'Hide' : 'Details'}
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
                  {isExpanded && (
                    <tr className="bg-gray-900/60">
                      <td colSpan={7} className="px-6 py-4">
                        <CfpSubmissionDetail
                          submission={submission}
                          readOnly={readOnly}
                          onRecusalCleared={handleRecusalCleared}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {filteredSubmissions.length === 0 && (
        <EmptyState
          title={
            submissions.length === 0
              ? 'No CFP submissions yet'
              : 'No submissions match these filters'
          }
          description={
            submissions.length === 0
              ? 'When speakers submit talks, they will show up here for review and scoring.'
              : 'Try clearing filters or choosing a different status.'
          }
          action={
            submissions.length === 0 ? (
              <Link
                href={`/organizer/events/${slug}/settings?tab=cfp`}
                className={`inline-flex rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 ${focusRing}`}
              >
                Configure CFP
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => setStatusFilter('ALL')}
                className={`inline-flex rounded-lg bg-gray-700 px-4 py-2 text-sm font-medium text-white hover:bg-gray-600 ${focusRing}`}
              >
                Clear status filter
              </button>
            )
          }
        />
      )}

      {submissionTotal > pageSize ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-gray-400">
          <p>
            {submissionTotal.toLocaleString()} submission
            {submissionTotal === 1 ? '' : 's'} · page {page} of {totalPages}
          </p>
          <div className="flex items-center gap-2">
            {page > 1 ? (
              <Link
                href={`/organizer/events/${slug}/cfp?page=${page - 1}`}
                className={`rounded border border-gray-600 px-3 py-2 text-white hover:bg-gray-800 ${focusRing}`}
              >
                Previous
              </Link>
            ) : (
              <span className="rounded border border-gray-800 px-3 py-2 text-gray-600">
                Previous
              </span>
            )}
            {page < totalPages ? (
              <Link
                href={`/organizer/events/${slug}/cfp?page=${page + 1}`}
                className={`rounded border border-gray-600 px-3 py-2 text-white hover:bg-gray-800 ${focusRing}`}
              >
                Next
              </Link>
            ) : (
              <span className="rounded border border-gray-800 px-3 py-2 text-gray-600">
                Next
              </span>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
