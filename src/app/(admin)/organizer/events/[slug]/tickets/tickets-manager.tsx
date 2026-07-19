'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useState } from 'react';
import { TicketType, Registration, DiscountCode, Event, TicketInvoice, TicketOrder, RegistrationQuestion, type RegistrationQuestionType } from '@prisma/client';
import { Plus, Edit2, Trash2, Search } from 'lucide-react';
import {
  createTicketType,
  updateTicketType,
  deleteTicketType,
  createDiscountCode,
  deleteDiscountCode,
  markInvoicePaid,
  sendInvoiceWithStripe,
  saveRegistrationQuestion,
  archiveRegistrationQuestion,
} from './actions';

interface TicketsManagerClientProps {
  event: Event;
  ticketTypes: Array<
    TicketType & { sold: number; held: number; remaining: number }
  >;
  registrations: (Registration & {
    ticketType: TicketType;
    discountCode: DiscountCode | null;
  })[];
  discountCodes: DiscountCode[];
  invoiceOrders: Array<TicketOrder & {
    invoice: TicketInvoice | null;
    registrations: Array<{ id: string }>;
  }>;
  stripeConfigured: boolean;
  registrationQuestions: RegistrationQuestion[];
}

interface TicketFormData {
  name: string;
  description: string;
  price: string;
  quantity: string;
  isVirtual: boolean;
  isVendor: boolean;
  saleStartsAt: string;
  saleEndsAt: string;
}

interface DiscountFormData {
  code: string;
  discountPercent: string;
  discountAmount: string;
  maxUses: string;
  expiresAt: string;
}

