/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { BookOpen, Loader2, Sparkles } from "lucide-react";
import { intentLabel, type ChannelHint } from "@/lib/promotions/types";
import { CHANNEL_OPTIONS, type SkillSummary } from "../promotions-client-types";

export function PromotionPlaybooksSection({
  skills,
  playbookChannel,
  isPending,
  onPlaybookChannelChange,
  onRunPlaybook,
}: {
  skills: SkillSummary[];
  playbookChannel: ChannelHint | "";
  isPending: boolean;
  onPlaybookChannelChange: (channel: ChannelHint | "") => void;
  onRunPlaybook: (skillId: string) => void;
}) {
  return (
    <section className="rounded-xl border border-purple-500/30 bg-purple-950/20 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <BookOpen className="size-4 text-purple-300" aria-hidden />
            Playbooks (skills library)
          </h2>
          <p className="mt-1 text-xs text-gray-400 max-w-2xl">
            Conference-agnostic playbooks driven by this event&apos;s dates,
            speakers, tickets, tracks, and sponsors. Each run stores a
            channel-ready skill pack with UTM-tagged destinations.
          </p>
        </div>
        <label className="block space-y-1 text-xs text-gray-300">
          <span>Channel packaging hint (optional — does not publish)</span>
          <select
            value={playbookChannel}
            onChange={(e) =>
              onPlaybookChannelChange(e.target.value as ChannelHint | "")
            }
            className="block w-full min-w-[12rem] rounded-lg border border-gray-600 bg-gray-900 px-3 py-1.5 text-sm text-white"
          >
            <option value="">Use playbook default</option>
            {CHANNEL_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {skills.map((skill) => (
          <li
            key={skill.id}
            className="flex flex-col rounded-lg border border-gray-700 bg-gray-900/50 p-4"
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="font-medium text-white">{skill.name}</h3>
              <span className="shrink-0 rounded bg-purple-900/50 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-purple-200">
                {skill.category}
              </span>
            </div>
            <p className="mt-1 flex-1 text-xs text-gray-400">
              {skill.description}
            </p>
            <p className="mt-2 text-[11px] text-gray-500">
              {intentLabel(skill.defaults.intent)} ·{" "}
              {skill.defaults.landingTarget} · {skill.defaults.channelHint} ·{" "}
              {skill.defaults.variantCount} variants
            </p>
            <button
              type="button"
              onClick={() => onRunPlaybook(skill.id)}
              disabled={isPending}
              className="mt-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-purple-500 disabled:opacity-50"
            >
              {isPending ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
              ) : (
                <Sparkles className="size-3.5" aria-hidden />
              )}
              Run playbook
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
