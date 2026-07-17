/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
export const dynamic = 'force-dynamic';

import { prisma } from '@/lib/db';
import { notFound } from 'next/navigation';
import { format } from 'date-fns';
import { Printer } from 'lucide-react';

interface ReportPageProps {
  params: Promise<{
    token: string;
  }>;
}

export default async function ReportPage({ params }: ReportPageProps) {
  const { token } = await params;

  const report = await prisma.promoterReport.findUnique({
    where: { token },
    include: {
      event: true,
    },
  });

  if (!report) {
    notFound();
  }

  const reportData = report.reportData as Record<string, unknown>;

  const renderValue = (value: unknown): React.ReactNode => {
    if (value === null || value === undefined) {
      return <span className="text-gray-400">—</span>;
    }

    if (typeof value === 'boolean') {
      return value ? 'Yes' : 'No';
    }

    if (typeof value === 'number') {
      return value.toLocaleString();
    }

    if (typeof value === 'string') {
      return value;
    }

    if (Array.isArray(value)) {
      return (
        <table className="w-full text-sm border-collapse">
          <tbody>
            {value.map((item, idx) => (
              <tr key={idx} className="border-b border-gray-200">
                {typeof item === 'object' && item !== null ? (
                  <td colSpan={2} className="p-2">
                    {renderValue(item)}
                  </td>
                ) : (
                  <td colSpan={2} className="p-2">
                    {renderValue(item)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      );
    }

    if (typeof value === 'object') {
      return (
        <div className="ml-4 bg-gray-50 p-4 rounded border border-gray-200">
          {Object.entries(value).map(([key, val]) => (
            <div key={key} className="mb-3 last:mb-0">
              <dt className="text-sm font-semibold text-gray-700 mb-1">
                {key.replace(/_/g, ' ')}
              </dt>
              <dd className="text-sm text-gray-600">{renderValue(val)}</dd>
            </div>
          ))}
        </div>
      );
    }

    return String(value);
  };

  return (
    <div className="min-h-screen bg-white">
      {/* Header */}
      <div className="border-b border-gray-200 bg-white px-4 py-6 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-3xl font-bold text-gray-900">Report</h1>
            <p className="mt-2 text-sm text-gray-600">{report.event.name}</p>
          </div>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg bg-nebula-500 px-4 py-2 font-medium text-white hover:bg-nebula-600 transition-colors"
            aria-label="Print report"
          >
            <Printer className="h-4 w-4" />
            Print
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="max-w-4xl mx-auto px-4 py-12 sm:px-6 lg:px-8">
        {/* Report Metadata */}
        <div className="grid grid-cols-2 gap-6 mb-12 pb-8 border-b border-gray-200">
          <div>
            <h3 className="text-sm font-medium text-gray-600 mb-1">Report Type</h3>
            <p className="text-lg font-semibold text-gray-900">
              {report.reportType.replace(/_/g, ' ')}
            </p>
          </div>
          <div>
            <h3 className="text-sm font-medium text-gray-600 mb-1">Generated</h3>
            <p className="text-lg font-semibold text-gray-900">
              {format(report.generatedAt, 'MMM d, yyyy h:mm a')}
            </p>
          </div>
          {report.periodStart && (
            <div>
              <h3 className="text-sm font-medium text-gray-600 mb-1">Period Start</h3>
              <p className="text-lg font-semibold text-gray-900">
                {format(report.periodStart, 'MMM d, yyyy')}
              </p>
            </div>
          )}
          {report.periodEnd && (
            <div>
              <h3 className="text-sm font-medium text-gray-600 mb-1">Period End</h3>
              <p className="text-lg font-semibold text-gray-900">
                {format(report.periodEnd, 'MMM d, yyyy')}
              </p>
            </div>
          )}
        </div>

        {/* Report Data Sections */}
        <div className="space-y-8">
          {Object.entries(reportData).map(([key, value]) => (
            <section key={key}>
              <h2 className="text-xl font-bold text-gray-900 mb-4">
                {key.replace(/_/g, ' ')}
              </h2>
              <div className="bg-gray-50 p-6 rounded-lg border border-gray-200">
                {renderValue(value)}
              </div>
            </section>
          ))}
        </div>

        {/* Footer */}
        <div className="mt-12 pt-8 border-t border-gray-200 text-center">
          <p className="text-xs text-gray-500">
            Generated for: {report.promoterName} ({report.promoterEmail})
          </p>
          <p className="text-xs text-gray-500 mt-1">
            Event: {report.event.name}
          </p>
        </div>
      </div>

      {/* Print Styles */}
      <style>{`
        @media print {
          button {
            display: none !important;
          }
          body {
            background-color: white;
          }
          .border-b {
            page-break-inside: avoid;
          }
          section {
            page-break-inside: avoid;
          }
        }
      `}</style>
    </div>
  );
}
