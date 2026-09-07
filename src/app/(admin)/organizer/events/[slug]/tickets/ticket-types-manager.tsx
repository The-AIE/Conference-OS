'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useMemo, useState } from 'react';
import type { TicketType } from '@prisma/client';
import { ChevronDown, ChevronUp, Edit2, Plus, Trash2 } from 'lucide-react';
import {
  createTicketType,
  deleteTicketType,
  reorderTicketTierGroup,
  updateTicketType,
} from './actions';
import { toDateInputValue } from '@/lib/optional-date';
import { EmptyState, ErrorBanner } from '@/components/organizer';
import LoadingSpinner from '@/components/loading-spinner';
import {
  TICKET_ROLE_KINDS,
  TICKET_ROLE_LABELS,
  normalizeTicketRoleKind,
  resolveTicketRoleFields,
  ticketRoleBadgeLabel,
  type TicketRoleKind,
} from '@/lib/ticket-role';
import {
  TIER_PROGRESSION_RULES,
  isTierProgressionRule,
  type TierProgressionRule,
} from '@/lib/ticket-tiers';
import { FieldHelp, fieldHelpDescribedById } from '@/components/field-help';
import { seededBadgeLabel } from '@/lib/seed-provenance';

type TicketTypeWithInventory = TicketType & {
  sold: number;
  held: number;
  remaining: number;
  hasRegistrations: boolean;
};

interface TicketFormData {
  name: string;
  description: string;
  price: string;
  quantity: string;
  isVirtual: boolean;
  publishRemainingCount: boolean;
  roleKind: TicketRoleKind;
  saleStartsAt: string;
  saleEndsAt: string;
  tierGroup: string;
  tierOrder: string;
  tierProgressionRule: TierProgressionRule | '';
}

const EMPTY_FORM: TicketFormData = {
  name: '',
  description: '',
  price: '',
  quantity: '',
  isVirtual: false,
  publishRemainingCount: false,
  roleKind: 'ATTENDEE',
  saleStartsAt: '',
  saleEndsAt: '',
  tierGroup: '',
  tierOrder: '',
  tierProgressionRule: '',
};

const PROGRESSION_LABELS: Record<TierProgressionRule, string> = {
  SOLD_OUT: 'Unlock next when sold out',
  SOLD_OUT_OR_EXPIRED: 'Unlock next when sold out or sale ends',
};