export default function TicketsManagerClient({
  event,
  ticketTypes: initialTicketTypes,
  registrations: initialRegistrations,
  discountCodes: initialDiscountCodes,
  invoiceOrders: initialInvoiceOrders,
  stripeConfigured,
  registrationQuestions: initialRegistrationQuestions,
}: TicketsManagerClientProps) {
  const [ticketTypes, setTicketTypes] = useState(initialTicketTypes);
  const [registrations] = useState(initialRegistrations);
  const [discountCodes, setDiscountCodes] = useState(initialDiscountCodes);
  const [invoiceOrders, setInvoiceOrders] = useState(initialInvoiceOrders);
  const [registrationQuestions, setRegistrationQuestions] = useState(initialRegistrationQuestions);
  const [editingQuestion, setEditingQuestion] = useState<RegistrationQuestion | null>(null);
  const [showQuestionForm, setShowQuestionForm] = useState(false);
  const [questionForm, setQuestionForm] = useState({
    label: '', helpText: '', type: 'TEXT' as RegistrationQuestionType,
    options: '', required: false, active: true, displayOrder: '0',
    ticketTypeIds: [] as string[], conditionalQuestionId: '', conditionalEquals: '',
  });
  const [showTicketForm, setShowTicketForm] = useState(false);
  const [showDiscountForm, setShowDiscountForm] = useState(false);
  const [editingTicket, setEditingTicket] = useState<TicketType | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [registrationFilter, setRegistrationFilter] = useState<string>('all');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [ticketForm, setTicketForm] = useState<TicketFormData>({
    name: '',
    description: '',
    price: '',
    quantity: '',
    isVirtual: false,
    isVendor: false,
    saleStartsAt: '',
    saleEndsAt: '',
  });

  const [discountForm, setDiscountForm] = useState<DiscountFormData>({
    code: '',
    discountPercent: '',
    discountAmount: '',
    maxUses: '',
    expiresAt: '',
  });

  const handleAddTicketType = () => {
    setEditingTicket(null);
    setTicketForm({
      name: '',
      description: '',
      price: '',
      quantity: '',
      isVirtual: false,
      isVendor: false,
      saleStartsAt: '',
      saleEndsAt: '',
    });
    setShowTicketForm(true);
  };

  const handleEditTicketType = (ticket: TicketType) => {
    setEditingTicket(ticket);
    setTicketForm({
      name: ticket.name,
      description: ticket.description || '',
      price: (ticket.price / 100).toString(),
      quantity: ticket.quantity.toString(),
      isVirtual: ticket.isVirtual,
      isVendor: ticket.isVendor === true,
      saleStartsAt: ticket.saleStartsAt?.toISOString().split('T')[0] || '',
      saleEndsAt: ticket.saleEndsAt?.toISOString().split('T')[0] || '',
    });
    setShowTicketForm(true);
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);

    try {
      const priceInCents = Math.round(parseFloat(ticketForm.price) * 100);
      const quantity = parseInt(ticketForm.quantity, 10);

      if (editingTicket) {
        const result = await updateTicketType({
          id: editingTicket.id,
          name: ticketForm.name,
          description: ticketForm.description || undefined,
          price: priceInCents,
          quantity,
          isVirtual: ticketForm.isVirtual,
          isVendor: ticketForm.isVendor,
          saleStartsAt: ticketForm.saleStartsAt
            ? new Date(ticketForm.saleStartsAt)
            : undefined,
          saleEndsAt: ticketForm.saleEndsAt ? new Date(ticketForm.saleEndsAt) : undefined,
        });

        if (result.error) {
          setError(result.error);
        } else {
          setTicketTypes(
            ticketTypes.map((ticket) =>
              ticket.id === editingTicket.id
                ? {
                    ...result.data!,
                    sold: ticket.sold,
                    held: ticket.held,
                    remaining: Math.max(
                      0,
                      result.data!.quantity - ticket.sold - ticket.held
                    ),
                  }
                : ticket
            )
          );
          setShowTicketForm(false);
        }
      } else {
        const result = await createTicketType({
          eventId: event.id,
          name: ticketForm.name,
          description: ticketForm.description || undefined,
          price: priceInCents,
          quantity,
          isVirtual: ticketForm.isVirtual,
          isVendor: ticketForm.isVendor,
          saleStartsAt: ticketForm.saleStartsAt
            ? new Date(ticketForm.saleStartsAt)
            : undefined,
          saleEndsAt: ticketForm.saleEndsAt ? new Date(ticketForm.saleEndsAt) : undefined,
        });

        if (result.error) {
          setError(result.error);
        } else {
          setTicketTypes([
            ...ticketTypes,
            {
              ...result.data!,
              sold: 0,
              held: 0,
              remaining: result.data!.quantity,
            },
          ]);
          setShowTicketForm(false);
        }
      }
    } catch {
      setError('Failed to save ticket type');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteTicketType = async (ticketId: string) => {
    if (!confirm('Are you sure? This cannot be undone.')) return;

    setIsLoading(true);
    setError(null);

    try {
      const result = await deleteTicketType(ticketId);
      if (result.error) {
        setError(result.error);
      } else {
        setTicketTypes(ticketTypes.filter((t) => t.id !== ticketId));
      }
    } catch {
      setError('Failed to delete ticket type');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmitDiscount = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);

    try {
      const discountPercent = discountForm.discountPercent
        ? parseInt(discountForm.discountPercent, 10)
        : undefined;
      const discountAmount = discountForm.discountAmount
        ? Math.round(parseFloat(discountForm.discountAmount) * 100)
        : undefined;

      if (!discountPercent && !discountAmount) {
        setError('Please enter either a discount percent or discount amount');
        setIsLoading(false);
        return;
      }

      const result = await createDiscountCode({
        eventId: event.id,
        code: discountForm.code.toUpperCase(),
        discountPercent,
        discountAmount,
        maxUses: discountForm.maxUses
          ? parseInt(discountForm.maxUses, 10)
          : undefined,
        expiresAt: discountForm.expiresAt
          ? new Date(discountForm.expiresAt)
          : undefined,
      });

      if (result.error) {
        setError(result.error);
      } else {
        setDiscountCodes([result.data!, ...discountCodes]);
        setDiscountForm({
          code: '',
          discountPercent: '',
          discountAmount: '',
          maxUses: '',
          expiresAt: '',
        });
        setShowDiscountForm(false);
      }
    } catch {
      setError('Failed to create discount code');
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteDiscount = async (discountId: string) => {
    if (!confirm('Are you sure? This cannot be undone.')) return;

    setIsLoading(true);
    setError(null);

    try {
      const result = await deleteDiscountCode(discountId);
      if (result.error) {
        setError(result.error);
      } else {
        setDiscountCodes(discountCodes.filter((d) => d.id !== discountId));
      }
    } catch {
      setError('Failed to delete discount code');
    } finally {
      setIsLoading(false);
    }
  };

  const handleMarkInvoicePaid = async (invoiceId: string) => {
    setIsLoading(true);
    setError(null);
    const result = await markInvoicePaid(invoiceId, event.id);
    if (result.error) {
      setError(result.error);
    } else {
      const paidAt = new Date();
      setInvoiceOrders((orders) => orders.map((order) =>
        order.invoice?.id === invoiceId
          ? { ...order, paymentStatus: 'PAID', paidAt, invoice: { ...order.invoice, status: 'PAID', paidAt } }
          : order
      ));
    }
    setIsLoading(false);
  };

  const handleSendStripeInvoice = async (invoiceId: string) => {
    setIsLoading(true);
    setError(null);
    const result = await sendInvoiceWithStripe(invoiceId, event.id);
    if (result.error) {
      setError(result.error);
    } else if (result.data) {
      setInvoiceOrders((orders) => orders.map((order) =>
        order.invoice?.id === invoiceId
          ? { ...order, stripeInvoiceId: result.data!.stripeInvoiceId }
          : order
      ));
      if (result.data.hostedInvoiceUrl) window.open(result.data.hostedInvoiceUrl, '_blank', 'noopener,noreferrer');
    }
    setIsLoading(false);
  };

  const openQuestionForm = (question?: RegistrationQuestion) => {
    setEditingQuestion(question ?? null);
    setQuestionForm(question ? {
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
    } : {
      label: '', helpText: '', type: 'TEXT', options: '', required: false,
      active: true, displayOrder: String(registrationQuestions.length),
      ticketTypeIds: [], conditionalQuestionId: '', conditionalEquals: '',
    });
    setShowQuestionForm(true);
  };

  const handleSaveQuestion = async (event_: React.FormEvent) => {
    event_.preventDefault();
    setIsLoading(true);
    setError(null);
    const result = await saveRegistrationQuestion({
      id: editingQuestion?.id,
      eventId: event.id,
      label: questionForm.label,
      helpText: questionForm.helpText || undefined,
      type: questionForm.type,
      options: questionForm.options.split(',').map((option) => option.trim()).filter(Boolean),
      required: questionForm.required,
      active: questionForm.active,
      displayOrder: Number(questionForm.displayOrder),
      ticketTypeIds: questionForm.ticketTypeIds,
      conditionalQuestionId: questionForm.conditionalQuestionId || undefined,
      conditionalEquals: questionForm.conditionalEquals || undefined,
    });
    if (result.error) setError(result.error);
    else if (result.data) {
      setRegistrationQuestions((questions) =>
        [...questions.filter((question) => question.id !== result.data!.id), result.data!]
          .sort((a, b) => a.displayOrder - b.displayOrder)
      );
      setShowQuestionForm(false);
    }
    setIsLoading(false);
  };

  const handleArchiveQuestion = async (id: string) => {
    const result = await archiveRegistrationQuestion(id, event.id);
    if (result.error) setError(result.error);
    else setRegistrationQuestions((questions) => questions.map((question) =>
      question.id === id ? { ...question, active: false } : question
    ));
  };

  const filteredRegistrations = registrations.filter((reg) => {
    const matchesSearch =
      reg.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
      reg.firstName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      reg.lastName.toLowerCase().includes(searchTerm.toLowerCase());

    const matchesFilter =
      registrationFilter === 'all' || reg.status === registrationFilter;

    return matchesSearch && matchesFilter;
  });

  return (
    <div className="min-h-screen bg-gray-900 text-white p-6">
      <div className="max-w-7xl mx-auto">
        <div className="mb-8">
          <h1 className="text-4xl font-bold mb-2">{event.name}</h1>
          <p className="text-gray-400">Ticketing & Registrations</p>
        </div>

        {error && (
          <div className="bg-red-900 border border-red-700 text-red-100 px-4 py-3 rounded mb-6">
            {error}
          </div>
        )}

        {/* Ticket Types Section */}
        <section className="mb-12">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-2xl font-bold">Ticket Types</h2>
            <button
              onClick={handleAddTicketType}
              className="bg-blue-600 hover:bg-blue-700 px-4 py-2 rounded flex items-center gap-2"
              disabled={isLoading}
            >
              <Plus size={20} /> Add Ticket Type
            </button>
          </div>

          {showTicketForm && (
            <form
              onSubmit={handleSubmitTicket}
              className="bg-gray-800 rounded-lg p-6 mb-6 border border-gray-700"
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Name *
                  </label>
                  <input
                    type="text"
                    value={ticketForm.name}
                    onChange={(e) =>
                      setTicketForm({ ...ticketForm, name: e.target.value })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-blue-500 focus:outline-none"
                    required
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Price (USD) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={ticketForm.price}
                    onChange={(e) =>
                      setTicketForm({ ...ticketForm, price: e.target.value })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-blue-500 focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Description
                  </label>
                  <input
                    type="text"
                    value={ticketForm.description}
                    onChange={(e) =>
                      setTicketForm({ ...ticketForm, description: e.target.value })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Quantity *
                  </label>
                  <input
                    type="number"
                    value={ticketForm.quantity}
                    onChange={(e) =>
                      setTicketForm({ ...ticketForm, quantity: e.target.value })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-blue-500 focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Sale Starts At
                  </label>
                  <input
                    type="date"
                    value={ticketForm.saleStartsAt}
                    onChange={(e) =>
                      setTicketForm({ ...ticketForm, saleStartsAt: e.target.value })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Sale Ends At
                  </label>
                  <input
                    type="date"
                    value={ticketForm.saleEndsAt}
                    onChange={(e) =>
                      setTicketForm({ ...ticketForm, saleEndsAt: e.target.value })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2 mb-6">
                <input
                  type="checkbox"
                  id="isVirtual"
                  checked={ticketForm.isVirtual}
                  onChange={(e) =>
                    setTicketForm({ ...ticketForm, isVirtual: e.target.checked })
                  }
                  className="rounded"
                />
                <label htmlFor="isVirtual" className="text-sm font-medium">
                  Virtual Ticket
                </label>
                <input
                  type="checkbox"
                  id="isVendor"
                  checked={ticketForm.isVendor}
                  onChange={(e) =>
                    setTicketForm({ ...ticketForm, isVendor: e.target.checked })
                  }
                  className="rounded ml-6"
                />
                <label htmlFor="isVendor" className="text-sm font-medium">
                  Vendor / Exhibitor (counted in headcounts)
                </label>
              </div>

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={isLoading}
                  className="bg-blue-600 hover:bg-blue-700 disabled:bg-gray-600 px-4 py-2 rounded"
                >
                  {editingTicket ? 'Update' : 'Create'} Ticket Type
                </button>
                <button
                  type="button"
                  onClick={() => setShowTicketForm(false)}
                  className="bg-gray-700 hover:bg-gray-600 px-4 py-2 rounded"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {ticketTypes.map((ticket) => (
              <div
                key={ticket.id}
                className="bg-gray-800 rounded-lg p-4 border border-gray-700"
              >
                <h3 className="text-lg font-semibold mb-2">{ticket.name}</h3>
                <p className="text-gray-400 text-sm mb-3">
                  {ticket.description}
                </p>
                <div className="space-y-1 text-sm mb-4">
                  <p>Price: ${(ticket.price / 100).toFixed(2)}</p>
                  <p>
                    Available: {ticket.remaining} / {ticket.quantity}
                  </p>
                  <p className="text-gray-400">
                    Sold: {ticket.sold}
                    {ticket.held > 0 ? ` · Checkout holds: ${ticket.held}` : ''}
                  </p>
                  <p className="text-gray-400">
                    {ticket.isVirtual ? 'Virtual' : 'In-Person'}
                    {ticket.isVendor ? ' · Vendor' : ''}
                  </p>
                </div>

                {ticket.saleStartsAt && (
                  <p className="text-xs text-gray-500 mb-1">
                    Sales open: {new Date(ticket.saleStartsAt).toLocaleDateString()}
                  </p>
                )}

                <div className="flex gap-2">
                  <button
                    onClick={() => handleEditTicketType(ticket)}
                    className="flex-1 bg-blue-600 hover:bg-blue-700 px-3 py-1 rounded text-sm flex items-center justify-center gap-1"
                    disabled={isLoading}
                  >
                    <Edit2 size={16} /> Edit
                  </button>
                  <button
                    onClick={() => handleDeleteTicketType(ticket.id)}
                    disabled={
                      registrations.some(
                        (registration) => registration.ticketTypeId === ticket.id
                      ) || isLoading
                    }
                    className="flex-1 bg-red-600 hover:bg-red-700 disabled:bg-gray-600 px-3 py-1 rounded text-sm flex items-center justify-center gap-1"
                  >
                    <Trash2 size={16} /> Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="mb-12">
          <div className="mb-6 flex items-center justify-between">
            <div>
              <h2 className="text-2xl font-bold">Registration Questions</h2>
              <p className="text-sm text-gray-400">Ask every attendee or target questions to selected ticket types.</p>
            </div>
            <button onClick={() => openQuestionForm()} disabled={isLoading} className="flex items-center gap-2 rounded bg-blue-600 px-4 py-2 hover:bg-blue-700"><Plus size={20} /> Add Question</button>
          </div>
          {showQuestionForm && (
            <form onSubmit={handleSaveQuestion} className="mb-6 space-y-4 rounded-lg border border-gray-700 bg-gray-800 p-6">
              <div className="grid gap-4 md:grid-cols-2">
                <input aria-label="Question label" required maxLength={200} value={questionForm.label} onChange={(e) => setQuestionForm({ ...questionForm, label: e.target.value })} placeholder="Question label *" className="rounded border border-gray-600 bg-gray-700 px-3 py-2" />
                <select aria-label="Question type" value={questionForm.type} onChange={(e) => setQuestionForm({ ...questionForm, type: e.target.value as RegistrationQuestionType })} className="rounded border border-gray-600 bg-gray-700 px-3 py-2">
                  {['TEXT','TEXTAREA','SELECT','MULTISELECT','CHECKBOX','DATE','NUMBER','URL'].map((type) => <option key={type} value={type}>{type.toLowerCase()}</option>)}
                </select>
                <input aria-label="Question help text" maxLength={1000} value={questionForm.helpText} onChange={(e) => setQuestionForm({ ...questionForm, helpText: e.target.value })} placeholder="Help text" className="rounded border border-gray-600 bg-gray-700 px-3 py-2" />
                <input aria-label="Question display order" type="number" min="0" required value={questionForm.displayOrder} onChange={(e) => setQuestionForm({ ...questionForm, displayOrder: e.target.value })} placeholder="Display order" className="rounded border border-gray-600 bg-gray-700 px-3 py-2" />
              </div>
              {(questionForm.type === 'SELECT' || questionForm.type === 'MULTISELECT') && <input aria-label="Question options" required value={questionForm.options} onChange={(e) => setQuestionForm({ ...questionForm, options: e.target.value })} placeholder="Options, separated by commas" className="w-full rounded border border-gray-600 bg-gray-700 px-3 py-2" />}
              <fieldset>
                <legend className="mb-2 text-sm font-medium">Ticket targeting (none = every ticket)</legend>
                <div className="flex flex-wrap gap-4">{ticketTypes.map((ticket) => <label key={ticket.id} className="text-sm"><input type="checkbox" checked={questionForm.ticketTypeIds.includes(ticket.id)} onChange={(e) => setQuestionForm({ ...questionForm, ticketTypeIds: e.target.checked ? [...questionForm.ticketTypeIds, ticket.id] : questionForm.ticketTypeIds.filter((id) => id !== ticket.id) })} className="mr-2" />{ticket.name}</label>)}</div>
              </fieldset>
              <div className="grid gap-4 md:grid-cols-2">
                <select aria-label="Conditional question" value={questionForm.conditionalQuestionId} onChange={(e) => setQuestionForm({ ...questionForm, conditionalQuestionId: e.target.value })} className="rounded border border-gray-600 bg-gray-700 px-3 py-2">
                  <option value="">Always show</option>
                  {registrationQuestions.filter((question) => question.id !== editingQuestion?.id).map((question) => <option key={question.id} value={question.id}>Show based on: {question.label}</option>)}
                </select>
                <input aria-label="Conditional answer" disabled={!questionForm.conditionalQuestionId} required={Boolean(questionForm.conditionalQuestionId)} maxLength={200} value={questionForm.conditionalEquals} onChange={(e) => setQuestionForm({ ...questionForm, conditionalEquals: e.target.value })} placeholder="Show when answer equals..." className="rounded border border-gray-600 bg-gray-700 px-3 py-2 disabled:opacity-50" />
              </div>
              <div className="flex gap-5"><label><input type="checkbox" checked={questionForm.required} onChange={(e) => setQuestionForm({ ...questionForm, required: e.target.checked })} className="mr-2" />Required</label><label><input type="checkbox" checked={questionForm.active} onChange={(e) => setQuestionForm({ ...questionForm, active: e.target.checked })} className="mr-2" />Active</label></div>
              <div className="flex gap-2"><button disabled={isLoading} className="rounded bg-blue-600 px-4 py-2">Save Question</button><button type="button" onClick={() => setShowQuestionForm(false)} className="rounded bg-gray-700 px-4 py-2">Cancel</button></div>
            </form>
          )}
          <div className="space-y-3">{registrationQuestions.map((question) => <div key={question.id} className="flex items-center justify-between rounded border border-gray-700 bg-gray-800 p-4"><div><p className="font-medium">{question.label}</p><p className="text-sm text-gray-400">{question.type.toLowerCase()} · order {question.displayOrder} · {question.required ? 'required' : 'optional'} · {question.active ? 'active' : 'archived'}</p></div><div className="flex gap-3"><button onClick={() => openQuestionForm(question)} className="text-blue-400">Edit</button>{question.active && <button onClick={() => handleArchiveQuestion(question.id)} className="text-red-400">Archive</button>}</div></div>)}</div>
        </section>

        {/* Discount Codes Section */}
        <section className="mb-12">
          <div className="flex justify-between items-center mb-6">
            <h2 className="text-2xl font-bold">Discount Codes</h2>
            <button
              onClick={() => {
                setDiscountForm({
                  code: '',
                  discountPercent: '',
                  discountAmount: '',
                  maxUses: '',
                  expiresAt: '',
                });
                setShowDiscountForm(!showDiscountForm);
              }}
              className="bg-green-600 hover:bg-green-700 px-4 py-2 rounded flex items-center gap-2"
              disabled={isLoading}
            >
              <Plus size={20} /> Create Code
            </button>
          </div>

          {showDiscountForm && (
            <form
              onSubmit={handleSubmitDiscount}
              className="bg-gray-800 rounded-lg p-6 mb-6 border border-gray-700"
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Code *
                  </label>
                  <input
                    type="text"
                    value={discountForm.code}
                    onChange={(e) =>
                      setDiscountForm({
                        ...discountForm,
                        code: e.target.value.toUpperCase(),
                      })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-green-500 focus:outline-none"
                    required
                  />
                </div>
                <div />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Discount Percent (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={discountForm.discountPercent}
                    onChange={(e) =>
                      setDiscountForm({
                        ...discountForm,
                        discountPercent: e.target.value,
                      })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-green-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Discount Amount (USD)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={discountForm.discountAmount}
                    onChange={(e) =>
                      setDiscountForm({
                        ...discountForm,
                        discountAmount: e.target.value,
                      })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-green-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Max Uses
                  </label>
                  <input
                    type="number"
                    value={discountForm.maxUses}
                    onChange={(e) =>
                      setDiscountForm({ ...discountForm, maxUses: e.target.value })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-green-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium mb-2">
                    Expires At
                  </label>
                  <input
                    type="date"
                    value={discountForm.expiresAt}
                    onChange={(e) =>
                      setDiscountForm({
                        ...discountForm,
                        expiresAt: e.target.value,
                      })
                    }
                    className="w-full bg-gray-700 text-white px-3 py-2 rounded border border-gray-600 focus:border-green-500 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={isLoading}
                  className="bg-green-600 hover:bg-green-700 disabled:bg-gray-600 px-4 py-2 rounded"
                >
                  Create Code
                </button>
                <button
                  type="button"
                  onClick={() => setShowDiscountForm(false)}
                  className="bg-gray-700 hover:bg-gray-600 px-4 py-2 rounded"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-gray-700">
                  <th className="text-left py-3 px-4 font-semibold">Code</th>
                  <th className="text-left py-3 px-4 font-semibold">Discount</th>
                  <th className="text-left py-3 px-4 font-semibold">Uses</th>
                  <th className="text-left py-3 px-4 font-semibold">Expires</th>
                  <th className="text-left py-3 px-4 font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody>
                {discountCodes.map((code) => (
                  <tr key={code.id} className="border-b border-gray-700">
                    <td className="py-3 px-4 font-mono">{code.code}</td>
                    <td className="py-3 px-4">
                      {code.discountPercent && `${code.discountPercent}%`}
                      {code.discountAmount && `$${(code.discountAmount / 100).toFixed(2)}`}
                    </td>
                    <td className="py-3 px-4">
                      {code.uses}
                      {code.maxUses && ` / ${code.maxUses}`}
                    </td>
                    <td className="py-3 px-4 text-sm">
                      {code.expiresAt
                        ? new Date(code.expiresAt).toLocaleDateString()
                        : '-'}
                    </td>
                    <td className="py-3 px-4">
                      <button
                        onClick={() => handleDeleteDiscount(code.id)}
                        disabled={isLoading}
                        className="text-red-400 hover:text-red-300"
                      >
                        <Trash2 size={16} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Corporate invoices */}
        <section className="mb-12">
          <h2 className="mb-4 text-2xl font-bold">Corporate Invoices</h2>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr className="border-b border-gray-700">
                <th className="px-4 py-3 text-left">Invoice</th>
                <th className="px-4 py-3 text-left">Company</th>
                <th className="px-4 py-3 text-left">Amount</th>
                <th className="px-4 py-3 text-left">Due</th>
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-left">Actions</th>
              </tr></thead>
              <tbody>
                {invoiceOrders.map((order) => order.invoice && (
                  <tr key={order.id} className="border-b border-gray-700">
                    <td className="px-4 py-3 font-mono text-sm">{order.invoice.number}</td>
                    <td className="px-4 py-3">{order.billingCompany}</td>
                    <td className="px-4 py-3">${(order.amountCents / 100).toFixed(2)}</td>
                    <td className="px-4 py-3">{new Date(order.dueAt).toLocaleDateString()}</td>
                    <td className="px-4 py-3">{order.invoice.status}</td>
                    <td className="px-4 py-3">
                      <div className="flex gap-3">
                        <a className="text-blue-400 hover:text-blue-300" target="_blank" rel="noreferrer" href={`/api/invoices/${order.invoice.accessToken}/pdf`}>PDF</a>
                        {order.invoice.status === 'OUTSTANDING' && (
                          <button disabled={isLoading} onClick={() => handleMarkInvoicePaid(order.invoice!.id)} className="text-green-400 hover:text-green-300 disabled:text-gray-500">Mark paid</button>
                        )}
                        {stripeConfigured && order.invoice.status === 'OUTSTANDING' && !order.stripeInvoiceId && (
                          <button disabled={isLoading} onClick={() => handleSendStripeInvoice(order.invoice!.id)} className="text-purple-400 hover:text-purple-300 disabled:text-gray-500">Send via Stripe</button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {invoiceOrders.length === 0 && <p className="text-sm text-gray-400">No invoice requests yet.</p>}
        </section>

        {/* Registrations Section */}
        <section>
          <div className="mb-6">
            <h2 className="text-2xl font-bold mb-4">Registrations</h2>
            <div className="flex gap-4 mb-4">
              <div className="flex-1">
                <div className="relative">
                  <Search
                    size={20}
                    className="absolute left-3 top-2.5 text-gray-500"
                  />
                  <input
                    type="text"
                    placeholder="Search by name or email..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full bg-gray-800 text-white px-10 py-2 rounded border border-gray-700 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>
              <select
                value={registrationFilter}
                onChange={(e) => setRegistrationFilter(e.target.value)}
                className="bg-gray-800 text-white px-4 py-2 rounded border border-gray-700 focus:border-blue-500 focus:outline-none"
              >
                <option value="all">All Status</option>
                <option value="PENDING">Pending</option>
                <option value="CONFIRMED">Confirmed</option>
                <option value="CHECKED_IN">Checked In</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-gray-700">
                  <th className="text-left py-3 px-4 font-semibold">Name</th>
                  <th className="text-left py-3 px-4 font-semibold">Email</th>
                  <th className="text-left py-3 px-4 font-semibold">Ticket</th>
                  <th className="text-left py-3 px-4 font-semibold">Status</th>
                  <th className="text-left py-3 px-4 font-semibold">Registered</th>
                </tr>
              </thead>
              <tbody>
                {filteredRegistrations.map((reg) => (
                  <tr key={reg.id} className="border-b border-gray-700">
                    <td className="py-3 px-4">
                      {reg.firstName} {reg.lastName}
                    </td>
                    <td className="py-3 px-4 text-sm">{reg.email}</td>
                    <td className="py-3 px-4 text-sm">{reg.ticketType.name}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-xs px-2 py-1 rounded ${
                          reg.status === 'CONFIRMED'
                            ? 'bg-green-900 text-green-200'
                            : reg.status === 'CHECKED_IN'
                            ? 'bg-blue-900 text-blue-200'
                            : reg.status === 'PENDING'
                            ? 'bg-yellow-900 text-yellow-200'
                            : 'bg-red-900 text-red-200'
                        }`}
                      >
                        {reg.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-sm">
                      {new Date(reg.createdAt).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="text-gray-400 text-sm mt-4">
            Total Registrations: {filteredRegistrations.length}
          </p>
        </section>
      </div>
    </div>
  );
}
