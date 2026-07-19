'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState, useEffect, useCallback } from 'react';
import { Event } from '@prisma/client';
import {
  searchAttendees,
  checkInAttendee,
  undoCheckIn,
  getCheckInStats,
  lookupByQrCode,
} from './actions';
import { toast } from 'sonner';
import { PersonAvatar } from '@/components/person-avatar';

interface Attendee {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  avatarUrl: string | null;
  ticketTypeName: string;
  status: string;
  checkInAt: Date | null;
  qrCode: string;
}

interface CheckInStats {
  total: number;
  checkedIn: number;
  remaining: number;
  percentage: number;
}

interface CheckInAppProps {
  event: Pick<Event, 'id' | 'name' | 'slug'>;
}

export default function CheckInApp({ event }: CheckInAppProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [qrInput, setQrInput] = useState('');
  const [attendees, setAttendees] = useState<Attendee[]>([]);
  const [stats, setStats] = useState<CheckInStats | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingStats, setIsLoadingStats] = useState(true);

  // Load stats on mount and set up auto-refresh
  useEffect(() => {
    const loadStats = async () => {
      try {
        const data = await getCheckInStats(event.id);
        setStats(data);
      } catch (error) {
        console.error('Failed to load check-in stats:', error);
      } finally {
        setIsLoadingStats(false);
      }
    };

    loadStats();
    const interval = setInterval(loadStats, 30000); // Auto-refresh every 30 seconds
    return () => clearInterval(interval);
  }, [event.id]);

  const handleSearch = useCallback(async (query: string) => {
    if (!query.trim()) {
      setAttendees([]);
      return;
    }

    setIsSearching(true);
    try {
      const results = await searchAttendees(event.id, query);
      setAttendees(results);
    } catch (error) {
      console.error('Search failed:', error);
      toast.error('Failed to search attendees');
    } finally {
      setIsSearching(false);
    }
  }, [event.id]);

  const handleQrCodeInput = async (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;

    const code = qrInput.trim();
    if (!code) return;

    setQrInput('');
    setIsSearching(true);

    try {
      const result = await lookupByQrCode(code);
      if (result) {
        setAttendees([result]);
        // Auto check-in if confirmed
        if (result.status === 'CONFIRMED') {
          await handleCheckIn(result.id);
        }
      } else {
        toast.error('QR code not found');
      }
    } catch (error) {
      console.error('QR lookup failed:', error);
      toast.error('Failed to lookup QR code');
    } finally {
      setIsSearching(false);
    }
  };

  const handleCheckIn = async (attendeeId: string) => {
    try {
      await checkInAttendee(attendeeId);
      toast.success('Attendee checked in successfully');

      // Update attendee status in list
      setAttendees((prev) =>
        prev.map((a) =>
          a.id === attendeeId
            ? { ...a, status: 'CHECKED_IN', checkInAt: new Date() }
            : a
        )
      );

      // Refresh stats
      const updatedStats = await getCheckInStats(event.id);
      setStats(updatedStats);
    } catch (error) {
      console.error('Check-in failed:', error);
      toast.error('Failed to check in attendee');
    }
  };

  const handleUndoCheckIn = async (attendeeId: string) => {
    try {
      await undoCheckIn(attendeeId);
      toast.success('Check-in undone');

      // Update attendee status in list
      setAttendees((prev) =>
        prev.map((a) =>
          a.id === attendeeId
            ? { ...a, status: 'CONFIRMED', checkInAt: null }
            : a
        )
      );

      // Refresh stats
      const updatedStats = await getCheckInStats(event.id);
      setStats(updatedStats);
    } catch (error) {
      console.error('Undo check-in failed:', error);
      toast.error('Failed to undo check-in');
    }
  };

  return (
    <div className="space-y-8">
      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {isLoadingStats ? (
          <>
            <div className="bg-gray-800 rounded-lg p-6 animate-pulse">
              <div className="h-8 bg-gray-700 rounded w-24 mb-2"></div>
              <div className="h-6 bg-gray-700 rounded w-16"></div>
            </div>
            <div className="bg-gray-800 rounded-lg p-6 animate-pulse">
              <div className="h-8 bg-gray-700 rounded w-24 mb-2"></div>
              <div className="h-6 bg-gray-700 rounded w-16"></div>
            </div>
            <div className="bg-gray-800 rounded-lg p-6 animate-pulse">
              <div className="h-8 bg-gray-700 rounded w-24 mb-2"></div>
              <div className="h-6 bg-gray-700 rounded w-16"></div>
            </div>
            <div className="bg-gray-800 rounded-lg p-6 animate-pulse">
              <div className="h-8 bg-gray-700 rounded w-24 mb-2"></div>
              <div className="h-6 bg-gray-700 rounded w-16"></div>
            </div>
          </>
        ) : stats ? (
          <>
            <div className="bg-gray-800 rounded-lg p-6">
              <p className="text-sm text-gray-400 mb-2">Total Registered</p>
              <p className="text-3xl font-bold">{stats.total}</p>
            </div>
            <div className="bg-gray-800 rounded-lg p-6">
              <p className="text-sm text-gray-400 mb-2">Checked In</p>
              <p className="text-3xl font-bold text-green-400">{stats.checkedIn}</p>
            </div>
            <div className="bg-gray-800 rounded-lg p-6">
              <p className="text-sm text-gray-400 mb-2">Remaining</p>
              <p className="text-3xl font-bold text-yellow-400">{stats.remaining}</p>
            </div>
            <div className="bg-gray-800 rounded-lg p-6">
              <p className="text-sm text-gray-400 mb-2">Check-In Rate</p>
              <p className="text-3xl font-bold text-blue-400">{stats.percentage}%</p>
            </div>
          </>
        ) : null}
      </div>

      {/* Search & QR Input Section */}
      <div className="bg-gray-800 rounded-lg p-6 space-y-4">
        <h2 className="text-lg font-semibold">Search Attendees</h2>

        <div>
          <label className="block text-sm text-gray-300 mb-2">
            Search by Name, Email, or QR Code
          </label>
          <input
            type="text"
            placeholder="John Doe, john@example.com, or QR code..."
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              handleSearch(e.target.value);
            }}
            className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div>
          <label className="block text-sm text-gray-300 mb-2">
            QR Code Scanner Input (Press Enter)
          </label>
          <input
            type="text"
            placeholder="Paste QR code here..."
            value={qrInput}
            onChange={(e) => setQrInput(e.target.value)}
            onKeyDown={handleQrCodeInput}
            autoFocus
            className="w-full px-4 py-2 bg-gray-700 border border-gray-600 rounded-lg text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex gap-2">
          <button
            onClick={() => {
              const updatedStats = stats && {
                ...stats,
                total: stats.total,
                checkedIn: stats.checkedIn,
                remaining: stats.remaining,
                percentage: stats.percentage,
              };
              if (updatedStats) setStats(updatedStats);
            }}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg font-medium transition"
          >
            Refresh Stats
          </button>
          <button className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg font-medium transition">
            Print Badges
          </button>
        </div>
      </div>

      {/* Attendees List */}
      <div className="bg-gray-800 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-700">
          <h2 className="text-lg font-semibold">
            {attendees.length > 0
              ? `Search Results (${attendees.length})`
              : 'Search results will appear here'}
          </h2>
        </div>

        {isSearching ? (
          <div className="px-6 py-8 text-center text-gray-400">
            Searching...
          </div>
        ) : attendees.length > 0 ? (
          <div className="divide-y divide-gray-700">
            {attendees.map((attendee) => (
              <div
                key={attendee.id}
                className="px-6 py-4 hover:bg-gray-700 transition flex items-center justify-between"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <PersonAvatar
                    name={`${attendee.firstName} ${attendee.lastName}`}
                    uploadedAvatarUrl={attendee.avatarUrl}
                    className="h-11 w-11 bg-gray-700 text-sm text-gray-200"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">
                      {attendee.firstName} {attendee.lastName}
                    </p>
                    <p className="truncate text-sm text-gray-400">{attendee.email}</p>
                    <div className="mt-2 flex flex-wrap gap-4 text-sm">
                      <span className="text-gray-400">
                        {attendee.ticketTypeName}
                      </span>
                      <span
                        className={`font-medium ${
                          attendee.status === 'CHECKED_IN'
                            ? 'text-green-400'
                            : attendee.status === 'CANCELLED'
                            ? 'text-red-400'
                            : 'text-yellow-400'
                        }`}
                      >
                        {attendee.status}
                      </span>
                      {attendee.checkInAt && (
                        <span className="text-gray-400">
                          {new Date(attendee.checkInAt).toLocaleTimeString()}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex gap-2">
                  {attendee.status === 'CHECKED_IN' ? (
                    <button
                      onClick={() => handleUndoCheckIn(attendee.id)}
                      className="px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg font-medium text-sm transition"
                    >
                      Undo Check-In
                    </button>
                  ) : attendee.status === 'CANCELLED' ? (
                    <button disabled className="px-4 py-2 bg-gray-600 rounded-lg font-medium text-sm text-gray-400 cursor-not-allowed">
                      Cancelled
                    </button>
                  ) : (
                    <button
                      onClick={() => handleCheckIn(attendee.id)}
                      className="px-4 py-2 bg-green-600 hover:bg-green-700 rounded-lg font-medium text-sm transition"
                    >
                      Check In
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
