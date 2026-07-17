'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Event, EspProvider } from '@prisma/client';
import { updateEspIntegration } from '../actions';
import { toast } from 'sonner';

interface EspIntegrationSectionProps {
  event: Event;
}

const espProviders: { value: EspProvider; label: string }[] = [
  { value: 'BEEHIIV', label: 'Beehiiv' },
  { value: 'KIT', label: 'Kit' },
  { value: 'MAILCHIMP', label: 'Mailchimp' },
  { value: 'ACTIVECAMPAIGN', label: 'ActiveCampaign' },
  { value: 'HUBSPOT', label: 'HubSpot' },
  { value: 'SENDGRID', label: 'SendGrid' },
  { value: 'CUSTOM', label: 'Custom' },
];

export default function EspIntegrationSection({ event }: EspIntegrationSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [espProvider, setEspProvider] = useState<EspProvider | null>(event.espProvider);
  const [espListId, setEspListId] = useState(event.espListId || '');
  const [espEnabled, setEspEnabled] = useState(event.espEnabled);

  const handleSaveEspConfig = async () => {
    setIsLoading(true);
    try {
      await updateEspIntegration(event.id, {
        espProvider: espProvider,
        espListId: espListId || null,
        espEnabled,
      });
      toast.success('ESP integration updated');
    } catch (error) {
      toast.error('Failed to update ESP integration');
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl font-bold text-white mb-6">ESP Integration</h2>

      <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
        <p className="text-sm text-gray-400 mb-6">
          Configure email service provider integration for attendee communication and mailing list synchronization.
        </p>

        <div className="space-y-6">
          <div>
            <label className="block text-sm font-medium text-gray-300 mb-2">
              Email Service Provider
            </label>
            <select
              value={espProvider || ''}
              onChange={(e) =>
                setEspProvider((e.target.value as EspProvider) || null)
              }
              disabled={isLoading}
              className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white focus:border-blue-500 focus:outline-none disabled:opacity-50"
            >
              <option value="">Select a provider...</option>
              {espProviders.map((provider) => (
                <option key={provider.value} value={provider.value}>
                  {provider.label}
                </option>
              ))}
            </select>
          </div>

          {espProvider && (
            <>
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  List ID
                </label>
                <input
                  type="text"
                  value={espListId}
                  onChange={(e) => setEspListId(e.target.value)}
                  disabled={isLoading}
                  placeholder="Enter your ESP list ID"
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                />
                <p className="text-xs text-gray-400 mt-1">
                  The list ID from your {espProvider === 'CUSTOM' ? 'email provider' : espProviders.find(p => p.value === espProvider)?.label}
                </p>
              </div>

              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="espEnabled"
                  checked={espEnabled}
                  onChange={(e) => setEspEnabled(e.target.checked)}
                  disabled={isLoading}
                  className="rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
                />
                <label
                  htmlFor="espEnabled"
                  className="text-sm font-medium text-gray-300"
                >
                  Enable ESP Integration
                </label>
              </div>
            </>
          )}

          <button
            onClick={handleSaveEspConfig}
            disabled={isLoading || !espProvider}
            className="rounded-lg bg-blue-600 px-6 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
          >
            {isLoading ? 'Saving...' : 'Save Configuration'}
          </button>
        </div>
      </div>
    </div>
  );
}
