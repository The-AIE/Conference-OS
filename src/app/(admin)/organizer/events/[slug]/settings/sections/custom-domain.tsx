'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { toast } from 'sonner';
import {
  getCustomDomainChallenge,
  verifyAndSetCustomDomain,
} from '../actions';

export default function CustomDomainSection({
  eventId,
  initialDomain,
}: {
  eventId: string;
  initialDomain: string | null;
}) {
  const [domainInput, setDomainInput] = useState(initialDomain ?? '');
  const [activeDomain, setActiveDomain] = useState(initialDomain);
  const [challenge, setChallenge] = useState<{
    domain: string;
    challengeHostname: string;
    txtRecordValue: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);

  const showChallenge = async () => {
    setLoading(true);
    try {
      const result = await getCustomDomainChallenge(eventId, domainInput);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setChallenge({
        domain: result.domain,
        challengeHostname: result.challengeHostname,
        txtRecordValue: result.txtRecordValue,
      });
      toast.success('Add the DNS TXT record below, then verify');
    } catch {
      toast.error('Failed to prepare domain challenge');
    } finally {
      setLoading(false);
    }
  };

  const verify = async () => {
    setLoading(true);
    try {
      const result = await verifyAndSetCustomDomain(eventId, domainInput);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setActiveDomain(result.customDomain);
      setChallenge(null);
      toast.success(
        result.customDomain
          ? `Custom domain active: ${result.customDomain}`
          : 'Custom domain cleared',
      );
    } catch {
      toast.error('Domain verification failed');
    } finally {
      setLoading(false);
    }
  };

  const clearDomain = async () => {
    setLoading(true);
    try {
      const result = await verifyAndSetCustomDomain(eventId, null);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setActiveDomain(null);
      setDomainInput('');
      setChallenge(null);
      toast.success('Custom domain removed');
    } catch {
      toast.error('Failed to remove custom domain');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-2xl">
      <h2 className="mb-2 text-xl font-bold text-white">Custom domain</h2>
      <p className="mb-6 text-sm text-gray-400">
        Serve this event on your own hostname (for example{' '}
        <code className="text-gray-300">conference.example.com</code>). After
        DNS verification, requests to that host are rewritten to this event.
        You must also attach the domain in the Vercel project and add it to
        Clerk allowed origins (see production-setup runbook).
      </p>

      {activeDomain ? (
        <div className="mb-6 rounded-lg border border-emerald-800/60 bg-emerald-950/40 px-4 py-3 text-sm text-emerald-100">
          Active custom domain:{' '}
          <a
            className="font-medium underline"
            href={`https://${activeDomain}`}
            target="_blank"
            rel="noreferrer"
          >
            {activeDomain}
          </a>
        </div>
      ) : (
        <div className="mb-6 rounded-lg border border-gray-700 bg-gray-900/50 px-4 py-3 text-sm text-gray-400">
          No custom domain configured. Events use the default{' '}
          <code className="text-gray-300">/events/[slug]</code> path.
        </div>
      )}

      <div className="space-y-4">
        <div>
          <label
            htmlFor="custom-domain-input"
            className="mb-2 block text-sm font-medium text-gray-300"
          >
            Hostname
          </label>
          <input
            id="custom-domain-input"
            type="text"
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            placeholder="conference.example.com"
            className="w-full rounded-md border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white placeholder:text-gray-500 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            autoComplete="off"
            spellCheck={false}
          />
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={loading || !domainInput.trim()}
            onClick={showChallenge}
            className="rounded-md bg-gray-700 px-4 py-2 text-sm font-medium text-white hover:bg-gray-600 disabled:opacity-50"
          >
            Show DNS instructions
          </button>
          <button
            type="button"
            disabled={loading || !domainInput.trim()}
            onClick={verify}
            className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            Verify DNS &amp; activate
          </button>
          {activeDomain ? (
            <button
              type="button"
              disabled={loading}
              onClick={clearDomain}
              className="rounded-md border border-rose-800 px-4 py-2 text-sm font-medium text-rose-200 hover:bg-rose-950 disabled:opacity-50"
            >
              Remove domain
            </button>
          ) : null}
        </div>

        {challenge ? (
          <div className="rounded-lg border border-gray-700 bg-gray-900/80 p-4 text-sm text-gray-300">
            <p className="font-medium text-white">
              Create this DNS TXT record for {challenge.domain}
            </p>
            <dl className="mt-3 space-y-2">
              <div>
                <dt className="text-xs uppercase tracking-wide text-gray-500">
                  Host / name
                </dt>
                <dd className="mt-0.5 break-all font-mono text-sky-300">
                  {challenge.challengeHostname}
                </dd>
              </div>
              <div>
                <dt className="text-xs uppercase tracking-wide text-gray-500">
                  Value
                </dt>
                <dd className="mt-0.5 break-all font-mono text-sky-300">
                  {challenge.txtRecordValue}
                </dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-gray-500">
              Propagation can take a few minutes. Also point the hostname at
              this Vercel project (CNAME or A) before traffic will reach the
              app.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
