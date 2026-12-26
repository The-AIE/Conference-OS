'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useCallback, useEffect, useState } from "react";
import {
  loadSponsorEntitlementEditorAction,
  saveSponsorEntitlementPolicyAction,
  saveSponsorEntitlementSourceAction,
} from "../entitlement-actions";
import type { RunFn } from "./_shared";

type Editor = Extract<Awaited<ReturnType<typeof loadSponsorEntitlementEditorAction>>, { success: true }>["editor"];
type Kind = "tier" | "addOn" | "exception";

export function EntitlementsTab({ slug, run, isPending }: { slug: string; run: RunFn; isPending: boolean }) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>("tier");
  const [targetId, setTargetId] = useState("");
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [report, setReport] = useState<"none" | "allow" | "deny">("none");
  const [reason, setReason] = useState("");
  const inputClass = "w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-white";

  const reload = useCallback(() => {
    void loadSponsorEntitlementEditorAction(slug).then(result => {
      if (!result.success || !("editor" in result) || !result.editor) {
        setLoadError(("error" in result && result.error) || "Could not load entitlements");
        return;
      }
      setLoadError(null);
      setEditor(result.editor);
    });
  }, [slug]);

  useEffect(() => { reload(); }, [reload]);

  const applyTarget = (nextKind: Kind, nextTargetId: string) => {
    setKind(nextKind);
    setTargetId(nextTargetId);
    const existing = editor?.sources.find(source => source.kind === nextKind && source.targetId === nextTargetId);
    const next: Record<string, string> = {};
    for (const allowance of existing?.allowances ?? []) next[allowance.ticketTypeId] = String(allowance.quantity);
    setQuantities(next);
    setReport(existing?.attendeeReportAllowed === true ? "allow" : existing?.attendeeReportAllowed === false ? "deny" : "none");
    setReason(existing?.approvalReason ?? "");
  };

  const targets = !editor ? [] : kind === "tier" ? editor.tiers : kind === "addOn" ? editor.addOns : editor.sponsorships;

  const saveSource = () => {
    if (!editor || !targetId) return;
    const allowances = editor.ticketTypes.flatMap(ticket => {
      const raw = quantities[ticket.id]?.trim() ?? "";
      if (raw === "") return [];
      return [{ ticketTypeId: ticket.id, quantity: Number(raw) }];
    });
    run(() => saveSponsorEntitlementSourceAction(slug, {
      kind, targetId, allowances,
      attendeeReportAllowed: report === "none" ? null : report === "allow",
      approvalReason: kind === "exception" ? reason : null,
    }), { onSuccess: reload });
  };

  if (loadError) return <p className="text-sm text-red-300">{loadError}</p>;
  if (!editor) return <p className="text-sm text-gray-400">Loading entitlement settings…</p>;

  return (
    <div className="space-y-6">
      <p className="text-sm text-gray-400">
        Set ticket quantities and attendee-report access per tier, add-on, or sponsorship exception.
        Leave a quantity blank to omit that ticket type. Zero is an explicit limit of zero.
        Saving a source does not turn the rules on. Issued-pass warnings and exception retirement are not on this screen yet.
      </p>
      <div className="flex flex-wrap gap-4 text-sm text-gray-200">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={editor.policy.ticketsConfigured} disabled={isPending}
            onChange={e => run(() => saveSponsorEntitlementPolicyAction(slug, {
              ticketsConfigured: e.target.checked, reportsConfigured: editor.policy.reportsConfigured,
            }), { onSuccess: reload })} />
          Ticket entitlements active
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={editor.policy.reportsConfigured} disabled={isPending}
            onChange={e => run(() => saveSponsorEntitlementPolicyAction(slug, {
              ticketsConfigured: editor.policy.ticketsConfigured, reportsConfigured: e.target.checked,
            }), { onSuccess: reload })} />
          Attendee-report entitlements active
        </label>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-sm text-gray-300">Source
          <select className={inputClass} value={kind} onChange={e => applyTarget(e.target.value as Kind, "")}>
            <option value="tier">Tier</option>
            <option value="addOn">Add-on</option>
            <option value="exception">Sponsorship exception</option>
          </select>
        </label>
        <label className="text-sm text-gray-300">Target
          <select className={inputClass} value={targetId} onChange={e => applyTarget(kind, e.target.value)}>
            <option value="">Select…</option>
            {targets.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select>
        </label>
      </div>
      <div className="space-y-2">
        {editor.ticketTypes.map(ticket => (
          <label key={ticket.id} className="flex items-center justify-between gap-3 text-sm text-gray-300">
            <span>{ticket.name}</span>
            <input className={`${inputClass} max-w-28`} inputMode="numeric" value={quantities[ticket.id] ?? ""}
              onChange={e => setQuantities(current => ({ ...current, [ticket.id]: e.target.value }))} />
          </label>
        ))}
      </div>
      <label className="block text-sm text-gray-300">Attendee report
        <select className={inputClass} value={report} onChange={e => setReport(e.target.value as typeof report)}>
          <option value="none">No decision</option>
          <option value="allow">Allow</option>
          <option value="deny">Deny</option>
        </select>
      </label>
      {kind === "exception" ? (
        <label className="block text-sm text-gray-300">Approval reason
          <textarea className={inputClass} value={reason} onChange={e => setReason(e.target.value)} maxLength={500} />
        </label>
      ) : null}
      <button type="button" disabled={isPending || !targetId} onClick={saveSource}
        className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
        Save entitlement source
      </button>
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
