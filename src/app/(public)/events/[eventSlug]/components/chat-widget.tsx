'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState, useRef, useEffect, useId, useCallback } from 'react';
import { MessageCircle, X, Send } from 'lucide-react';

interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

interface ChatWidgetProps {
  eventSlug: string;
  agentName: string;
  agentGreeting?: string | null;
  agentAvatarUrl?: string | null;
  supportEmail?: string | null;
}

function AgentAvatar({
  agentName,
  agentAvatarUrl,
  size = 'md',
}: {
  agentName: string;
  agentAvatarUrl?: string | null;
  size?: 'sm' | 'md' | 'lg';
}) {
  const dim = size === 'lg' ? 'w-14 h-14' : size === 'sm' ? 'w-6 h-6' : 'w-9 h-9';
  const initial = agentName?.trim()?.charAt(0)?.toUpperCase() || 'A';

  if (agentAvatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- external agent avatar URL
      <img
        src={agentAvatarUrl}
        alt=""
        className={`${dim} rounded-full object-cover bg-white/20 flex-shrink-0`}
        aria-hidden="true"
      />
    );
  }
  return (
    <div
      className={`${dim} rounded-full bg-white/20 flex items-center justify-center flex-shrink-0`}
      aria-hidden="true"
    >
      {size === 'sm' ? (
        <span className="text-xs font-semibold text-white">{initial}</span>
      ) : (
        <MessageCircle className={size === 'lg' ? 'w-6 h-6' : 'w-5 h-5'} aria-hidden="true" />
      )}
    </div>
  );
}

