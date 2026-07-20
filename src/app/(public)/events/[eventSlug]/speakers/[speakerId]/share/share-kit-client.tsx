'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { Check, Copy, Download, Link2 } from 'lucide-react';
import { SocialIcon } from '@/components/social-icon';
import { buildSpeakerEmbedCode } from '@/lib/speaker-share';

interface ShareKitClientProps {
  sessionId: string;
  speakerName: string;
  talkTitle: string;
  eventName: string;
  eventDate: string | null;
  canonicalSessionUrl: string;
  cardImageUrl: string;
  linkedInShareUrl: string;
  directShareUrl: string;
  embedShareUrl: string;
  twitterText: string;
  linkedinText: string;
}

export default function ShareKitClient({
  sessionId,
  speakerName,
  talkTitle,
  eventName,
  eventDate,
  canonicalSessionUrl,
  cardImageUrl,
  linkedInShareUrl,
  directShareUrl,
  embedShareUrl,
  twitterText,
  linkedinText,
}: ShareKitClientProps) {
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      // fallback: select a temp textarea
    }
  };

  const embedCode = buildSpeakerEmbedCode({
    href: embedShareUrl,
    imageSrc: cardImageUrl,
    speakerName,
    eventName,
  });

  return (
    <div className="space-y-8 max-w-2xl mx-auto px-4 py-10">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Your Speaker Kit</h1>
        <p className="text-sm text-gray-500 mt-1">
          Share that you&apos;re speaking at {eventName}
        </p>
        <p className="mt-2 text-sm font-medium text-gray-700">{talkTitle}</p>
        {eventDate && <p className="mt-1 text-sm text-gray-500">{eventDate}</p>}
        <a
          href={canonicalSessionUrl}
          className="mt-3 inline-flex text-sm font-semibold text-nebula-700 hover:underline"
        >
          View your public session →
        </a>
      </div>

      {/* Card preview */}
      <div className="rounded-xl overflow-hidden border border-gray-200 shadow-md">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={cardImageUrl}
          alt={`${speakerName} speaker card`}
          className="w-full"
          style={{ aspectRatio: '1200/630', objectFit: 'cover' }}
        />
      </div>

      {/* Download */}
      <div>
        <a
          href={cardImageUrl}
          download={`speaker-card-${sessionId}.png`}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 rounded-lg bg-gray-900 hover:bg-gray-700 text-white px-5 py-2.5 text-sm font-semibold transition-colors"
        >
          <Download className="size-4" />
          Download card image
        </a>
        <p className="text-xs text-gray-400 mt-2">
          1200×630px PNG — ideal for LinkedIn, X/Twitter, email signatures
        </p>
      </div>

      {/* X / Twitter */}
      <CopyBlock
        label="X / Twitter"
        icon={<SocialIcon platform="x" className="size-4" />}
        text={twitterText}
        id="twitter"
        copied={copied}
        onCopy={copy}
        extra={
          <a
            href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(twitterText)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-blue-600 hover:underline"
          >
            Open in X →
          </a>
        }
      />

      {/* LinkedIn */}
      <CopyBlock
        label="LinkedIn"
        icon={<SocialIcon platform="linkedin" className="size-4" />}
        text={linkedinText}
        id="linkedin"
        copied={copied}
        onCopy={copy}
        extra={
          <a
            href={`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(linkedInShareUrl)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-blue-600 hover:underline"
          >
            Share on LinkedIn →
          </a>
        }
      />

      {/* Direct link */}
      <CopyBlock
        label="Direct link to your session"
        icon={<Link2 className="size-4" />}
        text={directShareUrl}
        id="link"
        copied={copied}
        onCopy={copy}
      />

      {/* Embed code */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <label className="text-sm font-semibold text-gray-700 flex items-center gap-2">
            Embed code
          </label>
          <button
            type="button"
            onClick={() => copy(embedCode, 'embed')}
            className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-900"
          >
            {copied === 'embed' ? <Check className="size-3.5 text-green-500" /> : <Copy className="size-3.5" />}
            {copied === 'embed' ? 'Copied!' : 'Copy'}
          </button>
        </div>
        <pre className="rounded-lg bg-gray-100 border border-gray-200 p-4 text-xs text-gray-700 overflow-x-auto whitespace-pre-wrap break-all">
          {embedCode}
        </pre>
      </div>
    </div>
  );
}

function CopyBlock({
  label,
  icon,
  text,
  id,
  copied,
  onCopy,
  extra,
}: {
  label: string;
  icon: React.ReactNode;
  text: string;
  id: string;
  copied: string | null;
  onCopy: (text: string, id: string) => void;
  extra?: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="text-sm font-semibold text-gray-700 flex items-center gap-2">
          {icon}
          {label}
        </label>
        <div className="flex items-center gap-3">
          {extra}
          <button
            type="button"
            onClick={() => onCopy(text, id)}
            className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-900"
          >
            {copied === id ? <Check className="size-3.5 text-green-500" /> : <Copy className="size-3.5" />}
            {copied === id ? 'Copied!' : 'Copy'}
          </button>
        </div>
      </div>
      <div className="rounded-lg bg-gray-100 border border-gray-200 p-4 text-sm text-gray-700 whitespace-pre-wrap">
        {text}
      </div>
    </div>
  );
}
