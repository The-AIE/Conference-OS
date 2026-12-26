/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { tzDate, tzTimeWithZone } from "@/lib/format-time";
import type { CrmDeliverable } from "@prisma/client";

type Item = Pick<CrmDeliverable, "id" | "name" | "status" | "dueAt">;

const statusLabels = {
  PENDING: "Pending",
  RECEIVED: "Received",
  WAIVED: "Waived",
  OVERDUE: "Overdue",
} satisfies Record<Item["status"], string>;

export default function DeliverablesPanel({
  items,
  timeZone,
}: {
  items: Item[];
  timeZone: string;
}) {
  return (
    <section aria-labelledby="package-deadlines" className="mb-8 rounded-xl border border-gray-200 bg-white">
      <div className="px-5 py-4">
        <h2 id="package-deadlines" className="text-lg font-semibold text-gray-900">
          Package deadlines
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          {items.length
            ? "Your organizer updates these items. Deadlines use the event’s local time."
            : "Your organizer hasn’t added any items for this sponsorship yet."}
        </p>
      </div>
      {items.length > 0 && (
        <ul className="divide-y divide-gray-200 border-t border-gray-200">
          {items.map(({ id, name, status, dueAt }) => (
            <li key={id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-medium text-gray-900">{name}</p>
                <p className="mt-1 text-sm text-gray-600">
                  {dueAt ? (
                    <>Due <time dateTime={dueAt.toISOString()}>{tzDate(dueAt, timeZone)} · {tzTimeWithZone(dueAt, timeZone)}</time></>
                  ) : "No deadline set"}
                </p>
              </div>
              <span className={status === "OVERDUE"
                ? "rounded-md bg-red-50 px-2 py-1 text-sm font-medium text-red-800"
                : "rounded-md bg-gray-100 px-2 py-1 text-sm font-medium text-gray-800"}>
                {statusLabels[status]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
