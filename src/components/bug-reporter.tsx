'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import type { FormEvent } from 'react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { noopSubscribe } from '@/lib/hooks/use-hydrated';
import { usePathname } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import { Bug, Loader2, X } from 'lucide-react';
import { submitBugReportAction } from '@/app/(admin)/organizer/bug-reports/actions';
import { BugReportScreenshotField } from '@/components/bug-report-screenshot-field';
import {
  BUG_REPORT_SEVERITIES,
  BUG_REPORT_TYPES,
  BUG_REPORT_UNAUTHORIZED_REASON,
  capturePageContextClient,
  sanitizeBugReportPageLocation,
  type BugReportPageContext,
  type BugReportSeverity,
  type BugReportType,
} from '@/lib/bug-reports';
import {
  DEMO_SESSION_COOKIE,
  isDemoSessionCookieActive,
} from '@/lib/demo-mode';

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  if (!match) return null;
  try {
    return decodeURIComponent(match[1] ?? '');
  } catch {
    return match[1] ?? null;
  }
}

const isClerkConfigured = Boolean(
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY &&
    !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.includes('placeholder')
);

type AuthPrefill = {
  signedIn: boolean;
  loaded: boolean;
  name: string;
  email: string;
};

/**
 * Screenshot upload matches the UploadThing route: signed-in or demo only.
 * Signed-out visitors still see the launcher (#2341) but cannot attach a file.
 */
export function canAttachBugReportScreenshot(input: {
  demoActive: boolean;
  authLoaded: boolean;
  signedIn: boolean;
}): boolean {
  return input.demoActive || (input.authLoaded && input.signedIn);
}

/**
 * Floating site-wide bug / feedback reporter (#291, #2341).
 * The launcher is shown to every visitor. Signed-in and demo sessions
 * submit through submitBugReportAction. Signed-out visitors submit through
 * the rate-limited public route. A client demo cookie is not authority: if
 * the action returns reason "unauthorized", retry that payload once on the
 * public route without a screenshot. If one was attached, the success note
 * says the screenshot was left off.
 *
 * A successful public submit bumps `generation`. The form body is mounted
 * under that key, so the replacement starts empty: fields, screenshot,
 * honeypot, error, and page context. Callbacks that outlive the submit
 * (screenshot upload, fetch) keep the generation they started in and drop
 * the result when it no longer matches. The next open captures page
 * context again. A failed submit does not bump the generation. A signed-in
 * visitor keeps the Clerk prefill.
 */
export function BugReporter() {
  if (isClerkConfigured) {
    return <BugReporterWithClerk />;
  }
  return (
    <BugReporterInner
      auth={{ signedIn: false, loaded: true, name: '', email: '' }}
    />
  );
}

/** Only mounted when Clerk keys exist — always under ClerkProvider. */
function BugReporterWithClerk() {
  const { isLoaded, isSignedIn, user } = useUser();
  const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ');
  const email = user?.primaryEmailAddress?.emailAddress ?? '';
  return (
    <BugReporterInner
      auth={{
        signedIn: Boolean(isSignedIn),
        loaded: isLoaded,
        name,
        email,
      }}
    />
  );
}

type SuccessNotice = {
  omittedScreenshot: boolean;
};

type OpenCapture = {
  id: number;
  ctx: BugReportPageContext;
};

type BugReportFormProps = {
  auth: AuthPrefill;
  open: boolean;
  generation: number;
  generationRef: { current: number };
  openCapture: OpenCapture | null;
  submitting: boolean;
  successNotice: SuccessNotice | null;
  onSubmittingChange: (next: boolean) => void;
  onPublicReset: (omittedScreenshot: boolean) => void;
  onKeptSessionSuccess: (omittedScreenshot: boolean) => void;
  onClose: () => void;
};

/**
 * One generation of the report form. Remounting it (via `key`) is the
 * reset: every field, including page context, starts empty. `openCapture`
 * is applied when the visitor opens the widget again.
 */
