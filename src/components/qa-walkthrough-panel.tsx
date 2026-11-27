'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * QA walkthrough right-side panel (#1059 thin slice, #1302 sheet + auto
 * status + GitHub mirror extension).
 *
 * Visible only when the QA-mode cookie is active (fail-closed). Grouped,
 * expandable checklist with a derived green/red status per page (red = any
 * feedback filed against it, green = marked done with zero feedback), a
 * feedback form that submits through the caller's own action (defaults to
 * the existing BugReport pipeline — no new schema), and inline visibility
 * into feedback already filed for the current leaf.
 *
 * Import-free by design (#1302 reusability extraction): every
 * ConferenceOS-specific dependency is a prop with a default, so this
 * component is copyable into another app by passing its own pageTree and
 * onSubmitFeedback.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { FormEvent, ReactNode } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Download,
  Loader2,
  X,
} from 'lucide-react';
import { Dialog } from 'radix-ui';
import { BugReportScreenshotField } from '@/components/bug-report-screenshot-field';
import {
  getQaPageFeedbackAction,
  submitBugReportAction,
  type QaPageFeedbackEntry,
} from '@/app/(admin)/organizer/bug-reports/actions';
import {
  BUG_REPORT_SEVERITIES,
  capturePageContextClient,
  type BugReportPageContext,
  type BugReportSeverity,
} from '@/lib/bug-reports';
import {
  QA_PAGE_TREE,
  findPageByPathname,
  flattenQaPages,
  resolveQaLeafHref,
  type QaPageGroup,
  type QaPageLeaf,
  type QaPageStatus,
} from '@/lib/qa/page-tree';
import {
  QA_MODE_COOKIE,
  clearQaModeClient,
  ensureQaProgress,
  exportQaProgressJson,
  isQaModeActivatedClient,
  isQaModeCookieActive,
  isQaModeQueryParamAllowed,
  qaProgressSummary,
  readCookie,
  readQaProgress,
  setPageStatus,
  setQaModeClient,
  subscribeQaModeClient,
  type QaProgressSnapshot,
} from '@/lib/qa/qa-mode';
import { isProductionAuthEnvironment } from '@/lib/clerk-production-keys';

const isClerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
  !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes('placeholder'),
);

type AuthPrefill = {
  signedIn: boolean;
  loaded: boolean;
  email: string;
};

/** Input to the caller-supplied feedback submitter. */
export type QaFeedbackInput = {
  type: 'BUG' | 'FEEDBACK';
  title: string;
  description: string;
  pageUrl: string | null;
  pageContext: Omit<BugReportPageContext, 'qaPageKey' | 'qaWalkthrough'> & {
    qaPageKey: string | null;
    qaWalkthrough: true;
  };
  severity: BugReportSeverity | null;
  screenshotUrl: string | null;
  reporterName: null;
  reporterEmail: string;
};

export type QaFeedbackResult =
  { success: true } | { success: false; error: string };

type DerivedStatus = 'untested' | 'pass' | 'fail';

const DEFAULT_ON_SUBMIT_FEEDBACK = async (
  input: QaFeedbackInput,
): Promise<QaFeedbackResult> => {
  const result = await submitBugReportAction(input);
  return result.success
    ? { success: true }
    : { success: false, error: result.error };
};

const DEFAULT_ON_FETCH_FEEDBACK = async (
  pageKeys: string[],
): Promise<Record<string, QaPageFeedbackEntry[]>> => {
  try {
    return await getQaPageFeedbackAction(pageKeys);
  } catch {
    return {};
  }
};

