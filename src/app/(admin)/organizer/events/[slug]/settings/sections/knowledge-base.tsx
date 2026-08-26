'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import type { FaqItem } from '@prisma/client';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Plus, Pencil, Trash2, Eye, EyeOff } from 'lucide-react';
import { createFaqItem, updateFaqItem, deleteFaqItem } from '../actions';
import { seededBadgeLabel } from '@/lib/seed-provenance';

interface KnowledgeBaseSectionProps {
  eventId: string;
  faqItems: FaqItem[];
}

interface DraftState {
  question: string;
  answer: string;
  category: string;
  displayOrder: number;
  isPublished: boolean;
}

const emptyDraft: DraftState = {
  question: '',
  answer: '',
  category: '',
  displayOrder: 0,
  isPublished: true,
};

export default function KnowledgeBaseSection({ eventId, faqItems }: KnowledgeBaseSectionProps) {
  const router = useRouter();
  const [isSaving, setIsSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftState>(emptyDraft);

  const startAdd = () => {
    setDraft({ ...emptyDraft, displayOrder: faqItems.length });
    setEditingId(null);
    setAdding(true);
  };

  const startEdit = (item: FaqItem) => {
    setDraft({
      question: item.question,
      answer: item.answer,
      category: item.category || '',
      displayOrder: item.displayOrder,
      isPublished: item.isPublished,
    });
    setAdding(false);
    setEditingId(item.id);
  };

  const cancel = () => {
    setAdding(false);
    setEditingId(null);
    setDraft(emptyDraft);
  };

  const handleCreate = async () => {
    if (!draft.question.trim() || !draft.answer.trim()) {
      toast.error('Question and answer are both required');
      return;
    }
    setIsSaving(true);
    try {
      await createFaqItem(eventId, {
        question: draft.question.trim(),
        answer: draft.answer.trim(),
        category: draft.category.trim() || null,
        displayOrder: draft.displayOrder,
        isPublished: draft.isPublished,
      });
      toast.success('Knowledge item added');
      cancel();
      router.refresh();
    } catch (error) {
      toast.error('Failed to add item');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "knowledge-base",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdate = async (id: string) => {
    if (!draft.question.trim() || !draft.answer.trim()) {
      toast.error('Question and answer are both required');
      return;
    }
    setIsSaving(true);
    try {
      await updateFaqItem(id, {
        question: draft.question.trim(),
        answer: draft.answer.trim(),
        category: draft.category.trim() || null,
        displayOrder: draft.displayOrder,
        isPublished: draft.isPublished,
      });
      toast.success('Knowledge item updated');
      cancel();
      router.refresh();
    } catch (error) {
      toast.error('Failed to update item');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "knowledge-base",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleTogglePublished = async (item: FaqItem) => {
    try {
      await updateFaqItem(item.id, { isPublished: !item.isPublished });
      toast.success(item.isPublished ? 'Hidden from the agent' : 'Published to the agent');
      router.refresh();
    } catch (error) {
      toast.error('Failed to update item');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "knowledge-base",
      });
    }
  };

  const handleDelete = async (id: string) => {
    setIsSaving(true);
    try {
      await deleteFaqItem(id);
      toast.success('Knowledge item deleted');
      router.refresh();
    } catch (error) {
      toast.error('Failed to delete item');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "knowledge-base",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const renderForm = (mode: 'create' | 'edit', id?: string) => (
    <div className="rounded-lg bg-gray-900/60 border border-gray-700 p-4 space-y-3">
      <div>
        <label className="block text-xs font-medium text-gray-400 mb-1">Question</label>
        <input
          type="text"
          value={draft.question}
          onChange={(e) => setDraft({ ...draft, question: e.target.value })}
          disabled={isSaving}
          placeholder="e.g., Is parking available at the venue?"
          className="w-full rounded-lg bg-gray-700 border border-gray-600 px-3 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none text-sm"
        />
      </div>
      <div>
        <label className="block text-xs font-medium text-gray-400 mb-1">Answer</label>
        <textarea
          value={draft.answer}
          onChange={(e) => setDraft({ ...draft, answer: e.target.value })}
          disabled={isSaving}
          rows={4}
          placeholder="Give the agent a clear, factual answer it can share with attendees."
          className="w-full rounded-lg bg-gray-700 border border-gray-600 px-3 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none text-sm"
        />
      </div>
      <div className="flex flex-wrap gap-3">
        <div className="flex-1 min-w-[140px]">
          <label className="block text-xs font-medium text-gray-400 mb-1">Category (optional)</label>
          <input
            type="text"
            value={draft.category}
            onChange={(e) => setDraft({ ...draft, category: e.target.value })}
            disabled={isSaving}
            placeholder="Tickets, Venue, Travel…"
            className="w-full rounded-lg bg-gray-700 border border-gray-600 px-3 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none text-sm"
          />
        </div>
        <div className="w-28">
          <label className="block text-xs font-medium text-gray-400 mb-1">Order</label>
          <input
            type="number"
            value={draft.displayOrder}
            onChange={(e) => setDraft({ ...draft, displayOrder: parseInt(e.target.value, 10) || 0 })}
            disabled={isSaving}
            className="w-full rounded-lg bg-gray-700 border border-gray-600 px-3 py-2 text-white focus:border-blue-500 focus:outline-none text-sm"
          />
        </div>
        <div className="flex items-end pb-2">
          <label className="flex items-center gap-2 text-sm text-gray-300">
            <input
              type="checkbox"
              checked={draft.isPublished}
              onChange={(e) => setDraft({ ...draft, isPublished: e.target.checked })}
              disabled={isSaving}
              className="rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500"
            />
            Published
          </label>
        </div>
      </div>
      <div className="flex gap-2">
        <button
          onClick={() => (mode === 'create' ? handleCreate() : handleUpdate(id as string))}
          disabled={isSaving}
          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
        >
          {isSaving ? 'Saving…' : mode === 'create' ? 'Add Item' : 'Save Changes'}
        </button>
        <button
          onClick={cancel}
          disabled={isSaving}
          className="rounded-lg bg-gray-700 px-4 py-2 text-sm font-medium text-gray-200 hover:bg-gray-600 disabled:opacity-50 transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );

  return (
    <div className="max-w-3xl">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-bold text-white">Knowledge Base</h2>
        {!adding && !editingId && (
          <button
            onClick={startAdd}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors"
          >
            <Plus className="w-4 h-4" /> Add FAQ
          </button>
        )}
      </div>

      <p className="text-sm text-gray-400 mb-6">
        These questions and answers are the knowledge your AI agent uses to help attendees.
        Add or edit an item and the agent picks up the change immediately — no redeploy.
        Only published items are shared with the agent and shown publicly.
      </p>

      {adding && <div className="mb-6">{renderForm('create')}</div>}

      {faqItems.length === 0 && !adding ? (
        <div className="rounded-lg border border-dashed border-gray-700 bg-gray-800/40 p-8 text-center">
          <p className="text-gray-400 text-sm mb-4">
            No knowledge items yet. Add the questions your attendees ask most.
          </p>
          <button
            onClick={startAdd}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 transition-colors"
          >
            <Plus className="w-4 h-4" /> Add your first FAQ
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {faqItems.map((item) =>
            editingId === item.id ? (
              <div key={item.id}>{renderForm('edit', item.id)}</div>
            ) : (
              <div
                key={item.id}
                className="rounded-lg bg-gray-800 border border-gray-700 p-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-medium text-white">{item.question}</h3>
                      {item.category && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-gray-700 text-gray-300">
                          {item.category}
                        </span>
                      )}
                      {!item.isPublished && (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-amber-900/60 text-amber-300 inline-flex items-center gap-1">
                          <EyeOff className="w-3 h-3" /> Hidden
                        </span>
                      )}
                      {seededBadgeLabel(item.seedBatch) ? (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-amber-900/60 text-amber-300">
                          Seeded
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm text-gray-400 mt-1 whitespace-pre-wrap">{item.answer}</p>
                  </div>
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      onClick={() => handleTogglePublished(item)}
                      title={item.isPublished ? 'Hide from agent' : 'Publish to agent'}
                      className="p-2 rounded-md text-gray-400 hover:text-white hover:bg-gray-700 transition-colors"
                    >
                      {item.isPublished ? <Eye className="w-4 h-4" /> : <EyeOff className="w-4 h-4" />}
                    </button>
                    <button
                      onClick={() => startEdit(item)}
                      title="Edit"
                      className="p-2 rounded-md text-gray-400 hover:text-white hover:bg-gray-700 transition-colors"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => handleDelete(item.id)}
                      disabled={isSaving}
                      title="Delete"
                      className="p-2 rounded-md text-gray-400 hover:text-red-400 hover:bg-gray-700 transition-colors disabled:opacity-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )
          )}
        </div>
      )}
    </div>
  );
}