function BugReportForm({
  auth,
  open,
  generation,
  generationRef,
  openCapture,
  submitting,
  successNotice,
  onSubmittingChange,
  onPublicReset,
  onKeptSessionSuccess,
  onClose,
}: BugReportFormProps) {
  // Subscribed so navigation re-renders the form and re-reads the cookie below.
  usePathname();
  const titleId = useId();
  const descId = useId();
  const titleInputRef = useRef<HTMLInputElement>(null);
  // The demo session cookie, re-read on every render (navigation included).
  // Off on the server and during hydration.
  const demoActive = useSyncExternalStore(
    noopSubscribe,
    () => isDemoSessionCookieActive(readCookie(DEMO_SESSION_COOKIE) ?? undefined),
    () => false,
  );
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [reportType, setReportType] = useState<BugReportType>('BUG');
  const [severity, setSeverity] = useState<BugReportSeverity | ''>('');
  const [reporterName, setReporterName] = useState('');
  const [reporterEmail, setReporterEmail] = useState('');
  const [screenshotUrl, setScreenshotUrl] = useState('');
  const [pageContext, setPageContext] = useState<BugReportPageContext | null>(
    null,
  );
  const [appliedCaptureId, setAppliedCaptureId] = useState<number | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [prefillDone, setPrefillDone] = useState(false);

  const captureId = openCapture?.id ?? null;
  if (captureId !== appliedCaptureId) {
    setAppliedCaptureId(captureId);
    setPageContext(openCapture?.ctx ?? null);
    setError(null);
  }

  // Prefill name and email from Clerk once, during render so the empty
  // fields never paint for a signed-in reporter.
  if (!prefillDone && auth.signedIn) {
    setPrefillDone(true);
    if (auth.name) setReporterName((prev) => prev || auth.name);
    if (auth.email) setReporterEmail((prev) => prev || auth.email);
  }

  useEffect(() => {
    if (!open || successNotice) return;
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
  }, [open, successNotice]);

  const identified = canAttachBugReportScreenshot({
    demoActive,
    authLoaded: auth.loaded,
    signedIn: auth.signedIn,
  });
  const anonymousReady = auth.loaded && !auth.signedIn && !demoActive;

  const onScreenshotChange = (url: string) => {
    if (generationRef.current !== generation) return;
    setScreenshotUrl(url);
  };

  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!identified && !anonymousReady) {
      setError('Still loading. Try again in a moment.');
      return;
    }
    const startedGeneration = generation;
    const isCurrentGeneration = () =>
      generationRef.current === startedGeneration;
    onSubmittingChange(true);
    try {
      const ctx = pageContext ?? capturePageContextClient();
      const rawPageUrl =
        (typeof ctx.pageUrl === 'string' ? ctx.pageUrl : null) ??
        (typeof window !== 'undefined' ? window.location.href : null);
      const pageUrl = sanitizeBugReportPageLocation(rawPageUrl, 'present');
      const pathname = sanitizeBugReportPageLocation(ctx.pathname, 'present');
      const safeContext: BugReportPageContext = { ...ctx };
      if (pathname) safeContext.pathname = pathname;
      else delete safeContext.pathname;
      if (pageUrl) safeContext.pageUrl = pageUrl;
      else delete safeContext.pageUrl;
      const severityValue = reportType === 'BUG' && severity ? severity : null;
      const nameValue = reporterName.trim() || null;
      const emailValue = reporterEmail.trim() || null;
      const website = String(
        new FormData(e.currentTarget).get('website') ?? '',
      );
      const publicPayload = {
        title,
        description,
        type: reportType,
        severity: severityValue,
        pageUrl,
        pageContext: safeContext,
        reporterName: nameValue,
        reporterEmail: emailValue,
        website,
      };

      const postPublicOnce = async (): Promise<string | null> => {
        const res = await fetch('/api/public/bug-reports', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(publicPayload),
        });
        let payload: { success?: boolean; error?: string } | null = null;
        try {
          payload = (await res.json()) as {
            success?: boolean;
            error?: string;
          };
        } catch {
          payload = null;
        }
        if (!res.ok || payload?.success !== true) {
          return typeof payload?.error === 'string' && payload.error
            ? payload.error
            : 'Submission failed.';
        }
        return null;
      };

      let omittedScreenshot = false;
      let publicSubmission = false;
      if (identified) {
        const attachedScreenshot = screenshotUrl.trim();
        const result = await submitBugReportAction({
          title,
          description,
          type: reportType,
          severity: severityValue,
          pageUrl,
          pageContext: safeContext,
          screenshotUrl: attachedScreenshot || null,
          reporterName: nameValue,
          reporterEmail: emailValue,
        });
        if (!isCurrentGeneration()) return;
        if (!result.success) {
          if (result.reason !== BUG_REPORT_UNAUTHORIZED_REASON) {
            setError(result.error);
            return;
          }
          const publicError = await postPublicOnce();
          if (!isCurrentGeneration()) return;
          if (publicError) {
            setError(publicError);
            return;
          }
          omittedScreenshot = attachedScreenshot.length > 0;
          publicSubmission = true;
        }
      } else {
        const publicError = await postPublicOnce();
        if (!isCurrentGeneration()) return;
        if (publicError) {
          setError(publicError);
          return;
        }
        publicSubmission = true;
      }

      if (publicSubmission) {
        onPublicReset(omittedScreenshot);
        return;
      }

      setTitle('');
      setDescription('');
      setReportType('BUG');
      setSeverity('');
      setScreenshotUrl('');
      onKeptSessionSuccess(omittedScreenshot);
    } catch (err) {
      if (!isCurrentGeneration()) return;
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      onSubmittingChange(false);
    }
  };

  if (!open) return null;

  const canSubmit = identified || anonymousReady;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="pointer-events-auto w-[min(100vw-1.5rem,24rem)] rounded-xl border border-gray-600 bg-gray-900 shadow-2xl"
    >
      <div className="flex items-start justify-between gap-3 border-b border-gray-700 px-4 py-3">
        <div>
          <h2 id={titleId} className="text-sm font-semibold text-white">
            Report a bug / feedback
          </h2>
          <p id={descId} className="mt-0.5 text-xs text-gray-400">
            Page context is captured automatically.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md text-gray-400 hover:bg-gray-800 hover:text-white"
          aria-label="Close bug report form"
        >
          <X className="h-4 w-4" aria-hidden={true} />
        </button>
      </div>

      <form
        onSubmit={onSubmit}
        className="max-h-[min(70vh,32rem)] space-y-3 overflow-y-auto px-4 py-3"
        aria-describedby={descId}
      >
            <div
              style={{
                position: 'absolute',
                left: '-9999px',
                top: '-9999px',
                opacity: 0,
                height: 0,
                overflow: 'hidden',
              }}
              aria-hidden="true"
            >
              <label htmlFor="bug-report-website">Website</label>
              <input
                type="text"
                id="bug-report-website"
                name="website"
                tabIndex={-1}
                autoComplete="off"
              />
            </div>
            {pageContext && !successNotice ? (
              <div className="rounded-md border border-gray-700 bg-gray-950/60 px-3 py-2 text-xs text-gray-400">
                <p className="font-medium text-gray-300">Page context</p>
                <p className="mt-1 break-all">
                  {pageContext.pageUrl || pageContext.pathname || '—'}
                </p>
                {pageContext.viewport ? (
                  <p className="mt-0.5">
                    Viewport {pageContext.viewport.width}×
                    {pageContext.viewport.height}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div>
              <span
                id="bug-report-type-label"
                className="mb-1 block text-xs font-medium text-gray-300"
              >
                Type <span className="text-red-400">*</span>
              </span>
              <div
                className="flex gap-2"
                role="group"
                aria-labelledby="bug-report-type-label"
              >
                {BUG_REPORT_TYPES.map((t) => {
                  const active = reportType === t;
                  const label =
                    t === 'BUG' ? 'Bug report' : 'Feedback / feature';
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        setReportType(t);
                        if (t === 'FEEDBACK') setSeverity('');
                      }}
                      className={`inline-flex min-h-11 flex-1 items-center justify-center rounded-md border px-2 text-xs font-medium ${
                        active
                          ? 'border-blue-500 bg-blue-600/30 text-white'
                          : 'border-gray-600 bg-gray-950 text-gray-300 hover:bg-gray-800'
                      }`}
                      aria-pressed={active}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            {reportType === 'BUG' ? (
              <div>
                <label
                  htmlFor="bug-report-severity"
                  className="mb-1 block text-xs font-medium text-gray-300"
                >
                  Severity{' '}
                  <span className="font-normal text-gray-500">(optional)</span>
                </label>
                <select
                  id="bug-report-severity"
                  name="severity"
                  value={severity}
                  onChange={(e) =>
                    setSeverity(
                      (e.target.value as BugReportSeverity | '') || ''
                    )
                  }
                  className="w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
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
                htmlFor="bug-report-title"
                className="mb-1 block text-xs font-medium text-gray-300"
              >
                Title <span className="text-red-400">*</span>
              </label>
              <input
                ref={titleInputRef}
                id="bug-report-title"
                name="title"
                required
                maxLength={200}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                placeholder="Short summary"
                autoComplete="off"
              />
            </div>

            <div>
              <label
                htmlFor="bug-report-description"
                className="mb-1 block text-xs font-medium text-gray-300"
              >
                Description <span className="text-red-400">*</span>
              </label>
              <textarea
                id="bug-report-description"
                name="description"
                required
                rows={4}
                maxLength={20_000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full resize-y rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                placeholder="What happened? Steps to reproduce help a lot."
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="bug-report-name"
                  className="mb-1 block text-xs font-medium text-gray-300"
                >
                  Your name
                </label>
                <input
                  id="bug-report-name"
                  name="reporterName"
                  value={reporterName}
                  onChange={(e) => setReporterName(e.target.value)}
                  className="w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  autoComplete="name"
                />
              </div>
              <div>
                <label
                  htmlFor="bug-report-email"
                  className="mb-1 block text-xs font-medium text-gray-300"
                >
                  Email
                </label>
                <input
                  id="bug-report-email"
                  name="reporterEmail"
                  type="email"
                  value={reporterEmail}
                  onChange={(e) => setReporterEmail(e.target.value)}
                  className="w-full rounded-md border border-gray-600 bg-gray-950 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  autoComplete="email"
                />
              </div>
            </div>

            {anonymousReady ? (
              <p className="text-xs text-gray-400">
                Your name and email are optional and used only to follow up
                on this report.
              </p>
            ) : null}

            {identified ? (
              <BugReportScreenshotField
                value={screenshotUrl}
                onChange={onScreenshotChange}
                disabled={submitting}
              />
            ) : null}

            {error ? (
              <p className="text-sm text-red-400" role="alert">
                {error}
              </p>
            ) : null}
            {successNotice ? (
              <p className="text-sm text-emerald-400" role="status">
                {successNotice.omittedScreenshot
                  ? 'Your report was submitted without the screenshot because your session expired. Reply with it if you can.'
                  : 'Thanks — your report was submitted.'}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="inline-flex min-h-11 items-center rounded-md px-3 text-sm text-gray-300 hover:bg-gray-800 hover:text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  submitting ||
                  !canSubmit ||
                  !title.trim() ||
                  !description.trim()
                }
                className="inline-flex min-h-11 items-center gap-2 rounded-md bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2
                      className="h-4 w-4 animate-spin"
                      aria-hidden={true}
                    />
                    Submitting…
                  </>
                ) : (
                  'Submit report'
                )}
              </button>
            </div>
      </form>
    </div>
  );
}

export function BugReporterInner({ auth }: { auth: AuthPrefill }) {
  const launcherRef = useRef<HTMLButtonElement>(null);
  const generationRef = useRef(0);
  const closeTimer = useRef<number | null>(null);
  const captureSeq = useRef(0);
  const [generation, setGeneration] = useState(0);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [openCapture, setOpenCapture] = useState<OpenCapture | null>(null);
  const [successNotice, setSuccessNotice] = useState<SuccessNotice | null>(
    null,
  );

  useEffect(
    () => () => {
      if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  const showSuccess = useCallback((omittedScreenshot: boolean) => {
    setSuccessNotice({ omittedScreenshot });
    if (closeTimer.current != null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      setOpen(false);
      setSuccessNotice(null);
      closeTimer.current = null;
    }, 1600);
  }, []);

  const openModal = useCallback(() => {
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    captureSeq.current += 1;
    setOpenCapture({
      id: captureSeq.current,
      ctx: capturePageContextClient(),
    });
    setSuccessNotice(null);
    setOpen(true);
  }, []);

  const handleClose = useCallback(() => {
    if (submitting) return;
    if (closeTimer.current != null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    setSuccessNotice(null);
    setOpen(false);
    requestAnimationFrame(() => {
      launcherRef.current?.focus();
    });
  }, [submitting]);

  // Escape closes (no full focus trap — manual checklist).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, handleClose]);

  const onPublicReset = useCallback(
    (omittedScreenshot: boolean) => {
      generationRef.current += 1;
      setGeneration(generationRef.current);
      setOpenCapture(null);
      showSuccess(omittedScreenshot);
    },
    [showSuccess],
  );

  const onKeptSessionSuccess = useCallback(
    (omittedScreenshot: boolean) => {
      showSuccess(omittedScreenshot);
    },
    [showSuccess],
  );

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex flex-col items-end gap-3 sm:bottom-6 sm:right-6">
      <BugReportForm
        key={generation}
        auth={auth}
        open={open}
        generation={generation}
        generationRef={generationRef}
        openCapture={openCapture}
        submitting={submitting}
        successNotice={successNotice}
        onSubmittingChange={setSubmitting}
        onPublicReset={onPublicReset}
        onKeptSessionSuccess={onKeptSessionSuccess}
        onClose={handleClose}
      />
      <button
        ref={launcherRef}
        type="button"
        onClick={() => (open ? handleClose() : openModal())}
        className="pointer-events-auto inline-flex min-h-11 items-center gap-2 rounded-full border border-gray-600 bg-gray-900/95 px-4 py-2 text-sm font-medium text-white shadow-lg backdrop-blur hover:border-blue-500/60 hover:bg-gray-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <Bug className="h-4 w-4 text-blue-400" aria-hidden={true} />
        Report a bug / feedback
      </button>
    </div>
  );
}
