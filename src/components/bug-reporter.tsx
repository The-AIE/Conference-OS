'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { FormEvent } from 'react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { usePathname } from 'next/navigation';
import { useUser } from '@clerk/nextjs';
import { Bug, Loader2, X } from 'lucide-react';
import { submitBugReportAction } from '@/app/(admin)/organizer/bug-reports/actions';
import { BugReportScreenshotField } from '@/components/bug-report-screenshot-field';
import {
  BUG_REPORT_SEVERITIES,
  BUG_REPORT_TYPES,
  capturePageContextClient,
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
 * Floating site-wide bug / feedback reporter (#291).
 * Visible when demo-session cookie is active, or for signed-in users.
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

function BugReporterInner({ auth }: { auth: AuthPrefill }) {
  const pathname = usePathname() ?? '';
  const titleId = useId();
  const descId = useId();
  const launcherRef = useRef<HTMLButtonElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [demoActive, setDemoActive] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [reportType, setReportType] = useState<BugReportType>('BUG');
  const [severity, setSeverity] = useState<BugReportSeverity | ''>('');
  const [reporterName, setReporterName] = useState('');
  const [reporterEmail, setReporterEmail] = useState('');
  const [screenshotUrl, setScreenshotUrl] = useState('');
  const [pageContext, setPageContext] = useState<BugReportPageContext | null>(
    null
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [prefillDone, setPrefillDone] = useState(false);

  useEffect(() => {
    setDemoActive(
      isDemoSessionCookieActive(readCookie(DEMO_SESSION_COOKIE) ?? undefined)
    );
  }, [pathname]);

  useEffect(() => {
    if (prefillDone || !auth.signedIn) return;
    if (auth.name) setReporterName((prev) => prev || auth.name);
    if (auth.email) setReporterEmail((prev) => prev || auth.email);
    setPrefillDone(true);
  }, [auth.signedIn, auth.name, auth.email, prefillDone]);

  const visible = demoActive || (auth.loaded && auth.signedIn);

  const openModal = useCallback(() => {
    const ctx = capturePageContextClient();
    setPageContext(ctx);
    setError(null);
    setSuccess(false);
    setOpen(true);
  }, []);

  const handleClose = useCallback(() => {
    if (submitting) return;
    setOpen(false);
    requestAnimationFrame(() => {
      launcherRef.current?.focus();
    });
  }, [submitting]);

  // Focus first field on open; Escape closes (no full focus trap — manual checklist).
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!submitting) {
          setOpen(false);
          requestAnimationFrame(() => {
            launcherRef.current?.focus();
          });
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, submitting]);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const ctx = pageContext ?? capturePageContextClient();
      const result = await submitBugReportAction({
        title,
        description,
        type: reportType,
        severity:
          reportType === 'BUG' && severity ? severity : null,
        pageUrl:
          ctx.pageUrl ??
          (typeof window !== 'undefined' ? window.location.href : null),
        pageContext: ctx,
        screenshotUrl: screenshotUrl.trim() || null,
        reporterName: reporterName.trim() || null,
        reporterEmail: reporterEmail.trim() || null,
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      setSuccess(true);
      setTitle('');
      setDescription('');
      setReportType('BUG');
      setSeverity('');
      setScreenshotUrl('');
      window.setTimeout(() => {
        setOpen(false);
        setSuccess(false);
      }, 1600);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!visible) return null;

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-[60] flex flex-col items-end gap-3 sm:bottom-6 sm:right-6">
      {open ? (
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
              onClick={handleClose}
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
            {pageContext ? (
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

            <BugReportScreenshotField
              value={screenshotUrl}
              onChange={setScreenshotUrl}
              disabled={submitting}
            />

            {error ? (
              <p className="text-sm text-red-400" role="alert">
                {error}
              </p>
            ) : null}
            {success ? (
              <p className="text-sm text-emerald-400" role="status">
                Thanks — your report was submitted.
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={handleClose}
                disabled={submitting}
                className="inline-flex min-h-11 items-center rounded-md px-3 text-sm text-gray-300 hover:bg-gray-800 hover:text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !title.trim() || !description.trim()}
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
      ) : null}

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