export type QaWalkthroughPanelProps = {
  /** Page registry to walk. Defaults to ConferenceOS's QA_PAGE_TREE. */
  pageTree?: readonly QaPageGroup[];
  /** Feedback submitter. Defaults to ConferenceOS's submitBugReportAction. */
  onSubmitFeedback?: (input: QaFeedbackInput) => Promise<QaFeedbackResult>;
  /**
   * Existing-feedback lookup, keyed by pageKey, for the derived status +
   * inline "already reported" list. Defaults to ConferenceOS's
   * getQaPageFeedbackAction. Return {} to disable (every leaf reads
   * untested/pass off local progress only, matching v1's manual model).
   */
  onFetchFeedback?: (
    pageKeys: string[],
  ) => Promise<Record<string, QaPageFeedbackEntry[]>>;
  /** QA-mode cookie name. Defaults to 'cos-qa-mode'. */
  cookieName?: string;
  /**
   * Route-param substitutions for turning a leaf's `:param` path pattern
   * into a real clickable link (e.g. `:eventSlug` -> an event slug that
   * actually exists). A leaf whose path has a param with no entry here
   * renders without a link rather than guessing. Defaults to
   * ConferenceOS's demo event, since that's the only fixture every leaf
   * can safely resolve against.
   */
  linkParams?: Record<string, string>;
  /**
   * Screenshot field renderer for the feedback form. Defaults to
   * ConferenceOS's UploadThing-backed uploader (the same component the
   * standalone bug-reporter widget uses, so both surfaces file identically
   * capable reports). Pass null to omit the screenshot field entirely.
   */
  renderScreenshotField?:
    | ((props: {
        value: string;
        onChange: (url: string) => void;
        disabled: boolean;
      }) => ReactNode)
    | null;
};

const DEFAULT_LINK_PARAMS: Record<string, string> = {
  eventSlug: 'ai-space-jam',
  slug: 'ai-space-jam',
};

const DEFAULT_RENDER_SCREENSHOT_FIELD: NonNullable<
  QaWalkthroughPanelProps['renderScreenshotField']
> = ({ value, onChange, disabled }) => (
  <BugReportScreenshotField
    value={value}
    onChange={onChange}
    disabled={disabled}
  />
);

export function QaWalkthroughPanel(props: QaWalkthroughPanelProps = {}) {
  if (isClerkConfigured) {
    return <QaWalkthroughPanelWithClerk {...props} />;
  }
  return (
    <QaWalkthroughPanelInner
      {...props}
      auth={{ signedIn: false, loaded: true, email: '' }}
    />
  );
}

function QaWalkthroughPanelWithClerk(props: QaWalkthroughPanelProps) {
  const { isLoaded, isSignedIn, user } = useUser();
  const email = user?.primaryEmailAddress?.emailAddress ?? '';
  return (
    <QaWalkthroughPanelInner
      {...props}
      auth={{
        signedIn: Boolean(isSignedIn),
        loaded: isLoaded,
        email,
      }}
    />
  );
}

