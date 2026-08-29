'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { AlertTriangle } from 'lucide-react';
import { MessagingAudiencePanel } from './messaging-audience-panel';
import { MessagingComposerPanel } from './messaging-composer-panel';
import { MessagingHistoryTable } from './messaging-history-table';
import type { MessagingClientProps } from './messaging-client-types';
import { useMessagingClient } from './use-messaging-client';

export default function MessagingClient(props: MessagingClientProps) {
  const {
    event,
    ticketTypes,
    sponsorTiers,
    groupCounts,
    savedSegments,
    broadcasts,
    emailEnabled,
    smsEnabled,
  } = props;
  const controller = useMessagingClient(props);

  return (
    <div className="min-h-screen bg-gray-900 text-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Group Messaging</h1>
          <p className="text-gray-400 mt-2">{event.name}</p>
        </div>

        {(!emailEnabled || !smsEnabled) && (
          <div className="flex items-start gap-3 bg-yellow-900/30 border border-yellow-700 rounded-lg p-4 text-yellow-200 text-sm">
            <AlertTriangle
              className="h-5 w-5 flex-shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-1">
              {!emailEnabled && (
                <p>
                  Email is off. Set <code>RESEND_API_KEY</code> to enable it.
                </p>
              )}
              {!smsEnabled && (
                <p>
                  SMS is off. Set <code>TWILIO_ACCOUNT_SID</code>,{' '}
                  <code>TWILIO_AUTH_TOKEN</code>, and{' '}
                  <code>TWILIO_PHONE_NUMBER</code> (or{' '}
                  <code>TWILIO_MESSAGING_SERVICE_SID</code>) to enable it.
                </p>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <MessagingAudiencePanel
            controller={controller}
            ticketTypes={ticketTypes}
            sponsorTiers={sponsorTiers}
            groupCounts={groupCounts}
            savedSegments={savedSegments}
            emailEnabled={emailEnabled}
            smsEnabled={smsEnabled}
          />
          <MessagingComposerPanel
            controller={controller}
            emailEnabled={emailEnabled}
          />
        </div>

        <MessagingHistoryTable broadcasts={broadcasts} />
      </div>
    </div>
  );
}
