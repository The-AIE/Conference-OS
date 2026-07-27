'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type {
  RegistrationQuestion,
  RegistrationQuestionType,
  TicketInvoice,
  TicketOrder,
} from '@prisma/client';
import { Download, Plus, Search } from 'lucide-react';
import type {
  PaginatedResult,
  RegistrationListRow,
} from '@/lib/ticketing-data';
import type { RegistrationQuery } from '@/lib/ticketing-query';
import {
  archiveRegistrationQuestion,
  markInvoicePaid,
  saveRegistrationQuestion,
  sendInvoiceWithStripe,
} from '../tickets/actions';
import {
  formatCurrency,
  Pagination,
  RegistrationStatusBadge,
  SortableHeader,
} from '../ticketing-ui';
import { importLumaGuestsNowAction } from './actions';

type InvoiceOrder = TicketOrder & {
  invoice: TicketInvoice | null;
  registrations: Array<{ id: string }>;
};

interface QuestionForm {
  label: string;
  helpText: string;
  type: RegistrationQuestionType;
  options: string;
  required: boolean;
  active: boolean;
  displayOrder: string;
  ticketTypeIds: string[];
  conditionalQuestionId: string;
  conditionalEquals: string;
}

const EMPTY_QUESTION: QuestionForm = {
  label: '',
  helpText: '',
  type: 'TEXT',
  options: '',
  required: false,
  active: true,
  displayOrder: '0',
  ticketTypeIds: [],
  conditionalQuestionId: '',
  conditionalEquals: '',
};

