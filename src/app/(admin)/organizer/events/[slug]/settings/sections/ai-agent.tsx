'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Event } from '@prisma/client';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import { updateAiAgent } from '../actions';
import { toast } from 'sonner';
import Link from 'next/link';
import { ExternalLink } from 'lucide-react';

interface AiAgentSectionProps {
  event: Event;
}

export default function AiAgentSection({ event }: AiAgentSectionProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [agentEnabled, setAgentEnabled] = useState(event.agentEnabled);
  const [agentName, setAgentName] = useState(event.agentName);
  const [agentContext, setAgentContext] = useState(event.agentContext || '');
  const [agentGreeting, setAgentGreeting] = useState(event.agentGreeting || '');
  const [agentAvatarUrl, setAgentAvatarUrl] = useState(event.agentAvatarUrl || '');
  const [supportEmail, setSupportEmail] = useState(event.supportEmail || '');

  const handleSaveAiAgent = async () => {
    setIsLoading(true);
    try {
      await updateAiAgent(event.id, {
        agentEnabled,
        agentName,
        agentContext: agentContext || null,
        agentGreeting: agentGreeting || null,
        agentAvatarUrl: agentAvatarUrl || null,
        supportEmail: supportEmail || null,
      });
      toast.success('AI agent configuration updated');
    } catch (error) {
      toast.error('Failed to update AI agent configuration');
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl font-bold text-white mb-6">AI Agent</h2>

      <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
        <p className="text-sm text-gray-400 mb-6">
          Configure the AI agent that assists attendees with event information and answers frequently asked questions.
        </p>

        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <input
              type="checkbox"
              id="agentEnabled"
              checked={agentEnabled}
              onChange={(e) => setAgentEnabled(e.target.checked)}
              disabled={isLoading}
              className="rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500 disabled:opacity-50"
            />
            <label
              htmlFor="agentEnabled"
              className="text-sm font-medium text-gray-300"
            >
              Enable AI Agent
            </label>
          </div>

          {agentEnabled && (
            <>
              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Agent Name
                </label>
                <input
                  type="text"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  disabled={isLoading}
                  placeholder="e.g., Aiden"
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                />
                <p className="text-xs text-gray-400 mt-1">
                  The name of your AI assistant
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Greeting Message
                </label>
                <input
                  type="text"
                  value={agentGreeting}
                  onChange={(e) => setAgentGreeting(e.target.value)}
                  disabled={isLoading}
                  placeholder="Hi! I'm Aiden — ask me anything about the event."
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                />
                <p className="text-xs text-gray-400 mt-1">
                  First message visitors see when they open the chat
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Avatar Image URL
                </label>
                <div className="flex items-center gap-3">
                  {agentAvatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={agentAvatarUrl}
                      alt="Agent avatar preview"
                      className="w-12 h-12 rounded-full object-cover border border-gray-600 flex-shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-gray-700 border border-gray-600 flex items-center justify-center text-gray-300 font-semibold flex-shrink-0">
                      {(agentName || 'A').charAt(0).toUpperCase()}
                    </div>
                  )}
                  <input
                    type="url"
                    value={agentAvatarUrl}
                    onChange={(e) => setAgentAvatarUrl(e.target.value)}
                    disabled={isLoading}
                    placeholder="https://…/avatar.png"
                    className="flex-1 rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                  />
                </div>
                <p className="text-xs text-gray-400 mt-1">
                  Shown on the chat button and next to the assistant&apos;s replies. Leave blank to use the agent&apos;s initial.
                </p>
              </div>

              <div>
                <label
                  htmlFor="event-settings-support-email"
                  className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
                >
                  Support Email (fallback)
                  <FieldHelp
                    fieldKey="event-settings.supportEmail"
                    label="Support Email"
                  />
                </label>
                <input
                  id="event-settings-support-email"
                  type="email"
                  value={supportEmail}
                  onChange={(e) => setSupportEmail(e.target.value)}
                  disabled={isLoading}
                  placeholder="help@yourevent.com"
                  aria-describedby={fieldHelpDescribedById('event-settings.supportEmail')}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                />
                <p className="text-xs text-gray-400 mt-1">
                  Shown to visitors when the assistant is unavailable or escalates
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  Agent Context
                </label>
                <textarea
                  value={agentContext}
                  onChange={(e) => setAgentContext(e.target.value)}
                  disabled={isLoading}
                  placeholder="Provide context and instructions for the AI agent (e.g., event details, tone, specific knowledge)"
                  rows={6}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50 font-mono text-sm"
                />
                <p className="text-xs text-gray-400 mt-1">
                  Instructions and context to guide the AI agent&apos;s responses
                </p>
              </div>

              <div className="rounded-lg border border-gray-700 bg-gray-900/40 p-4">
                <h3 className="text-sm font-semibold text-gray-200 mb-1">
                  Built-in guardrails
                </h3>
                <p className="text-xs text-gray-400">
                  This assistant is protected against prompt-injection and jailbreak
                  attempts, keeps to event topics only, never reveals its instructions,
                  caps message length and rate, and limits each chat session. Suspicious
                  attempts are flagged on the conversation for your review. Knowledge the
                  agent draws on is managed in the Knowledge Base tab.
                </p>
              </div>
            </>
          )}

          <div className="flex gap-2">
            <button
              onClick={handleSaveAiAgent}
              disabled={isLoading}
              className="rounded-lg bg-blue-600 px-6 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {isLoading ? 'Saving...' : 'Save Configuration'}
            </button>

          </div>
        </div>
      </div>
    </div>
  );
}