export default function TicketTypesManagerClient({
  event,
  ticketTypes: initialTicketTypes,
}: {
  event: { id: string; name: string };
  ticketTypes: TicketTypeWithInventory[];
}) {
  const [ticketTypes, setTicketTypes] = useState(initialTicketTypes);
  const [showForm, setShowForm] = useState(false);
  const [editingTicket, setEditingTicket] = useState<TicketType | null>(null);
  const [form, setForm] = useState<TicketFormData>(EMPTY_FORM);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ladderGroups = useMemo(() => {
    const groups = new Map<string, TicketTypeWithInventory[]>();
    for (const ticket of ticketTypes) {
      if (!ticket.tierGroup) continue;
      const list = groups.get(ticket.tierGroup) ?? [];
      list.push(ticket);
      groups.set(ticket.tierGroup, list);
    }
    for (const list of groups.values()) {
      list.sort((a, b) => (a.tierOrder ?? 0) - (b.tierOrder ?? 0));
    }
    return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [ticketTypes]);

  const addTicket = () => {
    setEditingTicket(null);
    setForm(EMPTY_FORM);
    setShowForm(true);
  };

  const editTicket = (ticket: TicketType) => {
    setEditingTicket(ticket);
    const roleFields = resolveTicketRoleFields({
      roleKind: ticket.roleKind,
      isVendor: ticket.isVendor,
    });
    setForm({
      name: ticket.name,
      description: ticket.description ?? '',
      price: (ticket.price / 100).toString(),
      quantity: ticket.quantity.toString(),
      isVirtual: ticket.isVirtual,
      publishRemainingCount: ticket.publishRemainingCount,
      roleKind: roleFields.roleKind,
      // RSC props serialize Prisma Date fields as ISO strings — normalize
      // before formatting so edit does not throw (#301).
      saleStartsAt: toDateInputValue(ticket.saleStartsAt),
      saleEndsAt: toDateInputValue(ticket.saleEndsAt),
      tierGroup: ticket.tierGroup ?? '',
      tierOrder: ticket.tierOrder != null ? String(ticket.tierOrder) : '',
      tierProgressionRule: isTierProgressionRule(ticket.tierProgressionRule)
        ? ticket.tierProgressionRule
        : '',
    });
    setShowForm(true);
  };

  const parseLadderFields = () => {
    const tierGroup = form.tierGroup.trim() || null;
    const tierOrderRaw = form.tierOrder.trim();
    const tierOrder =
      tierOrderRaw === '' ? null : Number.parseInt(tierOrderRaw, 10);
    const tierProgressionRule = form.tierProgressionRule
      ? form.tierProgressionRule
      : null;
    return { tierGroup, tierOrder, tierProgressionRule };
  };

  const submitTicket = async (event_: React.FormEvent) => {
    event_.preventDefault();
    setIsLoading(true);
    setError(null);
    const roleFields = resolveTicketRoleFields({ roleKind: form.roleKind });
    const ladder = parseLadderFields();
    const shared = {
      name: form.name,
      description: form.description || undefined,
      price: Math.round(Number.parseFloat(form.price) * 100),
      quantity: Number.parseInt(form.quantity, 10),
      isVirtual: form.isVirtual,
      publishRemainingCount: form.publishRemainingCount,
      roleKind: roleFields.roleKind,
      isVendor: roleFields.isVendor,
      saleStartsAt: form.saleStartsAt ? new Date(form.saleStartsAt) : undefined,
      saleEndsAt: form.saleEndsAt ? new Date(form.saleEndsAt) : undefined,
      tierGroup: ladder.tierGroup,
      tierOrder: ladder.tierOrder,
      tierProgressionRule: ladder.tierProgressionRule,
    };

    try {
      if (editingTicket) {
        const result = await updateTicketType({ id: editingTicket.id, ...shared });
        if (result.error || !result.data) {
          setError(result.error ?? 'Failed to update ticket type');
        } else {
          setTicketTypes((tickets) =>
            tickets.map((ticket) =>
              ticket.id === editingTicket.id
                ? {
                    ...result.data!,
                    sold: ticket.sold,
                    held: ticket.held,
                    remaining: Math.max(
                      0,
                      result.data!.quantity - ticket.sold - ticket.held
                    ),
                    hasRegistrations: ticket.hasRegistrations,
                  }
                : ticket
            )
          );
          setShowForm(false);
        }
      } else {
        const result = await createTicketType({ eventId: event.id, ...shared });
        if (result.error || !result.data) {
          setError(result.error ?? 'Failed to create ticket type');
        } else {
          setTicketTypes((tickets) => [
            ...tickets,
            {
              ...result.data!,
              sold: 0,
              held: 0,
              remaining: result.data!.quantity,
              hasRegistrations: false,
            },
          ]);
          setShowForm(false);
        }
      }
    } catch {
      setError('Failed to save ticket type');
    } finally {
      setIsLoading(false);
    }
  };

  const removeTicket = async (ticketId: string) => {
    if (!window.confirm('Are you sure? This cannot be undone.')) return;
    setIsLoading(true);
    setError(null);
    try {
      const result = await deleteTicketType(ticketId);
      if (result.error) setError(result.error);
      else setTicketTypes((tickets) => tickets.filter((ticket) => ticket.id !== ticketId));
    } catch {
      setError('Failed to delete ticket type');
    } finally {
      setIsLoading(false);
    }
  };

  const moveInGroup = async (
    tierGroup: string,
    ticketId: string,
    direction: -1 | 1
  ) => {
    const group = ticketTypes
      .filter((t) => t.tierGroup === tierGroup)
      .sort((a, b) => (a.tierOrder ?? 0) - (b.tierOrder ?? 0));
    const index = group.findIndex((t) => t.id === ticketId);
    const swapWith = index + direction;
    if (index < 0 || swapWith < 0 || swapWith >= group.length) return;

    const ordered = group.map((t) => t.id);
    const tmp = ordered[index]!;
    ordered[index] = ordered[swapWith]!;
    ordered[swapWith] = tmp;

    setIsLoading(true);
    setError(null);
    try {
      const result = await reorderTicketTierGroup({
        eventId: event.id,
        tierGroup,
        orderedTicketTypeIds: ordered,
      });
      if (result.error) {
        setError(result.error);
        return;
      }
      setTicketTypes((tickets) =>
        tickets.map((ticket) => {
          if (ticket.tierGroup !== tierGroup) return ticket;
          const order = ordered.indexOf(ticket.id) + 1;
          return order > 0 ? { ...ticket, tierOrder: order } : ticket;
        })
      );
    } catch {
      setError('Failed to reorder tiers');
    } finally {
      setIsLoading(false);
    }
  };

  const focusRing =
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-gray-900';

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Ticket types</h2>
          <p className="mt-1 text-sm text-gray-400">
            Configure pricing, inventory, sale windows, and sequential tier ladders.
          </p>
        </div>
        <button
          type="button"
          onClick={addTicket}
          disabled={isLoading}
          className={`inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:bg-gray-600 ${focusRing}`}
        >
          <Plus size={18} aria-hidden="true" /> Add ticket type
        </button>
      </div>

      {error ? (
        <ErrorBanner message={error} onDismiss={() => setError(null)} className="mb-0" />
      ) : null}

      {showForm && (
        <form
          onSubmit={submitTicket}
          className="rounded-xl border border-gray-700 bg-gray-800 p-6"
          aria-busy={isLoading}
        >
          <div className="mb-4 grid gap-4 md:grid-cols-2">
            <div>
              <label
                htmlFor="ticket-manager-name"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Name *
                <FieldHelp fieldKey="tickets.name" label="Name" />
              </label>
              <input
                id="ticket-manager-name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                aria-describedby={fieldHelpDescribedById('tickets.name')}
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 ${focusRing}`}
              />
            </div>
            <div>
              <label
                htmlFor="ticket-manager-price"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Price (USD) *
                <FieldHelp fieldKey="tickets.price" label="Price" />
              </label>
              <input
                id="ticket-manager-price"
                required
                min="0"
                type="number"
                step="0.01"
                value={form.price}
                onChange={(e) => setForm({ ...form, price: e.target.value })}
                aria-describedby={fieldHelpDescribedById('tickets.price')}
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 ${focusRing}`}
              />
            </div>
            <div>
              <label
                htmlFor="ticket-manager-description"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Description
                <FieldHelp fieldKey="tickets.description" label="Description" />
              </label>
              <input
                id="ticket-manager-description"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                aria-describedby={fieldHelpDescribedById('tickets.description')}
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 ${focusRing}`}
              />
            </div>
            <div>
              <label
                htmlFor="ticket-manager-quantity"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Quantity *
                <FieldHelp fieldKey="tickets.quantity" label="Quantity" />
              </label>
              <input
                id="ticket-manager-quantity"
                required
                min="0"
                type="number"
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
                aria-describedby={fieldHelpDescribedById('tickets.quantity')}
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 ${focusRing}`}
              />
            </div>
            <div>
              <label
                htmlFor="ticket-manager-sale-starts"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Sale starts
                <FieldHelp fieldKey="tickets.saleStartsAt" label="Sale starts" />
              </label>
              <input
                id="ticket-manager-sale-starts"
                aria-describedby={fieldHelpDescribedById('tickets.saleStartsAt')}
                type="date"
                value={form.saleStartsAt}
                onChange={(e) => setForm({ ...form, saleStartsAt: e.target.value })}
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 ${focusRing}`}
              />
            </div>
            <div>
              <label
                htmlFor="ticket-manager-sale-ends"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Sale ends
                <FieldHelp fieldKey="tickets.saleEndsAt" label="Sale ends" />
              </label>
              <input
                id="ticket-manager-sale-ends"
                aria-describedby={fieldHelpDescribedById('tickets.saleEndsAt')}
                type="date"
                value={form.saleEndsAt}
                onChange={(e) => setForm({ ...form, saleEndsAt: e.target.value })}
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 ${focusRing}`}
              />
            </div>
            <div className="md:col-span-2 rounded border border-blue-800/50 bg-blue-950/30 px-3 py-2 text-xs text-blue-200">
              <span className="font-semibold">Progressive / tiered pricing:</span>{' '}
              give two or more ticket types the exact same Tier group name (e.g.{' '}
              <span className="font-mono">general</span>) with different prices,
              quantities, and a Tier order (1, 2, 3…). Only the lowest-order tier
              goes on sale first — e.g. 100 tickets at $249 (order 1), then 200 at
              $299 (order 2). Set a Progression rule below to auto-unlock the next
              tier when the current one sells out.
            </div>
            <div>
              <label
                htmlFor="ticket-manager-tier-group"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Tier group
                <FieldHelp fieldKey="tickets.tierGroup" label="Tier group" />
              </label>
              <input
                id="ticket-manager-tier-group"
                aria-describedby={fieldHelpDescribedById('tickets.tierGroup')}
                value={form.tierGroup}
                onChange={(e) => setForm({ ...form, tierGroup: e.target.value })}
                placeholder="e.g. general — same name links tiers together"
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 ${focusRing}`}
              />
            </div>
            <div>
              <label
                htmlFor="ticket-manager-tier-order"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Tier order
                <FieldHelp fieldKey="tickets.tierOrder" label="Tier order" />
              </label>
              <input
                id="ticket-manager-tier-order"
                aria-describedby={fieldHelpDescribedById('tickets.tierOrder')}
                min="1"
                type="number"
                value={form.tierOrder}
                onChange={(e) => setForm({ ...form, tierOrder: e.target.value })}
                placeholder="1, 2, 3…"
                disabled={!form.tierGroup.trim()}
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 disabled:opacity-50 ${focusRing}`}
              />
            </div>
            <div className="md:col-span-2">
              <label
                htmlFor="ticket-manager-progression"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Progression rule
                <FieldHelp
                  fieldKey="tickets.tierProgressionRule"
                  label="Progression rule"
                />
              </label>
              <select
                id="ticket-manager-progression"
                aria-describedby={fieldHelpDescribedById('tickets.tierProgressionRule')}
                value={form.tierProgressionRule}
                onChange={(e) =>
                  setForm({
                    ...form,
                    tierProgressionRule: isTierProgressionRule(e.target.value)
                      ? e.target.value
                      : '',
                  })
                }
                disabled={!form.tierGroup.trim()}
                className={`mt-2 w-full rounded border border-gray-600 bg-gray-700 px-3 py-2 disabled:opacity-50 ${focusRing}`}
              >
                <option value="">— Standalone (no ladder) —</option>
                {TIER_PROGRESSION_RULES.map((rule) => (
                  <option key={rule} value={rule}>
                    {PROGRESSION_LABELS[rule]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="mb-6 flex flex-wrap items-end gap-6">
            <div>
              <label
                htmlFor="ticket-manager-role"
                className="inline-flex items-center gap-1.5 text-sm font-medium"
              >
                Role
                <FieldHelp fieldKey="tickets.roleKind" label="Role" />
              </label>
              <select
                id="ticket-manager-role"
                value={form.roleKind}
                onChange={(e) =>
                  setForm({
                    ...form,
                    roleKind: normalizeTicketRoleKind(e.target.value),
                  })
                }
                className={`mt-2 block w-full min-w-[12rem] rounded border border-gray-600 bg-gray-700 px-3 py-2 ${focusRing}`}
                aria-describedby={fieldHelpDescribedById('tickets.roleKind')}
              >
                {TICKET_ROLE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {TICKET_ROLE_LABELS[kind]}
                  </option>
                ))}
              </select>
            </div>
            <label className="inline-flex items-center gap-1.5 text-sm font-medium">
              <input
                type="checkbox"
                checked={form.isVirtual}
                onChange={(e) => setForm({ ...form, isVirtual: e.target.checked })}
                className="mr-2"
                aria-describedby={fieldHelpDescribedById('tickets.isVirtual')}
              />
              Virtual ticket
              <FieldHelp fieldKey="tickets.isVirtual" label="Virtual ticket" />
            </label>
            <label className="inline-flex max-w-md items-start gap-2 text-sm font-medium">
              <input
                type="checkbox"
                checked={form.publishRemainingCount}
                onChange={(e) =>
                  setForm({ ...form, publishRemainingCount: e.target.checked })
                }
                className="mt-0.5"
              />
              <span>
                Publish exact seats remaining
                <span className="mt-1 block text-xs font-normal text-gray-400">
                  Off by default. When enabled, public pages may show the live
                  remaining count while this tier is available to purchase.
                </span>
              </span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={isLoading}
              className={`inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:bg-gray-600 ${focusRing}`}
            >
              {isLoading ? <LoadingSpinner className="h-4 w-4" label="Saving ticket type" /> : null}
              {editingTicket ? 'Update' : 'Create'} ticket type
            </button>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className={`rounded-lg bg-gray-700 px-4 py-2 text-sm hover:bg-gray-600 ${focusRing}`}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {ladderGroups.length > 0 ? (
        <div className="space-y-4 rounded-xl border border-gray-700 bg-gray-800/60 p-5">
          <div>
            <h3 className="text-lg font-semibold">Tier ladders</h3>
            <p className="mt-1 text-sm text-gray-400">
              Reorder steps within a group. Purchase paths only sell the active tier.
            </p>
          </div>
          {ladderGroups.map(([groupName, members]) => (
            <div key={groupName} className="rounded-lg border border-gray-700 bg-gray-900/40 p-4">
              <p className="mb-3 text-sm font-medium text-blue-300">
                Group: {groupName}
                {members[0]?.tierProgressionRule ? (
                  <span className="ml-2 font-normal text-gray-400">
                    · {PROGRESSION_LABELS[members[0].tierProgressionRule as TierProgressionRule]}
                  </span>
                ) : null}
              </p>
              <ol className="space-y-2">
                {members.map((ticket, index) => (
                  <li
                    key={ticket.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-700 bg-gray-800 px-3 py-2 text-sm"
                  >
                    <span>
                      <span className="mr-2 font-mono text-gray-500">#{ticket.tierOrder ?? index + 1}</span>
                      {ticket.name}
                      <span className="ml-2 text-gray-400">
                        ${(ticket.price / 100).toFixed(2)} · {ticket.remaining}/{ticket.quantity} left
                      </span>
                    </span>
                    <span className="flex gap-1">
                      <button
                        type="button"
                        aria-label={`Move ${ticket.name} up in ladder`}
                        disabled={isLoading || index === 0}
                        onClick={() => moveInGroup(groupName, ticket.id, -1)}
                        className={`rounded bg-gray-700 p-1.5 hover:bg-gray-600 disabled:opacity-40 ${focusRing}`}
                      >
                        <ChevronUp size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${ticket.name} down in ladder`}
                        disabled={isLoading || index === members.length - 1}
                        onClick={() => moveInGroup(groupName, ticket.id, 1)}
                        className={`rounded bg-gray-700 p-1.5 hover:bg-gray-600 disabled:opacity-40 ${focusRing}`}
                      >
                        <ChevronDown size={16} aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      ) : null}

      {ticketTypes.length === 0 ? (
        <EmptyState
          title="No ticket types yet"
          description="Create Early Bird, General Admission, or Vendor passes so registration can go live."
          action={
            !showForm ? (
              <button
                type="button"
                onClick={addTicket}
                disabled={isLoading}
                className={`inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:bg-gray-600 ${focusRing}`}
              >
                <Plus size={18} aria-hidden="true" /> Add ticket type
              </button>
            ) : null
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {ticketTypes.map((ticket) => (
            <article
              key={ticket.id}
              className="rounded-xl border border-gray-700 bg-gray-800 p-5"
            >
              <h3 className="mb-2 text-lg font-semibold">{ticket.name}</h3>
              <p className="mb-3 text-sm text-gray-400">{ticket.description}</p>
              <div className="mb-4 space-y-1 text-sm">
                <p>Price: ${(ticket.price / 100).toFixed(2)}</p>
                <p>
                  Available: {ticket.remaining} / {ticket.quantity}
                </p>
                <p className="text-gray-400">
                  Sold: {ticket.sold}
                  {ticket.held > 0 ? ` · Checkout holds: ${ticket.held}` : ''}
                </p>
                <p className="text-gray-400">
                  {ticket.isVirtual ? 'Virtual' : 'In-person'}
                  {(() => {
                    const roleLabel = ticketRoleBadgeLabel(
                      resolveTicketRoleFields({
                        roleKind: ticket.roleKind,
                        isVendor: ticket.isVendor,
                      }).roleKind
                    );
                    return roleLabel ? ` · ${roleLabel}` : '';
                  })()}
                  {(() => {
                    const seededLabel = seededBadgeLabel(ticket.seedBatch);
                    return seededLabel ? ` · ${seededLabel}` : '';
                  })()}
                </p>
                <p className="text-gray-400">
                  Public seats remaining:{' '}
                  {ticket.publishRemainingCount ? 'Published' : 'Hidden'}
                </p>
                {ticket.tierGroup ? (
                  <p className="text-blue-300">
                    Ladder: {ticket.tierGroup} · order {ticket.tierOrder}
                    {ticket.tierProgressionRule
                      ? ` · ${PROGRESSION_LABELS[ticket.tierProgressionRule as TierProgressionRule]}`
                      : ''}
                  </p>
                ) : (
                  <p className="text-gray-500">Standalone (no ladder)</p>
                )}
              </div>
              {ticket.saleStartsAt && (
                <p className="mb-1 text-xs text-gray-500">
                  Sales open: {new Date(ticket.saleStartsAt).toLocaleDateString()}
                </p>
              )}
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  onClick={() => editTicket(ticket)}
                  disabled={isLoading}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-sm hover:bg-blue-700 disabled:opacity-50 ${focusRing}`}
                >
                  <Edit2 size={16} aria-hidden="true" /> Edit
                </button>
                <button
                  type="button"
                  onClick={() => removeTicket(ticket.id)}
                  disabled={ticket.hasRegistrations || isLoading}
                  title={
                    ticket.hasRegistrations
                      ? 'Ticket types with registrations cannot be deleted'
                      : undefined
                  }
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-sm hover:bg-red-700 disabled:bg-gray-600 ${focusRing}`}
                >
                  <Trash2 size={16} aria-hidden="true" /> Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