export default function RegistrationsManagerClient({
  event,
  slug,
  page,
  query,
  selectedCode,
  ticketTypes,
  registrationQuestions: initialQuestions,
  invoiceOrders: initialInvoiceOrders,
  stripeConfigured,
  lumaImportAvailable = false,
}: {
  event: { id: string; name: string };
  slug: string;
  page: PaginatedResult<RegistrationListRow>;
  query: RegistrationQuery;
  selectedCode: { id: string; code: string } | null;
  ticketTypes: Array<{ id: string; name: string }>;
  registrationQuestions: RegistrationQuestion[];
  invoiceOrders: InvoiceOrder[];
  stripeConfigured: boolean;
  /** When true, show Luma "Import now" (env + integration + event id ready). */
  lumaImportAvailable?: boolean;
}) {
  const router = useRouter();
  const [invoiceOrders, setInvoiceOrders] = useState(initialInvoiceOrders);
  const [questions, setQuestions] = useState(initialQuestions);
  const [editingQuestion, setEditingQuestion] =
    useState<RegistrationQuestion | null>(null);
  const [showQuestionForm, setShowQuestionForm] = useState(false);
  const [questionForm, setQuestionForm] =
    useState<QuestionForm>(EMPTY_QUESTION);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lumaMessage, setLumaMessage] = useState<string | null>(null);
  const [lumaPending, startLumaImport] = useTransition();
  const basePath = `/organizer/events/${slug}/registrations`;
  const queryValues = {
    sort: query.sort,
    direction: query.direction,
    search: query.search || undefined,
    status: query.status === 'all' ? undefined : query.status,
    codeId: query.codeId,
    cursor: query.cursor || undefined,
    page: query.page > 1 ? query.page : undefined,
  };

  const markPaid = async (invoiceId: string) => {
    setIsLoading(true);
    setError(null);
    const result = await markInvoicePaid(invoiceId, event.id);
    if (result.error) {
      setError(result.error);
    } else {
      const paidAt = new Date();
      setInvoiceOrders((orders) =>
        orders.map((order) =>
          order.invoice?.id === invoiceId
            ? {
                ...order,
                paymentStatus: 'PAID',
                paidAt,
                invoice: {
                  ...order.invoice,
                  status: 'PAID',
                  paidAt,
                },
              }
            : order
        )
      );
      // The registration table is server-derived from the immutable order
      // snapshot, so refresh it after the payment status changes.
      router.refresh();
    }
    setIsLoading(false);
  };

  const sendStripeInvoice = async (invoiceId: string) => {
    setIsLoading(true);
    setError(null);
    const result = await sendInvoiceWithStripe(invoiceId, event.id);
    if (result.error) {
      setError(result.error);
    } else if (result.data) {
      setInvoiceOrders((orders) =>
        orders.map((order) =>
          order.invoice?.id === invoiceId
            ? { ...order, stripeInvoiceId: result.data!.stripeInvoiceId }
            : order
        )
      );
      if (result.data.hostedInvoiceUrl) {
        window.open(
          result.data.hostedInvoiceUrl,
          '_blank',
          'noopener,noreferrer'
        );
      }
    }
    setIsLoading(false);
  };

  const openQuestionForm = (question?: RegistrationQuestion) => {
    setEditingQuestion(question ?? null);
    setQuestionForm(
      question
        ? {
            label: question.label,
            helpText: question.helpText ?? '',
            type: question.type,
            options: question.options.join(', '),
            required: question.required,
            active: question.active,
            displayOrder: String(question.displayOrder),
            ticketTypeIds: question.ticketTypeIds,
            conditionalQuestionId: question.conditionalQuestionId ?? '',
            conditionalEquals: question.conditionalEquals ?? '',
          }
        : { ...EMPTY_QUESTION, displayOrder: String(questions.length) }
    );
    setShowQuestionForm(true);
  };

  const saveQuestion = async (event_: React.FormEvent) => {
    event_.preventDefault();
    setIsLoading(true);
    setError(null);
    const result = await saveRegistrationQuestion({
      id: editingQuestion?.id,
      eventId: event.id,
      label: questionForm.label,
      helpText: questionForm.helpText || undefined,
      type: questionForm.type,
      options: questionForm.options
        .split(',')
        .map((option) => option.trim())
        .filter(Boolean),
      required: questionForm.required,
      active: questionForm.active,
      displayOrder: Number(questionForm.displayOrder),
      ticketTypeIds: questionForm.ticketTypeIds,
      conditionalQuestionId: questionForm.conditionalQuestionId || undefined,
      conditionalEquals: questionForm.conditionalEquals || undefined,
    });
    if (result.error) {
      setError(result.error);
    } else if (result.data) {
      setQuestions((current) =>
        [...current.filter((question) => question.id !== result.data!.id), result.data!].sort(
          (a, b) => a.displayOrder - b.displayOrder
        )
      );
      setShowQuestionForm(false);
    }
    setIsLoading(false);
  };

  const archiveQuestion = async (id: string) => {
    const result = await archiveRegistrationQuestion(id, event.id);
    if (result.error) setError(result.error);
    else {
      setQuestions((current) =>
        current.map((question) =>
          question.id === id ? { ...question, active: false } : question
        )
      );
    }
  };

  const importLumaGuests = () => {
    setError(null);
    setLumaMessage(null);
    startLumaImport(async () => {
      const result = await importLumaGuestsNowAction(slug);
      if (!result.success) {
        setError(result.error);
        return;
      }
      setLumaMessage(result.message);
      router.refresh();
    });
  };

  return (
    <div className="space-y-12">
      {error && (
        <div role="alert" className="rounded border border-red-700 bg-red-900 px-4 py-3 text-red-100">
          {error}
        </div>
      )}
      {lumaMessage && (
        <div
          role="status"
          className="rounded border border-emerald-700 bg-emerald-950 px-4 py-3 text-emerald-100"
        >
          {lumaMessage}
        </div>
      )}

      <section>
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold">Registrations</h2>
            <p className="text-sm text-gray-400">
              Search, sort, and review attendee payment and check-in status.
            </p>
          </div>
          {lumaImportAvailable && (
            <button
              type="button"
              onClick={importLumaGuests}
              disabled={lumaPending || isLoading}
              className="inline-flex items-center gap-2 rounded border border-violet-600 bg-violet-900/40 px-4 py-2 text-sm font-medium text-violet-100 hover:bg-violet-800/50 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Download size={16} aria-hidden />
              {lumaPending ? 'Importing from Luma…' : 'Import from Luma now'}
            </button>
          )}
        </div>

        {query.codeId && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded border border-blue-800 bg-blue-950 px-4 py-3 text-sm">
            <p>
              Showing registrations for discount code{' '}
              <span className="font-mono font-semibold">
                {selectedCode?.code ?? 'not found for this event'}
              </span>
            </p>
            <Link href={basePath} className="text-blue-300 hover:text-blue-200">
              Clear code filter
            </Link>
          </div>
        )}

        <form action={basePath} className="mb-5 flex flex-wrap gap-3">
          <input type="hidden" name="sort" value={query.sort} />
          <input type="hidden" name="direction" value={query.direction} />
          {query.codeId && <input type="hidden" name="codeId" value={query.codeId} />}
          <label className="relative min-w-64 flex-1">
            <span className="sr-only">Search registrations</span>
            <Search size={20} className="absolute left-3 top-2.5 text-gray-500" />
            <input
              type="search"
              name="search"
              defaultValue={query.search}
              placeholder="Search by name, email, or ticket..."
              className="w-full rounded border border-gray-700 bg-gray-800 px-10 py-2 text-white focus:border-blue-500 focus:outline-none"
            />
          </label>
          <label>
            <span className="sr-only">Registration status</span>
            <select name="status" defaultValue={query.status} className="rounded border border-gray-700 bg-gray-800 px-4 py-2 text-white">
              <option value="all">All statuses</option>
              <option value="PENDING">Pending</option>
              <option value="GROUP_RESERVED">Group reserved</option>
              <option value="CONFIRMED">Confirmed</option>
              <option value="CHECKED_IN">Checked in</option>
              <option value="CANCELLED">Cancelled</option>
            </select>
          </label>
          <button className="rounded bg-blue-600 px-4 py-2 hover:bg-blue-700">Apply</button>
        </form>

        <div className="overflow-x-auto rounded border border-gray-700">
          <table className="w-full">
            <thead className="bg-gray-800">
              <tr>
                <SortableHeader label="Name" field="name" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
                <SortableHeader label="Email" field="email" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
                <th className="px-4 py-3 text-left font-semibold">Contact verify</th>
                <SortableHeader label="Ticket" field="ticket" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
                <SortableHeader label="Status" field="status" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
                <SortableHeader label="Amount paid" field="amount" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
                <th className="px-4 py-3 text-left font-semibold">Code</th>
                <SortableHeader label="Registered" field="registered" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
                <SortableHeader label="Checked in" field="checked-in" currentSort={query.sort} currentDirection={query.direction} basePath={basePath} query={queryValues} />
              </tr>
            </thead>
            <tbody>
              {page.rows.map((registration) => (
                <tr key={registration.id} className="border-t border-gray-700">
                  <td className="px-4 py-3">{registration.firstName} {registration.lastName}</td>
                  <td className="px-4 py-3 text-sm">{registration.email}</td>
                  <td className="px-4 py-3 text-xs">
                    <div className="flex flex-col gap-1">
                      <span
                        className={
                          registration.emailVerifiedAt
                            ? 'text-green-400'
                            : 'text-amber-400'
                        }
                        title={
                          registration.emailVerifiedAt
                            ? `Email verified ${new Date(registration.emailVerifiedAt).toLocaleString()}`
                            : 'Email not verified'
                        }
                      >
                        Email: {registration.emailVerifiedAt ? 'Verified' : 'Unverified'}
                      </span>
                      {registration.phone && registration.smsConsent ? (
                        <span
                          className={
                            registration.phoneVerifiedAt
                              ? 'text-green-400'
                              : 'text-amber-400'
                          }
                          title={
                            registration.phoneVerifiedAt
                              ? `Phone verified ${new Date(registration.phoneVerifiedAt).toLocaleString()}`
                              : 'Phone not verified'
                          }
                        >
                          Phone: {registration.phoneVerifiedAt ? 'Verified' : 'Unverified'}
                        </span>
                      ) : (
                        <span className="text-gray-500">Phone: —</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-sm">{registration.ticketName}</td>
                  <td className="px-4 py-3"><RegistrationStatusBadge status={registration.status} /></td>
                  <td className="px-4 py-3 text-sm">
                    {registration.amountPaidCents === null ? (
                      <span
                        className="text-gray-400"
                        title="No immutable payment or order amount was recorded for this legacy registration"
                      >
                        Unavailable
                      </span>
                    ) : (
                      formatCurrency(registration.amountPaidCents)
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm">
                    {registration.discountCodeId && registration.discountCode ? (
                      <Link className="font-mono text-blue-400 hover:text-blue-300" href={`/organizer/events/${slug}/discount-codes?codeId=${encodeURIComponent(registration.discountCodeId)}`}>
                        {registration.discountCode}
                      </Link>
                    ) : '—'}
                  </td>
                  <td className="px-4 py-3 text-sm">{new Date(registration.createdAt).toLocaleDateString()}</td>
                  <td className="px-4 py-3 text-sm">{registration.checkInAt ? new Date(registration.checkInAt).toLocaleString() : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {page.rows.length === 0 && <p className="p-8 text-center text-gray-400">No registrations match these filters.</p>}
        </div>
        <Pagination
          page={page.page}
          totalPages={page.totalPages}
          total={page.total}
          itemLabel="registrations"
          basePath={basePath}
          query={queryValues}
          nextCursor={page.nextCursor ?? null}
          hasMore={page.hasMore ?? false}
        />
      </section>

      <section>
        <h2 className="mb-1 text-2xl font-bold">Corporate invoices</h2>
        <p className="mb-5 text-sm text-gray-400">The 100 most recent invoice requests.</p>
        <div className="overflow-x-auto rounded border border-gray-700">
          <table className="w-full">
            <thead className="bg-gray-800"><tr><th className="px-4 py-3 text-left">Invoice</th><th className="px-4 py-3 text-left">Company</th><th className="px-4 py-3 text-left">Amount</th><th className="px-4 py-3 text-left">Due</th><th className="px-4 py-3 text-left">Status</th><th className="px-4 py-3 text-left">Actions</th></tr></thead>
            <tbody>
              {invoiceOrders.map((order) => order.invoice && (
                <tr key={order.id} className="border-t border-gray-700">
                  <td className="px-4 py-3 font-mono text-sm">{order.invoice.number}</td>
                  <td className="px-4 py-3">{order.billingCompany}</td>
                  <td className="px-4 py-3">{formatCurrency(order.amountCents)}</td>
                  <td className="px-4 py-3">{new Date(order.dueAt).toLocaleDateString()}</td>
                  <td className="px-4 py-3">{order.invoice.status}</td>
                  <td className="px-4 py-3"><div className="flex gap-3">
                    <a className="text-blue-400 hover:text-blue-300" target="_blank" rel="noreferrer" href={`/api/invoices/${order.invoice.accessToken}/pdf`}>PDF</a>
                    {order.invoice.status === 'OUTSTANDING' && <button type="button" disabled={isLoading} onClick={() => markPaid(order.invoice!.id)} className="text-green-400 hover:text-green-300 disabled:text-gray-500">Mark paid</button>}
                    {stripeConfigured && order.invoice.status === 'OUTSTANDING' && !order.stripeInvoiceId && <button type="button" disabled={isLoading} onClick={() => sendStripeInvoice(order.invoice!.id)} className="text-purple-400 hover:text-purple-300 disabled:text-gray-500">Send via Stripe</button>}
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
          {invoiceOrders.length === 0 && <p className="p-8 text-center text-gray-400">No invoice requests yet.</p>}
        </div>
      </section>

      <section>
        <div className="mb-6 flex items-center justify-between gap-4">
          <div><h2 className="text-2xl font-bold">Registration questions</h2><p className="text-sm text-gray-400">Ask every attendee or target questions to selected ticket types.</p></div>
          <button type="button" onClick={() => openQuestionForm()} disabled={isLoading} className="flex items-center gap-2 rounded bg-blue-600 px-4 py-2 hover:bg-blue-700"><Plus size={20} /> Add question</button>
        </div>
        {showQuestionForm && (
          <form onSubmit={saveQuestion} className="mb-6 space-y-4 rounded-lg border border-gray-700 bg-gray-800 p-6">
            <div className="grid gap-4 md:grid-cols-2">
              <input aria-label="Question label" required maxLength={200} value={questionForm.label} onChange={(e) => setQuestionForm({ ...questionForm, label: e.target.value })} placeholder="Question label *" className="rounded border border-gray-600 bg-gray-700 px-3 py-2" />
              <select aria-label="Question type" value={questionForm.type} onChange={(e) => setQuestionForm({ ...questionForm, type: e.target.value as RegistrationQuestionType })} className="rounded border border-gray-600 bg-gray-700 px-3 py-2">
                {['TEXT','TEXTAREA','SELECT','MULTISELECT','CHECKBOX','DATE','NUMBER','URL'].map((type) => <option key={type} value={type}>{type.toLowerCase()}</option>)}
              </select>
              <input aria-label="Question help text" maxLength={1000} value={questionForm.helpText} onChange={(e) => setQuestionForm({ ...questionForm, helpText: e.target.value })} placeholder="Help text" className="rounded border border-gray-600 bg-gray-700 px-3 py-2" />
              <input aria-label="Question display order" type="number" min="0" required value={questionForm.displayOrder} onChange={(e) => setQuestionForm({ ...questionForm, displayOrder: e.target.value })} placeholder="Display order" className="rounded border border-gray-600 bg-gray-700 px-3 py-2" />
            </div>
            {(questionForm.type === 'SELECT' || questionForm.type === 'MULTISELECT') && <input aria-label="Question options" required value={questionForm.options} onChange={(e) => setQuestionForm({ ...questionForm, options: e.target.value })} placeholder="Options, separated by commas" className="w-full rounded border border-gray-600 bg-gray-700 px-3 py-2" />}
            <fieldset><legend className="mb-2 text-sm font-medium">Ticket targeting (none = every ticket)</legend><div className="flex flex-wrap gap-4">{ticketTypes.map((ticket) => <label key={ticket.id} className="text-sm"><input type="checkbox" checked={questionForm.ticketTypeIds.includes(ticket.id)} onChange={(e) => setQuestionForm({ ...questionForm, ticketTypeIds: e.target.checked ? [...questionForm.ticketTypeIds, ticket.id] : questionForm.ticketTypeIds.filter((id) => id !== ticket.id) })} className="mr-2" />{ticket.name}</label>)}</div></fieldset>
            <div className="grid gap-4 md:grid-cols-2">
              <select aria-label="Conditional question" value={questionForm.conditionalQuestionId} onChange={(e) => setQuestionForm({ ...questionForm, conditionalQuestionId: e.target.value })} className="rounded border border-gray-600 bg-gray-700 px-3 py-2"><option value="">Always show</option>{questions.filter((question) => question.id !== editingQuestion?.id).map((question) => <option key={question.id} value={question.id}>Show based on: {question.label}</option>)}</select>
              <input aria-label="Conditional answer" disabled={!questionForm.conditionalQuestionId} required={Boolean(questionForm.conditionalQuestionId)} maxLength={200} value={questionForm.conditionalEquals} onChange={(e) => setQuestionForm({ ...questionForm, conditionalEquals: e.target.value })} placeholder="Show when answer equals..." className="rounded border border-gray-600 bg-gray-700 px-3 py-2 disabled:opacity-50" />
            </div>
            <div className="flex gap-5"><label><input type="checkbox" checked={questionForm.required} onChange={(e) => setQuestionForm({ ...questionForm, required: e.target.checked })} className="mr-2" />Required</label><label><input type="checkbox" checked={questionForm.active} onChange={(e) => setQuestionForm({ ...questionForm, active: e.target.checked })} className="mr-2" />Active</label></div>
            <div className="flex gap-2"><button disabled={isLoading} className="rounded bg-blue-600 px-4 py-2">Save question</button><button type="button" onClick={() => setShowQuestionForm(false)} className="rounded bg-gray-700 px-4 py-2">Cancel</button></div>
          </form>
        )}
        <div className="space-y-3">{questions.map((question) => <div key={question.id} className="flex items-center justify-between rounded border border-gray-700 bg-gray-800 p-4"><div><p className="font-medium">{question.label}</p><p className="text-sm text-gray-400">{question.type.toLowerCase()} · order {question.displayOrder} · {question.required ? 'required' : 'optional'} · {question.active ? 'active' : 'archived'}</p></div><div className="flex gap-3"><button type="button" onClick={() => openQuestionForm(question)} className="text-blue-400">Edit</button>{question.active && <button type="button" onClick={() => archiveQuestion(question.id)} className="text-red-400">Archive</button>}</div></div>)}</div>
      </section>
    </div>
  );
}
