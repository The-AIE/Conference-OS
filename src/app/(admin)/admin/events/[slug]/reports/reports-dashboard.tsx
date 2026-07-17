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
  generatedAt: Date;
  sentAt: Date | null;
  token: string;
  reportData: Record<string, unknown> | null;
}

interface Registration {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  createdAt: Date;
  ticketType: {
    name: string;
  };
}

interface ReportsDashboardProps {
  event: ReportEvent;
  reports: PromoterReport[];
  registrations: Registration[];
}

export default function ReportsDashboard({
  event,
  reports,
  registrations,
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

  const copyReportLink = (token: string) => {
    const url = `${window.location.origin}/reports/${event.slug}/${token}`;
    navigator.clipboard.writeText(url);
    setSuccess("Report link copied to clipboard");
  };

  // Calculate registration stats by ticket type
  const statsByTicket = registrations.reduce(
    (acc, reg) => {
      const ticketName = reg.ticketType.name;
      acc[ticketName] = (acc[ticketName] || 0) + 1;
      return acc;
    },
    {} as Record<string, number>
  );

  return (
    <div className="space-y-6">
      {/* Alert Messages */}
      {error && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/20 p-4">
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
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">
                Promoter Name
              </label>
              <input
                type="text"
                name="promoterName"
                required
                placeholder="Enter promoter name"
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">
                Promoter Email
              </label>
              <input
                type="email"
                name="promoterEmail"
                required
                placeholder="promoter@example.com"
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">
                Report Type
              </label>
              <select
                name="reportType"
                className="w-full px-3 py-2 rounded bg-slate-700 border border-slate-600 text-white focus:outline-none focus:border-blue-500"
              >
                <option value="SUMMARY">Summary</option>
                <option value="DETAILED">Detailed</option>
                <option value="CUSTOM">Custom</option>
              </select>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">
                Period
              </label>
              <select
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
              {registrations.length}
            </span>
          </div>

          {Object.entries(statsByTicket).map(([ticketName, count]) => (
            <div
              key={ticketName}
              className="flex justify-between items-center py-2 text-gray-400"
            >
              <span>{ticketName}</span>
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
              <thead>
                <tr className="border-b border-slate-700">
                  <th className="text-left py-3 px-4 text-gray-400">
                    Promoter
                  </th>
                  <th className="text-left py-3 px-4 text-gray-400">Email</th>
                  <th className="text-left py-3 px-4 text-gray-400">Type</th>
                  <th className="text-left py-3 px-4 text-gray-400">
                    Generated
                  </th>
                  <th className="text-left py-3 px-4 text-gray-400">Status</th>
                  <th className="text-left py-3 px-4 text-gray-400">Actions</th>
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
                      {new Date(report.generatedAt).toLocaleDateString()}
                    </td>
                    <td className="py-3 px-4">
                      {report.sentAt ? (
                        <span className="inline-flex items-center rounded-full bg-green-500/10 px-2 py-1 text-xs font-medium text-green-400 border border-green-500/20">
                          Sent
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-full bg-yellow-500/10 px-2 py-1 text-xs font-medium text-yellow-400 border border-yellow-500/20">
                          Pending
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
                        >
                          Copy Link
                        </button>
                        {!report.sentAt && (
                          <button
                            onClick={() =>
                              handleSendReport(report.id, report.promoterEmail)
                            }
                            disabled={isSending === report.id}
                            className="text-green-400 hover:text-green-300 text-xs font-medium disabled:opacity-50"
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