function QaWalkthroughPanelInner({
  pageTree = QA_PAGE_TREE,
  onSubmitFeedback = DEFAULT_ON_SUBMIT_FEEDBACK,
  onFetchFeedback = DEFAULT_ON_FETCH_FEEDBACK,
  cookieName = QA_MODE_COOKIE,
  linkParams = DEFAULT_LINK_PARAMS,
  renderScreenshotField = DEFAULT_RENDER_SCREENSHOT_FIELD,
  auth,
}: QaWalkthroughPanelProps & { auth: AuthPrefill }) {
  const pathname = usePathname() ?? '';
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? '';
  const [hash, setHash] = useState('');
  // Mode follows the QA cookie, read on every render (so a cookie set by the
  // admin hub's server action shows after navigation) and on writes through
  // setQaModeClient / clearQaModeClient, which also hold it on in memory when
  // the browser drops the cookie. Off on the server and in hydration.
  const modeActive = useSyncExternalStore(
    subscribeQaModeClient,
    () =>
      isQaModeActivatedClient() ||
      isQaModeCookieActive(readCookie(cookieName) ?? undefined),
    () => false,
  );
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [label, setLabel] = useState('');
  const [snapshot, setSnapshot] = useState<QaProgressSnapshot | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [feedbackMap, setFeedbackMap] = useState<
    Record<string, QaPageFeedbackEntry[]>
  >({});
  const [feedbackOpenFor, setFeedbackOpenFor] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [feedbackType, setFeedbackType] = useState<'BUG' | 'FEEDBACK'>('BUG');
  const [severity, setSeverity] = useState<BugReportSeverity | ''>('');
  const [screenshotUrl, setScreenshotUrl] = useState('');
  const [pageContext, setPageContext] = useState<BugReportPageContext | null>(
    null,
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [prefillDone, setPrefillDone] = useState(false);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const successTimerRef = useRef<number | null>(null);
  const feedbackRequestRef = useRef(0);

  const clearSuccessTimer = useCallback(() => {
    if (successTimerRef.current === null) return;
    window.clearTimeout(successTimerRef.current);
    successTimerRef.current = null;
  }, []);

  useEffect(
    () => () => {
      clearSuccessTimer();
      feedbackRequestRef.current += 1;
    },
    [clearSuccessTimer],
  );

  // Activate from ?qa=1 when the query toggle is allowed for this env
  // (non-production, or QA_MODE_QUERY_ENABLED). Admin hub uses a server action.
  // The cookie write notifies the store above, which turns the mode on.
  useEffect(() => {
    const qaParam = searchParams?.get('qa');
    const queryTruthy =
      qaParam === '1' || qaParam === 'true' || qaParam === 'yes';
    if (
      queryTruthy &&
      isQaModeQueryParamAllowed(isProductionAuthEnvironment())
    ) {
      setQaModeClient(cookieName);
    }
  }, [pathname, searchParams, cookieName]);

  useEffect(() => {
    const syncHash = () => setHash(window.location.hash);
    syncHash();
    window.addEventListener('hashchange', syncHash);
    return () => window.removeEventListener('hashchange', syncHash);
  }, [pathname, search]);

  // Prefill email from Clerk once, during render so the empty field never
  // paints for a signed-in reviewer.
  if (!prefillDone && auth.signedIn) {
    setPrefillDone(true);
    if (auth.email) setEmail((prev) => prev || auth.email);
  }

  // Load / ensure progress when email is present. Progress lives in
  // localStorage, which render cannot read before hydration and which
  // ensureQaProgress writes, so this stays an effect that syncs from it.
  useEffect(() => {
    const snap = email.trim() && modeActive ? ensureQaProgress(email, label) : null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- syncs from localStorage (see above)
    setSnapshot(snap);
  }, [email, modeActive, label]);

  const allLeaves = useMemo(() => flattenQaPages(pageTree), [pageTree]);
  const allTestKeys = useMemo(
    () =>
      allLeaves.flatMap((leaf) =>
        leaf.flagScenarios?.length
          ? leaf.flagScenarios.map((scenario) => scenario.key)
          : [leaf.key],
      ),
    [allLeaves],
  );
  const allFeedbackKeys = useMemo(
    () =>
      Array.from(
        new Set(
          allLeaves.flatMap((leaf) => [
            leaf.key,
            ...(leaf.flagScenarios?.map((scenario) => scenario.key) ?? []),
          ]),
        ),
      ),
    [allLeaves],
  );
  const targetLabels = useMemo(
    () =>
      new Map(
        allLeaves.flatMap((leaf) => [
          [leaf.key, leaf.label] as const,
          ...(leaf.flagScenarios?.map(
            (scenario) => [scenario.key, scenario.label] as const,
          ) ?? []),
        ]),
      ),
    [allLeaves],
  );

  const refreshFeedback = useCallback(() => {
    if (!modeActive || allFeedbackKeys.length === 0) return;
    const requestId = ++feedbackRequestRef.current;
    void onFetchFeedback(allFeedbackKeys)
      .then((next) => {
        if (feedbackRequestRef.current === requestId) setFeedbackMap(next);
      })
      .catch(() => {
        if (feedbackRequestRef.current === requestId) setFeedbackMap({});
      });
  }, [modeActive, allFeedbackKeys, onFetchFeedback]);

  const statusForKey = useCallback(
    (pageKey: string): DerivedStatus => {
      if ((feedbackMap[pageKey]?.length ?? 0) > 0) return 'fail';
      const stored = snapshot?.pages[pageKey]?.status;
      return stored === 'reviewed' ? 'pass' : 'untested';
    },
    [feedbackMap, snapshot],
  );

  const derivedStatus = useCallback(
    (leaf: QaPageLeaf): DerivedStatus => {
      const testKeys = leaf.flagScenarios?.length
        ? leaf.flagScenarios.map((scenario) => scenario.key)
        : [leaf.key];
      const statuses = testKeys.map(statusForKey);
      if (
        (feedbackMap[leaf.key]?.length ?? 0) > 0 ||
        statuses.includes('fail')
      ) {
        return 'fail';
      }
      return statuses.every((status) => status === 'pass')
        ? 'pass'
        : 'untested';
    },
    [feedbackMap, statusForKey],
  );

  // Fetch existing feedback whenever the sheet opens, so status is fresh.
  useEffect(() => {
    if (open) refreshFeedback();
  }, [open, refreshFeedback]);

  const currentLocation = `${pathname}${search ? `?${search}` : ''}${hash}`;
  const currentLeaf = useMemo(
    () => findPageByPathname(currentLocation, pageTree),
    [currentLocation, pageTree],
  );

  const summary = useMemo(
    () => qaProgressSummary(snapshot, allTestKeys),
    [snapshot, allTestKeys],
  );

  const handleExit = useCallback(() => {
    clearSuccessTimer();
    feedbackRequestRef.current += 1;
    clearQaModeClient(cookieName);
    setOpen(false);
  }, [clearSuccessTimer, cookieName]);

  const markDone = useCallback(
    (pageKey: string) => {
      if (!email.trim()) return;
      if ((feedbackMap[pageKey]?.length ?? 0) > 0) return; // already red, not offered
      const updated = setPageStatus(email, pageKey, 'reviewed' as QaPageStatus);
      setSnapshot(updated);
    },
    [email, feedbackMap],
  );

  const openFeedback = useCallback(
    (pageKey: string) => {
      clearSuccessTimer();
      setPageContext(capturePageContextClient());
      setError(null);
      setSuccess(false);
      setExpanded((prev) => ({ ...prev, [`leaf:${pageKey}`]: true }));
      setFeedbackOpenFor(pageKey);
      requestAnimationFrame(() => titleInputRef.current?.focus());
    },
    [clearSuccessTimer],
  );

  const closeFeedback = useCallback(() => {
    clearSuccessTimer();
    setFeedbackOpenFor(null);
    setSuccess(false);
  }, [clearSuccessTimer]);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) closeFeedback();
      setOpen(nextOpen);
    },
    [closeFeedback],
  );

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) {
      setError('Reviewer email is required.');
      return;
    }
    const targetKey = feedbackOpenFor ?? currentLeaf?.key ?? null;
    setError(null);
    setSubmitting(true);
    try {
      const ctx = pageContext ?? capturePageContextClient();
      const result = await onSubmitFeedback({
        type: feedbackType,
        title:
          title.trim() ||
          `QA feedback: ${
            (targetKey && targetLabels.get(targetKey)) ??
            currentLeaf?.label ??
            pathname
          }`,
        description,
        pageUrl:
          ctx.pageUrl ??
          (typeof window !== 'undefined' ? window.location.href : null),
        pageContext: {
          ...ctx,
          qaPageKey: targetKey,
          qaWalkthrough: true,
        },
        severity: feedbackType === 'BUG' && severity ? severity : null,
        screenshotUrl: screenshotUrl.trim() || null,
        reporterName: null,
        reporterEmail: email.trim(),
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      setSuccess(true);
      setTitle('');
      setDescription('');
      setFeedbackType('BUG');
      setSeverity('');
      setScreenshotUrl('');
      refreshFeedback();
      clearSuccessTimer();
      successTimerRef.current = window.setTimeout(() => {
        setFeedbackOpenFor(null);
        setSuccess(false);
        successTimerRef.current = null;
      }, 1400);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const renderFeedbackEntries = (entries: QaPageFeedbackEntry[]) =>
    entries.length > 0 ? (
      <ul className="mb-1 ml-5 space-y-1 border-l border-gray-800 pl-3">
        {entries.map((entry) => (
          <li key={entry.id} className="text-[11px] text-gray-400">
            <span className="text-gray-300">{entry.title}</span>
            {' — '}
            {entry.reporterName || 'anon'}
            {entry.githubIssueUrl ? (
              <>
                {' · '}
                <a
                  href={entry.githubIssueUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-400 hover:underline"
                >
                  GitHub
                </a>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    ) : null;

  const renderFeedbackForm = (targetKey: string, targetLabel: string) => {
    if (feedbackOpenFor !== targetKey) return null;
    const idBase = targetKey.replace(/[^a-z0-9_-]/giu, '-');
    return (
      <form
        onSubmit={onSubmit}
        className="mb-2 ml-5 space-y-2 rounded-lg border border-gray-700 bg-gray-900 p-3"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-white">
            Feedback — {targetLabel}
          </h3>
          <button
            type="button"
            onClick={closeFeedback}
            className="text-gray-400 hover:text-white"
            aria-label="Close feedback form"
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
        <div>
          <label
            htmlFor={`${idBase}-type`}
            className="mb-1 block text-[11px] font-medium text-gray-300"
          >
            Report type
          </label>
          <select
            id={`${idBase}-type`}
            value={feedbackType}
            onChange={(event) =>
              setFeedbackType(event.target.value as 'BUG' | 'FEEDBACK')
            }
            className="w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="BUG">Bug — needs verification</option>
            <option value="FEEDBACK">Feedback — enhancement</option>
          </select>
        </div>
        {feedbackType === 'BUG' ? (
          <div>
            <label
              htmlFor={`${idBase}-severity`}
              className="mb-1 block text-[11px] font-medium text-gray-300"
            >
              Severity <span className="text-gray-500">(optional)</span>
            </label>
            <select
              id={`${idBase}-severity`}
              value={severity}
              onChange={(event) =>
                setSeverity((event.target.value as BugReportSeverity | '') || '')
              }
              className="w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="">Not set</option>
              {BUG_REPORT_SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {s.charAt(0) + s.slice(1).toLowerCase()}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div>
          <label
            htmlFor={`${idBase}-title`}
            className="mb-1 block text-[11px] font-medium text-gray-300"
          >
            Short summary <span className="text-gray-500">(optional)</span>
          </label>
          <input
            id={`${idBase}-title`}
            ref={titleInputRef}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={200}
            className="w-full rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
        <div>
          <label
            htmlFor={`${idBase}-description`}
            className="mb-1 block text-[11px] font-medium text-gray-300"
          >
            What needs attention?
          </label>
          <textarea
            id={`${idBase}-description`}
            required
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            className="w-full resize-y rounded-md border border-gray-600 bg-gray-950 px-2 py-1.5 text-xs text-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
          />
        </div>
        {renderScreenshotField
          ? renderScreenshotField({
              value: screenshotUrl,
              onChange: setScreenshotUrl,
              disabled: submitting,
            })
          : null}
        {error ? (
          <p className="text-xs text-red-400" role="alert">
            {error}
          </p>
        ) : null}
        {success ? (
          <p className="text-xs text-emerald-400" role="status">
            Submitted.
          </p>
        ) : null}
        <button
          type="submit"
          disabled={submitting || !description.trim() || !email.trim()}
          className="inline-flex min-h-8 w-full items-center justify-center gap-2 rounded-md bg-blue-600 text-xs font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              Submitting…
            </>
          ) : (
            'Submit report'
          )}
        </button>
      </form>
    );
  };

  const handleExport = useCallback(() => {
    const json = exportQaProgressJson(
      snapshot ?? readQaProgress(email),
      allTestKeys,
    );
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qa-walkthrough-${email.trim().toLowerCase() || 'anon'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [snapshot, email, allTestKeys]);

  const toggleGroup = useCallback((key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  if (!modeActive) return null;

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange} modal={false}>
      {/* Persistent toolbar trigger — fixed so it appears on every route
          without touching each layout's own header markup. */}
      <Dialog.Trigger asChild>
        <button
          type="button"
          className="fixed right-4 top-3 z-[70] inline-flex min-h-10 items-center gap-1.5 rounded-md border border-amber-700/60 bg-amber-950/95 px-3 text-xs font-semibold text-amber-100 shadow-lg backdrop-blur hover:bg-amber-900"
          aria-label="Open QA walkthrough"
          title="QA walkthrough"
        >
          <ClipboardCheck className="h-4 w-4" aria-hidden />
          <span className="hidden sm:inline">
            QA {summary.reviewed}/{summary.total}
          </span>
        </button>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Content
          aria-label="QA walkthrough panel"
          onInteractOutside={(event) => event.preventDefault()}
          className="dark fixed inset-y-0 right-0 z-[71] flex w-full max-w-md flex-col border-l border-gray-700 bg-gray-950 text-gray-100 shadow-2xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right motion-reduce:animate-none motion-reduce:transition-none"
        >
          <header className="flex items-center justify-between gap-3 border-b border-amber-800/50 bg-amber-950/60 px-4 py-3">
            <div className="min-w-0">
              <Dialog.Title className="text-sm font-semibold text-amber-50">
                QA walkthrough
              </Dialog.Title>
              <Dialog.Description className="text-xs text-amber-200/80">
                {summary.reviewed} / {summary.total} reviewed
                {currentLeaf ? ` · ${currentLeaf.label}` : ''}
              </Dialog.Description>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={handleExit}
                className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-amber-200 hover:bg-amber-900 hover:text-white"
              >
                Exit QA mode
              </button>
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-amber-200 hover:bg-amber-900 hover:text-white"
                  aria-label="Close QA panel"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </Dialog.Close>
            </div>
          </header>

          <div className="space-y-3 border-b border-gray-800 p-3">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-[10rem] flex-1">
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
              <div className="min-w-[8rem] flex-1">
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
              <button
                type="button"
                onClick={handleExport}
                disabled={!email.trim()}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-gray-600 px-2 text-xs font-medium text-gray-200 hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" aria-hidden />
                Export
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
              <span className="rounded bg-emerald-900/50 px-2 py-0.5 text-emerald-300">
                {summary.reviewed} done
              </span>
              <span className="rounded bg-red-900/40 px-2 py-0.5 text-red-300">
                {
                  allLeaves.filter((leaf) => derivedStatus(leaf) === 'fail')
                    .length
                }{' '}
                flagged
              </span>
              <span className="ml-auto text-gray-500">
                of {summary.total} test cases
              </span>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-2">
            {(pageTree as readonly QaPageGroup[]).map((group) => {
              const isOpen = expanded[group.key] ?? false;
              const groupPanelId = `qa-group-${group.key.replace(
                /[^a-z0-9_-]/giu,
                '-',
              )}`;
              return (
                <div key={group.key} className="mb-1">
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.key)}
                    aria-expanded={isOpen}
                    aria-controls={groupPanelId}
                    className="flex w-full items-center gap-1 rounded px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-amber-200/90 hover:bg-gray-900"
                  >
                    {isOpen ? (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                    )}
                    {group.label}
                  </button>
                  {isOpen ? (
                    <div id={groupPanelId}>
                      {group.children.map((leaf) => {
                        const status = derivedStatus(leaf);
                        const isCurrent = currentLeaf?.key === leaf.key;
                        const leafExpanded =
                          expanded[`leaf:${leaf.key}`] ?? false;
                        const leafPanelId = `qa-leaf-${leaf.key.replace(
                          /[^a-z0-9_-]/giu,
                          '-',
                        )}`;
                        const scenarioEntries =
                          leaf.flagScenarios?.flatMap(
                            (scenario) => feedbackMap[scenario.key] ?? [],
                          ) ?? [];
                        const entries = [
                          ...(feedbackMap[leaf.key] ?? []),
                          ...scenarioEntries,
                        ];
                        const statusLabel =
                          status === 'fail'
                            ? 'Flagged'
                            : status === 'pass'
                              ? 'Done'
                              : 'Untested';
                        const href = resolveQaLeafHref(leaf.path, linkParams);
                        return (
                          <div key={leaf.key} className="px-1">
                            <div
                              className={`flex items-center gap-2 rounded px-2 py-1 text-sm ${
                                isCurrent
                                  ? 'bg-amber-900/40 text-amber-50'
                                  : 'text-gray-300 hover:bg-gray-900/80'
                              }`}
                            >
                              <span
                                className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
                                  status === 'fail'
                                    ? 'bg-red-500'
                                    : status === 'pass'
                                      ? 'bg-emerald-500'
                                      : 'bg-gray-600'
                                }`}
                                aria-hidden
                              />
                              <span className="sr-only">{statusLabel}: </span>
                              <button
                                type="button"
                                onClick={() => toggleGroup(`leaf:${leaf.key}`)}
                                aria-expanded={leafExpanded}
                                aria-controls={leafPanelId}
                                className="min-w-0 flex-1 truncate text-left"
                              >
                                {leaf.label}
                                {isCurrent ? (
                                  <span className="ml-1 text-[10px] text-amber-300">
                                    (here)
                                  </span>
                                ) : null}
                                {entries.length > 0 ? (
                                  <span className="ml-1 text-[10px] text-red-400">
                                    {entries.length} report
                                    {entries.length === 1 ? '' : 's'}
                                  </span>
                                ) : null}
                              </button>
                              {href ? (
                                <a
                                  href={href}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={`Open ${href}`}
                                  className="inline-flex min-h-7 items-center rounded border border-gray-700 px-1.5 text-[10px] font-medium text-gray-300 hover:bg-gray-800"
                                >
                                  Open ↗
                                </a>
                              ) : null}
                              {!leaf.flagScenarios?.length &&
                              status !== 'fail' ? (
                                <button
                                  type="button"
                                  onClick={() => markDone(leaf.key)}
                                  disabled={!email.trim() || status === 'pass'}
                                  className="inline-flex min-h-7 items-center gap-1 rounded border border-emerald-700/60 px-1.5 text-[10px] font-medium text-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <CheckCircle2
                                    className="h-3 w-3"
                                    aria-hidden
                                  />
                                  {status === 'pass' ? 'Done' : 'Mark done'}
                                </button>
                              ) : null}
                              {!leaf.flagScenarios?.length ? (
                                <button
                                  type="button"
                                  onClick={() => openFeedback(leaf.key)}
                                  disabled={!email.trim()}
                                  className="inline-flex min-h-7 items-center rounded border border-blue-700/60 px-1.5 text-[10px] font-medium text-blue-300 disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  Report
                                </button>
                              ) : null}
                            </div>
                            {leafExpanded ? (
                              <div id={leafPanelId}>
                                {renderFeedbackEntries(
                                  feedbackMap[leaf.key] ?? [],
                                )}
                                {leaf.flagScenarios?.length ? (
                                  <ul className="mb-1 ml-5 space-y-2 border-l border-amber-800/60 pl-3">
                                    {leaf.flagScenarios.map((scenario) => {
                                      const scenarioStatus = statusForKey(
                                        scenario.key,
                                      );
                                      const scenarioFeedback =
                                        feedbackMap[scenario.key] ?? [];
                                      return (
                                        <li key={scenario.key}>
                                          <div className="flex items-center gap-2 text-[11px] text-amber-200/80">
                                            <span
                                              className={`inline-block h-2 w-2 shrink-0 rounded-full ${
                                                scenarioStatus === 'fail'
                                                  ? 'bg-red-500'
                                                  : scenarioStatus === 'pass'
                                                    ? 'bg-emerald-500'
                                                    : 'bg-gray-600'
                                              }`}
                                              aria-hidden
                                            />
                                            <span className="min-w-0 flex-1">
                                              <span className="sr-only">
                                                {scenarioStatus === 'fail'
                                                  ? 'Flagged'
                                                  : scenarioStatus === 'pass'
                                                    ? 'Done'
                                                    : 'Untested'}
                                                :{' '}
                                              </span>
                                              {scenario.label}
                                            </span>
                                            {scenarioStatus !== 'fail' ? (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  markDone(scenario.key)
                                                }
                                                disabled={
                                                  !email.trim() ||
                                                  scenarioStatus === 'pass'
                                                }
                                                className="rounded border border-emerald-700/60 px-1.5 py-1 text-[10px] text-emerald-300 disabled:opacity-40"
                                              >
                                                {scenarioStatus === 'pass'
                                                  ? 'Done'
                                                  : 'Mark done'}
                                              </button>
                                            ) : null}
                                            <button
                                              type="button"
                                              onClick={() =>
                                                openFeedback(scenario.key)
                                              }
                                              disabled={!email.trim()}
                                              className="rounded border border-blue-700/60 px-1.5 py-1 text-[10px] text-blue-300 disabled:opacity-40"
                                            >
                                              Report
                                            </button>
                                          </div>
                                          {renderFeedbackEntries(
                                            scenarioFeedback,
                                          )}
                                          {renderFeedbackForm(
                                            scenario.key,
                                            scenario.label,
                                          )}
                                        </li>
                                      );
                                    })}
                                  </ul>
                                ) : null}
                                {!leaf.flagScenarios?.length
                                  ? renderFeedbackForm(leaf.key, leaf.label)
                                  : null}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          <footer className="border-t border-gray-800 px-4 py-2">
            <p className="text-[11px] leading-relaxed text-gray-500">
              Green = marked done with zero feedback. Red = has feedback (admin
              QA reports auto-mirror to GitHub; other reports await triage).
              Progress is per-browser (localStorage); feedback is shared and
              additive — file your own entry even if a page is already flagged.
            </p>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
