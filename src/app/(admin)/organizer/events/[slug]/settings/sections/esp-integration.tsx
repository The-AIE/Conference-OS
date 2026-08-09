/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
'use client';

import Link from 'next/link';
import type { EspProvider } from '@prisma/client';

interface EspIntegrationSectionProps {
  /** Deployment-wide binding (from SiteIntegrationSettings), not editable here. */
  binding: {
    espProvider: EspProvider | null;
    espListId: string | null;
    espEnabled: boolean;
  };
}

const espProviderLabels: Record<string, string> = {
  BEEHIIV: 'Beehiiv',
  KIT: 'Kit',
  MAILCHIMP: 'Mailchimp',
  ACTIVECAMPAIGN: 'ActiveCampaign',
  HUBSPOT: 'HubSpot',
  SENDGRID: 'SendGrid',
  CUSTOM: 'Custom',
};

/**
 * Read-only ESP status for the event settings tab (#658).
 * Provider / list / enablement live on SiteIntegrationSettings.
 */
export default function EspIntegrationSection({
  binding,
}: EspIntegrationSectionProps) {
  const providerLabel = binding.espProvider
    ? (espProviderLabels[binding.espProvider] ?? binding.espProvider)
    : 'None';

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl font-bold text-white mb-6">ESP Integration</h2>

      <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
        <p className="text-sm text-gray-400 mb-6">
          Email service provider binding is deployment-wide. This view is
          read-only — change provider, list ID, or enablement under Site Admin
          → ESP.
        </p>

        <dl className="space-y-4">
          <div>
            <dt className="text-sm font-medium text-gray-400">Provider</dt>
            <dd className="mt-1 text-white">{providerLabel}</dd>
          </div>
          <div>
            <dt className="text-sm font-medium text-gray-400">List / publication ID</dt>
            <dd className="mt-1 font-mono text-sm text-white">
              {binding.espListId || (
                <span className="font-sans text-gray-500">Not set</span>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-sm font-medium text-gray-400">Enabled</dt>
            <dd className="mt-1 text-white">
              {binding.espEnabled ? 'Yes' : 'No'}
            </dd>
          </div>
        </dl>

        <p className="mt-6">
          <Link
            href="/organizer/admin/esp"
            className="text-sm font-medium text-blue-400 hover:text-blue-300"
          >
            Open Site Admin → ESP
          </Link>
        </p>
      </div>
    </div>
  );
}