export function ChatWidget({ eventSlug, agentName, agentGreeting, agentAvatarUrl, supportEmail }: ChatWidgetProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>(
    agentGreeting
      ? [{ id: 'greeting', role: 'assistant', content: agentGreeting }]
      : []
  );
  const [inputValue, setInputValue] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string>('');
  /** Polite live-region text for new assistant replies / loading status. */
  const [liveStatus, setLiveStatus] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const closeChat = useCallback(() => {
    setIsOpen(false);
    setLiveStatus('');
    // Return focus to the launcher on the next frame so the button is mounted.
    requestAnimationFrame(() => {
      openButtonRef.current?.focus();
    });
  }, []);

  // Focus close control when the dialog opens; Escape closes.
  useEffect(() => {
    if (!isOpen) return;

    requestAnimationFrame(() => {
      closeButtonRef.current?.focus();
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeChat();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeChat]);

  const handleSendMessage = async () => {
    if (!inputValue.trim()) return;

    const userMessage: Message = {
      id: Math.random().toString(36).substr(2, 9),
      role: 'user',
      content: inputValue,
    };

    setMessages((prev) => [...prev, userMessage]);
    setInputValue('');
    setIsLoading(true);
    setLiveStatus(`${agentName} is typing`);

    try {
      // credentials: 'same-origin' so the signed ownership cookie (#508)
      // is sent/stored with the sessionId and cannot be resumed cross-browser.
      const response = await fetch('/api/support/chat', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: inputValue,
          sessionId: sessionId || undefined,
          eventSlug,
        }),
      });

      const data = await response.json().catch(() => null);

      if (!response.ok) {
        const serverMsg =
          data && typeof data.error === 'string' ? data.error : null;
        throw new Error(serverMsg || 'Failed to send message');
      }

      // The API nests the payload under `data` on success.
      const payload = data?.data ?? data;

      if (!sessionId && payload?.sessionId) {
        setSessionId(payload.sessionId);
      }

      const assistantContent =
        payload?.message || payload?.content || 'Sorry, I could not process that.';
      const assistantMessage: Message = {
        id: Math.random().toString(36).substr(2, 9),
        role: 'assistant',
        content: assistantContent,
      };

      setMessages((prev) => [...prev, assistantMessage]);
      setLiveStatus(`${agentName} says: ${assistantContent}`);
    } catch (error) {
      captureClientError({
        code: "ERR_CLI_002",
        message: 'Error sending message:',
        source: "chat-widget",
        context: {
          error: error instanceof Error ? error.message : String(error),
        },
      });
      const errorContent =
        error instanceof Error && error.message !== 'Failed to send message'
          ? error.message
          : supportEmail
            ? `Sorry, I ran into a problem. Please try again or email ${supportEmail}.`
            : 'Sorry, I encountered an error. Please try again.';
      const errorMessage: Message = {
        id: Math.random().toString(36).substr(2, 9),
        role: 'assistant',
        content: errorContent,
      };
      setMessages((prev) => [...prev, errorMessage]);
      setLiveStatus(errorContent);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSendMessage();
    }
  };

  return (
    <div className="fixed bottom-4 right-4 z-50">
      {/* Collapsed Button */}
      {!isOpen && (
        <button
          ref={openButtonRef}
          type="button"
          onClick={() => setIsOpen(true)}
          className="flex items-center justify-center w-14 h-14 rounded-full bg-nebula-500 text-white shadow-lg hover:bg-nebula-600 transition-all hover:scale-110 focus:outline-none focus:ring-2 focus:ring-nebula-500 focus:ring-offset-2 overflow-hidden"
          aria-label={`Open chat with ${agentName}`}
          aria-haspopup="dialog"
          title={agentName}
        >
          {agentAvatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={agentAvatarUrl} alt="" className="w-full h-full object-cover" aria-hidden="true" />
          ) : (
            <MessageCircle className="w-6 h-6" aria-hidden="true" />
          )}
        </button>
      )}

      {/* Expanded Chat Panel */}
      {isOpen && (
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="absolute bottom-0 right-0 w-96 h-96 bg-white rounded-lg shadow-2xl flex flex-col overflow-hidden animate-in fade-in slide-in-from-bottom-2"
        >
          {/* Header */}
          <div className="flex items-center justify-between bg-nebula-500 text-white px-4 py-3 flex-shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              <AgentAvatar agentName={agentName} agentAvatarUrl={agentAvatarUrl} size="md" />
              <div className="min-w-0">
                <h3 id={titleId} className="font-semibold truncate">
                  {agentName}
                </h3>
                <p className="text-xs text-blue-100">Always here to help</p>
              </div>
            </div>
            <button
              ref={closeButtonRef}
              type="button"
              onClick={closeChat}
              className="p-1 hover:bg-nebula-600 rounded transition-colors focus:outline-none focus:ring-2 focus:ring-blue-400"
              aria-label="Close chat"
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          {/* Messages Area */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-gray-50" aria-label="Chat messages">
            {messages.length === 0 && (
              <div className="flex flex-col items-center justify-center h-full text-gray-500 text-sm text-center gap-3">
                <div className="text-nebula-500">
                  <AgentAvatar agentName={agentName} agentAvatarUrl={agentAvatarUrl} size="lg" />
                </div>
                <p>Hi! I&apos;m {agentName}. How can I help you today?</p>
              </div>
            )}

            {messages.map((message) => (
              <div
                key={message.id}
                className={`flex items-end gap-2 ${message.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {message.role === 'assistant' && (
                  <div className="text-nebula-500 mb-0.5">
                    <AgentAvatar agentName={agentName} agentAvatarUrl={agentAvatarUrl} size="sm" />
                  </div>
                )}
                <div
                  className={`max-w-xs px-4 py-2 rounded-lg text-sm ${
                    message.role === 'user'
                      ? 'bg-nebula-500 text-white'
                      : 'bg-gray-300 text-gray-900'
                  }`}
                >
                  {message.content}
                </div>
              </div>
            ))}

            {isLoading && (
              <div className="flex justify-start" aria-hidden="true">
                <div className="bg-gray-300 text-gray-900 px-4 py-2 rounded-lg flex gap-1">
                  <span className="w-2 h-2 bg-gray-600 rounded-full animate-bounce" />
                  <span className="w-2 h-2 bg-gray-600 rounded-full animate-bounce" style={{ animationDelay: '0.2s' }} />
                  <span className="w-2 h-2 bg-gray-600 rounded-full animate-bounce" style={{ animationDelay: '0.4s' }} />
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Polite live region: announces loading + new assistant messages without focus steal */}
          <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
            {liveStatus}
          </div>

          {/* Input Area */}
          <div className="flex-shrink-0 border-t border-gray-200 bg-white p-3">
            <div className="flex gap-2">
              <input
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Type your message..."
                className="flex-1 px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-nebula-500 text-sm"
                disabled={isLoading}
                aria-label="Chat message input"
              />
              <button
                type="button"
                onClick={handleSendMessage}
                disabled={isLoading || !inputValue.trim()}
                className="p-2 bg-nebula-500 text-white rounded-lg hover:bg-nebula-600 transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-nebula-500"
                aria-label="Send message"
              >
                <Send className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
