'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Upload, X } from 'lucide-react';
import type { VirtualManagerController } from '../use-virtual-manager-controller';

export function VirtualRegistrationsModal({
  controller,
}: {
  controller: VirtualManagerController;
}) {
  const {
    handleOpenCsvImport,
    registrations,
    selectedVirtualSessionId,
    setShowRegistrationsModal,
    showRegistrationsModal,
    virtualSessions,
  } = controller;

  return (
    <>
      {/* Registrations Modal */}
      {showRegistrationsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="relative w-full max-w-4xl rounded-lg bg-gray-800 p-8 max-h-[90vh] overflow-y-auto">
            <button
              onClick={() => setShowRegistrationsModal(false)}
              className="absolute right-4 top-4 rounded-lg p-2 text-gray-400 hover:bg-gray-700"
            >
              <X className="h-6 w-6" />
            </button>

            <div className="mb-6 flex flex-wrap items-center justify-between gap-3 pr-10">
              <h2 className="text-2xl font-bold text-white">Virtual Session Attendees</h2>
              {selectedVirtualSessionId && (
                <button
                  type="button"
                  onClick={() => {
                    const session = virtualSessions.find(
                      (s) => s.virtualSession?.id === selectedVirtualSessionId
                    );
                    handleOpenCsvImport(
                      selectedVirtualSessionId,
                      session?.title ?? 'Virtual session'
                    );
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
                >
                  <Upload className="h-4 w-4" aria-hidden={true} />
                  Import WebinarJam CSV
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-gray-300">
                <thead className="border-b border-gray-700">
                  <tr>
                    <th className="px-4 py-3 text-left font-semibold text-white">Name</th>
                    <th className="px-4 py-3 text-left font-semibold text-white">Email</th>
                    <th className="px-4 py-3 text-left font-semibold text-white">Organization</th>
                    <th className="px-4 py-3 text-left font-semibold text-white">Watch Time</th>
                    <th className="px-4 py-3 text-left font-semibold text-white">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-700">
                  {registrations.map((reg) => (
                    <tr key={reg.id} className="hover:bg-gray-700/50">
                      <td className="px-4 py-3">
                        {reg.firstName} {reg.lastName}
                      </td>
                      <td className="px-4 py-3">{reg.email}</td>
                      <td className="px-4 py-3">{reg.organization || '-'}</td>
                      <td className="px-4 py-3">
                        {reg.watchTimeSeconds
                          ? `${Math.round(reg.watchTimeSeconds / 60)}m`
                          : '-'}
                      </td>
                      <td className="px-4 py-3">
                        {reg.joinedAt ? (
                          <span className="text-green-400">Attended</span>
                        ) : (
                          <span className="text-yellow-400">Registered</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {registrations.length === 0 && (
                <div className="text-center py-8 text-gray-400">
                  No registrations yet
                </div>
              )}
            </div>

            <div className="mt-6 flex justify-end">
              <button
                onClick={() => setShowRegistrationsModal(false)}
                className="rounded-lg border border-gray-600 px-6 py-2 font-semibold text-gray-300 hover:bg-gray-700 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
