'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useCallback, useEffect, useState } from "react";
import {
  loadSponsorEntitlementEditorAction,
  retireSponsorEntitlementSourceAction,
  saveSponsorEntitlementSourceAction,
} from "../entitlement-actions";
import type { RunFn } from "./_shared";

type Editor = Extract<Awaited<ReturnType<typeof loadSponsorEntitlementEditorAction>>, { success: true }>["editor"];
type Kind = "tier" | "addOn" | "exception";

function fillForm(editor: Editor, nextKind: Kind, nextTargetId: string) {
  const existing = editor.sources.find(source => source.kind === nextKind && source.targetId === nextTargetId);
  const quantities: Record<string, string> = {};
  for (const allowance of existing?.allowances ?? []) quantities[allowance.ticketTypeId] = String(allowance.quantity);
  return {
    quantities,
    report: existing?.attendeeReportAllowed === true ? "allow" as const
      : existing?.attendeeReportAllowed === false ? "deny" as const : "none" as const,
    reason: existing?.approvalReason ?? "",
  };
}

export function EntitlementsTab({ slug, run, isPending }: { slug: string; run: RunFn; isPending: boolean }) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>("tier");
  const [targetId, setTargetId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [report, setReport] = useState<"none" | "allow" | "deny">("none");
  const [reason, setReason] = useState("");
  const [retireReason, setRetireReason] = useState("");
  const inputClass = "w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white";
  const locked = isPending;

  const applyLoaded = (next: Editor, nextKind: Kind, nextTargetId: string) => {
    const filled = fillForm(next, nextKind, nextTargetId);
    setQuantities(filled.quantities);
    setReport(filled.report);
    setReason(filled.reason);
  };

  const reload = useCallback(async (nextKind = kind, nextTargetId = targetId) => {
    const result = await loadSponsorEntitlementEditorAction(slug);
    if (!result.success || !("editor" in result) || !result.editor) {
      setLoadError(("error" in result && result.error) || "Could not load entitlements");
      return;
    }
    setLoadError(null);
    setEditor(result.editor);
    setRetireReason("");
    applyLoaded(result.editor, nextKind, nextTargetId);
  }, [slug, kind, targetId]);

  useEffect(() => {
    void loadSponsorEntitlementEditorAction(slug).then(result => {
      if (!result.success || !("editor" in result) || !result.editor) {
        setLoadError(("error" in result && result.error) || "Could not load entitlements");
        return;
      }
      setLoadError(null);
      setEditor(result.editor);
    });
  }, [slug]);

  const applyTarget = (nextKind: Kind, nextTargetId: string) => {
    setKind(nextKind);
    setTargetId(nextTargetId);
    setRetireReason("");
    if (editor) applyLoaded(editor, nextKind, nextTargetId);
  };

  const targets = !editor ? [] : kind === "tier" ? editor.tiers : kind === "addOn" ? editor.addOns : editor.sponsorships;
  const selected = editor?.sources.find(source => source.kind === kind && source.targetId === targetId);

  const saveSource = () => {
    if (!editor || !targetId) return;
    const allowances = editor.ticketTypes.flatMap(ticket => {
      const raw = quantities[ticket.id]?.trim() ?? "";
      if (raw === "") return [];
      return [{ ticketTypeId: ticket.id, quantity: Number(raw) }];
    });
    run(async () => {
      const result = await saveSponsorEntitlementSourceAction(slug, {
        kind, targetId, expectedSourceState: selected?.sourceState ?? null, allowances,
        attendeeReportAllowed: report === "none" ? null : report === "allow",
        approvalReason: kind === "exception" ? reason : null,
      });
      if (result.success || result.error?.includes("source changed")) await reload(kind, targetId);
      return result;
    });
  };

  const retireSource = () => {
    if (!targetId || !selected) return;
    run(async () => {
      const result = await retireSponsorEntitlementSourceAction(slug, {
        kind, targetId, sourceId: selected.id, expectedSourceState: selected.sourceState, reason: retireReason,
      });
      if (result.success) setRetireReason("");
      if (result.success || result.error?.includes("source changed")) await reload(kind, targetId);
      return result;
    });
  };

  if (loadError) return <p className="text-sm text-red-300">{loadError}</p>;
  if (!editor) return <p className="text-sm text-gray-400">Loading entitlement settings…</p>;

  return (
    <div className="space-y-6">
      <p className="text-sm text-gray-400">
        Set ticket quantities and attendee-report access per tier, add-on, or sponsorship exception.
        Leave a quantity blank to omit that ticket type. Zero is an explicit limit of zero.
        Saving a source does not turn the rules on. Ticket rules are {editor.policy.ticketsConfigured ? "active" : "inactive"}.
        Attendee-report rules are {editor.policy.reportsConfigured ? "active" : "inactive"}.
        This screen cannot activate either category. Remove a saved source before deleting its tier, add-on, or sponsorship.
        Issued-pass warnings are not on this screen yet.
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm text-gray-300">Source
          <select className={inputClass} value={kind} disabled={locked} onChange={e => applyTarget(e.target.value as Kind, "")}>
            <option value="tier">Tier</option>
            <option value="addOn">Add-on</option>
            <option value="exception">Sponsorship exception</option>
          </select>
        </label>
        <label className="text-sm text-gray-300">Target
          <select className={inputClass} value={targetId} disabled={locked} onChange={e => applyTarget(kind, e.target.value)}>
            <option value="">Select…</option>
            {targets.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
      </div>
      <div className="space-y-2">
        {editor.ticketTypes.map(ticket => (
          <label key={ticket.id} className="flex items-center justify-between gap-3 text-sm text-gray-300">
            <span>{ticket.name}</span>
            <input className={`${inputClass} max-w-28`} inputMode="numeric" disabled={locked} value={quantities[ticket.id] ?? ""}
              onChange={e => setQuantities(current => ({ ...current, [ticket.id]: e.target.value }))} />
          </label>
        ))}
      </div>
      <label className="block text-sm text-gray-300">Attendee report
        <select className={inputClass} value={report} disabled={locked} onChange={e => setReport(e.target.value as typeof report)}>
          <option value="none">No decision</option>
          <option value="allow">Allow</option>
          <option value="deny">Deny</option>
        </select>
      </label>
      {kind === "exception" ? (
        <label className="block text-sm text-gray-300">Approval reason
          <textarea className={inputClass} value={reason} disabled={locked} onChange={e => setReason(e.target.value)} maxLength={500} />
        </label>
      ) : null}
      <button type="button" disabled={locked || !targetId} onClick={saveSource}
        className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
        Save entitlement source
      </button>
      {selected ? (
        <div className="space-y-2">
          <label className="block text-sm text-gray-300">Retirement reason
            <textarea className={inputClass} value={retireReason} disabled={locked}
              onChange={e => setRetireReason(e.target.value)} maxLength={500} />
          </label>
          <button type="button" disabled={locked || !retireReason.trim()} onClick={retireSource}
            className="rounded-lg border border-gray-500 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
            Remove entitlement source
          </button>
        </div>
      ) : null}
      <ul className="space-y-2 text-sm text-gray-300">
        {editor.sources.map(source => (
          <li key={source.id} className="rounded-lg border border-gray-700 px-3 py-2">
            {source.kind} · {source.targetName}
            {source.approvalReason ? ` · ${source.approvalReason}` : ""}
            {source.allowances.length ? ` · ${source.allowances.map(a => `${a.quantity}`).join(", ")}` : " · no ticket rows"}
          </li>
        ))}
      </ul>
    </div>
  );
}
