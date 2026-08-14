'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Event, EventPolicy } from '@prisma/client';
import {
  updatePolicies,
  createCustomPolicy,
  deleteCustomPolicy,
} from '../actions';
import { toast } from 'sonner';
import { Trash2, Plus } from 'lucide-react';

interface PoliciesSectionProps {
  event: Event & {
    customPolicies: EventPolicy[];
  };
}

const builtInPolicies = [
  { key: 'termsOfService', label: 'Terms of Service' },
  { key: 'codeOfConduct', label: 'Code of Conduct' },
  { key: 'refundPolicy', label: 'Refund Policy' },
  { key: 'privacyPolicy', label: 'Privacy Policy' },
  { key: 'photoPolicy', label: 'Photo Policy' },
  { key: 'accessibilityPolicy', label: 'Accessibility Policy' },
];

export default function PoliciesSection({ event }: PoliciesSectionProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [showCreateCustomPolicy, setShowCreateCustomPolicy] = useState(false);

  const [builtInContent, setBuiltInContent] = useState({
    termsOfService: event.termsOfService || '',
    codeOfConduct: event.codeOfConduct || '',
    refundPolicy: event.refundPolicy || '',
    privacyPolicy: event.privacyPolicy || '',
    photoPolicy: event.photoPolicy || '',
    accessibilityPolicy: event.accessibilityPolicy || '',
  });

  const [customPolicyForm, setCustomPolicyForm] = useState({
    title: '',
    body: '',
    isPublished: false,
    displayOrder: event.customPolicies.length + 1,
  });

  const handleSaveBuiltInPolicies = async () => {
    setIsLoading(true);
    try {
      await updatePolicies(event.id, {
        termsOfService: builtInContent.termsOfService || null,
        codeOfConduct: builtInContent.codeOfConduct || null,
        refundPolicy: builtInContent.refundPolicy || null,
        privacyPolicy: builtInContent.privacyPolicy || null,
        photoPolicy: builtInContent.photoPolicy || null,
        accessibilityPolicy: builtInContent.accessibilityPolicy || null,
      });
      toast.success('Policies updated successfully');
    } catch (error) {
      toast.error('Failed to update policies');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "policies",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateCustomPolicy = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      await createCustomPolicy(event.id, {
        title: customPolicyForm.title,
        body: customPolicyForm.body,
        isPublished: customPolicyForm.isPublished,
        displayOrder: customPolicyForm.displayOrder,
      });
      toast.success('Custom policy created');
      setCustomPolicyForm({
        title: '',
        body: '',
        isPublished: false,
        displayOrder: event.customPolicies.length + 2,
      });
      setShowCreateCustomPolicy(false);
      router.refresh();
    } catch (error) {
      toast.error('Failed to create custom policy');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "policies",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteCustomPolicy = async (id: string) => {
    if (!confirm('Are you sure you want to delete this custom policy?')) return;

    setIsLoading(true);
    try {
      await deleteCustomPolicy(id);
      toast.success('Custom policy deleted');
      router.refresh();
    } catch (error) {
      toast.error('Failed to delete custom policy');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "policies",
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="max-w-4xl">
      <h2 className="text-xl font-bold text-white mb-6">Policies</h2>

      <div className="space-y-6">
        {/* Built-in Policies */}
        <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
          <h3 className="text-lg font-semibold text-white mb-4">Built-in Policies</h3>

          <div className="space-y-6">
            {builtInPolicies.map(({ key, label }) => (
              <div key={key}>
                <label className="block text-sm font-medium text-gray-300 mb-2">
                  {label}
                </label>
                <textarea
                  value={builtInContent[key as keyof typeof builtInContent]}
                  onChange={(e) =>
                    setBuiltInContent({
                      ...builtInContent,
                      [key]: e.target.value,
                    })
                  }
                  rows={6}
                  placeholder={`Enter ${label.toLowerCase()}`}
                  className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none font-mono text-sm"
                />
              </div>
            ))}

            <button
              onClick={handleSaveBuiltInPolicies}
              disabled={isLoading}
              className="rounded-lg bg-blue-600 px-6 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {isLoading ? 'Saving...' : 'Save Policies'}
            </button>
          </div>
        </div>

        {/* Custom Policies */}
        <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-semibold text-white">
              Custom Policies ({event.customPolicies.length})
            </h3>
            {!showCreateCustomPolicy && (
              <button
                onClick={() => setShowCreateCustomPolicy(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 transition-colors"
              >
                <Plus className="h-4 w-4" />
                Add Policy
              </button>
            )}
          </div>

          {showCreateCustomPolicy && (
            <form
              onSubmit={handleCreateCustomPolicy}
              className="mb-6 rounded-lg bg-gray-700 p-4 space-y-4"
            >
              <div>
                <label className="block text-xs font-medium text-gray-300 mb-1">
                  Policy Title
                </label>
                <input
                  type="text"
                  required
                  value={customPolicyForm.title}
                  onChange={(e) =>
                    setCustomPolicyForm({
                      ...customPolicyForm,
                      title: e.target.value,
                    })
                  }
                  placeholder="e.g., Anti-Harassment Policy"
                  className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-gray-300 mb-1">
                  Policy Body
                </label>
                <textarea
                  required
                  value={customPolicyForm.body}
                  onChange={(e) =>
                    setCustomPolicyForm({
                      ...customPolicyForm,
                      body: e.target.value,
                    })
                  }
                  rows={6}
                  placeholder="Enter policy content"
                  className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none font-mono"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-gray-300 mb-1">
                    Display Order
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={customPolicyForm.displayOrder}
                    onChange={(e) =>
                      setCustomPolicyForm({
                        ...customPolicyForm,
                        displayOrder: parseInt(e.target.value),
                      })
                    }
                    className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={customPolicyForm.isPublished}
                    onChange={(e) =>
                      setCustomPolicyForm({
                        ...customPolicyForm,
                        isPublished: e.target.checked,
                      })
                    }
                    className="rounded bg-gray-600 border border-gray-500"
                  />
                  <span className="text-xs text-gray-300">Published</span>
                </label>
              </div>

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={isLoading}
                  className="flex-1 rounded bg-green-600 px-3 py-1 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50 transition-colors"
                >
                  {isLoading ? 'Creating...' : 'Create'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreateCustomPolicy(false)}
                  className="rounded bg-gray-600 px-3 py-1 text-sm font-medium text-white hover:bg-gray-500 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {event.customPolicies.length === 0 ? (
            <p className="text-gray-400">No custom policies yet</p>
          ) : (
            <div className="space-y-3">
              {event.customPolicies
                .sort((a, b) => a.displayOrder - b.displayOrder)
                .map((policy) => (
                  <div
                    key={policy.id}
                    className="rounded bg-gray-700 p-4"
                  >
                    <div className="flex items-center justify-between mb-2">
                      <h4 className="font-medium text-white">{policy.title}</h4>
                      <div className="flex items-center gap-2">
                        {policy.isPublished && (
                          <span className="text-xs bg-green-900/30 text-green-400 px-2 py-1 rounded">
                            Published
                          </span>
                        )}
                        <button
                          onClick={() => handleDeleteCustomPolicy(policy.id)}
                          disabled={isLoading}
                          className="rounded p-2 text-red-400 hover:bg-red-900/20 disabled:opacity-50 transition-colors"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-gray-400">
                      Order: {policy.displayOrder}
                    </p>
                    <p className="text-sm text-gray-300 mt-2 whitespace-pre-wrap">
                      {policy.body.substring(0, 150)}
                      {policy.body.length > 150 ? '...' : ''}
                    </p>
                  </div>
                ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
