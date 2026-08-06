'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * QA walkthrough top-drop panel (#1059 thin slice).
 *
 * Visible only when cos-qa-mode cookie is active (fail-closed).
 * Hierarchical checklist + feedback form; progress in localStorage.
 * Feedback submits through the existing BugReport action (no new schema).
 */

import {
  FormEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  Loader2,
  X,
} from 'lucide-react';
import { submitBugReportAction } from '@/app/(admin)/organizer/bug-reports/actions';
import {
  capturePageContextClient,
  type BugReportPageContext,
} from '@/lib/bug-reports';
import {
  QA_PAGE_TREE,
  findPageByPathname,
  type QaPageGroup,
  type QaPageStatus,
} from '@/lib/qa/page-tree';
import {
  QA_MODE_COOKIE,
  clearQaModeClient,
  ensureQaProgress,
  exportQaProgressJson,
  isQaModeCookieActive,
  isQaModeQueryParamAllowed,
  qaProgressSummary,
  readCookie,
  readQaProgress,
  setPageStatus,
  setQaModeClient,
  type QaProgressSnapshot,
} from '@/lib/qa/qa-mode';
import { isProductionAuthEnvironment } from '@/lib/clerk-production-keys';

const isClerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes('placeholder')
);

type AuthPrefill = {
  signedIn: boolean;
  loaded: boolean;
  email: string;
};

const STATUS_LABELS: Record<QaPageStatus, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  reviewed: 'Reviewed',
  blocked: 'Blocked',
};

const STATUS_CYCLE: QaPageStatus[] = [
  'not_started',
  'in_progress',
  'reviewed',
  'blocked',
];

export function QaWalkthroughPanel() {
  if (isClerkConfigured) {
    return <QaWalkthroughPanelWithClerk />;
  }
  return (
    <QaWalkthroughPanelInner
      auth={{ signedIn: false, loaded: true, email: '' }}
    />
  );
}

