'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState } from 'react';
import { Event } from '@prisma/client';
import { getAnalyticsData } from './actions';
import { toast } from 'sonner';

interface RegistrationData {
  status: string;
  createdAt: Date;
  ticketType: { name: string };
}

interface AnalyticsData {
  totalRegistrations: number;
  confirmedRegistrations: number;
  checkedInRegistrations: number;
  cancelledRegistrations: number;
  registrationsByTicketType: Record<string, number>;
  registrationsByStatus: Record<string, number>;
  registrationTimeline: Array<{ date: string; count: number }>;
  checkInRate: number;
}

interface AnalyticsDashboardProps {
  event: Pick<Event, 'id' | 'name' | 'slug'> & {
    registrations: RegistrationData[];
  };
}

export default function AnalyticsDashboard({ event }: AnalyticsDashboardProps) {
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    const loadAnalytics = async () => {
      try {
        const data = await getAnalyticsData(event.id);
        setAnalytics(data);
      } catch (error) {
        console.error('Failed to load analytics:', error);
        toast.error('Failed to load analytics data');
      } finally {
        setIsLoading(false);
      }
    };

    loadAnalytics();
    const interval = setInterval(loadAnalytics, 60000); // Auto-refresh every 60 seconds
    return () => clearInterval(interval);
  }, [event.id]);

  if (isLoading) {
    return (
      <div className="space-y-8">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => (
            <div key={i} className="bg-gray-800 rounded-lg p-6 animate-pulse">
              <div className="h-8 bg-gray-700 rounded w-24 mb-2"></div>
              <div className="h-6 bg-gray-700 rounded w-16"></div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (!analytics) {
    return (
      <div className="bg-gray-800 rounded-lg p-6 text-center text-gray-400">
        Unable to load analytics data
      </div>
    );
  }

  const ticketTypeEntries = Object.entries(analytics.registrationsByTicketType || {});
  const statusEntries = Object.entries(analytics.registrationsByStatus || {});

  return (
    <div className="space-y-8">
      {/* KPI Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-gray-800 rounded-lg p-6">
          <p className="text-sm text-gray-400 mb-2">Total Registrations</p>
          <p className="text-3xl font-bold">{analytics.totalRegistrations}</p>
        </div>
        <div className="bg-gray-800 rounded-lg p-6">
          <p className="text-sm text-gray-400 mb-2">Confirmed</p>
          <p className="text-3xl font-bold text-blue-400">
            {analytics.confirmedRegistrations}
          </p>
        </div>
        <div className="bg-gray-800 rounded-lg p-6">
          <p className="text-sm text-gray-400 mb-2">Checked In</p>
          <p className="text-3xl font-bold text-green-400">
            {analytics.checkedInRegistrations}
          </p>
        </div>
        <div className="bg-gray-800 rounded-lg p-6">
          <p className="text-sm text-gray-400 mb-2">Check-In Rate</p>
          <p className="text-3xl font-bold text-purple-400">
            {analytics.checkInRate}%
          </p>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Registration Timeline */}
        <div className="bg-gray-800 rounded-lg p-6">
          <h2 className="text-lg font-semibold mb-4">Registration Timeline</h2>
          <div className="space-y-2">
            {analytics.registrationTimeline && analytics.registrationTimeline.length > 0 ? (
              analytics.registrationTimeline.map((point, idx) => (
                <div key={idx} className="flex items-center justify-between">
                  <span className="text-sm text-gray-400">{point.date}</span>
                  <div className="flex-1 mx-4 bg-gray-700 rounded h-2 relative">
                    <div
                      className="bg-blue-500 h-2 rounded"
                      style={{
                        width: `${(point.count / Math.max(...analytics.registrationTimeline.map(p => p.count))) * 100}%`,
                      }}
                    ></div>
                  </div>
                  <span className="text-sm font-medium">{point.count}</span>
                </div>
              ))
            ) : (
              <p className="text-gray-400">No registration data available</p>
            )}
          </div>
        </div>

        {/* Ticket Type Breakdown */}
        <div className="bg-gray-800 rounded-lg p-6">
          <h2 className="text-lg font-semibold mb-4">Registrations by Ticket Type</h2>
          <div className="space-y-3">
            {ticketTypeEntries.length > 0 ? (
              ticketTypeEntries.map(([type, count]) => (
                <div key={type} className="flex items-center justify-between">
                  <span className="text-gray-300">{type}</span>
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-[150px] bg-gray-700 rounded h-2">
                      <div
                        className="bg-green-500 h-2 rounded"
                        style={{
                          width: `${(count / analytics.totalRegistrations) * 100}%`,
                        }}
                      ></div>
                    </div>
                    <span className="text-sm font-medium w-12 text-right">{count}</span>
                  </div>
                </div>
              ))
            ) : (
              <p className="text-gray-400">No ticket type data available</p>
            )}
          </div>
        </div>
      </div>

      {/* Status Breakdown */}
      <div className="bg-gray-800 rounded-lg p-6">
        <h2 className="text-lg font-semibold mb-4">Registration Status Breakdown</h2>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {statusEntries.length > 0 ? (
            statusEntries.map(([status, count]) => {
              const percentage = (count / analytics.totalRegistrations) * 100;
              const statusColors: Record<string, string> = {
                PENDING: 'bg-yellow-600',
                CONFIRMED: 'bg-blue-600',
                CHECKED_IN: 'bg-green-600',
                CANCELLED: 'bg-red-600',
              };
              const statusLabels: Record<string, string> = {
                PENDING: 'Pending',
                CONFIRMED: 'Confirmed',
                CHECKED_IN: 'Checked In',
                CANCELLED: 'Cancelled',
              };

              return (
                <div key={status} className="bg-gray-700 rounded-lg p-4">
                  <p className="text-sm text-gray-300 mb-2">
                    {statusLabels[status] || status}
                  </p>
                  <p className="text-2xl font-bold mb-3">{count}</p>
                  <div className="w-full bg-gray-600 rounded h-2">
                    <div
                      className={`h-2 rounded ${statusColors[status] || 'bg-gray-500'}`}
                      style={{ width: `${percentage}%` }}
                    ></div>
                  </div>
                  <p className="text-xs text-gray-400 mt-2">{percentage.toFixed(1)}%</p>
                </div>
              );
            })
          ) : (
            <p className="text-gray-400 col-span-full">No status data available</p>
          )}
        </div>
      </div>

      {/* Summary Stats */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-gray-800 rounded-lg p-6 border border-gray-700">
          <h3 className="text-sm font-semibold text-gray-300 mb-4">ESP Sync Status</h3>
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 bg-green-500 rounded-full"></div>
            <span className="text-sm text-gray-400">Synced to Email Provider</span>
          </div>
          <p className="text-xs text-gray-500 mt-2">
            {analytics.totalRegistrations} contacts synced
          </p>
        </div>

        <div className="bg-gray-800 rounded-lg p-6 border border-gray-700">
          <h3 className="text-sm font-semibold text-gray-300 mb-4">CFP Status</h3>
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 bg-blue-500 rounded-full"></div>
            <span className="text-sm text-gray-400">Submissions Processing</span>
          </div>
          <p className="text-xs text-gray-500 mt-2">Review all talks in admin panel</p>
        </div>

        <div className="bg-gray-800 rounded-lg p-6 border border-gray-700">
          <h3 className="text-sm font-semibold text-gray-300 mb-4">Scholarship Status</h3>
          <div className="flex items-center gap-2">
            <div className="w-3 h-3 bg-purple-500 rounded-full"></div>
            <span className="text-sm text-gray-400">Open Applications</span>
          </div>
          <p className="text-xs text-gray-500 mt-2">Manage scholarships in settings</p>
        </div>
      </div>
    </div>
  );
}
