/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use client";

import { useEffect } from "react";
import { captureException } from "@/lib/sentry/capture";
import { ERROR_CODES, formatErrorForUser } from "@/lib/errors";

/**
 * Root App Router error boundary. Reports to Sentry when configured (#589).
 * Must render its own <html>/<body> — replaces the root layout on failure.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    void captureException(error, {
      source: "global-error",
      digest: error.digest,
    });
  }, [error]);

  const userMessage = formatErrorForUser(
    "ERR_CLI_001",
    ERROR_CODES.ERR_CLI_001.message
  );

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          fontFamily:
            'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          background: "#0a0a0a",
          color: "#fafafa",
        }}
      >
        <div
          role="alert"
          style={{
            maxWidth: 512,
            margin: "48px auto",
            padding: "20px 24px",
            borderRadius: 8,
            border: "1px solid #7f1d1d",
            background: "rgba(69, 10, 10, 0.45)",
          }}
        >
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>
            Something went wrong
          </h2>
          <p style={{ margin: "12px 0 0", fontSize: 14, opacity: 0.9 }}>
            {userMessage}
          </p>
          {error.digest ? (
            <p style={{ margin: "8px 0 0", fontSize: 12, opacity: 0.65 }}>
              Reference: {error.digest}
            </p>
          ) : null}
          <button
            type="button"
            onClick={reset}
            style={{
              marginTop: 16,
              padding: "8px 12px",
              borderRadius: 6,
              border: "none",
              background: "#991b1b",
              color: "#fff",
              fontSize: 14,
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
