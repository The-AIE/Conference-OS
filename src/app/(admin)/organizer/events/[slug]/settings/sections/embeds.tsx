'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { toast } from 'sonner';
import type { EmbedConfigDto } from '@/lib/embed-config';
import {
  createEmbedConfig,
  deleteEmbedConfig,
  rotateEmbedToken,
  updateEmbedConfig,
} from '../actions';

export default function EmbedsSection({
  eventId,
  initialConfigs,
}: {
  eventId: string;
  initialConfigs: EmbedConfigDto[];
}) {
  const [configs, setConfigs] = useState(initialConfigs);
  const [domains, setDomains] = useState('');
  const [cidrs, setCidrs] = useState('');
  const [creating, setCreating] = useState(false);

  const refreshOne = (config: EmbedConfigDto) => {
    setConfigs((prev) =>
      prev.map((c) => (c.id === config.id ? config : c)),
    );
  };

  const handleCreate = async () => {
    setCreating(true);
    try {
      const result = await createEmbedConfig(eventId, {
        allowedDomains: domains,
        allowedCidrs: cidrs,
        enabled: true,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setConfigs((prev) => [result.config, ...prev]);
      setDomains('');
      setCidrs('');
      toast.success('Embed created');
    } catch {
      toast.error('Failed to create embed');
    } finally {
      setCreating(false);
    }
  };

  const handleToggle = async (config: EmbedConfigDto) => {
    const result = await updateEmbedConfig(config.id, {
      enabled: !config.enabled,
    });
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    refreshOne(result.config);
    toast.success(result.config.enabled ? 'Embed enabled' : 'Embed disabled');
  };

  const handleSaveLists = async (
    config: EmbedConfigDto,
    domainText: string,
    cidrText: string,
  ) => {
    const result = await updateEmbedConfig(config.id, {
      allowedDomains: domainText,
      allowedCidrs: cidrText,
    });
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    refreshOne(result.config);
    toast.success('Allowlist updated');
  };

  const handleRotate = async (config: EmbedConfigDto) => {
    if (
      !confirm(
        'Rotate the embed token? Existing iframe snippets will stop working until updated.',
      )
    ) {
      return;
    }
    const result = await rotateEmbedToken(config.id);
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    refreshOne(result.config);
    toast.success('Token rotated');
  };

  const handleDelete = async (config: EmbedConfigDto) => {
    if (!confirm('Delete this embed configuration?')) return;
    const result = await deleteEmbedConfig(config.id);
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    setConfigs((prev) => prev.filter((c) => c.id !== config.id));
    toast.success('Embed deleted');
  };

  const copySnippet = async (snippet: string) => {
    try {
      await navigator.clipboard.writeText(snippet);
      toast.success('Snippet copied');
    } catch {
      toast.error('Could not copy — select the snippet manually');
    }
  };

  return (
    <div className="max-w-2xl">
      <h2 className="mb-2 text-xl font-bold text-white">Embeds</h2>
      <p className="mb-6 text-sm text-gray-400">
        Embed the event schedule on external sites. Access is enforced
        server-side and fail-closed: empty allowlists deny all, and the browser
        is limited by <code className="text-gray-300">frame-ancestors</code>.
        v1 supports schedule only.
      </p>

      <div className="mb-8 space-y-4 rounded-lg border border-gray-700 bg-gray-900/50 p-4">
        <h3 className="text-sm font-semibold text-white">New schedule embed</h3>
        <div>
          <label
            htmlFor="embed-domains"
            className="mb-1 block text-xs font-medium text-gray-400"
          >
            Allowed domains (one per line; exact or *.example.com)
          </label>
          <textarea
            id="embed-domains"
            rows={3}
            value={domains}
            onChange={(e) => setDomains(e.target.value)}
            placeholder={'partner.example.com\n*.example.org'}
            className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-blue-500 focus:outline-none"
          />
        </div>
        <div>
          <label
            htmlFor="embed-cidrs"
            className="mb-1 block text-xs font-medium text-gray-400"
          >
            Allowed CIDRs (optional, IPv4)
          </label>
          <textarea
            id="embed-cidrs"
            rows={2}
            value={cidrs}
            onChange={(e) => setCidrs(e.target.value)}
            placeholder="203.0.113.0/24"
            className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder:text-gray-600 focus:border-blue-500 focus:outline-none"
          />
        </div>
        <button
          type="button"
          disabled={creating}
          onClick={handleCreate}
          className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        >
          {creating ? 'Creating…' : 'Create embed'}
        </button>
      </div>

      <ul className="space-y-6">
        {configs.length === 0 ? (
          <li className="text-sm text-gray-500">No embeds yet.</li>
        ) : (
          configs.map((config) => (
            <EmbedConfigCard
              key={config.id}
              config={config}
              onToggle={() => handleToggle(config)}
              onSaveLists={handleSaveLists}
              onRotate={() => handleRotate(config)}
              onDelete={() => handleDelete(config)}
              onCopySnippet={() => copySnippet(config.snippet)}
            />
          ))
        )}
      </ul>
    </div>
  );
}

function EmbedConfigCard({
  config,
  onToggle,
  onSaveLists,
  onRotate,
  onDelete,
  onCopySnippet,
}: {
  config: EmbedConfigDto;
  onToggle: () => void;
  onSaveLists: (
    config: EmbedConfigDto,
    domains: string,
    cidrs: string,
  ) => Promise<void>;
  onRotate: () => void;
  onDelete: () => void;
  onCopySnippet: () => void;
}) {
  const [domainText, setDomainText] = useState(
    config.allowedDomains.join('\n'),
  );
  const [cidrText, setCidrText] = useState(config.allowedCidrs.join('\n'));
  const [saving, setSaving] = useState(false);

  return (
    <li className="rounded-lg border border-gray-700 bg-gray-900/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-white">
            Schedule embed
            <span
              className={`ml-2 rounded-full px-2 py-0.5 text-xs ${
                config.enabled
                  ? 'bg-emerald-900/60 text-emerald-200'
                  : 'bg-gray-800 text-gray-400'
              }`}
            >
              {config.enabled ? 'Enabled' : 'Disabled'}
            </span>
          </p>
          <p className="mt-1 font-mono text-xs text-gray-500">
            token …{config.token.slice(-8)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onToggle}
            className="rounded-md border border-gray-600 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-800"
          >
            {config.enabled ? 'Disable' : 'Enable'}
          </button>
          <button
            type="button"
            onClick={onRotate}
            className="rounded-md border border-gray-600 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-800"
          >
            Rotate token
          </button>
          <button
            type="button"
            onClick={onDelete}
            className="rounded-md border border-rose-900 px-3 py-1.5 text-xs text-rose-200 hover:bg-rose-950"
          >
            Delete
          </button>
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs text-gray-500">Domains</label>
          <textarea
            rows={3}
            value={domainText}
            onChange={(e) => setDomainText(e.target.value)}
            className="w-full rounded-md border border-gray-700 bg-gray-950 px-2 py-1.5 font-mono text-xs text-white"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs text-gray-500">CIDRs</label>
          <textarea
            rows={3}
            value={cidrText}
            onChange={(e) => setCidrText(e.target.value)}
            className="w-full rounded-md border border-gray-700 bg-gray-950 px-2 py-1.5 font-mono text-xs text-white"
          />
        </div>
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={async () => {
          setSaving(true);
          try {
            await onSaveLists(config, domainText, cidrText);
          } finally {
            setSaving(false);
          }
        }}
        className="mt-2 rounded-md bg-gray-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-600 disabled:opacity-50"
      >
        Save allowlist
      </button>

      <div className="mt-4">
        <div className="mb-1 flex items-center justify-between">
          <p className="text-xs font-medium text-gray-400">Embed snippet</p>
          <button
            type="button"
            onClick={onCopySnippet}
            className="text-xs text-sky-400 hover:text-sky-300"
          >
            Copy
          </button>
        </div>
        <pre className="overflow-x-auto rounded-md border border-gray-800 bg-black/40 p-3 text-xs text-gray-300">
          {config.snippet}
        </pre>
        <p className="mt-1 break-all text-xs text-gray-500">{config.embedUrl}</p>
      </div>
    </li>
  );
}
