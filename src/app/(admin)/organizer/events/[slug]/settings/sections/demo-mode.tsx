'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Event } from '@prisma/client';
import { updateDemoMode } from '../actions';
import { toast } from 'sonner';

interface DemoModeSectionProps {
  event: Event;
}

export default function DemoModeSection({ event }: DemoModeSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [demoMode, setDemoMode] = useState<boolean | null>(event.demoMode);

  const handleToggle = async () => {
    setIsLoading(true);
    try {
      await updateDemoMode(event.id, !demoMode);
      setDemoMode(!demoMode);
      toast.success(demoMode ? 'Demo Mode disabled' : 'Demo Mode enabled');
    } catch (error) {
      toast.error('Failed to update Demo Mode');
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl font-bold text-white mb-6">Demo Mode</h2>

      <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
        <p className="text-sm text-gray-400 mb-6">
          When enabled, visitors to this event can select any supported event role
          from a dropdown and preview the experience as that role in read-only mode.
          Demo Mode never grants authentication, access, or the ability to modify data.
        </p>

        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="demoMode"
              checked={demoMode ?? false}
              onChange={handleToggle}
              disabled={isLoading}
              className="rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
            />
            <label
              htmlFor="demoMode"
              className="text-sm font-medium text-gray-300"
            >
              Enable Demo Mode for this event
            </label>
          </div>

          {demoMode && (
            <div className="rounded-lg border border-yellow-600/40 bg-yellow-900/20 p-4">
              <h3 className="text-sm font-semibold text-yellow-200 mb-2">
                Demo Mode is ON
              </h3>
              <ul className="text-xs text-yellow-100/70 space-y-1 list-disc pl-4">
                <li>Visitors can browse to <code className="text-yellow-100">/?demo</code> to discover demo-enabled events.</li>
                <li>On this event page, a role selector lets visitors preview the read-only experience as any supported role.</li>
                <li>All mutations are rejected server-side — visitors cannot register, message, or modify anything.</li>
                <li>Sensitive data (PII, credentials, integrations, billing) is never exposed through the demo projection.</li>
              </ul>
            </div>
          )}

          <div className="rounded-lg border border-gray-700 bg-gray-900/40 p-4">
            <h3 className="text-sm font-semibold text-gray-200 mb-2">
              Security guarantees
            </h3>
            <ul className="text-xs text-gray-400 space-y-1 list-disc pl-4">
              <li>Demo Mode is persona simulation only — it never impersonates real Clerk sessions or roles.</li>
              <li>The <code>?demo</code> query flag changes UI only; it never grants authentication or access.</li>
              <li>Every demo read passes through a server-side allowlist/projection with redacted fields.</li>
              <li>Server Actions and API routes reject all mutations when the event has Demo Mode enabled — the guard reads the database flag, not any client-supplied parameter.</li>
              <li>Demo role selection is event-scoped — no cross-event data leakage.</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
