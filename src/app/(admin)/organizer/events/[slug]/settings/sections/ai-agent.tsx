'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import type { Event } from '@prisma/client';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import { urlFieldError } from '@/lib/url-field-guard';
import { updateAiAgent } from '../actions';
import { toast } from 'sonner';
import { UploadButton } from '@/lib/uploadthing';
import { extractUploadRejectionMessage } from '@/lib/project-collab-core';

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
    // #1209: shared client-safe URL guard before the server action.
    const avatarError = urlFieldError(agentAvatarUrl, {
      label: 'Avatar Image URL',
      allowSiteRelativePath: false,
    });
    if (avatarError) {
      toast.error(avatarError);
      return;
    }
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
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "ai-agent",
      });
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
                <label
                  htmlFor="ai-agent-name"
                  className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
                >
                  Agent Name
                  <FieldHelp fieldKey="ai-agent.name" label="Agent Name" />
                </label>
                <input
                  id="ai-agent-name"
                  type="text"
                  value={agentName}
                  onChange={(e) => setAgentName(e.target.value)}
                  disabled={isLoading}
                  placeholder="e.g., Aiden"
                  aria-describedby={fieldHelpDescribedById('ai-agent.name')}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                />
              </div>

              <div>
                <label
                  htmlFor="ai-agent-greeting"
                  className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
                >
                  Greeting Message
                  <FieldHelp fieldKey="ai-agent.greeting" label="Greeting Message" />
                </label>
                <input
                  id="ai-agent-greeting"
                  type="text"
                  value={agentGreeting}
                  onChange={(e) => setAgentGreeting(e.target.value)}
                  disabled={isLoading}
                  placeholder="Hi! I'm Aiden — ask me anything about the event."
                  aria-describedby={fieldHelpDescribedById('ai-agent.greeting')}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50"
                />
              </div>

              <div>
                <label
                  htmlFor="ai-agent-avatar-upload"
                  className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
                >
                  Avatar
                  <FieldHelp fieldKey="ai-agent.avatarUrl" label="Avatar" />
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
                  <div
                    id="ai-agent-avatar-upload"
                    className={isLoading ? 'pointer-events-none opacity-50' : '[&_label]:cursor-pointer'}
                    aria-disabled={isLoading || undefined}
                    aria-describedby={fieldHelpDescribedById('ai-agent.avatarUrl')}
                  >
                    <UploadButton
                      endpoint="aiAgentAvatar"
                      onClientUploadComplete={(res) => {
                        const rejectionMessage = extractUploadRejectionMessage(res);
                        if (rejectionMessage) {
                          toast.error(rejectionMessage);
                          return;
                        }
                        const first = res?.[0];
                        const serverData = first?.serverData as
                          | { ok?: boolean; url?: string }
                          | undefined;
                        const url =
                          (serverData?.ok !== false && serverData?.url) ||
                          first?.ufsUrl ||
                          first?.url;
                        if (!url || typeof url !== 'string') {
                          toast.error('Upload completed but no URL was returned');
                          return;
                        }
                        setAgentAvatarUrl(url);
                        toast.success('Avatar uploaded — save to apply');
                      }}
                      onUploadError={(uploadError) => {
                        toast.error(uploadError.message || 'Upload failed');
                      }}
                      appearance={{
                        button:
                          'ut-ready:bg-blue-600 ut-uploading:bg-blue-700 text-xs text-white rounded-md px-3 py-2 border border-transparent hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2',
                        allowedContent: 'text-[10px] text-gray-400',
                        container: 'flex flex-col items-start gap-1',
                      }}
                      content={{
                        button({ ready, isUploading }) {
                          if (isUploading) return 'Uploading…';
                          if (ready) return 'Upload avatar';
                          return 'Preparing…';
                        },
                        allowedContent: 'PNG, JPG, or WebP · max 4MB',
                      }}
                    />
                  </div>
                  {agentAvatarUrl && (
                    <button
                      type="button"
                      onClick={() => setAgentAvatarUrl('')}
                      disabled={isLoading}
                      className="text-xs text-gray-400 hover:text-gray-200 disabled:opacity-50"
                    >
                      Remove
                    </button>
                  )}
                </div>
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
              </div>

              <div>
                <label
                  htmlFor="ai-agent-context"
                  className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
                >
                  Agent Context
                  <FieldHelp fieldKey="ai-agent.context" label="Agent Context" />
                </label>
                <textarea
                  id="ai-agent-context"
                  value={agentContext}
                  onChange={(e) => setAgentContext(e.target.value)}
                  disabled={isLoading}
                  placeholder="Event facts, tone, and topics the assistant should cover"
                  rows={6}
                  aria-describedby={fieldHelpDescribedById('ai-agent.context')}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none disabled:opacity-50 font-mono text-sm"
                />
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
