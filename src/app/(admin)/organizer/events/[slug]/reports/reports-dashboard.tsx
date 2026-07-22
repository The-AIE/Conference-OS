"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from "react";
import { generateReportAction, sendReportAction } from "./actions";
import LoadingSpinner from "@/components/loading-spinner";

interface ReportEvent {
  id: string;
  slug: string;
  name: string;
  startDate: Date;
  endDate: Date;
}

interface PromoterReport {
  id: string;
  promoterName: string;
  promoterEmail: string;
  reportType: string;
  periodStart: Date | null;
  periodEnd: Date | null;
  generatedAt: string;
  generatedAtLabel: string;
  sentAt: Date | null;
  token: string;
  reportData: Record<string, unknown> | null;
}

interface RegistrationSummary {
  total: number;
  byTicketType: Array<{
    id: string;
    ticketType: string;
    count: number;
  }>;
}

interface ReportsDashboardProps {
  event: ReportEvent;
  reports: PromoterReport[];
  registrationSummary: RegistrationSummary;
}

export default function ReportsDashboard({
  event,
  reports,
  registrationSummary,
}: ReportsDashboardProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [isSending, setIsSending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleGenerateReport = async (formData: FormData) => {
    setIsLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const result = await generateReportAction(formData, event.slug);
      if (result.success) {
        setSuccess(`Report generated successfully: ${result.reportId}`);
      } else {
        setError(result.error || "Failed to generate report");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "An unexpected error occurred"
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendReport = async (reportId: string, email: string) => {
    setIsSending(reportId);
    setError(null);
    setSuccess(null);

    try {
      const result = await sendReportAction(reportId, event.slug);
      if (result.success) {
        setSuccess(`Report sent to ${email}`);
      } else {
        setError(result.error || "Failed to send report");
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "An unexpected error occurred"
      );
    } finally {
      setIsSending(null);
    }
  };

  const copyReportLink = async (token: string) => {
    const url = `${window.location.origin}/reports/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setSuccess("Report link copied to clipboard");
    } catch {
      setError("Unable to copy the report link");
    }
  };

  return (
    <div className="space-y-6">
      {/* Alert Messages */}
      {error && (
        <div
          className="rounded-lg bg-red-500/10 border border-red-500/20 p-4"
          role="alert"
        >
          <p className="text-red-400">{error}</p>
        </div>
      )}
      {success && (
        <div className="rounded-lg bg-green-500/10 border border-green-500/20 p-4">
          <p className="text-green-400">{success}</p>
        </div>
      )}

      {/* Generate New Report Card */}
      <div className="rounded-lg bg-slate-800/40 border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-white mb-4">
          Generate New Report
        </h2>

        <form
          action={handleGenerateReport}
          className="space-y-4"
        >
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label
                className="block text-sm font-medium text-gray-300 mb-2"
                htmlFor="promoter-report-name"
              >
                Promoter Name
              </label>
              <input
                type="text"
                id="promoter-report-name"
                name="promoterName"
                required
                placeholder="Enter promoter name"
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label
                className="block text-sm font-medium text-gray-300 mb-2"
                htmlFor="promoter-report-email"
              >
                Promoter Email
              </label>
              <input
                type="email"
                id="promoter-report-email"
                name="promoterEmail"
                required
                placeholder="promoter@example.com"
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label
                className="block text-sm font-medium text-gray-300 mb-2"
                htmlFor="promoter-report-type"
              >
                Report Type
              </label>
              <select
                id="promoter-report-type"
                name="reportType"
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white focus:outline-none focus:border-blue-500"
              >
                <option value="SUMMARY">Summary</option>
                <option value="DETAILED">Detailed</option>
                <option value="CUSTOM">Custom</option>
              </select>
            </div>

            <div>
              <label
                className="block text-sm font-medium text-gray-300 mb-2"
                htmlFor="promoter-report-period"
              >
                Period
              </label>
              <select
                id="promoter-report-period"
                name="period"
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white focus:outline-none focus:border-blue-500"
              >
                <option value="EVENT_PERIOD">Event Period</option>
                <option value="CUSTOM">Custom Dates</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="px-4 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            {isLoading ? <LoadingSpinner /> : "Generate Report"}
          </button>
        </form>
      </div>

      {/* Registration Stats Card */}
      <div className="rounded-lg bg-slate-800/40 border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-white mb-4">
          Registration Summary
        </h2>

        <div className="space-y-3">
          <div className="flex justify-between items-center py-2 border-b border-slate-700/50">
            <span className="text-gray-300">Total Registrations</span>
            <span className="text-xl font-bold text-white">
              {registrationSummary.total}
            </span>
          </div>

          {registrationSummary.byTicketType.map(({ id, ticketType, count }) => (
            <div
              key={id}
              className="flex justify-between items-center py-2 text-gray-400"
            >
              <span>{ticketType}</span>
              <span className="font-medium text-white">{count}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Reports List */}
      <div className="rounded-lg bg-slate-800/40 border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-white mb-4">
          Generated Reports
        </h2>

        {reports.length === 0 ? (
          <p className="text-gray-400">No reports generated yet</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Generated promoter reports</caption>
              <thead>
                <tr className="border-b border-slate-700">
                  <th className="text-left py-3 px-4 text-gray-400" scope="col">
                    Promoter
                  </th>
                  <th className="text-left py-3 px-4 text-gray-400" scope="col">Email</th>
                  <th className="text-left py-3 px-4 text-gray-400" scope="col">Type</th>
                  <th className="text-left py-3 px-4 text-gray-400" scope="col">
                    Generated
                  </th>
                  <th className="text-left py-3 px-4 text-gray-400" scope="col">Status</th>
                  <th className="text-left py-3 px-4 text-gray-400" scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {reports.map((report) => (
                  <tr
                    key={report.id}
                    className="border-b border-slate-700/50 hover:bg-slate-700/20"
                  >
                    <td className="py-3 px-4 text-gray-300">
                      {report.promoterName}
                    </td>
                    <td className="py-3 px-4 text-gray-300">
                      {report.promoterEmail}
                    </td>
                    <td className="py-3 px-4 text-gray-300">
                      <span className="inline-flex items-center rounded-full bg-blue-500/10 px-2 py-1 text-xs font-medium text-blue-400 border border-blue-500/20">
                        {report.reportType}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-gray-400 text-xs">
                      <time dateTime={report.generatedAt}>
                        {report.generatedAtLabel}
                      </time>
                    </td>
                    <td className="py-3 px-4">
                      {report.sentAt ? (
                        <span className="inline-flex items-center rounded-full bg-green-500/10 px-2 py-1 text-xs font-medium text-green-400 border border-green-500/20">
                          Sent
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-yellow-500/10 px-2 py-1 text-xs font-medium text-yellow-400 border border-yellow-500/20">
                          Not sent
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex gap-2">
                        <button
                          onClick={() =>
                            copyReportLink(report.token)
                          }
                          className="text-blue-400 hover:text-blue-300 text-xs font-medium"
                          type="button"
                        >
                          Copy Link
                        </button>
                        {!report.sentAt && (
                          <button
                            onClick={() =>
                              handleSendReport(report.id, report.promoterEmail)
                            }
                            disabled={isSending === report.id}
                            title="Email delivery isn’t configured yet — use Copy Link to share this report"
                            className="text-green-400 hover:text-green-300 text-xs font-medium disabled:opacity-50"
                            type="button"
                          >
                            {isSending === report.id ? "Sending..." : "Send"}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
