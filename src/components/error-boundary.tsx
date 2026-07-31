/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";
import { captureClientError } from "@/lib/client-errors";
import { ERROR_CODES, formatErrorForUser } from "@/lib/errors";
import { ReportProblemWidget } from "@/components/report-problem-widget";

type Props = {
  children: ReactNode;
  /** Optional fallback UI; defaults to a simple recovery panel. */
  fallback?: ReactNode;
  /** Logical source label for logs (e.g. "root", "organizer"). */
  source?: string;
};

type State = {
  error: Error | null;
};

/**
 * Client error boundary (#516). Logs ERR_CLI_001 with context and shows a
 * recoverable UI. Wrap interactive subtrees; the root layout uses
 * AppErrorBoundary around children.
 */
export class AppErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    captureClientError({
      code: "ERR_CLI_001",
      message: error.message || ERROR_CODES.ERR_CLI_001.message,
      source: this.props.source ?? "error-boundary",
      context: {
        componentStack: info.componentStack?.slice(0, 2000),
        name: error.name,
      },
    });
  }

  private handleReset = () => {
    this.setState({ error: null });
  };

  render() {
    if (!this.state.error) {
      return this.props.children;
    }

    if (this.props.fallback) {
      return this.props.fallback;
    }

    const userMessage = formatErrorForUser(
      "ERR_CLI_001",
      ERROR_CODES.ERR_CLI_001.message
    );

    return (
      <div
        role="alert"
        className="mx-auto my-12 max-w-lg rounded-lg border border-red-800 bg-red-950/40 px-6 py-5 text-red-50"
      >
        <h2 className="text-lg font-semibold">Something went wrong</h2>
        <p className="mt-2 text-sm text-red-100/90">{userMessage}</p>
        <p className="mt-2 text-xs text-red-200/70">
          If this keeps happening, share the error code with support.
        </p>
        <button
          type="button"
          onClick={this.handleReset}
          className="mt-4 rounded-md bg-red-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300"
        >
          Try again
        </button>
        <div className="mt-3 border-t border-red-800/50 pt-3">
          <ReportProblemWidget
            prefill={{
              errorCode: "ERR_CLI_001",
              source: this.props.source ?? "error-boundary",
            }}
            className="text-xs font-medium text-red-100 underline underline-offset-2 opacity-90 hover:opacity-100"
          />
        </div>
      </div>
    );
  }
}
