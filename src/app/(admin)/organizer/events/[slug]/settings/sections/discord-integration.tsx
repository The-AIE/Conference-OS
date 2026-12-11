'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { useState } from 'react';
import { useSettingsMutation, useSettingsSnapshot } from "../settings-mutation";
import { integrationResult, integrationErrors } from "../settings-adapters";
import type {
  DiscordSettingsDto,
  DiscordTriggerName,
} from '@/lib/integrations/discord';
import {
  testDiscordIntegration,
  updateDiscordIntegration,
} from '../actions';

const TRIGGER_OPTIONS: Array<{
  value: DiscordTriggerName;
  label: string;
  description: string;
}> = [
  {
    value: 'ANNOUNCEMENT',
    label: 'Organizer announcements',
    description: 'Post after an attendee broadcast is delivered.',
  },
  {
    value: 'NEW_REGISTRATION',
    label: 'New registrations',
    description: 'Post when one or more attendee seats are confirmed.',
  },
  {
    value: 'CFP_SUBMISSION',
    label: 'CFP submissions',
    description: 'Post when a speaker submits a new proposal.',
  },
  {
    value: 'TICKET_MILESTONE',
    label: 'Ticket milestones',
    description: 'Post at 25%, 50%, 75%, and 100% confirmed capacity.',
  },
  {
    value: 'PRODUCTION_TASK',
    label: 'Production tasks',
    description: 'Post when a Production Hub task is assigned or marked blocked.',
  },
];

export default function DiscordIntegrationSection({
  eventId,
  initialSettings,
}: {
  eventId: string;
  initialSettings: DiscordSettingsDto;
}) {
  const [settings, setSettings] = useState(initialSettings);
  const [webhookUrl, setWebhookUrl] = useState('');
  const { pending: saving, run } = useSettingsMutation();
  const settingsUnchanged = useSettingsSnapshot(settings);
  const webhookUnchanged = useSettingsSnapshot(webhookUrl);

  const toggleTrigger = (trigger: DiscordTriggerName, checked: boolean) => {
    setSettings((current) => ({
      ...current,
      triggers: checked
        ? [...new Set([...current.triggers, trigger])]
        : current.triggers.filter((value) => value !== trigger),
    }));
  };

  const handleSave = async () => {
    await run<{
      configured: boolean;
      enabled: boolean;
      triggers: DiscordTriggerName[];
    }>(
      () =>
        updateDiscordIntegration(eventId, {
          webhookUrl,
          enabled: settings.enabled,
          triggers: settings.triggers,
        }),
      {
        adapt: integrationResult,
        safeErrors: integrationErrors("Discord"),
        success: "Discord integration updated",
        onSuccess: (data) => {
          if (settingsUnchanged()) {
            setSettings(data);
          } else {
            setSettings((current) => ({
              ...current,
              configured: data.configured,
            }));
          }
          if (webhookUnchanged()) {
            setWebhookUrl("");
          }
        },
      },
    );
  };

  const handleTest = async () => {
    await run(() => testDiscordIntegration(eventId), {
      adapt: (value) => integrationResult(value, true),
      safeErrors: integrationErrors("Discord"),
      success: "Test message delivered to Discord",
    });
  };

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h2 className="text-xl font-bold text-white">Discord notifications</h2>
        <p className="mt-2 text-sm text-gray-400">
          Send selected event activity to a Discord channel with an Incoming
          Webhook. The saved webhook is treated as a credential and is never
          displayed again.
        </p>
      </div>

      <div className="space-y-6 rounded-lg border border-gray-700 bg-gray-800 p-6">
        <div>
          <label
            htmlFor="discord-webhook-url"
            className="mb-2 block text-sm font-medium text-gray-300"
          >
            Incoming Webhook URL
          </label>
          <input
            id="discord-webhook-url"
            type="password"
            autoComplete="new-password"
            value={webhookUrl}
            onChange={(event) => setWebhookUrl(event.target.value)}
            placeholder={
              settings.configured
                ? '•••••••• saved — enter a new URL to replace'
                : 'https://discord.com/api/webhooks/...'
            }
            className="w-full rounded-lg border border-gray-600 bg-gray-700 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
          />
          <p className="mt-1 text-xs text-gray-400">
            {settings.configured
              ? 'A webhook is configured. Leave this blank to keep it.'
              : 'Create an Incoming Webhook in Discord, then paste its URL once.'}
          </p>
        </div>

        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(event) =>
              setSettings((current) => ({
                ...current,
                enabled: event.target.checked,
              }))
            }
            className="mt-1 rounded border-gray-600 bg-gray-700 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
          />
          <span>
            <span className="block text-sm font-medium text-gray-300">
              Enable Discord notifications
            </span>
            <span className="block text-xs text-gray-400">
              You can test a saved webhook even while notifications are paused.
            </span>
          </span>
        </label>

        <fieldset className="space-y-3">
          <legend className="text-sm font-medium text-gray-300">
            Notify Discord about
          </legend>
          {TRIGGER_OPTIONS.map((option) => (
            <label key={option.value} className="flex items-start gap-3">
              <input
                type="checkbox"
                checked={settings.triggers.includes(option.value)}
                onChange={(event) =>
                  toggleTrigger(option.value, event.target.checked)
                }
                className="mt-1 rounded border-gray-600 bg-gray-700 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
              />
              <span>
                <span className="block text-sm text-gray-200">
                  {option.label}
                </span>
                <span className="block text-xs text-gray-400">
                  {option.description}
                </span>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Discord settings'}
          </button>
          <button
            type="button"
            onClick={handleTest}
            disabled={!settings.configured || saving}
            className="rounded-lg border border-gray-600 bg-gray-700 px-5 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-600 disabled:opacity-50"
          >
            {saving ? 'Sending…' : 'Send test message'}
          </button>
        </div>
      </div>
    </div>
  );
}
