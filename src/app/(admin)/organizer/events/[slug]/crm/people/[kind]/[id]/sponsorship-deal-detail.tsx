/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import SponsorInvoiceEditor from "@/components/organizer/sponsor-invoice-editor";
import Link from "next/link";
import type { SponsorDealDetailDto } from "@/lib/crm/sponsorship-deal-detail-read";

function formatAmount(cents: number | null): string {
  if (cents == null) return "Not set";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(cents / 100);
}

function formatDate(value: string | null): string {
  if (!value) return "Not set";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
}

function detailHref(
  workspace: SponsorDealDetailDto,
  values: Record<string, string | null | undefined>,
): string {
  const path = `/organizer/events/${workspace.event.slug}/crm/pipeline/deals/${workspace.deal.id}`;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function Unavailable({ children }: { children: React.ReactNode }) {
  return (
    <p className="mt-3 rounded bg-amber-950/40 px-3 py-2 text-sm text-amber-200">
      {children}
    </p>
  );
}

export default function SponsorshipDealDetail({
  workspace,
}: {
  workspace: SponsorDealDetailDto;
}) {
  const linkedCasePage =
    workspace.linkedCases.status === "available"
      ? workspace.linkedCases.value
      : null;
  const selected = workspace.selectedConversation;

  return (
    <div className="min-h-screen bg-gray-900 p-4 text-white sm:p-6">
      <div className="mx-auto max-w-6xl">
        <div className="mb-4 flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
          <Link
            href={`/organizer/events/${workspace.event.slug}/crm/pipeline`}
            className="inline-flex min-h-11 items-center text-sm text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            ← Back to sponsorship portfolio
          </Link>
          <span className="text-xs text-gray-500">
            Deal {workspace.deal.id}
          </span>
        </div>

        <header className="mb-6 rounded-lg border border-gray-700 bg-gray-950/40 p-5">
          <p className="text-sm text-gray-400">
            {workspace.event.name} · Sponsor deal
          </p>
          <div className="mt-1">
            <h1 className="break-words text-2xl font-bold sm:text-3xl">
              {workspace.deal.companyName}
            </h1>
            <p className="mt-1 text-gray-400">
              {workspace.deal.tierName} · {workspace.deal.stage}
            </p>
          </div>
          <dl className="mt-5 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-gray-500">Pipeline amount</dt>
              <dd className="text-gray-100">
                {formatAmount(workspace.deal.amountCents)}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500">Expected close</dt>
              <dd className="text-gray-100">
                {formatDate(workspace.deal.expectedCloseAt)}
              </dd>
            </div>
            <div>
              <dt className="text-gray-500">Website</dt>
              <dd className="break-all text-gray-100">
                {workspace.deal.website ?? "Not set"}
              </dd>
            </div>
          </dl>
          {workspace.deal.notes ? (
            <p className="mt-4 whitespace-pre-wrap break-words text-sm text-gray-300 [overflow-wrap:anywhere]">
              {workspace.deal.notes}
            </p>
          ) : null}
        </header>

        <SponsorInvoiceEditor eventId={workspace.event.id} slug={workspace.event.slug} eventSponsorId={workspace.deal.id} invoiceSentDate={workspace.deal.invoiceSentDate} invoiceReference={workspace.deal.invoiceReference} readOnly={workspace.event.readOnly} />

        {workspace.providerErrors.length > 0 ? (
          <div
            className="mb-6 rounded-md border border-amber-700 bg-amber-950/30 px-4 py-3 text-sm text-amber-200"
            role="status"
            aria-live="polite"
          >
            Some deal sections are temporarily unavailable. Available deal
            context remains visible.
          </div>
        ) : null}

        <div className="grid gap-6 lg:grid-cols-2">
          <section
            className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
            aria-labelledby="deal-relationship-heading"
          >
            <h2
              id="deal-relationship-heading"
              className="text-lg font-semibold"
            >
              Relationship
            </h2>
            <h3 className="mt-3 text-xs font-medium uppercase tracking-wide text-gray-500">
              Deal-linked CRM people
            </h3>
            {workspace.dealContacts.status === "unavailable" ? (
              <Unavailable>Deal-linked people are unavailable.</Unavailable>
            ) : workspace.dealContacts.value.contacts.length === 0 ? (
              <p className="mt-2 text-sm text-gray-500">
                No CRM people are explicitly linked to this deal.
              </p>
            ) : (
              <ul className="mt-2 space-y-2 text-sm">
                {workspace.dealContacts.value.contacts.map((contact) => (
                  <li
                    key={contact.id ?? contact.email}
                    className="break-words [overflow-wrap:anywhere]"
                  >
                    <span className="text-gray-100">
                      {contact.name ?? contact.email}
                    </span>
                    {contact.name ? (
                      <span className="text-gray-400"> · {contact.email}</span>
                    ) : null}
                    {contact.jobTitle ? (
                      <span className="text-gray-500">
                        {" "}
                        · {contact.jobTitle}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section
            className="rounded-lg border border-gray-700 bg-gray-950/40 p-4"
            aria-labelledby="deal-next-action-heading"
          >
            <h2 id="deal-next-action-heading" className="text-lg font-semibold">
              Next action
            </h2>
            {workspace.nextTask.status === "unavailable" ? (
              <Unavailable>CRM tasks are unavailable.</Unavailable>
            ) : workspace.nextTask.value ? (
              <div className="mt-3 text-sm">
                <p className="font-medium text-gray-100">
                  {workspace.nextTask.value.title}
                </p>
                <p className="mt-1 text-gray-500">
                  Due {formatDate(workspace.nextTask.value.dueAt)}
                </p>
              </div>
            ) : (
              <p className="mt-3 text-sm text-gray-500">No open deal task.</p>
            )}
          </section>

          <section
            className="rounded-lg border border-gray-700 bg-gray-950/40 p-4 lg:col-span-2"
            aria-labelledby="deal-conversation-heading"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="deal-conversation-heading"
                className="text-lg font-semibold"
              >
                Conversation
              </h2>
              <Link
                href={`/organizer/events/${workspace.event.slug}/support`}
                className="inline-flex min-h-11 items-center text-sm text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
              >
                Open support desk →
              </Link>
            </div>

            {!linkedCasePage ? (
              <Unavailable>Linked sponsor cases are unavailable.</Unavailable>
            ) : linkedCasePage.cases.length === 0 ? (
              <p className="mt-3 text-sm text-gray-500">
                No linked sponsor cases on this page.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-gray-800">
                {linkedCasePage.cases.map((supportCase) => (
                  <li
                    key={supportCase.id}
                    className="flex min-w-0 flex-col items-start justify-between gap-3 py-3 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <Link
                        href={supportCase.href}
                        className="break-words font-medium text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                      >
                        Case #{supportCase.number} — {supportCase.subject}
                      </Link>
                      <p className="mt-1 text-xs text-gray-500">
                        {supportCase.fromName ?? supportCase.fromEmail} ·
                        Updated {formatDate(supportCase.updatedAt)}
                      </p>
                    </div>
                    <Link
                      href={detailHref(workspace, {
                        casePageSize: String(linkedCasePage.casePageSize),
                        caseCursor: linkedCasePage.cursor,
                        selectedCaseId: supportCase.id,
                      })}
                      className="inline-flex min-h-11 shrink-0 items-center rounded border border-gray-600 px-3 py-2 text-xs text-gray-200 hover:border-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      Preview messages
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            {linkedCasePage?.hasMore && linkedCasePage.nextCaseCursor ? (
              <div className="mt-3 flex justify-end">
                <Link
                  href={detailHref(workspace, {
                    casePageSize: String(linkedCasePage.casePageSize),
                    caseCursor: linkedCasePage.nextCaseCursor,
                  })}
                  className="inline-flex min-h-11 items-center rounded border border-gray-600 px-3 py-2 text-sm text-gray-200 hover:border-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  Next linked cases
                </Link>
              </div>
            ) : null}

            {selected.status === "denied" ? (
              <div
                className="mt-4 rounded border border-amber-800 bg-amber-950/30 p-3 text-sm text-amber-200"
                role="status"
                aria-live="polite"
              >
                {selected.reason === "MULTIPLE_SELECTED_CASES"
                  ? "Choose one linked case at a time."
                  : selected.reason === "INVALID_SELECTED_CASE"
                    ? "The selected case reference is invalid."
                    : "That case is not available in this deal's current case page. Choose one of the linked cases above."}
              </div>
            ) : selected.status === "unavailable" ? (
              <Unavailable>
                The selected conversation is unavailable.
              </Unavailable>
            ) : selected.status === "available" ? (
              <div className="mt-5 rounded-lg border border-gray-700 bg-gray-900/70 p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="font-semibold">
                    Case #{selected.value.supportCase.number} messages
                  </h3>
                  <Link
                    href={selected.value.supportCase.href}
                    className="inline-flex min-h-11 items-center text-sm text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                  >
                    Open full case →
                  </Link>
                </div>
                {selected.value.messages.length === 0 ? (
                  <p className="mt-3 text-sm text-gray-500">
                    No messages in this page.
                  </p>
                ) : (
                  <ol className="mt-3 space-y-3">
                    {selected.value.messages.map((message) => (
                      <li
                        key={message.id}
                        className="rounded border border-gray-800 bg-gray-950/50 p-3 text-sm"
                      >
                        <div className="flex min-w-0 flex-wrap justify-between gap-2 text-xs text-gray-500">
                          <span className="break-words [overflow-wrap:anywhere]">
                            {message.direction} · {message.fromEmail}
                          </span>
                          <time dateTime={message.createdAt}>
                            {formatDate(message.createdAt)}
                          </time>
                        </div>
                        {message.subject ? (
                          <p className="mt-2 break-words font-medium text-gray-200">
                            {message.subject}
                          </p>
                        ) : null}
                        <p className="mt-2 whitespace-pre-wrap break-words text-gray-300 [overflow-wrap:anywhere]">
                          {message.bodyText ?? "Message body unavailable."}
                        </p>
                      </li>
                    ))}
                  </ol>
                )}
                {selected.value.hasMore && selected.value.nextMessageCursor ? (
                  <div className="mt-3 flex justify-end">
                    <Link
                      href={detailHref(workspace, {
                        casePageSize: String(
                          linkedCasePage?.casePageSize ?? 25,
                        ),
                        caseCursor: linkedCasePage?.cursor,
                        selectedCaseId: selected.value.supportCase.id,
                        messagePageSize: String(selected.value.messagePageSize),
                        messageCursor: selected.value.nextMessageCursor,
                      })}
                      className="inline-flex min-h-11 items-center rounded border border-gray-600 px-3 py-2 text-sm text-gray-200 hover:border-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                    >
                      Older messages
                    </Link>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>

          <section
            className="rounded-lg border border-gray-700 bg-gray-950/40 p-4 lg:col-span-2"
            aria-labelledby="deal-fulfillment-heading"
          >
            <h2 id="deal-fulfillment-heading" className="text-lg font-semibold">
              Fulfillment
            </h2>
            {workspace.fulfillment.status === "unavailable" ? (
              <Unavailable>Fulfillment data is unavailable.</Unavailable>
            ) : workspace.fulfillment.value.items.length === 0 ? (
              <p className="mt-3 text-sm text-gray-500">
                No deal deliverables.
              </p>
            ) : (
              <ul className="mt-3 grid gap-3 sm:grid-cols-2">
                {workspace.fulfillment.value.items.map((item) => (
                  <li
                    key={item.id}
                    className="rounded border border-gray-800 bg-gray-900/60 p-3 text-sm"
                  >
                    <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
                      <span className="break-words font-medium text-gray-100">
                        {item.name}
                      </span>
                      <span className="text-xs text-gray-400">
                        {item.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-gray-500">
                      {item.kind} · Due {formatDate(item.dueAt)}
                    </p>
                    {item.supportCaseHref ? (
                      <Link
                        href={item.supportCaseHref}
                        className="mt-2 inline-flex min-h-11 items-center text-xs text-blue-400 hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                      >
                        Open chaser case →
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {workspace.fulfillment.status === "available" &&
            workspace.fulfillment.value.truncated ? (
              <p className="mt-3 text-xs text-gray-500">
                Additional deliverables are not shown.
              </p>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
