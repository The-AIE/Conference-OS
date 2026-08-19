'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { captureClientError } from "@/lib/client-errors";
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Event, TicketType } from '@prisma/client';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import { dollarsToCents, formatCentsUsd } from '@/lib/ticket-price';
import {
  createTicketType,
  deleteTicketType,
  updateEventTicketConfig,
} from '../actions';
import { toast } from 'sonner';
import { Trash2, Plus } from 'lucide-react';
import {
  TICKET_ROLE_KINDS,
  TICKET_ROLE_LABELS,
  normalizeTicketRoleKind,
  type TicketRoleKind,
} from '@/lib/ticket-role';
import {
  formatOrganizerTransferCutoffLabel,
  refundTransferDeadlineInstant,
} from '@/lib/ticket-refund-deadline';

interface TicketsSectionProps {
  event: Event & {
    ticketTypes: TicketType[];
  };
}

export default function TicketsSection({ event }: TicketsSectionProps) {
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);

  const [totalCapacity, setTotalCapacity] = useState(
    event.totalCapacity?.toString() || ''
  );
  const [ticketSaleOpen, setTicketSaleOpen] = useState(event.ticketSaleOpen);
  const [externalTicketUrl, setExternalTicketUrl] = useState(
    event.externalTicketUrl || ''
  );
  const [ticketTransfersEnabled, setTicketTransfersEnabled] = useState(
    event.ticketTransfersEnabled ?? false,
  );

  const transferDeadline = refundTransferDeadlineInstant(
    event.startDate,
    event.timezone
  );
  const transferDeadlineLabel = transferDeadline
    ? formatOrganizerTransferCutoffLabel(transferDeadline, event.timezone)
    : null;

  const [createForm, setCreateForm] = useState({
    name: '',
    description: '',
    price: 0,
    quantity: 100,
    isScholarship: false,
    isComped: false,
    isVirtual: false,
    roleKind: 'ATTENDEE' as TicketRoleKind,
    saleStartsAt: '',
    saleEndsAt: '',
  });

  const handleSaveConfig = async () => {
    setIsLoading(true);
    try {
      await updateEventTicketConfig(event.id, {
        totalCapacity: totalCapacity ? parseInt(totalCapacity) : null,
        ticketSaleOpen,
        externalTicketUrl: externalTicketUrl.trim() || null,
        ticketTransfersEnabled,
      });
      toast.success('Ticket configuration updated');
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : 'Failed to update ticket configuration';
      toast.error(message);
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "tickets",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateTicket = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsLoading(true);

    try {
      await createTicketType(event.id, {
        name: createForm.name,
        description: createForm.description || null,
        // TicketType.price is stored in cents; the form captures dollars.
        price: dollarsToCents(createForm.price),
        quantity: createForm.quantity,
        isScholarship: createForm.isScholarship,
        isComped: createForm.isComped,
        isVirtual: createForm.isVirtual,
        roleKind: createForm.roleKind,
        saleStartsAt: createForm.saleStartsAt
          ? new Date(createForm.saleStartsAt)
          : null,
        saleEndsAt: createForm.saleEndsAt
          ? new Date(createForm.saleEndsAt)
          : null,
        espTagId: null,
      });
      toast.success('Ticket type created');
      setCreateForm({
        name: '',
        description: '',
        price: 0,
        quantity: 100,
        isScholarship: false,
        isComped: false,
        isVirtual: false,
        roleKind: 'ATTENDEE',
        saleStartsAt: '',
        saleEndsAt: '',
      });
      setShowCreateForm(false);
      router.refresh();
    } catch (error) {
      toast.error('Failed to create ticket type');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "tickets",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleDeleteTicket = async (id: string) => {
    if (!confirm('Are you sure you want to delete this ticket type?')) return;

    setIsLoading(true);
    try {
      await deleteTicketType(id);
      toast.success('Ticket type deleted');
      router.refresh();
    } catch (error) {
      toast.error('Failed to delete ticket type');
      captureClientError({
        code: "ERR_CLI_002",
        message: error instanceof Error ? error.message : "A client request failed",
        source: "tickets",
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="max-w-4xl">
      <h2 className="text-xl font-bold text-white mb-6">Tickets</h2>

      <div className="space-y-6">
        {/* Ticket Configuration */}
        <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
          <h3 className="text-lg font-semibold text-white mb-4">
            Ticket Configuration
          </h3>

          <div className="space-y-4">
            <div>
              <label
                htmlFor="event-settings-total-capacity"
                className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
              >
                Total Capacity
                <FieldHelp
                  fieldKey="event-settings.totalCapacity"
                  label="Total Capacity"
                />
              </label>
              <input
                id="event-settings-total-capacity"
                type="number"
                value={totalCapacity}
                onChange={(e) => setTotalCapacity(e.target.value)}
                placeholder="Leave empty for unlimited"
                aria-describedby={fieldHelpDescribedById('event-settings.totalCapacity')}
                className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="ticketSaleOpen"
                checked={ticketSaleOpen}
                onChange={(e) => setTicketSaleOpen(e.target.checked)}
                aria-describedby={fieldHelpDescribedById('event-settings.ticketSaleOpen')}
                className="rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500"
              />
              <label
                htmlFor="ticketSaleOpen"
                className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-300"
              >
                Ticket Sales Open
                <FieldHelp
                  fieldKey="event-settings.ticketSaleOpen"
                  label="Ticket Sales Open"
                />
              </label>
            </div>

            <div>
              <label
                htmlFor="event-settings-external-ticket-url"
                className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
              >
                External ticket URL
                <FieldHelp
                  fieldKey="event-settings.externalTicketUrl"
                  label="External ticket URL"
                />
              </label>
              <input
                id="event-settings-external-ticket-url"
                type="url"
                inputMode="url"
                autoComplete="url"
                value={externalTicketUrl}
                onChange={(e) => setExternalTicketUrl(e.target.value)}
                placeholder="https://www.tickettailor.com/events/your-event"
                aria-describedby={fieldHelpDescribedById(
                  'event-settings.externalTicketUrl'
                )}
                className="w-full rounded-lg bg-gray-700 border border-gray-600 px-4 py-2 text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
              />
              <p className="mt-1.5 text-xs text-gray-400">
                Optional. When set, public Register / Get Tickets buttons open this
                HTTPS page in a new tab and native cart/checkout is disabled.
                Comped paths (media, staff, volunteers) still use ConferenceOS.
              </p>
            </div>

            <div className="border-t border-gray-700 pt-4">
              <div className="flex items-center gap-3">
                <input
                  type="checkbox"
                  id="ticketTransfersEnabled"
                  checked={ticketTransfersEnabled}
                  onChange={(event) => setTicketTransfersEnabled(event.target.checked)}
                  aria-describedby={fieldHelpDescribedById('tickets.transfersEnabled')}
                  className="rounded bg-gray-700 border border-gray-600 text-blue-600 focus:ring-blue-500"
                />
                <label
                  htmlFor="ticketTransfersEnabled"
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-gray-300"
                >
                  Allow attendee ticket transfers
                  <FieldHelp
                    fieldKey="tickets.transfersEnabled"
                    label="Allow attendee ticket transfers"
                  />
                </label>
              </div>
            </div>

            <div>
              <div
                id="ticketTransferCutoff"
                className="mb-2 flex items-center gap-1.5 text-sm font-medium text-gray-300"
              >
                Transfer cutoff
                <FieldHelp
                  fieldKey="tickets.transferCutoff"
                  label="Transfer cutoff"
                />
              </div>
              <p
                data-testid="ticket-transfer-cutoff"
                aria-describedby={fieldHelpDescribedById('tickets.transferCutoff')}
                className="rounded-lg bg-gray-700/60 border border-gray-600 px-4 py-2 text-white"
              >
                {transferDeadlineLabel ? (
                  <>
                    {transferDeadlineLabel}
                    <span className="ml-2 text-sm text-gray-400">
                      ({event.timezone})
                    </span>
                  </>
                ) : (
                  'Unavailable — set a valid event start date and timezone.'
                )}
              </p>
              <p className="mt-1.5 text-xs text-gray-400">
                Derived from the event start date (one week before) in the
                event timezone. It is not editable here and updates if the
                start date or timezone changes.
              </p>
            </div>

            <button
              onClick={handleSaveConfig}
              disabled={isLoading}
              className="rounded-lg bg-blue-600 px-6 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50 transition-colors"
            >
              {isLoading ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        </div>

        {/* Ticket Types */}
        <div className="rounded-lg bg-gray-800 border border-gray-700 p-6">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-semibold text-white">
              Ticket Types ({event.ticketTypes.length})
            </h3>
            {!showCreateForm && (
              <button
                onClick={() => setShowCreateForm(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 transition-colors"
              >
                <Plus className="h-4 w-4" />
                Add Ticket Type
              </button>
            )}
          </div>

          {showCreateForm && (
            <form
              onSubmit={handleCreateTicket}
              className="mb-6 rounded-lg bg-gray-700 p-4 space-y-4"
            >
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="new-ticket-name"
                    className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                  >
                    Name
                    <FieldHelp fieldKey="tickets.name" label="Name" />
                  </label>
                  <input
                    id="new-ticket-name"
                    type="text"
                    required
                    value={createForm.name}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, name: e.target.value })
                    }
                    placeholder="e.g., Early Bird"
                    aria-describedby={fieldHelpDescribedById('tickets.name')}
                    className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="new-ticket-price"
                    className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                  >
                    Price
                    <FieldHelp fieldKey="tickets.price" label="Price" />
                  </label>
                  <input
                    id="new-ticket-price"
                    type="number"
                    step="0.01"
                    value={createForm.price}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        price: parseFloat(e.target.value) || 0,
                      })
                    }
                    aria-describedby={fieldHelpDescribedById('tickets.price')}
                    className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="new-ticket-description"
                  className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                >
                  Description
                  <FieldHelp fieldKey="tickets.description" label="Description" />
                </label>
                <input
                  id="new-ticket-description"
                  type="text"
                  value={createForm.description}
                  onChange={(e) =>
                    setCreateForm({
                      ...createForm,
                      description: e.target.value,
                    })
                  }
                  placeholder="Optional description"
                  aria-describedby={fieldHelpDescribedById('tickets.description')}
                  className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white placeholder-gray-400 focus:border-blue-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="new-ticket-quantity"
                    className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                  >
                    Quantity
                    <FieldHelp fieldKey="tickets.quantity" label="Quantity" />
                  </label>
                  <input
                    id="new-ticket-quantity"
                    type="number"
                    value={createForm.quantity}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        quantity: parseInt(e.target.value),
                      })
                    }
                    aria-describedby={fieldHelpDescribedById('tickets.quantity')}
                    className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="new-ticket-role"
                  className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                >
                  Role
                  <FieldHelp fieldKey="tickets.roleKind" label="Role" />
                </label>
                <select
                  id="new-ticket-role"
                  value={createForm.roleKind}
                  onChange={(e) =>
                    setCreateForm({
                      ...createForm,
                      roleKind: normalizeTicketRoleKind(e.target.value),
                    })
                  }
                  aria-describedby={fieldHelpDescribedById('tickets.roleKind')}
                  className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white focus:border-blue-500 focus:outline-none"
                >
                  {TICKET_ROLE_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {TICKET_ROLE_LABELS[kind]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createForm.isScholarship}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        isScholarship: e.target.checked,
                      })
                    }
                    aria-describedby={fieldHelpDescribedById('tickets.isScholarship')}
                    className="rounded bg-gray-600 border border-gray-500"
                  />
                  <span className="inline-flex items-center gap-1.5 text-xs text-gray-300">
                    Scholarship Ticket
                    <FieldHelp
                      fieldKey="tickets.isScholarship"
                      label="Scholarship Ticket"
                    />
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createForm.isComped}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        isComped: e.target.checked,
                      })
                    }
                    aria-describedby={fieldHelpDescribedById('tickets.isComped')}
                    className="rounded bg-gray-600 border border-gray-500"
                  />
                  <span className="inline-flex items-center gap-1.5 text-xs text-gray-300">
                    Comped Ticket
                    <FieldHelp fieldKey="tickets.isComped" label="Comped Ticket" />
                  </span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={createForm.isVirtual}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        isVirtual: e.target.checked,
                      })
                    }
                    aria-describedby={fieldHelpDescribedById('tickets.isVirtual')}
                    className="rounded bg-gray-600 border border-gray-500"
                  />
                  <span className="inline-flex items-center gap-1.5 text-xs text-gray-300">
                    Virtual Ticket
                    <FieldHelp fieldKey="tickets.isVirtual" label="Virtual Ticket" />
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="new-ticket-sale-starts-at"
                    className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                  >
                    Sale Starts
                    <FieldHelp fieldKey="tickets.saleStartsAt" label="Sale Starts" />
                  </label>
                  <input
                    id="new-ticket-sale-starts-at"
                    aria-describedby={fieldHelpDescribedById('tickets.saleStartsAt')}
                    type="datetime-local"
                    value={createForm.saleStartsAt}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        saleStartsAt: e.target.value,
                      })
                    }
                    className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label
                    htmlFor="new-ticket-sale-ends-at"
                    className="mb-1 flex items-center gap-1.5 text-xs font-medium text-gray-300"
                  >
                    Sale Ends
                    <FieldHelp fieldKey="tickets.saleEndsAt" label="Sale Ends" />
                  </label>
                  <input
                    id="new-ticket-sale-ends-at"
                    aria-describedby={fieldHelpDescribedById('tickets.saleEndsAt')}
                    type="datetime-local"
                    value={createForm.saleEndsAt}
                    onChange={(e) =>
                      setCreateForm({
                        ...createForm,
                        saleEndsAt: e.target.value,
                      })
                    }
                    className="w-full rounded bg-gray-600 border border-gray-500 px-3 py-1 text-sm text-white focus:border-blue-500 focus:outline-none"
                  />
                </div>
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
                  onClick={() => setShowCreateForm(false)}
                  className="rounded bg-gray-600 px-3 py-1 text-sm font-medium text-white hover:bg-gray-500 transition-colors"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {event.ticketTypes.length === 0 ? (
            <p className="text-gray-400">No ticket types yet</p>
          ) : (
            <div className="space-y-3">
              {event.ticketTypes.map((ticket) => (
                <div
                  key={ticket.id}
                  className="rounded bg-gray-700 p-4 flex items-center justify-between"
                >
                  <div className="flex-1">
                    <h4 className="font-medium text-white">{ticket.name}</h4>
                    <p className="text-sm text-gray-400">
                      {formatCentsUsd(ticket.price)} • Qty: {ticket.quantity}
                      {ticket.isScholarship && ' • Scholarship'}
                      {ticket.isComped && ' • Comped'}
                      {ticket.isVirtual && ' • Virtual'}
                    </p>
                  </div>
                  <button
                    onClick={() => handleDeleteTicket(ticket.id)}
                    disabled={isLoading}
                    className="rounded p-2 text-red-400 hover:bg-red-900/20 disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
