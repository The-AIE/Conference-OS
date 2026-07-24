/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Clear unauthorized state for disallowed embed attempts (#137).
 * Also stamps frame-ancestors via a meta CSP (middleware sets the real header).
 */
export function EmbedUnauthorized({
  message,
  detail,
  frameAncestors,
  tone = "error",
}: {
  message: string;
  detail?: string;
  frameAncestors: string;
  tone?: "error" | "info";
}) {
  const border =
    tone === "info" ? "border-slate-600" : "border-rose-800/80";
  const titleColor = tone === "info" ? "text-slate-100" : "text-rose-100";

  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center p-6 text-center">
      {/* Hint for crawlers; real enforcement is CSP header from middleware. */}
      <meta httpEquiv="Content-Security-Policy" content={frameAncestors} />
      <div
        className={`w-full rounded-xl border ${border} bg-slate-900/80 px-6 py-8 shadow-lg`}
      >
        <h1 className={`text-lg font-semibold ${titleColor}`}>{message}</h1>
        {detail ? (
          <p className="mt-3 text-sm text-slate-400">{detail}</p>
        ) : null}
        <p className="mt-4 text-xs text-slate-500">
          Embed access is controlled by the event organizer&apos;s domain/IP
          allowlist.
        </p>
      </div>
    </main>
  );
}
