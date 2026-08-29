/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import type { MessagingBroadcast } from './messaging-client-types';

interface MessagingHistoryTableProps {
  broadcasts: MessagingBroadcast[];
}

export function MessagingHistoryTable({
  broadcasts,
}: MessagingHistoryTableProps) {
  return (
    <div className="bg-gray-800 rounded-lg overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-700">
        <h2 className="text-lg font-semibold">Recent broadcasts</h2>
      </div>
      {broadcasts.length === 0 ? (
        <p className="px-6 py-8 text-center text-gray-500 text-sm">
          No broadcasts yet.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-700 text-gray-400">
                <th className="text-left py-3 px-4 font-medium">When</th>
                <th className="text-left py-3 px-4 font-medium">Channel</th>
                <th className="text-left py-3 px-4 font-medium">Audience</th>
                <th className="text-left py-3 px-4 font-medium">Subject</th>
                <th className="text-right py-3 px-4 font-medium">Email</th>
                <th className="text-right py-3 px-4 font-medium">SMS</th>
                <th className="text-right py-3 px-4 font-medium">
                  Failed deliveries
                </th>
                <th className="text-left py-3 px-4 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {broadcasts.map((broadcast) => (
                <tr
                  key={broadcast.id}
                  className="border-b border-gray-700/60"
                >
                  <td className="py-3 px-4 text-gray-400 whitespace-nowrap">
                    <time
                      dateTime={broadcast.sentAt ?? broadcast.createdAt}
                      suppressHydrationWarning
                    >
                      {new Date(
                        broadcast.sentAt ?? broadcast.createdAt
                      ).toLocaleString()}
                    </time>
                  </td>
                  <td className="py-3 px-4">{broadcast.channel}</td>
                  <td className="py-3 px-4 text-gray-300 max-w-xs truncate">
                    {broadcast.audienceLabel}
                  </td>
                  <td className="py-3 px-4 text-gray-300 max-w-xs truncate">
                    {broadcast.subject ?? '—'}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {broadcast.emailSent}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {broadcast.smsSent}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {broadcast.failedCount > 0 ? (
                      <span className="text-red-400">
                        {broadcast.failedCount}
                      </span>
                    ) : (
                      0
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`text-xs px-2 py-1 rounded ${
                        broadcast.status === 'SENT'
                          ? 'bg-green-900 text-green-200'
                          : broadcast.status === 'PARTIAL'
                            ? 'bg-yellow-900 text-yellow-200'
                            : broadcast.status === 'FAILED'
                              ? 'bg-red-900 text-red-200'
                              : 'bg-gray-700 text-gray-300'
                      }`}
                    >
                      {broadcast.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
