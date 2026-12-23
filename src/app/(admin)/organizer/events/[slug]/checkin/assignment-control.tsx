"use client";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { useActionState } from "react";
import { setCheckinAssignment } from "./assignment-actions";

export default function AssignmentControl({ slug }: { slug: string }) {
  const [message, action, pending] = useActionState(setCheckinAssignment.bind(null, slug), "");
  return <form action={action} className="mb-8 flex flex-wrap items-end gap-3 rounded-lg border p-4">
    <div className="w-full"><h2 className="text-lg font-semibold">Check-in staff assignments</h2>
      <p>Use the staff member’s immutable user ID. They must already have the check-in role.</p></div>
    <label className="grid gap-1">User ID<input name="userId" required maxLength={200} className="rounded border bg-background p-2 text-foreground" /></label>
    <button name="operation" value="assign" disabled={pending} className="rounded border px-4 py-2">Assign</button>
    <button name="operation" value="revoke" disabled={pending} className="rounded border px-4 py-2">Revoke</button>
    <p role="status" className="w-full">{message}</p>
  </form>;
}
