'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { Send } from 'lucide-react';
import RichTextEditor from '@/components/messaging/rich-text-editor';
import type { MessagingClientController } from './use-messaging-client';

interface MessagingComposerPanelProps {
  controller: MessagingClientController;
  emailEnabled: boolean;
}

export function MessagingComposerPanel({
  controller,
  emailEnabled,
}: MessagingComposerPanelProps) {
  const {
    subject,
    setSubject,
    emailBodyHtml,
    smsBody,
    setSmsBody,
    sending,
    sendingTest,
    wantsEmail,
    wantsSms,
    channelEnabled,
    recipientCount,
    setEmailBody,
    handleSend,
    handleSendTest,
  } = controller;

  return (
    <div className="space-y-6">
      <div className="bg-gray-800 rounded-lg p-6 space-y-4">
        <h2 className="text-lg font-semibold">Compose</h2>
        {wantsEmail && (
          <div>
            <label
              htmlFor="broadcast-subject"
              className="block text-sm text-gray-300 mb-1"
            >
              Email subject
            </label>
            <input
              id="broadcast-subject"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder="A quick update about the event"
            />
          </div>
        )}
        {wantsEmail && (
          <div>
            <label
              htmlFor="broadcast-body"
              className="block text-sm text-gray-300 mb-1"
            >
              Message (email body)
            </label>
            <RichTextEditor
              value={emailBodyHtml}
              onChange={setEmailBody}
              disabled={sending || sendingTest}
            />
          </div>
        )}
        {wantsSms && (
          <div>
            <label
              htmlFor="broadcast-sms-body"
              className="block text-sm text-gray-300 mb-1"
            >
              {wantsEmail ? (
                <>
                  SMS text{' '}
                  <span className="text-gray-500">
                    (optional — defaults to the email text, {smsBody.length}{' '}
                    chars)
                  </span>
                </>
              ) : (
                <>Message ({smsBody.length} chars)</>
              )}
            </label>
            <textarea
              id="broadcast-sms-body"
              value={smsBody}
              onChange={(event) => setSmsBody(event.target.value)}
              rows={wantsEmail ? 3 : 8}
              className="w-full bg-gray-900 border border-gray-700 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              placeholder={
                wantsEmail
                  ? 'Short version for text. Keep it under ~320 characters.'
                  : 'Write the plain-text message.'
              }
            />
            <p className="mt-1 text-xs text-gray-500">
              The event name and Reply STOP instructions are added automatically.
            </p>
          </div>
        )}
        {wantsEmail && (
          <button
            type="button"
            onClick={handleSendTest}
            disabled={sending || sendingTest || !emailEnabled}
            className="w-full rounded-lg border border-blue-500 px-4 py-2.5 text-sm font-medium text-blue-200 transition hover:bg-blue-950 disabled:cursor-not-allowed disabled:border-gray-600 disabled:text-gray-500"
          >
            {sendingTest ? 'Sending test...' : 'Send test to myself'}
          </button>
        )}
        <button
          type="button"
          onClick={handleSend}
          disabled={sending || sendingTest || !channelEnabled}
          className="w-full flex items-center justify-center gap-2 bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 rounded-lg px-4 py-3 font-medium transition"
        >
          <Send className="h-4 w-4" />
          {sending ? 'Sending...' : `Send to ${recipientCount}`}
        </button>
      </div>
    </div>
  );
}