function QaWalkthroughPanelWithClerk() {
  const { isLoaded, isSignedIn, user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress ?? '';
  return (
    <QaWalkthroughPanelInner
      auth={{
        signedIn: Boolean(isSignedIn),
        loaded: isLoaded,
        email,
      }}
    />
  );
}

function QaWalkthroughPanelInner({ auth }: { auth: AuthPrefill }) {
  const pathname = usePathname() ?? '';
  const searchParams = useSearchParams();
  const titleId = useId();
  const [modeActive, setModeActive] = useState(false);
  const [open, setOpen] = useState(true);
  const [email, setEmail] = useState('');
  const [label, setLabel] = useState('');
  const [snapshot, setSnapshot] = useState<QaProgressSnapshot | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [pageContext, setPageContext] = useState<BugReportPageContext | null>(
    null
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [prefillDone, setPrefillDone] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);

  // Activate from ?qa=1 when the query toggle is allowed for this env
  // (non-production, or QA_MODE_QUERY_ENABLED). Admin hub uses a server action.
  useEffect(() => {
    const qaParam = searchParams?.get('qa');
    const queryTruthy =
      qaParam === '1' || qaParam === 'true' || qaParam === 'yes';
    if (
      queryTruthy &&
      isQaModeQueryParamAllowed(isProductionAuthEnvironment())
    ) {
      setQaModeClient();
      setModeActive(true);
      return;
    }
    setModeActive(
      isQaModeCookieActive(readCookie(QA_MODE_COOKIE) ?? undefined)
    );
  }, [pathname, searchParams]);

  // Prefill email from Clerk once.
  useEffect(() => {
    if (prefillDone || !auth.signedIn) return;
    if (auth.email) setEmail((prev) => prev || auth.email);
    setPrefillDone(true);
  }, [auth.signedIn, auth.email, prefillDone]);

  // Load / ensure progress when email is present.
  useEffect(() => {
    if (!email.trim() || !modeActive) {
      setSnapshot(null);
      return;
    }
    const snap = ensureQaProgress(email, label);
    setSnapshot(snap);
  }, [email, modeActive, label]);

  const currentLeaf = useMemo(
    () => findPageByPathname(pathname),
    [pathname]
  );

  const summary = useMemo(() => qaProgressSummary(snapshot), [snapshot]);

  const handleExit = useCallback(() => {
    clearQaModeClient();
    setModeActive(false);
    setOpen(false);
  }, []);

  const cycleStatus = useCallback(
    (pageKey: string) => {
      if (!email.trim()) return;
      const current =
        snapshot?.pages[pageKey]?.status ?? ('not_started' as QaPageStatus);
      const idx = STATUS_CYCLE.indexOf(current);
      const next = STATUS_CYCLE[(idx + 1) % STATUS_CYCLE.length]!;
      const updated = setPageStatus(email, pageKey, next);
      setSnapshot(updated);
    },
    [email, snapshot]
  );

  const markCurrentReviewed = useCallback(() => {
    if (!currentLeaf || !email.trim()) return;
    const updated = setPageStatus(email, currentLeaf.key, 'reviewed');
    setSnapshot(updated);
  }, [currentLeaf, email]);

  const openFeedback = useCallback(() => {
    setPageContext(capturePageContextClient());
    setError(null);
    setSuccess(false);
    setFeedbackOpen(true);
    requestAnimationFrame(() => titleInputRef.current?.focus());
  }, []);

  const onSubmitFeedback = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError('Reviewer email is required.');
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const ctx = pageContext ?? capturePageContextClient();
      const result = await submitBugReportAction({
        title: title.trim() || `QA feedback: ${currentLeaf?.label ?? pathname}`,
        description,
        pageUrl:
          ctx.pageUrl ??
          (typeof window !== 'undefined' ? window.location.href : null),
        pageContext: {
          ...ctx,
          qaPageKey: currentLeaf?.key ?? null,
          qaWalkthrough: true,
        },
        screenshotUrl: null,
        reporterName: null,
        reporterEmail: email.trim(),
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      if (currentLeaf) {
        const updated = setPageStatus(email, currentLeaf.key, 'in_progress');
        setSnapshot(updated);
      }
      setSuccess(true);
      setTitle('');
      setDescription('');
      window.setTimeout(() => {
        setFeedbackOpen(false);
        setSuccess(false);
      }, 1400);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleExport = useCallback(() => {
    const json = exportQaProgressJson(
      snapshot ?? readQaProgress(email)
    );
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qa-walkthrough-${email.trim().toLowerCase() || 'anon'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [snapshot, email]);

  const toggleGroup = useCallback((key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  if (!modeActive) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[70] flex flex-col items-stretch">
      {/* Collapsed strip */}
      <div className="pointer-events-auto flex items-center justify-between gap-3 border-b border-amber-700/60 bg-amber-950/95 px-3 py-2 text-amber-50 shadow-lg backdrop-blur">
        <div className="flex min-w-0 items-center gap-2">
          <ClipboardList className="h-4 w-4 shrink-0 text-amber-300" aria-hidden />
          <span className="truncate text-sm font-semibold">
            QA walkthrough
          </span>
          <span className="hidden text-xs text-amber-200/80 sm:inline">
            {summary.reviewed} / {summary.total} reviewed
            {currentLeaf ? ` · ${currentLeaf.label}` : ''}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-xs font-medium text-amber-100 hover:bg-amber-900"
            aria-expanded={open}
            aria-controls={titleId}
          >
            {open ? (
              <>
                Collapse <ChevronDown className="h-3.5 w-3.5" aria-hidden />
              </>
            ) : (
              <>
                Expand <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleExit}
            className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-amber-200 hover:bg-amber-900 hover:text-white"
            aria-label="Exit QA mode"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>

      {open ? (
        <div
          id={titleId}
          role="region"
          aria-label="QA walkthrough panel"
          className="pointer-events-auto max-h-[min(70vh,36rem)] overflow-y-auto border-b border-amber-800/50 bg-gray-950/98 text-gray-100 shadow-2xl"
        >
          <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,20rem)]">
            {/* Checklist */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[12rem] flex-1">
                  <label
                    htmlFor="qa-reviewer-email"
                    className="mb-1 block text-xs font-medium text-gray-300"
                  >
                    Reviewer email <span className="text-red-400">*</span>
                  </label>
                  <input
                    id="qa-reviewer-email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                    placeholder="you@example.com"
                    autoComplete="email"
                  />
                </div>
                <div className="min-w-[10rem] flex-1">
                  <label
                    htmlFor="qa-label"
                    className="mb-1 block text-xs font-medium text-gray-300"
                  >
                    Session label
                  </label>
                  <input
                    id="qa-label"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    className="w-full rounded-md border border-gray-600 bg-gray-900 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
                    placeholder="pre-Mercury ship"
                    autoComplete="off"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
                <span className="rounded bg-emerald-900/50 px-2 py-0.5 text-emerald-300">
                  {summary.reviewed} reviewed
                </span>
                <span className="rounded bg-blue-900/40 px-2 py-0.5 text-blue-300">
                  {summary.inProgress} in progress
                </span>
                <span className="rounded bg-red-900/40 px-2 py-0.5 text-red-300">
                  {summary.blocked} blocked
                </span>
                <span className="rounded bg-gray-800 px-2 py-0.5">
                  {summary.notStarted} not started
                </span>
                <span className="ml-auto text-gray-500">
                  of {summary.total} pages
                </span>
              </div>

              <div className="space-y-1 rounded-lg border border-gray-700 bg-gray-900/60 p-2">
                {(QA_PAGE_TREE as readonly QaPageGroup[]).map((group) => {
                  const isOpen = expanded[group.key] ?? true;
                  return (
                    <div key={group.key}>
                      <button
                        type="button"
                        onClick={() => toggleGroup(group.key)}
                        className="flex w-full items-center gap-1 rounded px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-amber-200/90 hover:bg-gray-800"
                      >
                        {isOpen ? (
                          <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                        )}
                        {group.label}
                      </button>
                      {isOpen
                        ? group.children.map((leaf) => {
                            const status =
                              snapshot?.pages[leaf.key]?.status ??
                              'not_started';
                            const isCurrent =
                              currentLeaf?.key === leaf.key;
                            return (
                              <div
                                key={leaf.key}
                                className={`flex items-center gap-2 rounded px-2 py-1 text-sm ${
                                  isCurrent
                                    ? 'bg-amber-900/40 text-amber-50'
                                    : 'text-gray-300 hover:bg-gray-800/80'
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => cycleStatus(leaf.key)}
                                  disabled={!email.trim()}
                                  className="inline-flex min-h-8 min-w-[6.5rem] items-center justify-center rounded border border-gray-600 bg-gray-950 px-2 text-[11px] font-medium disabled:opacity-40"
                                  title="Click to cycle status"
                                >
                                  {STATUS_LABELS[status]}
                                </button>
                                <span className="min-w-0 flex-1 truncate">
                                  {leaf.label}
                                  {isCurrent ? (
                                    <span className="ml-1 text-[10px] text-amber-300">
                                      (here)
                                    </span>
                                  ) : null}
                                </span>
                              </div>
                            );
                          })
                        : null}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Actions / feedback */}
            <div className="space-y-3">
              <div className="rounded-lg border border-gray-700 bg-gray-900/70 p-3">
                <p className="text-xs font-medium text-gray-400">Current page</p>
                <p className="mt-1 text-sm font-semibold text-white">
                  {(currentLeaf?.label ?? pathname) || '—'}
                </p>
                {currentLeaf ? (
                  <p className="mt-0.5 break-all text-xs text-gray-500">
                    {currentLeaf.path}
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={markCurrentReviewed}
                    disabled={!currentLeaf || !email.trim()}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-emerald-700 px-3 text-xs font-medium text-white hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                    Mark reviewed
                  </button>
                  <button
                    type="button"
                    onClick={openFeedback}
                    disabled={!email.trim()}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-blue-700 px-3 text-xs font-medium text-white hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Leave feedback
                  </button>
                  <button
                    type="button"
                    onClick={handleExport}
                    disabled={!email.trim()}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-gray-600 px-3 text-xs font-medium text-gray-200 hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden />
                    Export JSON
                  </button>
                </div>
              </div>

              {feedbackOpen ? (
                <form
                  onSubmit={onSubmitFeedback}
                  className="space-y-3 rounded-lg border border-gray-700 bg-gray-900 p-3"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-white">
                      Feedback on this page
                    </h3>
                    <button
                      type="button"
                      onClick={() => setFeedbackOpen(false)}
                      className="text-gray-400 hover:text-white"
                      aria-label="Close feedback form"
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                  {pageContext ? (
                    <div className="rounded border border-gray-700 bg-gray-950/60 px-2 py-1.5 text-[11px] text-gray-400">
                      <p className="break-all">
                        {pageContext.pageUrl || pageContext.pathname || '—'}
                      </p>
                      {pageContext.viewport ? (
                        <p>
                          Viewport {pageContext.viewport.width}×
                          {pageContext.viewport.height}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div>
                    <label
                      htmlFor="qa-feedback-title"
                      className="mb-1 block text-xs text-gray-300"
                    >
                      Title
                    </label>
                    <input
                      ref={titleInputRef}
                      id="qa-feedback-title"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                      maxLength={200}
                      className="w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      placeholder="Short summary"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="qa-feedback-desc"
                      className="mb-1 block text-xs text-gray-300"
                    >
                      Description <span className="text-red-400">*</span>
                    </label>
                    <textarea
                      id="qa-feedback-desc"
                      required
                      rows={3}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      className="w-full resize-y rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      placeholder="What needs attention on this page?"
                    />
                  </div>
                  {error ? (
                    <p className="text-sm text-red-400" role="alert">
                      {error}
                    </p>
                  ) : null}
                  {success ? (
                    <p className="text-sm text-emerald-400" role="status">
                      Submitted — stored as a bug report.
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    disabled={submitting || !description.trim() || !email.trim()}
                    className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-md bg-blue-600 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                        Submitting…
                      </>
                    ) : (
                      'Submit feedback'
                    )}
                  </button>
                </form>
              ) : null}

              <p className="text-[11px] leading-relaxed text-gray-500">
                Progress is stored in this browser (localStorage) keyed by
                email. Feedback uses the existing bug-report pipeline. Enable
                with <code className="text-gray-400">?qa=1</code>; Exit clears
                the cookie.
              </p>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
